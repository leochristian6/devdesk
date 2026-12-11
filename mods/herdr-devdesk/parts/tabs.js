// Herdr Devdesk's tab strip: terminals and open files side by side, line style, then
// Herdr's "+ New" launcher with a templates menu beside it.
import { div, svg, image } from "gpui-kit";
import { h_flex, ScrollHandle } from "gpui-base";
import { focused, panes, run, theme, settings, openOverlay, shared, pickFolder, notify } from "herdr";
import { fileIcon } from "../lib/fileIcons.js";
import { editorOf, isDirty, baseName, pruneEditors, requestEditor, openFile } from "../lib/editor.js";
import { t } from "../lib/i18n.js";
import { readProjectConfig } from "../lib/config.js";
import { repoOf, here } from "../lib/git.js";
import { openTerminal } from "../lib/terminal.js";
import { icon, dot } from "../lib/ui.js";
import { tabStripItems } from "../lib/tab-strip.js";
import { openDiffDialog } from "./changes.js";

const GROUP_LABELS = { terminal: "Terminal", ai: "AI", other: "Files" };

export class Tabs {
  static COMMANDS = ["newTerminal", "newSpaceFromFolder", "diff", "find", "findInFile"];

  command(name, cx) {
    const tab = focused()?.tab;
    const file = editorOf(tab);
    if (name === "newTerminal") this.newTerminal(cx);
    if (name === "newSpaceFromFolder") this.newSpaceFromFolder(cx);
    if (name === "diff") openDiffDialog();
    // The tab strip is always shown, so it routes file-tab actions to the right
    // editor through shared state; the editor copy for that tab picks them up.
    if (name === "findInFile" || name === "save") {
      if (file) requestEditor(file.path, file.on ?? null, name === "save" ? "save" : "find", { tab });
      else if (name === "findInFile" && focused()?.terminal) run("terminal.search");
    }
    if (name === "find") {
      const { space, cwd, on } = here();
      if (cwd) openOverlay({ mod: "herdr-devdesk", kind: "dialog", width: 640, height: 0.6, props: { part: "finder", space: space?.id, cwd, on } });
    }
  }

  init(_props, cx) {
    this.scroll = ScrollHandle.new();
    cx.timer.every(5000, () => pruneEditors());
    // Files other mods ask to open (project-search): shared "herdr-devdesk.openRequest".
    this.openNonce = shared("herdr-devdesk.openRequest")?.nonce;
    cx.timer.every(150, (cx) => {
      const req = shared("herdr-devdesk.openRequest");
      if (!req || req.nonce === this.openNonce) return;
      this.openNonce = req.nonce;
      cx.spawn(async (cx) => openFile(cx, req));
    });
  }

  // An unsaved file asks before its tab closes.
  close(c, service) {
    const file = editorOf(c.id);
    if (service && !file) {
      run("tab.settle", { id: c.id });
    } else if (file && isDirty(file.path, file.on)) {
      run("tab.select", { id: c.id });
      openOverlay({ mod: "herdr-devdesk", kind: "dialog", width: 440, height: 200, props: { part: "unsaved", path: file.path, on: file.on ?? null } });
    } else run("tab.close", { id: c.id });
  }

  newTerminal(cx) {
    const { space, cwd, on } = here();
    cx.spawn(async (cx) => {
      const repo = await repoOf(cwd, on);
      const config = await readProjectConfig(repo?.main, on);
      await openTerminal(cx, { space: space?.id, folder: cwd ?? undefined, commands: config.init_script });
    });
  }

  newSpaceFromFolder(cx) {
    cx.spawn(async () => {
      try {
        const folder = await pickFolder({ prompt: "Create Space" });
        if (folder !== null) run("space.new", { folder, machine: "" });
      } catch (error) {
        notify({ title: "Could not create space", body: String(error), level: "error" });
      }
    });
  }

  templates() {
    const { space, cwd, on } = here();
    openOverlay({ mod: "herdr-devdesk", kind: "popup", width: 300, height: 360, props: { part: "templates", space: space?.id, cwd, on } });
  }

  tab(c, th, allPanes, service, compact) {
    const file = editorOf(c.id);
    const pane = allPanes.find((p) => p.tab === c.id && (p.app || p.status || p.program?.agent))
      ?? allPanes.find((p) => p.tab === c.id);
    const program = pane?.program;
    const name = file ? baseName(file.path) : c.named ? c.name : (pane?.title || program?.name || t("newTerminal"));
    const glyph = file ? image(fileIcon(file.path, false, false, Boolean(settings().dark))).size(14).flex_none()
      : program?.icon && !program.shell
        ? (program.tint ? svg(program.icon).size(14).flex_none().text_color(th.muted) : image(program.icon).size(14).flex_none())
        : icon("terminal", 14);
    const unsaved = Boolean(file && isDirty(file.path, file.on));
    return h_flex().id(`tab-${c.id}`).h_full().px(10).gap(7).items_center().flex_none().max_w(220).cursor_pointer()
      .border_b(2).border_color(c.active ? th.foreground : th.background)
      .text_color(c.active ? th.foreground : th.dim).hover((s) => s.text_color(th.foreground))
      .on_click(() => run("tab.select", { id: c.id }))
      .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); openOverlay({ mod: "menu", kind: "popup", width: 200, props: { tab: "tab", target: { id: c.id, space: here().space?.id } } }); })
      .when(compact, (el) => el.tooltip(name).accessibility_label(name))
      .child(glyph)
      .when(!compact, (el) => el.child(div().min_w(0).truncate().child(name)))
      .when(Boolean(dot(c.status, th)), (el) => el.child(dot(c.status, th)))
      .when(unsaved, (el) => el.child(div().size(7).rounded(4).bg(th.foreground).flex_none()))
      .when(!compact, (el) => el.child(div().id(`tab-close-${c.id}`).size(16).flex().items_center().justify_center().rounded(4).text_color(th.dim)
        .hover((s) => s.bg(th.hover).text_color(th.foreground))
        .when(service && !file, (el) => el.tooltip("Hide tab · service keeps running"))
        .on_click((_e, cx) => { cx.stop_propagation(); this.close(c, service); })
        .child(icon("x", 11))));
  }

  // One group open at a time; a collapsed group shows only its label and count.
  groupLabel(group, count, open, showDivider, th) {
    return h_flex().id(`tab-group-${group}`).h_full().items_center().flex_none().gap(6).cursor_pointer()
      .text_color(open ? th.foreground : th.muted).hover((s) => s.text_color(th.foreground))
      .on_click((_e, cx) => { this.open = open ? "" : group; cx.notify(); }) // "" = all closed
      .when(showDivider, (el) => el.child(div().ml(6).mr(2).w(1).h(16).bg(th.border).flex_none()))
      .child(div().pl(showDivider ? 0 : 8).flex_none().child(icon(open ? "chevron-down" : "chevron-right", 12)))
      .child(div().text_size(11).font_weight(600).child(GROUP_LABELS[group]))
      .when(!open, (el) => el.child(div().pr(4).text_size(11).text_color(th.dim).child(String(count))));
  }

  render(cx) {
    const th = theme();
    shared("herdr-devdesk.locale"); shared("herdr-devdesk.editors"); shared("herdr-devdesk.dirty");
    const tabs = here().space?.tabs ?? [];
    const allPanes = panes();
    const all = tabStripItems(tabs, allPanes);
    // A newly active tab opens its own group; a label click opens another one.
    const activeItem = all.find(({ tab }) => tab?.active);
    if (activeItem?.tab.id !== this.activeId) { this.activeId = activeItem?.tab.id; this.open = null; }
    const open = this.open ?? activeItem?.group ?? all[0]?.group;
    const items = all.filter(({ tab, group }) => !tab || group === open);
    // Scroll by visual child index, including group labels.
    const active = items.findIndex(({ tab }) => tab?.active);
    if (active !== this.activeIndex) {
      this.activeIndex = active;
      if (active >= 0) this.scroll.scroll_to_item(active);
    }
    return h_flex().size_full().pl(4).gap(2).items_end().bg(th.background).border_b(1).border_color(th.border).text_size(13)
      // overflow_x_scrollbar() wraps the strip, so it takes the free width (flex_1) to scroll in.
      .child(h_flex().id("tab-strip").flex_1().h_full().min_w(0).gap(2).items_end().overflow_x_scrollbar().track_scroll(this.scroll)
        .on_size_change((_size, cx) => { if (active >= 0) { this.scroll.scroll_to_item(active); cx.notify(); } })
        .children(items.map(({ tab, group, count, service }, index) =>
          tab ? this.tab(tab, th, allPanes, service, group === "ai") : this.groupLabel(group, count, group === open, index > 0, th))))
      .child(h_flex().h_full().flex_none().items_center()
        .child(h_flex().id("tab-new").h_full().pl(10).pr(4).gap(6).items_center().cursor_pointer().text_color(th.dim)
          .hover((s) => s.text_color(th.foreground))
          .on_click(() => openOverlay({ mod: "new-menu", kind: "popup", width: 280 }))
          .child(icon("plus", 13)).child(t("newTabMenu")))
        .child(div().id("tab-templates").h(22).w(22).flex().items_center().justify_center().rounded(5).cursor_pointer().text_color(th.dim)
          .hover((s) => s.bg(th.hover).text_color(th.foreground))
          .on_click(() => this.templates())
          .child(icon("chevron-down", 13))));
  }
}
