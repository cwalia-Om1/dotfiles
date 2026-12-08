import { View, div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { theme, exec, notify, checking, window } from "herdr";

// GitHub panel over `ghp` on the devenv, where gh is logged in: my open PRs with CI and
// review state, PRs waiting on my review (team requests folded), and what merged this week.
// The tab bar's GitHub button polls the same `ghp list --max-age`, so they share one fetch.
const MACHINE = "devenv";
const GHP = 'G=$(command -v ghp || echo "$HOME/dotfiles/bin/ghp"); exec "$G" "$@"';
const REFRESH_MS = 120000;
const MAX_AGE = "100";
const TEAM_URL = "https://github.com/pulls/review-requested";

const ago = (iso) => {
  const s = (Date.now() - Date.parse(iso)) / 1000;
  if (!(s >= 0)) return "";
  return s >= 86400 ? `${Math.floor(s / 86400)}d` : s >= 3600 ? `${Math.floor(s / 3600)}h` : s >= 60 ? `${Math.floor(s / 60)}m` : "now";
};
const short = (repo) => repo.replace(/^om1inc\//, "");
const attention = (p) => p.ci === "FAILURE" || p.review === "CHANGES_REQUESTED" || p.conflicts;

export default class GitHub extends View {
  init(_props, cx) {
    this.data = null;
    this.error = null;
    this.loading = false;
    this.filter = "all";
    this.teamOpen = false;
    this.ghp(cx, ["list", "--json", "--cached"]);
    this.ghp(cx, ["list", "--json", "--max-age", MAX_AGE]);
    if (!checking()) cx.timer.every(REFRESH_MS, (cx) => {
      if (window()?.visible !== false && !this.loading) this.ghp(cx, ["list", "--json", "--max-age", MAX_AGE]);
    });
  }

  ghp(cx, args) {
    if (checking()) return;
    const network = !args.includes("--cached");
    if (network) this.loading = true;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const r = await exec("bash", ["-lc", GHP, "ghp", ...args], { on: MACHINE, timeout: 90000 });
        if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim().replace(/^ghp: /, ""));
        const d = JSON.parse(r.stdout);
        if (d.updated && (!this.data || d.updated >= this.data.updated)) this.data = d;
        if (network || !this.data) this.error = d.error;
      } catch (e) {
        const msg = String(e?.message ?? e);
        this.error = /unreachable|connect|machine/i.test(msg) ? "devenv offline" : msg;
      }
      if (network) this.loading = false;
      cx.notify();
    });
  }

  open(url) {
    exec("open", [url]).catch((e) => notify({ title: "GitHub", body: String(e?.message ?? e), level: "error" }));
  }

  // ---- colours ------------------------------------------------------------
  c(t) {
    return {
      ok: t.done ?? t.ansi2, run: t.working ?? t.ansi3, bad: t.blocked ?? t.ansi1,
      line: t.border ?? t.raised, key: t.accent,
    };
  }

  // ---- small pieces -------------------------------------------------------
  pill(label, color, t) {
    return div().flex_none().px(7).h(18).rounded(9).border(1).border_color(color)
      .text_size(10).text_color(color).flex().items_center().child(label);
  }
  iconButton(id, label, t, onClick) {
    return div().id(id).flex_none().w(24).h(24).rounded(6).flex().items_center().justify_center()
      .text_size(12).text_color(t.dim).bg(t.raised).hover((s) => s.text_color(t.foreground))
      .on_click(onClick).child(label);
  }
  chip(id, text, t) {
    const on = this.filter === id;
    return div().id(`f-${id}`).flex_none().px(10).h(24).rounded(12).flex().items_center().text_size(11)
      .bg(on ? t.accent : t.surface).text_color(on ? t.surface : t.muted)
      .when(!on, (el) => el.border(1).border_color(this.c(t).line).hover((s) => s.bg(t.hover)))
      .on_click((_e, cx) => { this.filter = id; cx.notify(); }).child(text);
  }
  groupHead(id, title, count, t, onClick) {
    return h_flex().id(`g-${id}`).px(8).h(24).gap(6).items_center()
      .when(!!onClick, (el) => el.rounded(6).hover((s) => s.bg(t.hover)).on_click(onClick))
      .child(div().flex_none().text_size(11).font_semibold().text_color(t.muted).child(title))
      .child(div().flex_none().text_size(11).text_color(t.dim).child(String(count)));
  }

  // kind: "mine" shows CI, review and conflicts; "review" shows the author; "merged" is dimmed.
  row(p, kind, t) {
    const c = this.c(t);
    const dot = kind === "merged" ? c.ok
      : kind === "mine" ? ({ SUCCESS: c.ok, PENDING: c.run, FAILURE: c.bad }[p.ci] ?? t.dim) : t.accent;
    const tags = [];
    if (kind === "mine") {
      if (p.ci === "FAILURE") tags.push(this.pill("CI failing", c.bad, t));
      else if (p.ci === "PENDING") tags.push(this.pill("CI running", c.run, t));
      else if (p.ci === "SUCCESS") tags.push(this.pill("CI passing", c.ok, t));
      if (p.review === "APPROVED") tags.push(this.pill("Approved", c.ok, t));
      else if (p.review === "CHANGES_REQUESTED") tags.push(this.pill("Changes requested", c.bad, t));
      else if (p.review === "REVIEW_REQUIRED") tags.push(this.pill("Review required", t.muted, t));
      if (p.conflicts) tags.push(this.pill("Conflicts", c.bad, t));
    }
    if (p.draft) tags.push(this.pill("Draft", t.muted, t));
    const when = kind === "merged" ? `merged ${ago(p.mergedAt)} ago`
      : kind === "mine" ? `updated ${ago(p.updatedAt)} ago` : `by ${p.author ?? "?"} · ${ago(p.createdAt)}`;
    return v_flex().id(`${kind}-${p.repo}-${p.number}`).w_full().min_w(0).px(8).py(5).gap(4).rounded(6)
      .hover((s) => s.bg(t.hover)).on_click(() => this.open(p.url))
      .child(h_flex().gap(8).items_center()
        .child(div().flex_none().w(8).h(8).rounded(4).bg(dot))
        .child(div().flex_1().min_w(0).truncate().text_size(12)
          .text_color(kind === "merged" ? t.muted : t.foreground).child(p.title))
        .child(div().flex_none().text_size(11).font_semibold().text_color(c.key).child(`${short(p.repo)}#${p.number}`)))
      .child(h_flex().pl(16).gap(5).items_center().flex_wrap()
        .children(tags)
        .child(div().flex_none().text_size(11).text_color(t.dim).child(when)));
  }

  section(id, title, items, kind, t, empty) {
    return v_flex().gap(1)
      .child(this.groupHead(id, title, items.length, t))
      .children(items.map((p) => this.row(p, kind, t)))
      .when(items.length === 0, (el) => el.child(div().px(8).py(4).text_size(12).text_color(t.dim).child(empty)));
  }

  team(t) {
    const d = this.data;
    const shown = d.teamReview ?? [];
    const more = (d.teamReviewCount ?? 0) - shown.length;
    return v_flex().gap(1)
      .child(this.groupHead("team", `${this.teamOpen ? "▾" : "▸"} Team requests`, d.teamReviewCount ?? 0, t,
        (_e, cx) => { this.teamOpen = !this.teamOpen; cx.notify(); }))
      .when(this.teamOpen, (el) => el
        .children(shown.map((p) => this.row(p, "review", t)))
        .when(more > 0, (el) => el.child(div().id("team-more").px(8).py(4).rounded(6).text_size(11).text_color(t.accent)
          .hover((s) => s.bg(t.hover)).on_click(() => this.open(TEAM_URL)).child(`${more} more on GitHub ↗`))));
  }

  renderList(t) {
    const d = this.data;
    const mine = d.mine ?? [], review = d.review ?? [], merged = d.merged ?? [];
    const failing = mine.filter(attention);
    const f = this.filter;
    const body = v_flex().id("gh-list").flex_1().min_h(0).overflow_y_scrollbar().px(4).pb(8).gap(10)
      .when(f === "all" || f === "mine", (el) => el.child(this.section("mine", "My open PRs", mine, "mine", t, "No open PRs.")))
      .when(f === "attention", (el) => el.child(this.section("attention", "Needs attention", failing, "mine", t, "Nothing failing or blocked.")))
      .when(f === "all" || f === "review", (el) => el
        .child(this.section("review", "Waiting on your review", review, "review", t, "No one has asked you by name."))
        .child(this.team(t)))
      .when(f === "all" || f === "merged", (el) => el.child(this.section("merged", "Merged this week", merged, "merged", t, "Nothing merged in 7 days.")));
    return v_flex().flex_1().min_h(0)
      .child(h_flex().px(12).pb(10).gap(6).flex_wrap()
        .child(this.chip("all", "All", t))
        .child(this.chip("mine", `Mine ${mine.length}`, t))
        .child(this.chip("review", `To review ${review.length}`, t))
        .child(this.chip("attention", `Needs attention ${failing.length}`, t))
        .child(this.chip("merged", `Merged ${merged.length}`, t)))
      .child(body);
  }

  render() {
    const t = theme();
    const d = this.data;
    const when = d?.updated ? new Date(d.updated * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "";
    const status = this.error ?? (d?.updated
      ? `${(d.mine ?? []).length} open · ${(d.review ?? []).length} to review · ${when}${this.loading ? " · refreshing…" : ""}`
      : "loading…");
    const header = h_flex().h(36).px(12).flex_none().items_center().gap(8).text_size(12)
      .child(div().flex_none().text_color(t.foreground).font_semibold().text_size(14).child("GitHub"))
      .child(div().flex_1().min_w(0).truncate().text_color(this.error ? this.c(t).bad : t.dim).child(status))
      .child(this.iconButton("refresh", "↻", t, (_e, cx) => this.ghp(cx, ["list", "--json"])));
    const body = d?.updated ? this.renderList(t)
      : div().p(12).text_size(12).text_color(t.dim).child(this.error
        ? `Can't load PRs: ${this.error}. On the devenv run \`gh auth status\`, then \`ghp list\`.`
        : "Loading PRs from the devenv…");
    return v_flex().id("github").size_full().bg(t.surface).child(header).child(body);
  }
}
