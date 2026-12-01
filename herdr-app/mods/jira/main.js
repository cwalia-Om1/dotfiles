import { View, div } from "gpui-kit";
import { v_flex, h_flex, EditorState, Editor } from "gpui-base";
import { theme, exec, notify, checking, window, settings } from "herdr";

// Jira panel over `jt` on the devenv: list → ticket detail → close sheet.
// DPS rules (jt enforces them too): points are 3, 5 or 8; Done needs points and an
// assignee; Done = shipped, Closed = dropped; working moves never jump to Done/Closed.
const MACHINE = "devenv";
const JT = 'J=$(command -v jt || echo "$HOME/dotfiles/bin/jt"); exec "$J" "$@"';
const REFRESH_MS = 120000;
const STAGES = [
  ["Triage", "Triage"], ["Ready for Refinement", "Refine"], ["Ready to Start", "Ready"],
  ["In Progress", "In Progress"], ["Under Review", "Review"], ["Done", "Done"],
];

export default class Jira extends View {
  init(_props, cx) {
    this.data = null;
    this.error = null;
    this.busy = null;
    this.view = { name: "list" };
    this.filter = "all";
    this.picker = null;
    this.comment = this.editorState("");
    this.note = this.editorState("");
    this.note.on("blur", (_e, cx) => this.saveNote(cx));
    this.jt(cx, ["list", "--json", "--cached"], { list: true });
    this.jt(cx, ["list", "--json"], { list: true });
    if (!checking()) cx.timer.every(REFRESH_MS, (cx) => {
      if (window()?.visible !== false && !this.busy) this.jt(cx, ["list", "--json"], { list: true });
    });
  }

  editorState(value) {
    return EditorState.new({ language: "markdown", value, line_numbers: false, folding: false, soft_wrap: true, font_family: settings().font_family });
  }

  // Run jt on the devenv. list: replace the data; otherwise show `label` while it runs, then reload.
  jt(cx, args, { list = false, label, then } = {}) {
    if (checking()) return;
    if (!list) this.busy = label ?? args.join(" ");
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const r = await exec("bash", ["-lc", JT, "jt", ...args], { on: MACHINE, timeout: 120000 });
        if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim().replace(/^jt: /, ""));
        if (list) {
          const d = JSON.parse(r.stdout);
          if (d.updated || !this.data) this.data = d;
          this.error = d.error;
        } else {
          this.busy = null;
          notify({ title: "Jira", body: r.stdout.trim() || label, level: "info" });
          then?.();
          this.jt(cx, ["list", "--json", "--cached"], { list: true });
        }
      } catch (e) {
        const msg = String(e?.message ?? e);
        if (list) this.error = /unreachable|connect|machine/i.test(msg) ? "devenv offline" : msg;
        else notify({ title: "Jira", body: msg, level: "error" });
        this.busy = null;
      }
      cx.notify();
    });
  }

  // ---- data helpers -------------------------------------------------------
  index() {
    const by = {};
    const walk = (nodes, parent) => {
      for (const n of nodes ?? []) { by[n.key] = { ...n, parentNode: parent }; walk(n.children, n); }
    };
    walk(this.data?.roots, null);
    return by;
  }
  allowed() { return this.data?.pointsAllowed ?? [3, 5, 8]; }
  isEpic(n) { return n.type === "Epic" || n.type === "Initiative"; }
  needsPoints(n) { return !this.isEpic(n) && n.category !== "done" && !this.allowed().includes(n.points); }
  subs(n) { return (n.children ?? []).filter((c) => c.subtask); }
  // Work items (not epics, not sub-tasks), each with the epic it sits under.
  rows() {
    const out = [];
    for (const r of this.data?.roots ?? []) {
      if (this.isEpic(r)) { for (const c of r.children) if (!c.subtask) out.push({ n: c, epic: r }); }
      else out.push({ n: r, epic: null });
    }
    return out;
  }
  open() { return this.rows().filter(({ n }) => n.category !== "done"); }
  filters() {
    return {
      all: () => true,
      sprint: (n) => !!n.sprint,
      triage: (n) => n.category === "new",
      points: (n) => !!n.sprint && this.needsPoints(n),
    };
  }

  // ---- colours ------------------------------------------------------------
  c(t) {
    return {
      done: t.done ?? t.ansi2, prog: t.working ?? t.ansi3, warn: t.working ?? t.ansi3,
      bad: t.blocked ?? t.ansi1, line: t.border ?? t.raised, epic: t.ansi5 ?? t.accent,
    };
  }
  catColor(cat, t) { const c = this.c(t); return cat === "done" ? c.done : cat === "indeterminate" ? c.prog : t.muted; }

  // ---- small pieces -------------------------------------------------------
  pill(id, label, color, t, onClick) {
    return div().id(id).flex_none().px(8).h(20).rounded(10).border(1).border_color(color)
      .text_size(11).text_color(color).flex().items_center()
      .when(!!onClick, (el) => el.hover((s) => s.bg(t.hover)).on_click(onClick))
      .child(onClick ? `${label} ▾` : label);
  }
  button(id, label, t, onClick, { primary, color, disabled, grow } = {}) {
    const bg = disabled ? t.raised : primary ? (color ?? this.c(t).done) : t.surface;
    const fg = disabled ? t.dim : primary ? t.surface : t.foreground;
    return div().id(id).h(30).px(12).rounded(7).flex().items_center().justify_center().text_size(12)
      .when(!!grow, (el) => el.flex_1()).when(!grow, (el) => el.flex_none())
      .bg(bg).text_color(fg).when(!primary, (el) => el.border(1).border_color(this.c(t).line))
      .when(!!primary, (el) => el.font_semibold())
      .when(!disabled, (el) => el.hover((s) => s.bg(primary ? bg : t.hover)).on_click(onClick))
      .child(label);
  }
  iconButton(id, label, t, onClick) {
    return div().id(id).flex_none().w(24).h(24).rounded(6).flex().items_center().justify_center()
      .text_size(12).text_color(t.dim).bg(t.raised).hover((s) => s.text_color(t.foreground))
      .on_click(onClick).child(label);
  }
  label(text, t) { return div().text_size(10).text_color(t.dim).child(text); }
  pointsBadge(n, t) {
    const warn = !!n.sprint && this.needsPoints(n);
    const text = n.points != null ? String(n.points) : warn ? "pts?" : "–";
    const color = warn ? this.c(t).warn : n.points != null ? t.foreground : t.dim;
    return div().flex_none().min_w(24).px(4).h(18).rounded(5).border(1).border_color(warn ? color : this.c(t).line)
      .text_size(10).text_color(color).flex().items_center().justify_center().child(text);
  }
  pointPicker(key, t, selected, onPick, size = 32) {
    return h_flex().gap(6).children(this.allowed().map((p) => {
      const on = selected === p;
      return div().id(`pt-${key}-${p}`).flex_1().h(size).rounded(8).flex().items_center().justify_center()
        .text_size(14).font_semibold()
        .bg(on ? t.accent : t.surface).text_color(on ? t.surface : t.muted)
        .when(!on, (el) => el.border(1).border_color(this.c(t).line).hover((s) => s.bg(t.hover)))
        .on_click((_e, cx) => onPick(p, cx)).child(String(p));
    }));
  }
  statusMenu(n, t) {
    const opts = (this.data?.statuses ?? []).filter((s) => s.toLowerCase() !== n.status.toLowerCase());
    return v_flex().gap(2).p(4).rounded(8).bg(t.raised).border(1).border_color(this.c(t).line)
      .child(div().px(6).py(2).child(this.label("MOVE TO", t)))
      .children(opts.map((s) => div().id(`mv-${n.key}-${s}`).px(8).h(24).rounded(6).flex().items_center()
        .text_size(12).text_color(t.foreground).hover((x) => x.bg(t.hover))
        .on_click((_e, cx) => { this.picker = null; this.jt(cx, ["move", n.key, s], { label: `${n.key} → ${s}` }); })
        .child(s)))
      .child(div().px(6).py(2).text_size(11).text_color(t.dim).child("Done and Closed: use Close ticket."));
  }
  go(cx, view) { this.view = view; this.picker = null; cx.notify(); }

  // ---- list ---------------------------------------------------------------
  nowCard(n, t) {
    const subs = this.subs(n);
    const done = subs.filter((s) => s.category === "done").length;
    const warn = this.needsPoints(n);
    return v_flex().id("now").mx(8).mb(8).p(10).gap(8).rounded(10).bg(t.raised).border(1).border_color(t.accent)
      .child(h_flex().gap(6).items_center().text_size(10).text_color(t.accent).font_semibold()
        .child("★ NOW").child(div().flex_1()).child(n.key))
      .child(div().id("now-title").text_size(13).font_semibold().text_color(t.foreground)
        .hover((s) => s.text_color(t.accent)).on_click((_e, cx) => this.go(cx, { name: "detail", key: n.key }))
        .child(n.summary))
      .child(h_flex().gap(6).items_center()
        .child(this.pill("now-st", n.status, this.catColor(n.category, t), t))
        .when(!!n.sprint, (el) => el.child(this.pill("now-sp", (n.sprint ?? "").replace("Data Platform ", ""), t.muted, t)))
        .child(div().flex_1())
        .when(subs.length > 0, (el) => el.child(div().text_size(11).text_color(t.dim).child(`${done}/${subs.length} sub-tasks`))))
      .when(warn, (el) => el.child(div().px(8).py(6).rounded(6).border(1).border_color(this.c(t).warn)
        .text_size(11).text_color(this.c(t).warn).child("No story points yet. Needed before you close it.")))
      .child(h_flex().gap(6)
        .child(this.button("now-open", warn ? "Set points" : "Open", t, (_e, cx) => this.go(cx, { name: "detail", key: n.key }), { grow: true }))
        .child(this.button("now-close", "Close…", t,
          (_e, cx) => this.go(cx, { name: "close", key: n.key, way: "done", points: n.points }), { primary: true, disabled: warn, grow: true })));
  }

  row(n, t) {
    const now = this.data?.now === n.key;
    const subs = this.subs(n);
    const glyph = n.type === "Bug" ? this.c(t).bad : n.type === "Story" ? this.c(t).done : t.accent;
    return h_flex().id(`row-${n.key}`).w_full().min_w(0).h(28).pl(18).pr(6).gap(6).items_center().rounded(6)
      .bg(now ? t.selected : t.surface).hover((s) => s.bg(now ? t.selected : t.hover))
      .on_click((_e, cx) => this.go(cx, { name: "detail", key: n.key }))
      .child(div().flex_none().w(8).h(8).rounded(2).bg(glyph))
      .child(div().flex_none().text_size(11).font_semibold().text_color(t.accent).child(n.key))
      .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.foreground).child(n.summary))
      .when(subs.length > 0, (el) => el.child(div().flex_none().text_size(10).text_color(t.dim)
        .child(`${subs.filter((s) => s.category === "done").length}/${subs.length}`)))
      .child(this.pointsBadge(n, t))
      .child(this.pill(`st-${n.key}`, n.status, this.catColor(n.category, t), t));
  }

  chip(id, text, t) {
    const on = this.filter === id;
    return div().id(`f-${id}`).flex_none().px(10).h(24).rounded(12).flex().items_center().text_size(11)
      .bg(on ? t.accent : t.surface).text_color(on ? t.surface : t.muted)
      .when(!on, (el) => el.border(1).border_color(this.c(t).line).hover((s) => s.bg(t.hover)))
      .on_click((_e, cx) => { this.filter = id; cx.notify(); }).child(text);
  }

  renderList(t) {
    const now = this.index()[this.data?.now];
    const all = this.open();
    const f = this.filters();
    const count = (id) => all.filter(({ n }) => f[id](n)).length;
    const items = all.filter(({ n }) => f[this.filter](n));
    const groups = [];
    for (const it of items) {
      const k = it.epic?.key ?? "";
      let g = groups.find((x) => x.k === k);
      if (!g) groups.push((g = { k, epic: it.epic, items: [] }));
      g.items.push(it.n);
    }
    const body = v_flex().id("jira-list").flex_1().min_h(0).overflow_y_scrollbar().px(4).pb(8).gap(10)
      .children(groups.map((g) => v_flex().gap(1)
        .child(h_flex().id(`g-${g.k || "none"}`).px(8).h(24).gap(6).items_center()
          .when(!!g.epic, (el) => el.rounded(6).hover((s) => s.bg(t.hover)).on_click((_e, cx) => this.go(cx, { name: "detail", key: g.epic.key })))
          .child(div().flex_none().text_size(11).font_semibold().text_color(g.epic ? this.c(t).epic : t.dim)
            .child(g.epic ? `⚡ ${g.epic.key}` : "NO EPIC"))
          .when(!!g.epic, (el) => el.child(div().flex_1().min_w(0).truncate().text_size(12).font_semibold()
            .text_color(t.foreground).child(g.epic.summary))))
        .children(g.items.map((n) => this.row(n, t)))))
      .when(items.length === 0, (el) => el.child(div().p(12).text_size(12).text_color(t.dim).child("Nothing here.")));
    return v_flex().flex_1().min_h(0)
      .child(h_flex().px(12).pb(10).gap(6).flex_wrap()
        .child(this.chip("all", `All ${all.length}`, t))
        .child(this.chip("sprint", `In sprint ${count("sprint")}`, t))
        .child(this.chip("triage", `Triage ${count("triage")}`, t))
        .child(this.chip("points", `Needs points ${count("points")}`, t)))
      .when(!!now, (el) => el.child(this.nowCard(now, t)))
      .child(body);
  }

  // ---- detail -------------------------------------------------------------
  field(name, value, t, last) {
    return h_flex().px(12).py(8).gap(8).items_center().when(!last, (el) => el.border_b(1).border_color(this.c(t).line))
      .child(div().flex_none().w(88).text_size(11).text_color(t.dim).child(name))
      .child(div().flex_1().min_w(0).child(value));
  }

  workflow(n, t) {
    const cur = STAGES.findIndex(([s]) => s.toLowerCase() === n.status.toLowerCase());
    return h_flex().px(14).pb(12).gap(3).items_center()
      .children(STAGES.map(([, short], i) => v_flex().flex_1().min_w(0).gap(3)
        .child(div().h(4).rounded(2).bg(i === cur ? this.c(t).prog : cur >= 0 && i < cur ? this.c(t).done : this.c(t).line))
        .child(div().truncate().text_size(9).text_color(i === cur ? t.foreground : t.dim).child(short))))
      .when(cur < 0, (el) => el.child(div().flex_none().pl(6).text_size(10).text_color(this.c(t).warn).child(n.status)));
  }

  renderDetail(n, t) {
    if (this.noteFor !== n.key) { this.noteFor = n.key; this.note.set_value(n.note ?? ""); }
    const subs = this.subs(n);
    const doneSubs = subs.filter((s) => s.category === "done").length;
    const subPts = subs.reduce((a, s) => a + (typeof s.points === "number" ? s.points : 0), 0);
    const epic = this.isEpic(n);
    const canClose = epic || !this.needsPoints(n);
    const now = this.data?.now === n.key;
    const toggle = (key) => (_e, cx) => { this.picker = this.picker === key ? null : key; cx.notify(); };
    return v_flex().id("detail").flex_1().min_h(0).overflow_y_scrollbar().pb(10)
      .child(h_flex().px(10).pb(6).gap(6).items_center()
        .child(div().id("back").px(6).h(24).rounded(6).flex().items_center().text_size(12).text_color(t.muted)
          .hover((s) => s.bg(t.hover)).on_click((_e, cx) => this.go(cx, { name: "list" })).child("‹ All tickets"))
        .child(div().flex_1())
        .child(this.iconButton("star", now ? "★" : "☆", t, (_e, cx) => this.jt(cx, ["now", now ? "--clear" : n.key], { label: now ? "unpinned" : `${n.key} pinned as now` })))
        .child(this.iconButton("open", "↗", t, () => exec("open", [n.url]))))
      .child(v_flex().px(14).pb(10).gap(6)
        .child(h_flex().gap(6).items_center().text_size(11).text_color(t.dim)
          .child(div().text_color(t.accent).font_semibold().child(n.key)).child(n.type)
          .when(!!n.parentNode, (el) => el.child(`· in ${n.parentNode?.key}`)))
        .child(div().text_size(15).font_semibold().text_color(t.foreground).child(n.summary)))
      .when(!epic, (el) => el.child(this.workflow(n, t)))
      .child(v_flex().mx(10).rounded(10).border(1).border_color(this.c(t).line).bg(t.raised)
        .child(this.field("Status", v_flex().gap(6)
          .child(this.pill("d-st", n.status, this.catColor(n.category, t), t, toggle(n.key)))
          .when(this.picker === n.key, (el) => el.child(this.statusMenu(n, t))), t))
        .when(!epic, (el) => el.child(this.field("Story points", v_flex().gap(4)
          .child(this.pointPicker(n.key, t, n.points, (p, cx) => {
            if (p !== n.points) this.jt(cx, ["points", n.key, String(p)], { label: `${n.key}: ${p} points` });
          }))
          .child(div().text_size(10).text_color(this.needsPoints(n) ? this.c(t).warn : t.dim)
            .child(this.needsPoints(n) ? "DPS uses 3, 5 or 8. Needed before closing." : "Saved to Story Points, estimate and actual.")), t)))
        .child(this.field("Sprint", div().text_size(12).text_color(t.muted).child(n.sprint ?? "Not in a sprint"), t))
        .child(this.field("Assignee", div().text_size(12).text_color(n.assignee ? t.muted : this.c(t).warn).child(n.assignee ?? "Unassigned"), t, true)))
      .child(h_flex().px(10).py(10).gap(8)
        .child(this.button("d-close", canClose ? "Close ticket…" : "Set points to close", t,
          (_e, cx) => this.go(cx, { name: "close", key: n.key, way: "done", points: n.points }), { primary: true, disabled: !canClose, grow: true }))
        .child(this.button("d-move", "Move…", t, toggle(n.key))))
      .when(subs.length > 0, (el) => el
        .child(h_flex().px(14).pb(6).gap(8).items_center()
          .child(div().flex_1().text_size(12).font_semibold().text_color(t.foreground).child("Sub-tasks"))
          .child(div().flex_none().text_size(11).text_color(doneSubs === subs.length ? this.c(t).done : t.dim)
            .child(`${doneSubs}/${subs.length} done${subPts ? ` · ${subPts} pts` : ""}`)))
        .children(subs.map((s) => v_flex().px(8)
          .child(h_flex().id(`sub-${s.key}`).h(26).px(6).gap(6).items_center().rounded(6).hover((x) => x.bg(t.hover))
            .child(div().flex_none().text_size(11).text_color(s.category === "done" ? this.c(t).done : t.dim).child(s.category === "done" ? "✓" : "○"))
            .child(div().flex_none().text_size(11).text_color(t.dim).child(s.key))
            .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.muted).child(s.summary))
            .child(this.pointsBadge(s, t))
            .child(this.pill(`sst-${s.key}`, s.status, this.catColor(s.category, t), t, toggle(s.key))))
          .when(this.picker === s.key, (el) => el.child(this.statusMenu(s, t))))))
      .child(v_flex().mx(10).p(8).gap(4).rounded(8).border(1).border_color(this.c(t).line)
        .child(this.label("MY NOTE (LOCAL, SAVED WHEN YOU CLICK AWAY)", t))
        .child(div().h(48).child(Editor.new(this.note))));
  }

  saveNote(cx) {
    const key = this.noteFor;
    if (!key || !this.data) return;
    const text = this.note.value().trim();
    if (text === (this.index()[key]?.note ?? "")) return;
    this.jt(cx, ["note", key, ...(text ? [text] : [])], { label: `${key}: note saved` });
  }

  // ---- close sheet --------------------------------------------------------
  renderClose(n, t) {
    const v = this.view;
    const epic = this.isEpic(n);
    const subs = this.subs(n);
    const openSubs = subs.filter((s) => s.category !== "done").length;
    const pts = v.points ?? null;
    const okPts = epic || this.allowed().includes(pts);
    // Done needs points (except epics) and an assignee; Closed needs an assignee.
    const ready = !!n.assignee && (v.way === "closed" || okPts);
    const check = (ok, text) => h_flex().gap(8).items_center()
      .child(div().flex_none().w(16).h(16).rounded(8).flex().items_center().justify_center().text_size(10).font_semibold()
        .bg(ok ? this.c(t).done : this.c(t).warn).text_color(t.surface).child(ok ? "✓" : "!"))
      .child(div().flex_1().text_size(12).text_color(t.muted).child(text));
    const way = (id, title, hint, color) => {
      const on = v.way === id;
      return h_flex().id(`way-${id}`).p(10).gap(10).items_center().rounded(10).border(1).border_color(on ? color : this.c(t).line)
        .bg(on ? t.raised : t.surface).hover((s) => s.bg(t.hover))
        .on_click((_e, cx) => { this.view = { ...v, way: id }; cx.notify(); })
        .child(div().flex_none().w(14).h(14).rounded(7).border(on ? 4 : 2).border_color(on ? color : this.c(t).line))
        .child(v_flex().flex_1().gap(2)
          .child(div().text_size(12).font_semibold().text_color(t.foreground).child(title))
          .child(div().text_size(11).text_color(t.dim).child(hint)));
    };
    const setPts = !epic && pts != null && pts !== n.points;
    const args = ["close", n.key, "--to", v.way, ...(setPts ? ["--points", String(pts)] : [])];
    const confirm = (_e, cx) => {
      const comment = this.comment.value().trim();
      this.jt(cx, [...args, ...(comment ? ["--comment", comment] : [])], {
        label: `${n.key} → ${v.way === "done" ? "Done" : "Closed"}`,
        then: () => { this.comment.set_value(""); this.view = { name: "list" }; },
      });
    };
    const confirmText = !n.assignee ? "Assign it in Jira first"
      : !ready ? "Pick 3, 5 or 8 to close"
      : v.way === "done" ? "Close as Done" : "Close as Closed (dropped)";
    return v_flex().id("close").flex_1().min_h(0).overflow_y_scrollbar().px(14).pb(12).gap(12)
      .child(h_flex().items_center().gap(8)
        .child(div().flex_1().text_size(15).font_semibold().text_color(t.foreground).child(`Close ${n.key}`))
        .child(this.iconButton("cancel-x", "✕", t, (_e, cx) => this.go(cx, { name: "detail", key: n.key }))))
      .child(div().text_size(12).text_color(t.muted).child(n.summary))
      .child(v_flex().p(10).gap(5).rounded(10).bg(t.raised)
        .child(this.label("DPS CHECKS BEFORE CLOSING", t))
        .child(check(!!n.assignee, n.assignee ? `Assigned to ${n.assignee}` : "No assignee: assign it in Jira first"))
        .when(subs.length > 0, (el) => el.child(check(openSubs === 0, openSubs === 0 ? `All ${subs.length} sub-tasks are done` : `${openSubs} sub-task${openSubs > 1 ? "s" : ""} still open`)))
        .child(check(!!n.sprint, n.sprint ? `In ${n.sprint}` : "Not in a sprint"))
        .when(!epic, (el) => el.child(check(okPts, okPts ? `Story points: ${pts}` : "Story points not set"))))
      .child(v_flex().gap(6)
        .child(this.label("HOW IT ENDS", t))
        .child(way("done", "Complete → Done", "The work shipped.", this.c(t).done))
        .child(way("closed", "Close → Closed", "Dropped: won't do or duplicate. Not for finished work.", this.c(t).bad)))
      .when(!epic, (el) => el.child(v_flex().gap(6)
        .child(this.label("STORY POINTS", t))
        .child(this.pointPicker(`close-${n.key}`, t, pts, (p, cx) => { this.view = { ...v, points: p }; cx.notify(); }, 34))
        .child(div().text_size(10).text_color(t.dim).child("One number, written to Story Points, the estimate and the actual."))))
      .child(v_flex().gap(6)
        .child(this.label("CLOSING COMMENT: WHAT SHIPPED, WHY THESE POINTS", t))
        .child(div().h(64).p(6).rounded(8).border(1).border_color(this.c(t).line).child(Editor.new(this.comment))))
      .child(div().px(8).py(6).rounded(6).bg(t.raised).text_size(10).text_color(t.dim).truncate().child(`jt ${args.join(" ")}`))
      .child(h_flex().gap(8)
        .child(this.button("cancel", "Cancel", t, (_e, cx) => this.go(cx, { name: "detail", key: n.key })))
        .child(this.button("confirm", confirmText, t, confirm,
          { primary: true, color: v.way === "done" ? this.c(t).done : this.c(t).bad, disabled: !ready || !!this.busy, grow: true })));
  }

  // ---- frame --------------------------------------------------------------
  render() {
    const t = theme();
    const d = this.data;
    const when = d?.updated ? new Date(d.updated * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "";
    const sprint = this.rows().map(({ n }) => n.sprint).find(Boolean);
    const status = this.busy ? `${this.busy}…` : this.error ?? (when
      ? `${this.open().length} open${sprint ? ` · ${sprint.replace("Data Platform ", "")}` : ""} · ${when}` : "loading…");
    const header = h_flex().h(36).px(12).flex_none().items_center().gap(8).text_size(12)
      .child(div().flex_none().text_color(t.foreground).font_semibold().text_size(14).child("Jira"))
      .child(div().flex_1().min_w(0).truncate().text_color(this.error ? this.c(t).bad : t.dim).child(status))
      .child(this.iconButton("refresh", "↻", t, (_e, cx) => this.jt(cx, ["list", "--json"], { list: true })));
    let body;
    if (!d) {
      body = div().p(12).text_size(12).text_color(t.dim).child(this.error
        ? `Can't load tickets: ${this.error}. On the devenv run \`acli jira auth status\`, then \`jt list\`.`
        : "Loading tickets from the devenv…");
    } else {
      const n = this.index()[this.view.key];
      if (this.view.name === "detail" && n) body = this.renderDetail(n, t);
      else if (this.view.name === "close" && n) body = this.renderClose(n, t);
      else body = this.renderList(t);
    }
    return v_flex().id("jira").size_full().bg(t.surface).child(header).child(body);
  }
}
