import { View, div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { theme, exec, checking, window, layout, run } from "herdr";

// The devenv meter in the sidebar's lower-left corner: CPU, memory and the fullest disk from
// the quick `devstat --json` on the devenv, every 15 s. A click opens or closes the Devenv
// panel (mods/devenv) with the detail. Its own mod, not a prop of `devenv`: Herdr.app did not
// pass layout props to the panel mod, which then drew the whole panel in this small block.
// The four rows share the block's height (flex_1), so it fits whatever size it gets.
const MACHINE = "devenv";
const DEVSTAT = 'D=$(command -v devstat || echo "$HOME/dotfiles/bin/devstat"); exec "$D" "$@"';
const POLL_MS = 15000;
const SEGMENTS = 20;

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

export default class DevenvMeter extends View {
  init(_props, cx) {
    this.rows = null;
    this.error = null;
    this.busy = false;
    this.narrow = false;
    this.refresh(cx);
    if (!checking()) cx.timer.every(POLL_MS, (cx) => { if (window()?.visible !== false) this.refresh(cx); });
  }

  refresh(cx) {
    if (checking() || this.busy) return;
    this.busy = true;
    cx.spawn(async (cx) => {
      try {
        const r = await exec("bash", ["-lc", DEVSTAT, "devstat", "--json"], { on: MACHINE, timeout: 20000 });
        if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim() || `exit ${r.code}`);
        const d = JSON.parse(r.stdout);
        this.rows = [["CPU", d.cpu.percent], ["Mem", d.memory.percent], ["Disk", Math.max(0, ...d.disks.map((k) => k.percent))]];
        this.error = null;
      } catch (e) {
        this.error = /unreachable|connect|machine/i.test(String(e?.message ?? e)) ? "offline" : "error";
      }
      this.busy = false;
      cx.notify();
    });
  }

  panelOpen() {
    const root = layout();
    return !find(root, "panel")?.hidden && find(root, "panel-body")?.active === "devenv";
  }

  level(pct, t) {
    return pct >= 90 ? (t.blocked ?? t.ansi1) : pct >= 70 ? (t.working ?? t.ansi3) : (t.done ?? t.ansi2);
  }

  meter(id, pct, t) {
    const lit = Math.round((Math.min(100, Math.max(0, pct)) / 100) * SEGMENTS);
    const color = this.level(pct, t), off = t.border ?? t.raised;
    return h_flex().id(id).w_full().h(5).gap(2)
      .children(Array.from({ length: SEGMENTS }, (_, i) => div().flex_1().h(5).rounded(2).bg(i < lit ? color : off)));
  }

  render() {
    const t = theme();
    const rows = this.rows ?? [];
    const open = this.panelOpen();
    const worst = rows.length ? Math.max(...rows.map(([, p]) => p)) : null;
    const dot = div().flex_none().size(7).rounded(4).bg(this.error || worst == null ? t.dim : this.level(worst, t));
    const num = (p) => div().flex_none().text_size(this.narrow ? 10 : 11).text_color(p >= 70 ? this.level(p, t) : t.muted).child(`${Math.round(p)}%`);
    // Every row flexes to an equal share of the block and clips, so nothing can scroll.
    const row = (el) => el.flex_1().min_h(0).overflow_hidden().items_center();
    const box = v_flex().id("devenv-meter").size_full().min_h(0).overflow_hidden()
      .px(this.narrow ? 4 : 14).py(6)
      .border_t(1).border_color(t.border ?? t.raised).bg(open ? t.selected : t.chrome).hover((s) => s.bg(t.hover))
      .on_size_change((size, cx) => {
        const w = size?.width ?? size?.[0];
        if (typeof w === "number" && (w < 120) !== this.narrow) { this.narrow = w < 120; cx.notify(); }
      })
      .on_click(() => {
        if (this.panelOpen()) run("layout.hide", { id: "panel" });
        else { run("layout.select", { stack: "panel-body", child: "devenv" }); run("layout.show", { id: "panel" }); }
      });
    if (this.narrow) {
      return box.child(row(h_flex()).justify_center().child(dot))
        .children(rows.map(([, p]) => row(h_flex()).justify_center().child(num(p))));
    }
    const title = this.error ? `devenv ${this.error}` : "devenv";
    return box
      .child(row(h_flex()).gap(6)
        .child(dot)
        .child(div().flex_1().min_w(0).truncate().text_size(11).font_semibold().text_color(this.error ? this.level(100, t) : t.muted).child(title))
        .child(div().flex_none().text_size(10).text_color(t.dim).child(open ? "close ▸" : "details ▸")))
      .children(rows.map(([name, p]) => row(h_flex()).gap(8)
        .child(div().flex_none().w(30).text_size(11).text_color(t.dim).child(name))
        .child(div().flex_1().min_w(0).child(this.meter(`m-${name}`, p, t)))
        .child(div().flex_none().w(34).child(num(p)))));
  }
}
