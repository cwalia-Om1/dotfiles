import { View, div, svg, image } from "gpui-kit";
import { h_flex, ScrollHandle } from "gpui-base";
import { spaces, panes, run, openOverlay, theme, window, shared, layout, settings, exec, notify, checking } from "herdr";

// The sync button: pull the dotfiles repo on this Mac and re-install these mods
// (bin/dotfiles-sync now). herdr-app/install records where the repo is.
const SYNC = 'R=$(cat "${HERDR_APP_HOME:-$HOME/.config/herdr-app}/.dotfiles-repo" 2>/dev/null || echo "$HOME/dotfiles"); exec "$R/bin/dotfiles-sync" now';

// The AWS chip: one OM1 SSO login per machine (bin/aws-sso). The Mac logs in with its own
// browser; the devenv starts a device-code login and the Mac opens its approval page.
const AWS_MAC = 'R=$(cat "${HERDR_APP_HOME:-$HOME/.config/herdr-app}/.dotfiles-repo" 2>/dev/null || echo "$HOME/dotfiles"); exec "$R/bin/aws-sso" "$@"';
const AWS_DEV = 'A=$(command -v aws-sso || echo "$HOME/dotfiles/bin/aws-sso"); exec "$A" "$@"';
const AWS_MACHINES = [{ id: "mac", label: "Mac" }, { id: "devenv", label: "devenv", on: "devenv" }];
const AWS_CHECK_MS = 300000, AWS_LOGIN_MS = 300000;
// A status call gets 40 s (its exec timeout). One that has not answered after this long is
// treated as lost, so the next tick may start another: a remote exec that never settled
// used to leave `checking` set for good and the chip spinning.
const AWS_STALE_MS = 60000;

// The GitHub button's red dot: a PR of mine fails CI, has changes requested or conflicts.
// It asks `ghp` on the devenv with --max-age, so it shares the GitHub panel's fetch.
const GHP = 'G=$(command -v ghp || echo "$HOME/dotfiles/bin/ghp"); exec "$G" "$@"';
const GH_CHECK_MS = 120000;

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

// Same as the agents mod: drops a status glyph, keeps a leading bracket or quote.
const clean = (s) => (s ?? "").replace(/^[^\p{L}\p{N}\p{Ps}\p{Pi}]+/u, "").replace(/^\[ [!.] \] /, "").trim();

// A tab Herdr named (unnamed, or after its program) follows its agent's live
// title, as the agents list does; a name the person gave stays.
function label(tab, lead) {
  const prog = lead?.program?.name;
  const base = tab.named ? tab.name : prog ?? "Terminal";
  if (!lead?.program?.agent) return base;
  const live = clean(lead.title);
  // clean() would strip a path's leading ~ or /: test the title with only its status glyph gone.
  const path = /^[~/]|^[A-Za-z]:\\/.test((lead.title ?? "").replace(/^[^\p{L}\p{N}~/]+/u, ""));
  const telling = live && live !== lead.terminal && live !== prog && !path && !live.includes("@") && live.toLowerCase() !== lead.program.key;
  return (tab.name === prog || !tab.named) && telling ? live : base;
}

export default class Tabs extends View {
  init(_props, cx) {
    this.pressed = null;
    this.scroll = ScrollHandle.new();
    try { this.panels = JSON.parse(localStorage.getItem("panels") ?? "{}"); } catch { this.panels = {}; }
    if (!this.panels || typeof this.panels !== "object" || Array.isArray(this.panels)) this.panels = {};
    this.swipe = { acc: 0, steps: 0, at: 0, last: 0 };
    this.syncing = false;
    this.aws = Object.fromEntries(AWS_MACHINES.map(m => [m.id, { state: "unknown" }]));
    this.ghAttention = 0;
    if (!checking()) {
      this.ghCheck(cx);
      cx.timer.every(GH_CHECK_MS, (cx) => { if (window()?.visible !== false) this.ghCheck(cx); });
      AWS_MACHINES.forEach(m => this.awsCheck(cx, m));
      // Every 5 s: follow a login waiting for approval; every 5 min: re-check the rest.
      let last = Date.now();
      cx.timer.every(5000, (cx) => {
        const due = Date.now() - last >= AWS_CHECK_MS && window()?.visible !== false;
        if (due) last = Date.now();
        AWS_MACHINES.forEach(m => { if (this.aws[m.id].state === "login" ? m.on : due) this.awsCheck(cx, m); });
      });
    }
  }

  awsRun(m, args, timeout) {
    return exec("bash", ["-lc", m.on ? AWS_DEV : AWS_MAC, "aws-sso", ...args], m.on ? { on: m.on, timeout } : { timeout });
  }

  awsCheck(cx, m) {
    const a = this.aws[m.id];
    const now = Date.now();
    // A login whose checks never answer still ends, past its own deadline plus one lost call.
    if (a.state === "login" && now - a.since >= AWS_LOGIN_MS + AWS_STALE_MS) {
      notify({ title: "AWS", body: `${m.label}: no answer to the login check`, level: "error" });
      this.aws[m.id] = { state: "offline", detail: "no answer to the login check" };
      cx.notify();
      return;
    }
    if (a.checking && now - a.checking < AWS_STALE_MS) return;
    const started = a.checking = now;
    cx.spawn(async (cx) => {
      let s;
      try {
        const r = await this.awsRun(m, ["status"], 40000);
        s = JSON.parse(r.stdout);
      } catch (e) {
        s = { ok: false, reason: "offline", detail: String(e?.message ?? e) };
      }
      // Drop a late answer: a newer check took over, or a login replaced this state.
      if (a.checking !== started || this.aws[m.id] !== a) return;
      a.checking = 0;
      if (a.state === "login") {
        if (s.ok) {
          notify({ title: "AWS", body: `${m.label}: logged in`, level: "info" });
        } else if (Date.now() - a.since < AWS_LOGIN_MS) {
          return;
        } else {
          notify({ title: "AWS", body: `${m.label}: login not approved in 5 minutes`, level: "error" });
        }
      }
      this.aws[m.id] = { state: s.ok ? "ok" : s.reason, detail: s.ok ? s.arn : s.detail };
      cx.notify();
    });
  }

  // Always a fresh login, even when the current one still works.
  awsLogin(cx, m) {
    const a = this.aws[m.id];
    if (a.state === "login") return;
    this.aws[m.id] = { state: "login", since: Date.now() };
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        if (m.on) {
          const r = await this.awsRun(m, ["login", "--device"], 40000);
          const url = r.stdout.trim().split("\n").pop();
          if (r.code !== 0 || !url.startsWith("https://")) throw new Error((r.stderr || r.stdout).trim() || `exit ${r.code}`);
          await exec("open", [url]);
          // The 5 s timer follows it from here.
        } else {
          const r = await this.awsRun(m, ["login"], AWS_LOGIN_MS);
          if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim() || `exit ${r.code}`);
          this.awsCheck(cx, m);
        }
      } catch (e) {
        notify({ title: "AWS", body: `${m.label}: ${String(e?.message ?? e)}`, level: "error" });
        this.aws[m.id] = { state: "error", detail: String(e?.message ?? e) };
        cx.notify();
      }
    });
  }

  ghCheck(cx) {
    if (this.ghChecking) return;
    this.ghChecking = true;
    cx.spawn(async (cx) => {
      try {
        const r = await exec("bash", ["-lc", GHP, "ghp", "list", "--json", "--max-age", "100"], { on: "devenv", timeout: 90000 });
        const n = r.code === 0 ? JSON.parse(r.stdout).attention ?? 0 : this.ghAttention;
        if (n !== this.ghAttention) { this.ghAttention = n; cx.notify(); }
      } catch {
        // Offline devenv: keep the last answer; the panel shows the error.
      }
      this.ghChecking = false;
    });
  }

  sync(cx) {
    if (this.syncing) return;
    this.syncing = true;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const r = await exec("bash", ["-lc", SYNC], { timeout: 120000 });
        const line = (r.stdout || r.stderr || "").trim().split("\n").pop() || (r.code === 0 ? "Done" : `exit ${r.code}`);
        notify({ title: "Dotfiles", body: line, level: r.code === 0 ? "info" : "error" });
      } catch (e) {
        notify({ title: "Dotfiles", body: String(e?.message ?? e), level: "error" });
      }
      this.syncing = false;
      cx.notify();
    });
  }

  // One tab per wheel notch. A touchpad or smooth-scrolling mouse sends many
  // small events per gesture: a short swipe or one smoothed notch (about
  // 25 px) switches one tab, a longer swipe keeps going a tab per 60 px, at
  // most one every 100 ms so each shows.
  wheel(e) {
    if (e.delta_lines) {
      if (e.delta_lines.y) run(e.delta_lines.y > 0 ? "tab.prev" : "tab.next");
      return;
    }
    const s = this.swipe, now = Date.now();
    // Phases often arrive only as moves (a macOS touchpad included): a pause
    // or a turn starts a new gesture.
    if (e.touch_phase === "started" || now - s.at > 250 || e.delta.y * s.acc < 0) Object.assign(s, { acc: 0, steps: 0 });
    s.at = now;
    s.acc += e.delta.y;
    const need = s.steps ? 60 : 20;
    if (Math.abs(s.acc) < need || now - s.last < 100) return;
    s.acc -= Math.sign(s.acc) * need;
    s.steps++;
    s.last = now;
    run(e.delta.y > 0 ? "tab.prev" : "tab.next");
  }

  // The side panel is remembered per space: switching shows that space's choice
  // (closed if it never had one), and opening or closing it records it.
  syncPanel(space, panel, body, enabled) {
    if (!space || !panel) return;
    const now = panel.hidden ? null : body?.active ?? null;
    if (space.id !== this.space) {
      const first = this.space === undefined;
      this.space = space.id; this.pending = null;
      if (!(first && !(space.id in this.panels))) {
        const stored = this.panels[space.id] ?? null, want = enabled.includes(stored) ? stored : null;
        if (want !== now) {
          this.pending = { want, until: Date.now() + 1000 };
          if (want) { run("layout.select", { stack: "panel-body", child: want }); run("layout.show", { id: "panel" }); }
          else run("layout.hide", { id: "panel" });
          return;
        }
      }
    }
    // Until the restore lands (or something else won), the old state isn't a choice.
    if (this.pending) {
      if (this.pending.want !== now && Date.now() < this.pending.until) return;
      this.pending = null;
    }
    if (this.panels[space.id] === now) return;
    this.panels[space.id] = now;
    localStorage.setItem("panels", JSON.stringify(this.panels));
  }

  render() {
    const t = theme();
    const space = spaces().find(p => p.active);
    const shown = space?.tabs ?? [];
    const active = shown.findIndex(tab => tab.active);
    const selected = shown[active]?.id;
    if (selected !== this.selected || active !== this.selectedIndex) {
      this.selected = selected;
      this.selectedIndex = active;
      if (active >= 0) this.scroll.scroll_to_item(active);
    }
    const stop = (_e, cx) => cx.stop_propagation();
    const button = (id, label, action) => div().id(id).size(26).flex_none().flex().items_center().justify_center().rounded(6).text_color(t.dim).hover(s => s.bg(t.hover).text_color(t.foreground))
      .on_mouse_down("left", stop).on_click(action).child(label);
    const item = (c, i) => {
      const lead = panes().find(p => p.tab === c.id && p.program?.agent) ?? panes().find(p => p.tab === c.id);
      const program = lead?.program;
      const name = label(c, lead);
      return h_flex().id(`tab-${c.id}`).h(29).px(10).gap(7).rounded(7).items_center().flex_none().text_size(12.8)
        // A rename or status dot on this or an earlier tab can push the active one out.
        .when(i <= active, el => el.on_size_change((_size, cx) => { this.scroll.scroll_to_item(active); cx.notify(); }))
        .border(1).border_color(c.active ? t.border : t.chrome).bg(c.active ? t.raised : t.chrome).text_color(c.active ? t.foreground : t.muted)
        .hover(s => s.bg(t.hover))
        .on_mouse_down("left", (e, cx) => { cx.stop_propagation(); this.pressed = i; if (e.click_count === 2) run("tab.rename", { id: c.id }); })
        .on_mouse_up("left", () => {
          const from = this.pressed; this.pressed = null;
          if (from !== null && from !== i) run("tab.move", { id: shown[from].id, index: space.tabs.findIndex(x => x.id === c.id) + 1 });
          else run("tab.select", { id: c.id });
        })
        .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); openOverlay({ mod: "menu", kind: "popup", width: 200, props: { tab: "tab", target: { id: c.id, space: space.id } } }); })
        .when(Boolean(program?.icon), el => el.child(program.tint ? svg(program.icon).size(14).text_color(t.muted) : image(program.icon).size(14)))
        .child(div().max_w(170).truncate().child(c.zoomed ? `${name} Z` : name))
        .when(c.status === "working", el => el.child(svg("mods/workspace-chrome/spinner.svg").size(12).flex_none().text_color(t.working).spin(900)))
        .when(c.status === "blocked" || c.status === "done", el => el.child(div().size(6).rounded(3).bg(t[c.status])))
        .when(c.active, el => el.child(div().id(`close-${c.id}`).text_color(t.dim).on_mouse_down("left", stop).on_click((_e, cx) => { cx.stop_propagation(); run("tab.close", { id: c.id }); }).child(svg("mods/pane/close.svg").size(12))));
    };
    const root = layout(), sidebar = find(root, "sidebar"), w = window();
    // Old saved rails and a dragged-narrow sidebar can be smaller than the window buttons.
    const lightsPadding = w?.platform === "macos" && w.titlebar === "none" && !w.fullscreen && root?.traffic_lights
      ? Math.max(10, (root.traffic_lights[0] + 64) / settings().zoom - (sidebar?.hidden ? 0 : sidebar?.size?.px ?? 0))
      : 10;
    const panel = find(root, "panel"), body = find(root, "panel-body");
    // Notepad, Jira and GitHub share the Files/Changes slot, so one click swaps whichever is open.
    // Devenv shares it too; its button is the meter in the sidebar's lower-left corner.
    const enabled = [...(shared("workspace.panels") ?? ["files", "changes"]), "notepad", "jira", "github", "devenv"].filter(id => find(root, id));
    this.syncPanel(space, panel, body, enabled);
    const panelButton = (id, label, icon, alert = false) => {
      const on = panel && !panel.hidden && body?.active === id;
      return h_flex().id(`panel-${id}`).h(26).px(8).gap(5).flex_none().items_center().rounded(6)
        .text_size(12).bg(on ? t.selected : t.chrome).text_color(on ? t.foreground : t.muted)
        .hover(s => s.bg(t.hover)).on_mouse_down("left", stop)
        .on_click(() => {
          if (on) run("layout.hide", { id: "panel" });
          else { run("layout.select", { stack: "panel-body", child: id }); run("layout.show", { id: "panel" }); }
        }).child(svg(icon).size(14)).child(label)
        .when(alert, el => el.child(div().size(6).rounded(3).bg(t.blocked ?? t.ansi1)));
    };
    return h_flex().size_full().min_w(0).px(10).pl(lightsPadding).gap(3).items_center().bg(t.chrome).border_b(1).border_color(t.border)
      .on_mouse_up("left", () => { this.pressed = null; })
      .on_scroll_wheel(e => this.wheel(e))
      .child(h_flex().id("tab-scroll").flex_1().min_w(0).h_full().items_center().gap(3).overflow_x_scrollbar().track_scroll(this.scroll)
        .on_size_change((_size, cx) => { if (active >= 0) { this.scroll.scroll_to_item(active); cx.notify(); } })
        .children(shown.map(item)))
      .child(button("tab-new", "+", () => openOverlay({ mod: "new-menu", kind: "popup", width: 250, height: 512 })))
      .when(enabled.includes("files"), el => el.child(panelButton("files", "Files", "mods/files/file.svg")))
      .when(enabled.includes("changes"), el => el.child(panelButton("changes", "Changes", "mods/changes/changes.svg")))
      .when(enabled.includes("notepad"), el => el.child(panelButton("notepad", "Notepad", "mods/notepad/notepad.svg")))
      .when(enabled.includes("jira"), el => el.child(panelButton("jira", "Jira", "mods/jira/icon.svg")))
      .when(enabled.includes("github"), el => el.child(panelButton("github", "GitHub", "mods/github/icon.svg", this.ghAttention > 0)))
      // App-wide, not a panel: pulls the whole dotfiles repo and re-installs every mod and layout.
      .child(div().flex_none().w(1).h(16).mx(4).bg(t.border))
      .child(h_flex().id("dotfiles-sync").h(26).px(8).gap(5).flex_none().items_center().rounded(6)
        .text_size(12).text_color(this.syncing ? t.foreground : t.muted)
        .hover(s => s.bg(t.hover)).on_mouse_down("left", stop)
        .on_click((_e, cx) => this.sync(cx))
        .child(this.syncing ? svg("mods/workspace-chrome/spinner.svg").size(14).text_color(t.working).spin(900) : "⟳")
        .child(this.syncing ? "Syncing…" : "Sync"))
      // AWS: a dot per machine; clicking one logs that machine in again, clicking "AWS" logs in every machine that isn't logged in.
      .child(h_flex().h(26).pl(4).gap(2).flex_none().items_center().text_size(12)
        .child(div().id("aws-all").px(4).rounded(6).text_color(t.muted).hover(s => s.bg(t.hover).text_color(t.foreground))
          .on_mouse_down("left", stop).on_click((_e, cx) => AWS_MACHINES.forEach(m => { if (this.aws[m.id].state !== "ok") this.awsLogin(cx, m); }))
          .child("AWS"))
        .children(AWS_MACHINES.map(m => {
          const a = this.aws[m.id];
          const color = { ok: t.ansi2 ?? t.done, expired: t.ansi1 ?? t.blocked, error: t.ansi1 ?? t.blocked }[a.state] ?? t.dim;
          return h_flex().id(`aws-${m.id}`).h(26).px(6).gap(5).items_center().rounded(6)
            .text_color(a.state === "ok" ? t.muted : t.foreground).hover(s => s.bg(t.hover))
            .on_mouse_down("left", stop).on_click((_e, cx) => this.awsLogin(cx, m))
            .child(a.state === "login" ? svg("mods/workspace-chrome/spinner.svg").size(12).text_color(t.working).spin(900) : div().size(7).rounded(4).bg(color))
            .child(a.state === "login" ? `${m.label}: approve in browser` : a.state === "offline" ? `${m.label} offline` : m.label);
        })))
      .when(w?.buttons, el => el.child(button("minimize", w.platform === "windows" ? svg("mods/tabs-notepad/win-min.svg").size(16) : "−", () => run("window.minimize")))
        .child(button("maximize", w.platform === "windows" ? svg(`mods/tabs-notepad/${w.maximized ? "win-restore" : "win-max"}.svg`).size(16) : "□", () => run("window.maximize")))
        .child(button("close-window", w.platform === "windows" ? svg("mods/tabs-notepad/win-close.svg").size(16) : svg("mods/pane/close.svg").size(13), () => run("window.close"))));
  }
}
