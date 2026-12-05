import { div, svg } from "gpui-kit";
import { Button, TextView, h_flex, v_flex } from "gpui-base";
import { appHome, checking, closeOverlay, exec, layout, props, settings } from "herdr";

function workLabel({ durationMs, completedAt }) {
  const seconds = Math.max(0, Math.floor(durationMs / 1000));
  const hour = Math.floor(seconds / 3600);
  const minute = Math.floor(seconds / 60) % 60;
  const duration = (hour ? hour + "h " : "") + (minute ? minute + "m " : "") + seconds % 60 + "s";
  if (!Number.isFinite(completedAt)) return "Worked for " + duration;
  const time = new Date(completedAt * 1000);
  const clock = [time.getHours(), time.getMinutes()].map((part) => String(part).padStart(2, "0")).join(":");
  return "Worked for " + duration + " • " + clock;
}

export class CodexSubagent {
  constructor({ threadId, name, status }, cx) {
    this.threadId = threadId;
    this.name = name;
    this.running = status === "working";
    this.snapshot = null;
    this.error = false;
    this.loading = false;
    this.expandedTurns = new Set();
    const prefs = settings();
    const currentLayout = layout();
    this.font = prefs.font_family || currentLayout?.font || "Menlo";
    this.fontSize = prefs.font_size ?? currentLayout?.font_size ?? 13;
    if (!checking()) {
      this.load(cx);
      cx.timer.every(2000, (cx) => { if (this.running && !this.error) this.load(cx); });
    }
  }

  load(cx) {
    if (this.loading) return;
    this.loading = true;
    cx.spawn(async (cx) => {
      try {
        const script = appHome() + "/mods/agents-services/history-cli.cjs";
        const result = await exec("node", [script, "--messages", this.threadId], { timeout: 15000 });
        if (result.code !== 0) throw new Error("Could not load subagent messages");
        const next = JSON.parse(result.stdout);
        this.running = next.running ?? this.running;
        const changed = this.error || JSON.stringify(next) !== JSON.stringify(this.snapshot);
        this.snapshot = next;
        this.error = false;
        if (changed) cx.notify();
      } catch {
        this.error = true;
        cx.notify();
      } finally {
        this.loading = false;
      }
    });
  }

  message(t, { id, role, text }) {
    const user = role === "User";
    const ink = t.ansi7 ?? t.foreground;
    const marker = div().w(16).flex_none().text_color(t.ansi8 ?? t.dim).child(user ? "›" : "•");
    const content = user ? div().whitespace_normal().child(text)
      : TextView.markdown("subagent-markdown-" + id, text).raw_html(false).selectable().scrollable(false);
    return h_flex().id("subagent-message-" + id).w_full().items_start().px(4)
      .when(user, (el) => el.py(14).bg(t.ansi0 ?? t.selected))
      .child(marker)
      .child(div().flex_1().min_w(0).text_color(ink).child(content));
  }

  turn(t, turn) {
    const body = v_flex().id("subagent-turn-" + turn.id).flex_none().gap(14);
    const finalIndex = turn.messages.findIndex((message) => message.phase === "final_answer");
    if (finalIndex < 0 || !Number.isFinite(turn.durationMs)) {
      return body.children(turn.messages.map((message) => this.message(t, message)));
    }

    const earlier = turn.messages.slice(0, finalIndex);
    const prompts = earlier.filter((message) => message.role === "User");
    const details = earlier.filter((message) => message.role !== "User");
    const expanded = this.expandedTurns.has(turn.id);
    const label = workLabel(turn);
    const time = h_flex().w_full().px(4).items_center().text_color(t.ansi8 ?? t.dim)
      .child(div().w(16).flex_none().child(details.length ? (expanded ? "▾" : "▸") : ""))
      .child(div().child(label));
    const summary = details.length
      ? Button.new("subagent-work-" + turn.id).w_full().px(0).py(0).cursor_pointer()
        .accessibility_label((expanded ? "Hide activity. " : "Show activity. ") + label)
        .on_click((_event, cx) => {
          if (expanded) this.expandedTurns.delete(turn.id);
          else this.expandedTurns.add(turn.id);
          cx.notify();
        }).child(time)
      : time;

    return body.children(prompts.map((message) => this.message(t, message)))
      .child(summary)
      .when(expanded, (el) => el.children(details.map((message) => this.message(t, message))))
      .children(turn.messages.slice(finalIndex).map((message) => this.message(t, message)));
  }

  render(t) {
    const turns = (this.snapshot?.turns ?? []).filter((turn) => turn.messages.length);
    return v_flex().size_full().min_h(0).bg(t.background).font_family(this.font).text_size(this.fontSize)
      .child(h_flex().h(40).flex_none().px(12).gap(10).items_center().bg(t.chrome).border_b(1).border_color(t.border)
        .child(div().flex_1().min_w(0).truncate().text_color(t.foreground).child(this.name))
        .child(div().text_size(11).text_color(this.running ? t.working : t.muted)
          .child(this.running ? "Working · Read-only" : "Read-only"))
        .child(Button.new("subagent-close").size(28).rounded(6).cursor_pointer()
          .flex().items_center().justify_center().hover((el) => el.bg(t.hover))
          .accessibility_label("Close").tooltip("Close")
          .on_click(() => closeOverlay(props().overlay))
          .child(svg("mods/pane/close.svg").size(13).text_color(t.muted))))
      .child(v_flex().id("subagent-messages").flex_1().min_h(0).overflow_y_scrollbar().px(8).py(12).gap(16)
        .when(this.error, (el) => el.child(h_flex().gap(12).items_center()
          .child(div().text_color(t.muted).child("Could not load subagent messages."))
          .child(Button.new("subagent-retry").px(8).py(4).rounded(5).bg(t.raised).cursor_pointer()
            .on_click((_e, cx) => this.load(cx)).child("Retry"))))
        .when(this.snapshot?.hasMore, (el) => el.child(div().text_size(12).text_color(t.muted).child("Showing recent turns.")))
        .when(!this.error && !turns.length, (el) => el.child(div().text_color(t.muted)
          .child(this.snapshot ? "No messages yet." : "Loading messages…")))
        .children(turns.map((turn) => this.turn(t, turn))));
  }
}
