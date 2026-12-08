import { View, div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { theme, exec, checking, window, layout, run } from "herdr";

// Devenv over `devstat` on the devenv, in two places:
// - props.compact: the meter in the sidebar's lower-left corner. CPU, memory and the fullest
//   disk from the quick `devstat --json`, every 15 s; a click opens or closes the panel.
// - the panel: CPU, memory and disks as meters, Docker use per compose project and processes
//   grouped by name, from `devstat --json --detail`, every 10 s while it is the open panel.
const MACHINE = "devenv";
const DEVSTAT = 'D=$(command -v devstat || echo "$HOME/dotfiles/bin/devstat"); exec "$D" "$@"';
const REFRESH_MS = 10000, COMPACT_MS = 15000;
const SEGMENTS = 20;

const gib = (n) => `${(n / 2 ** 30).toFixed(1)} GiB`;
const size = (n) => n >= 2 ** 30 ? gib(n) : `${Math.round(n / 2 ** 20)} MiB`;
const uptime = (s) => s >= 86400 ? `${Math.floor(s / 86400)}d ${Math.floor((s % 86400) / 3600)}h` : `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

export default class Devenv extends View {
  init(props, cx) {
    this.compact = !!props?.compact;
    this.data = null;
    this.error = null;
    this.loading = false;
    this.sort = "mem";
    this.narrow = false;
    this.refresh(cx);
    if (!checking()) {
      if (this.compact) cx.timer.every(COMPACT_MS, (cx) => { if (window()?.visible !== false) this.refresh(cx); });
      else cx.timer.every(REFRESH_MS, (cx) => { if (this.shown()) this.refresh(cx); });
    }
  }

  panelOpen() {
    const root = layout();
    return !find(root, "panel")?.hidden && find(root, "panel-body")?.active === "devenv";
  }

  shown() {
    const root = layout();
    return window()?.visible !== false && this.panelOpen();
  }

  refresh(cx) {
    if (checking() || this.loading) return;
    this.loading = true;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const args = this.compact ? ["--json"] : ["--json", "--detail"];
        const r = await exec("bash", ["-lc", DEVSTAT, "devstat", ...args], { on: MACHINE, timeout: 30000 });
        if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim() || `exit ${r.code}`);
        this.data = JSON.parse(r.stdout);
        this.error = null;
      } catch (e) {
        const msg = String(e?.message ?? e);
        this.error = /unreachable|connect|machine/i.test(msg) ? "devenv offline" : msg;
      }
      this.loading = false;
      cx.notify();
    });
  }

  // ---- colours ------------------------------------------------------------
  level(pct, t) {
    return pct >= 90 ? (t.blocked ?? t.ansi1) : pct >= 70 ? (t.working ?? t.ansi3) : (t.done ?? t.ansi2);
  }
  line(t) { return t.border ?? t.raised; }

  // ---- pieces -------------------------------------------------------------
  // A meter of SEGMENTS blocks, lit up to pct in its level colour.
  meter(id, pct, t, h = 10) {
    const lit = Math.round((Math.min(100, Math.max(0, pct)) / 100) * SEGMENTS);
    const color = this.level(pct, t);
    return h_flex().id(id).w_full().gap(2)
      .children(Array.from({ length: SEGMENTS }, (_, i) => div().flex_1().h(h).rounded(2).bg(i < lit ? color : this.line(t))));
  }
  gauge(id, title, pct, detail, t) {
    return v_flex().id(`g-${id}`).px(12).py(8).gap(6)
      .child(h_flex().gap(8).items_center()
        .child(div().flex_none().text_size(12).font_semibold().text_color(t.foreground).child(title))
        .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.dim).child(detail))
        .child(div().flex_none().text_size(15).font_semibold().text_color(this.level(pct, t)).child(`${Math.round(pct)}%`)))
      .child(this.meter(`m-${id}`, pct, t));
  }
  label(text, t) { return div().px(12).pt(10).pb(4).text_size(11).font_semibold().text_color(t.muted).child(text); }
  chip(id, text, t) {
    const on = this.sort === id;
    return div().id(`s-${id}`).flex_none().px(8).h(20).rounded(10).flex().items_center().text_size(10)
      .bg(on ? t.accent : t.surface).text_color(on ? t.surface : t.muted)
      .when(!on, (el) => el.border(1).border_color(this.line(t)).hover((s) => s.bg(t.hover)))
      .on_click((_e, cx) => { this.sort = id; cx.notify(); }).child(text);
  }
  // One table row: name (and count), a small memory meter against the host, memory, CPU.
  usageRow(id, name, count, mem, cpu, total, t) {
    const pct = (100 * mem) / total;
    return h_flex().id(id).w_full().min_w(0).h(26).px(12).gap(8).items_center()
      .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.foreground).child(name))
      .child(div().flex_none().w(30).text_size(10).text_color(t.dim).child(count > 1 ? `×${count}` : ""))
      .child(div().flex_none().w(64).child(this.meter(`${id}-m`, pct, t, 6)))
      .child(div().flex_none().w(64).text_size(11).text_color(t.muted).child(size(mem)))
      .child(div().flex_none().w(44).text_size(11).text_color(cpu >= 100 ? this.level(90, t) : t.muted).child(`${cpu.toFixed(1)}%`));
  }
  head(t, first) {
    return h_flex().w_full().px(12).h(18).gap(8).items_center().text_size(10).text_color(t.dim)
      .child(div().flex_1().child(first)).child(div().flex_none().w(30))
      .child(div().flex_none().w(64).child("of host")).child(div().flex_none().w(64).child("memory")).child(div().flex_none().w(44).child("CPU"));
  }

  // The lower-left meter: three thin rows, or just the numbers when the sidebar is a narrow rail.
  renderCompact(t) {
    const d = this.data, open = this.panelOpen();
    const rows = d ? [["CPU", d.cpu.percent], ["Mem", d.memory.percent], ["Disk", Math.max(0, ...d.disks.map((k) => k.percent))]] : [];
    const worst = rows.length ? Math.max(...rows.map(([, p]) => p)) : null;
    const title = this.error ? "devenv offline" : d ? "devenv" : "devenv …";
    // Fixed heights: 10 + 18 + 3 × (5 + 16) + 10 = 101 px, inside the layout's 112 px block.
    const box = v_flex().id("devenv-meter").size_full().px(this.narrow ? 6 : 14).py(10).gap(5).justify_center()
      .border_t(1).border_color(this.line(t)).bg(open ? t.selected : t.chrome).hover((s) => s.bg(t.hover))
      .on_size_change((size, cx) => {
        const w = size?.width ?? size?.[0];
        if (typeof w === "number" && (w < 120) !== this.narrow) { this.narrow = w < 120; cx.notify(); }
      })
      .on_click(() => {
        if (this.panelOpen()) run("layout.hide", { id: "panel" });
        else { run("layout.select", { stack: "panel-body", child: "devenv" }); run("layout.show", { id: "panel" }); }
      });
    if (this.narrow) {
      return box.items_center()
        .child(div().size(7).rounded(4).bg(worst == null ? t.dim : this.level(worst, t)))
        .children(rows.map(([, p]) => div().h(16).flex_none().text_size(10).text_color(p >= 70 ? this.level(p, t) : t.muted).child(String(Math.round(p)))));
    }
    return box
      .child(h_flex().h(18).flex_none().gap(6).items_center()
        .child(div().flex_none().size(7).rounded(4).bg(worst == null ? t.dim : this.level(worst, t)))
        .child(div().flex_1().min_w(0).truncate().text_size(11).font_semibold().text_color(this.error ? this.level(100, t) : t.muted).child(title))
        .child(div().flex_none().text_size(10).text_color(t.dim).child(open ? "close ▸" : "details ▸")))
      .children(rows.map(([name, p]) => h_flex().h(16).flex_none().gap(8).items_center()
        .child(div().flex_none().w(30).text_size(11).text_color(t.dim).child(name))
        .child(div().flex_1().min_w(0).child(this.meter(`c-${name}`, p, t, 5)))
        .child(div().flex_none().w(34).text_size(11).text_color(p >= 70 ? this.level(p, t) : t.muted).child(`${Math.round(p)}%`))));
  }

  render() {
    const t = theme();
    if (this.compact) return this.renderCompact(t);
    const d = this.data;
    const when = d?.updated ? new Date(d.updated * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" }) : "";
    const status = this.error ?? (d ? `${d.host} · up ${uptime(d.uptime)} · ${when}` : "loading…");
    const header = h_flex().h(36).px(12).flex_none().items_center().gap(8).text_size(12)
      .child(div().flex_none().text_color(t.foreground).font_semibold().text_size(14).child("Devenv"))
      .child(div().flex_1().min_w(0).truncate().text_color(this.error ? this.level(100, t) : t.dim).child(status))
      .child(div().id("refresh").flex_none().w(24).h(24).rounded(6).flex().items_center().justify_center()
        .text_size(12).text_color(t.dim).bg(t.raised).hover((s) => s.text_color(t.foreground))
        .on_click((_e, cx) => this.refresh(cx)).child(this.loading ? "…" : "↻"));
    if (!d) {
      return v_flex().id("devenv").size_full().bg(t.surface).child(header)
        .child(div().p(12).text_size(12).text_color(t.dim).child(this.error
          ? `Can't read the devenv: ${this.error}. On the devenv run \`devstat\`.` : "Reading the devenv…"));
    }
    const m = d.memory;
    const byCpu = (a, b) => b.cpu - a.cpu;
    const procs = [...(d.processes ?? [])].sort(this.sort === "cpu" ? byCpu : (a, b) => b.rss - a.rss);
    const docker = [...(d.docker ?? [])].sort(this.sort === "cpu" ? byCpu : (a, b) => b.mem - a.mem);
    const body = v_flex().id("devenv-body").flex_1().min_h(0).overflow_y_scrollbar().pb(10)
      .child(v_flex().mx(10).rounded(10).border(1).border_color(this.line(t)).bg(t.raised)
        .child(this.gauge("cpu", "CPU", d.cpu.percent,
          `load ${d.load.map((x) => x.toFixed(2)).join(" ")} · ${d.cores} cores${d.cpu.iowait >= 1 ? ` · iowait ${d.cpu.iowait}%` : ""}`, t))
        .child(this.gauge("mem", "Memory", m.percent,
          `${gib(m.used)} of ${gib(m.total)} · ${gib(m.available)} free${m.swapTotal ? ` · swap ${gib(m.swapUsed)}` : " · no swap"}`, t))
        .children(d.disks.map((k) => this.gauge(`disk-${k.mount}`, `Disk ${k.mount}`, k.percent, `${gib(k.used)} of ${gib(k.total)}`, t))))
      .child(h_flex().px(12).pt(12).gap(6).items_center()
        .child(div().flex_1().text_size(10).text_color(t.dim).child("Sort tables by"))
        .child(this.chip("mem", "Memory", t)).child(this.chip("cpu", "CPU", t)))
      .when(d.docker != null, (el) => el
        .child(this.label("Docker, by compose project", t))
        .child(this.head(t, "project"))
        .children(docker.map((g) => this.usageRow(`dk-${g.name}`, g.name, g.containers, g.mem, g.cpu, m.total, t)))
        .when(docker.length === 0, (el) => el.child(div().px(12).text_size(12).text_color(t.dim).child("No containers running."))))
      .child(this.label("Processes, grouped by name", t))
      .child(this.head(t, "process"))
      .children(procs.map((g) => this.usageRow(`p-${g.name}`, g.name, g.count, g.rss, g.cpu, m.total, t)))
      .child(div().px(12).pt(6).text_size(10).text_color(t.dim)
        .child("Process memory is resident size; shared pages count once per process, so groups can add up to more than is used."));
    return v_flex().id("devenv").size_full().bg(t.surface).child(header).child(body);
  }
}
