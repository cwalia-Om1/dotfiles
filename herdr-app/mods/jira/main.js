import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { theme, exec, notify, checking, window } from "herdr";

const MACHINE = "devenv";
const JT = 'J=$(command -v jt || echo "$HOME/dotfiles/bin/jt"); exec "$J" "$@"';
const REFRESH_MS = 120000;

export default class Jira extends View {
  init(_props, cx) {
    this.data = null;
    this.error = null;
    this.busy = null;
    this.picker = null;
    this.openDone = {};
    this.jt(cx, ["list", "--json", "--cached"], true);
    this.jt(cx, ["list", "--json"], true);
    if (!checking()) cx.timer.every(REFRESH_MS, (cx) => { if (window()?.visible !== false) this.jt(cx, ["list", "--json"], true); });
  }

  jt(cx, args, isList, label) {
    if (checking()) return;
    if (!isList) this.busy = label ?? args.join(" ");
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const r = await exec("bash", ["-lc", JT, "jt", ...args], { on: MACHINE, timeout: 90000 });
        if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim().replace(/^jt: /, ""));
        if (isList) {
          const d = JSON.parse(r.stdout);
          if (d.updated || !this.data) this.data = d;
          this.error = d.error;
        } else {
          this.busy = null;
          this.jt(cx, ["list", "--json", "--cached"], true);
        }
      } catch (e) {
        const msg = String(e?.message ?? e);
        if (isList) this.error = /unreachable|connect|machine/i.test(msg) ? "devenv offline" : msg;
        else notify({ title: "Jira", body: msg, level: "error" });
        this.busy = null;
      }
      cx.notify();
    });
  }

  statusColor(n, t) {
    if (n.category === "done") return t.done ?? t.ansi2;
    if (n.category === "indeterminate") return t.working ?? t.ansi3;
    return t.muted;
  }

  pill(n, t) {
    const c = this.statusColor(n, t);
    return div().id(`st-${n.key}`).flex_none().px(6).h(18).rounded(9).border(1).border_color(c)
      .text_size(10).text_color(c).flex().items_center()
      .hover((s) => s.bg(t.hover))
      .on_click((_e, cx) => { this.picker = this.picker === n.key ? null : n.key; cx.notify(); })
      .child(n.status);
  }

  iconButton(id, label, title, onClick, t) {
    return div().id(id).flex_none().w(18).h(18).rounded(4).flex().items_center().justify_center()
      .text_size(11).text_color(t.dim).hover((s) => s.bg(t.hover).text_color(t.foreground))
      .on_click(onClick).child(label);
  }

  row(n, depth, t) {
    const now = this.data?.now === n.key;
    const doneKids = n.children.filter((c) => c.category === "done");
    const liveKids = n.children.filter((c) => c.category !== "done");
    const rows = [];
    rows.push(
      h_flex().id(`row-${n.key}`).w_full().min_w(0).h(26).pl(8 + depth * 14).pr(6).gap(6).items_center()
        .rounded(6).bg(now ? t.selected : t.surface).hover((s) => s.bg(now ? t.selected : t.raised))
        .on_hover((h, cx) => { if (h) this.hovered = n.key; else if (this.hovered === n.key) this.hovered = null; cx.notify(); })
        .child(div().id(`k-${n.key}`).flex_none().text_size(11).font_semibold()
          .text_color(now ? t.accent : t.foreground).hover((s) => s.text_color(t.accent))
          .on_click(() => exec("open", [n.url]))
          .child(n.key))
        .child(div().flex_1().min_w(0).truncate().text_size(12)
          .text_color(n.category === "done" ? t.dim : t.foreground).child(n.summary))
        .when(this.hovered === n.key, (el) => el.child(h_flex().flex_none().gap(1)
          .child(this.iconButton(`up-${n.key}`, "↑", "Move up", (_e, cx) => this.jt(cx, ["up", n.key]), t))
          .child(this.iconButton(`dn-${n.key}`, "↓", "Move down", (_e, cx) => this.jt(cx, ["down", n.key]), t))
          .child(this.iconButton(`now-${n.key}`, now ? "★" : "☆", "Working on this",
            (_e, cx) => this.jt(cx, ["now", now ? "--clear" : n.key]), t))))
        .child(this.pill(n, t)),
    );
    if (n.note) {
      rows.push(div().pl(8 + depth * 14 + 4).pr(8).pb(2).text_size(11).text_color(t.dim).truncate().child(`↳ ${n.note}`));
    }
    if (this.picker === n.key) {
      rows.push(h_flex().flex_wrap().gap(4).pl(8 + depth * 14).pr(6).py(4).children(
        (this.data?.statuses ?? []).filter((s) => s !== n.status).map((s) =>
          div().id(`mv-${n.key}-${s}`).px(8).h(20).rounded(10).bg(t.raised).text_size(11).text_color(t.foreground)
            .flex().items_center().hover((x) => x.bg(t.hover))
            .on_click((_e, cx) => { this.picker = null; this.jt(cx, ["move", n.key, s], false, `${n.key} → ${s}`); })
            .child(s)),
      ));
    }
    for (const c of liveKids) rows.push(...this.row(c, depth + 1, t));
    if (doneKids.length) {
      const open = !!this.openDone[n.key];
      rows.push(div().id(`done-${n.key}`).pl(8 + (depth + 1) * 14).h(22).flex().items_center().text_size(11)
        .text_color(t.dim).hover((s) => s.text_color(t.foreground))
        .on_click((_e, cx) => { this.openDone[n.key] = !open; cx.notify(); })
        .child(`${open ? "▾" : "▸"} ${doneKids.length} done`));
      if (open) for (const c of doneKids) rows.push(...this.row(c, depth + 1, t));
    }
    return rows;
  }

  findNow(nodes) {
    for (const n of nodes ?? []) {
      if (n.key === this.data?.now) return n;
      const f = this.findNow(n.children);
      if (f) return f;
    }
    return null;
  }

  render() {
    const t = theme();
    const d = this.data;
    const now = this.findNow(d?.roots);
    const when = d?.updated ? new Date(d.updated * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "";
    const status = this.busy ? `${this.busy}…` : this.error ?? (when ? `updated ${when}` : "loading…");
    const header = h_flex().h(30).px(12).flex_none().items_center().justify_between().text_size(12)
      .child(div().flex_none().text_color(t.foreground).font_semibold().child("Jira"))
      .child(h_flex().flex_1().justify_end().pl(10).gap(6).items_center().min_w(0)
        .child(div().truncate().text_color(this.error ? (t.blocked ?? t.ansi1) : t.dim).child(status))
        .child(this.iconButton("refresh", "↻", "Refresh", (_e, cx) => this.jt(cx, ["list", "--json"], true), t)));
    let body;
    if (!d) {
      body = div().p(12).text_size(12).text_color(t.dim).child(this.error
        ? `Can't load tickets: ${this.error}. On the devenv: log in to acli with an API token (\`acli jira auth login --site om1inc.atlassian.net --email <you>@om1.com --token < ~/.config/om1/jira-token\`), then run \`jt list\`.`
        : "Loading tickets from the devenv…");
    } else {
      body = v_flex().id("jira-list").flex_1().min_h(0).overflow_y_scrollbar().px(4).pb(6).gap(1)
        .children(d.roots.flatMap((n) => this.row(n, 0, t)));
    }
    return v_flex().id("jira").size_full().bg(t.surface).child(header)
      .when(!!now, (el) => el.child(h_flex().mx(8).mb(6).px(8).py(4).gap(6).rounded(6).bg(t.raised).text_size(11)
        .child(div().text_color(t.accent).child("Now"))
        .child(div().font_semibold().text_color(t.foreground).child(now.key))
        .child(div().flex_1().min_w(0).truncate().text_color(t.muted).child(now.summary))))
      .child(body);
  }
}
