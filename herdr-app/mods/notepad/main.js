import { View, div } from "gpui-kit";
import { v_flex, h_flex, EditorState, Editor } from "gpui-base";
import { home, theme, settings, readTextFile, exec, checking, nextCommand } from "herdr";

const MACHINE = "devenv";
const PATH = "/home/cwalia/notepad.md";

export default class Notepad extends View {
  init(_props, cx) {
    this.hc = `${home()}/.local/bin/hc`;
    this.saved = null;
    this.dirty = false;
    this.focused = false;
    this.busy = false;
    this.status = "loading";
    const t = theme();
    this.editor = EditorState.new({
      language: "markdown",
      value: "",
      line_numbers: false,
      folding: false,
      soft_wrap: true,
      font_family: settings().font_family,
      syntax: { heading: t.accent, list: t.accent, code: t.ansi2 ?? t.accent, quote: t.muted, link: t.ansi4 ?? t.accent },
    });
    this.editor.on("change", (_e, cx) => {
      if (this.status === "loading" || this.editor.value() === this.saved) return;
      this.dirty = true; this.status = "edited"; cx.notify();
    });
    this.editor.on("focus", () => { this.focused = true; });
    this.editor.on("blur", (_e, cx) => { this.focused = false; this.save(cx); });
    this.load(cx);
    if (!checking()) cx.timer.every(1500, (cx) => (this.dirty ? this.save(cx) : this.poll(cx)));
    cx.spawn(async () => {
      for (;;) if ((await nextCommand()) === "focus") this.editor.focus();
    });
  }

  load(cx) {
    cx.spawn(async (cx) => {
      try {
        const text = (await readTextFile(PATH, { on: MACHINE })) ?? "";
        this.saved = text;
        this.editor.set_value(text);
        this.dirty = false;
        this.status = "saved";
      } catch {
        this.status = "devenv offline";
      }
      cx.notify();
    });
  }

  // Pick up edits made on the devenv (agents, vim) while the panel is idle.
  poll(cx) {
    if (this.busy || this.focused || checking() || !this.pollTick()) return;
    this.busy = true;
    cx.spawn(async (cx) => {
      try {
        const text = (await readTextFile(PATH, { on: MACHINE })) ?? "";
        if (text !== this.saved && !this.dirty) {
          this.saved = text;
          this.editor.set_value(text);
        }
        if (this.status === "devenv offline" || this.status === "loading") this.status = "saved";
      } catch {
        this.status = "devenv offline";
      }
      this.busy = false;
      cx.notify();
    });
  }

  pollTick() { this.tick = ((this.tick ?? 0) + 1) % 3; return this.tick === 0; }

  save(cx) {
    if (!this.dirty || this.busy || checking() || this.saved === null) return;
    const text = this.editor.value();
    this.busy = true;
    cx.spawn(async (cx) => {
      try {
        const r = await exec("/bin/sh", ["-c", 'printf %s "$1" | "$2" file write --on "$3" "$4"', "_", text, this.hc, MACHINE, PATH]);
        if (r.code !== 0) throw new Error(r.stderr);
        this.saved = text;
        this.dirty = this.editor.value() !== text;
        this.status = this.dirty ? "edited" : "saved";
      } catch {
        this.status = "devenv offline · unsaved";
      }
      this.busy = false;
      cx.notify();
    });
  }

  async close(cx) { this.save(cx); }

  render() {
    const t = theme();
    const bad = this.status.startsWith("devenv offline");
    return v_flex().id("notepad").size_full().bg(t.surface).child(
      h_flex().h(30).px(12).items_center().justify_between().text_size(12)
        .child(div().text_color(t.foreground).font_semibold().child("Notepad"))
        .child(div().text_color(bad ? (t.ansi1 ?? t.accent) : t.dim).child(`devenv:~/notepad.md · ${this.status}`)),
    ).child(div().flex_1().px(6).pb(6).child(Editor.new(this.editor)));
  }
}
