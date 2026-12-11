import { div } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, ScrollHandle } from "gpui-base";
import { closeOverlay, focused, openOverlay, props, shared, theme } from "herdr";
import { editorOf, openFile } from "../lib/editor.js";
import { here } from "../lib/git.js";
import { t } from "../lib/i18n.js";
import { findSearchRoot, searchExcerpt, searchLocation, searchProject } from "../lib/search.js";
import { icon } from "../lib/ui.js";

export function openProjectSearch() {
  const { space, cwd, on } = here();
  const editor = editorOf(focused()?.tab);
  const folder = editor ? editor.root || editor.path.replace(/[^\\/]+$/, "") : cwd;
  if (space && folder) {
    openOverlay({ mod: "herdr-devdesk", kind: "dialog", width: 0.86, height: 0.78,
      props: { part: "projectSearch", space: space.id, cwd: folder, on: editor ? editor.on : on } });
  }
}

export class ProjectSearch {
  init(p, cx) {
    this.p = p;
    this.rows = []; this.active = 0; this.generation = 0;
    this.scroll = ScrollHandle.new();
    this.focus = cx.focus_handle();
    this.input = InputState.new({ placeholder: t("projectSearch") });
    this.input.on("change", (_e, cx) => this.schedule(cx));
    this.input.on("submit", (_e, cx) => this.open(this.rows[this.active], cx));
    this.input.focus();
    cx.timer.after(100, () => this.input.focus());
  }

  schedule(cx) {
    const query = this.input.value(), generation = ++this.generation;
    this.rows = []; this.active = 0; this.error = null; this.limited = false;
    this.loading = Boolean(query);
    cx.notify();
    if (!query) return;
    cx.timer.after(240, (cx) => {
      if (generation === this.generation) this.search(query, generation, cx);
    });
  }

  search(query, generation, cx) {
    cx.spawn(async (cx) => {
      try {
        this.scope ??= await findSearchRoot(this.p.cwd, this.p.on);
        if (generation !== this.generation) return;
        const result = await searchProject(query, this.scope);
        if (generation !== this.generation) return;
        this.rows = result.rows; this.limited = result.limited;
        if (this.rows.length) this.scroll.scroll_to_item(0);
      } catch (error) {
        if (generation === this.generation) this.error = String(error?.message ?? error);
      } finally {
        if (generation === this.generation) { this.loading = false; cx.notify(); }
      }
    });
  }

  open(row, cx) {
    if (!row || this.opening) return;
    this.opening = true;
    const { root, on } = this.scope, location = searchLocation(row, this.input.value());
    const path = root.replace(/[\\/]+$/, "") + "/" + row.path;
    cx.spawn(async (cx) => {
      try { await openFile(cx, { space: this.p.space, path, root, on, location }); }
      finally { closeOverlay(props().overlay); }
    });
  }

  key(event, cx) {
    if (event.key === "escape") {
      closeOverlay(props().overlay);
      cx.stop_propagation();
      return;
    }
    const total = this.rows.length;
    if (!total || (event.key !== "up" && event.key !== "down")) return;
    this.active = (this.active + (event.key === "down" ? 1 : total - 1)) % total;
    this.scroll.scroll_to_item(this.active);
    cx.stop_propagation(); cx.notify();
  }

  row(result, index, query, th) {
    const { before, match, after } = searchExcerpt(result.text, query);
    const label = result.path + ":" + result.line;
    return h_flex().id("result-" + index).h(34).flex_none().mx(5).px(10).gap(10).items_center().rounded(5).cursor_pointer()
      .bg(index === this.active ? th.selected : th.popover).hover((s) => s.bg(th.hover))
      .on_click((_e, cx) => this.open(result, cx))
      .child(div().w(230).min_w(0).truncate().text_size(12).text_color(th.muted).tooltip(label).child(label))
      .child(h_flex().flex_1().min_w(0).overflow_hidden().font_family("JetBrains Mono").text_size(12)
        .child(div().flex_none().child(before))
        .child(div().flex_none().bg(th.accent + "33").font_semibold().child(match))
        .child(div().min_w(0).truncate().child(after)));
  }

  render() {
    const th = theme(), query = this.input.value();
    shared("herdr-devdesk.locale");
    const status = this.loading ? t("searching") : this.error ? t("searchFailed", { error: this.error })
      : !query ? t("projectSearchHint") : !this.rows.length ? t("noTextMatches")
      : t(this.limited ? "searchLimited" : "searchResults", { count: this.rows.length });
    return v_flex().id("project-search").size_full().min_h(0).bg(th.popover).text_color(th.foreground).text_size(13)
      .track_focus(this.focus).on_key_down((event, cx) => this.key(event, cx))
      .child(h_flex().h(48).flex_none().px(13).gap(9).items_center().border_b(1).border_color(th.border)
        .child(icon("search", 15).text_color(th.dim))
        .child(div().flex_1().min_w(0).child(Input.new(this.input).h(32).text_size(14).accessibility_label(t("projectSearch"))))
        .child(div().id("close-search").size(26).flex().items_center().justify_center().rounded(5).cursor_pointer()
          .text_color(th.dim).hover((s) => s.bg(th.hover)).accessibility_label(t("closeSearch"))
          .on_click(() => closeOverlay(props().overlay)).child(icon("x", 14))))
      .child(div().px(15).py(8).flex_none().text_size(12).text_color(this.error ? th.ansi1 : th.dim).child(status))
      .child(div().flex_1().min_h(0).relative()
        .child(v_flex().id("project-search-list").absolute().inset_0().overflow_y_scrollbar().track_scroll(this.scroll)
          .children(this.rows.map((row, index) => this.row(row, index, query, th)))));
  }
}
