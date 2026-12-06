import { div, svg } from "gpui-kit";
import { Button, TextView, Textarea, TextareaState, h_flex, v_flex } from "gpui-base";
import { appHome, checking, closeOverlay, exec, layout, props, settings } from "herdr";

const MAX_OUTPUT_LINES = 10;
const MAX_DIFF_LINES = 18;

function formatDuration(ms) {
  if (!Number.isFinite(ms) || ms < 0) return "";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const seconds = Math.floor(ms / 1000);
  if (seconds < 60) return `${(ms / 1000).toFixed(1).replace(/\.0$/, "")}s`;
  const minutes = Math.floor(seconds / 60) % 60;
  const hours = Math.floor(seconds / 3600);
  return (hours ? `${hours}h ` : "") + (minutes ? `${minutes}m ` : "") + `${seconds % 60}s`;
}

function workLabel({ durationMs, completedAt }) {
  const duration = formatDuration(durationMs) || "0s";
  if (!Number.isFinite(completedAt)) return "Worked for " + duration;
  const time = new Date(completedAt * 1000);
  const clock = [time.getHours(), time.getMinutes()].map((part) => String(part).padStart(2, "0")).join(":");
  return "Worked for " + duration + " • " + clock;
}

function diffStats(diff) {
  let added = 0;
  let removed = 0;
  for (const line of (diff || "").split("\n")) {
    if (line.startsWith("+") && !line.startsWith("+++")) added++;
    else if (line.startsWith("-") && !line.startsWith("---")) removed++;
  }
  return { added, removed };
}

function changeVerb(kind) {
  if (kind === "add") return "Added";
  if (kind === "delete") return "Deleted";
  if (kind === "move") return "Moved";
  return "Edited";
}

const KIND_LABEL = {
  codex: "Codex",
  claude: "Claude",
  antigravity: "Antigravity",
};

export class SubagentView {
  constructor({ threadId, transcriptPath = null, cwd = null, kind = "codex", name, status }, cx) {
    this.threadId = threadId;
    this.transcriptPath = transcriptPath;
    this.cwd = cwd;
    this.kind = kind || "codex";
    this.name = name || `${KIND_LABEL[this.kind] || "Agent"} subagent`;
    this.running = status === "working";
    this.snapshot = null;
    this.error = false;
    this.loading = false;
    this.sending = false;
    this.sendError = null;
    this.pendingPrompt = null;
    this.expandedItems = new Set();

    const prefs = settings();
    const currentLayout = layout();
    this.font = prefs.font_family || currentLayout?.font || "Menlo";
    this.fontSize = prefs.font_size ?? currentLayout?.font_size ?? 13;

    this.input = TextareaState.new({
      placeholder: `Give instructions to ${this.name}…`,
      rows: 1,
    });
    this.input.set_auto_grow(1, 5);
    this.input.set_soft_wrap(true);
    this.input.on("change", (_e, cx) => cx.notify());
    this.input.on("submit", (_e, cx) => this.send(cx));

    if (!checking()) {
      this.load(cx);
      cx.timer.every(1500, (cx) => {
        if ((this.running || this.sending) && !this.error) this.load(cx);
      });
    }
  }

  toggleExpand(key, cx) {
    if (this.expandedItems.has(key)) this.expandedItems.delete(key);
    else this.expandedItems.add(key);
    cx.notify();
  }

  load(cx) {
    if (this.loading) {
      this.reloadQueued = true;
      return;
    }
    if ((this.kind === "claude" || this.kind === "antigravity") && !this.transcriptPath) {
      this.error = true;
      cx.notify();
      return;
    }
    this.loading = true;
    this.reloadQueued = false;
    cx.spawn(async (cx) => {
      try {
        const script = appHome() + "/mods/agents-services/history-cli.cjs";
        const args = this.kind === "claude"
          ? [script, "--claude-messages", this.transcriptPath]
          : this.kind === "antigravity"
            ? [script, "--agy-messages", this.transcriptPath]
            : [script, "--messages", this.threadId];
        const result = await exec("node", args, { timeout: 15000 });
        if (result.code !== 0) throw new Error("Could not load subagent messages");
        const next = JSON.parse(result.stdout);
        this.running = this.sending ? true : (next.running ?? this.running);
        const changed = this.error || JSON.stringify(next) !== JSON.stringify(this.snapshot);
        this.snapshot = next;
        this.error = false;
        if (changed) cx.notify();
      } catch {
        this.error = true;
        cx.notify();
      } finally {
        this.loading = false;
        if (this.reloadQueued) {
          this.reloadQueued = false;
          this.load(cx);
        }
      }
    });
  }

  send(cx) {
    const text = this.input.value().trim();
    if (!text || this.sending) return;
    this.input.set_value("");
    this.sending = true;
    this.running = true;
    this.sendError = null;
    this.pendingPrompt = text;
    cx.notify();

    cx.spawn(async (cx) => {
      try {
        const script = appHome() + "/mods/agents-services/history-cli.cjs";
        const args = this.kind === "claude"
          ? [script, "--claude-send", this.threadId, this.cwd || "", text]
          : this.kind === "antigravity"
            ? [script, "--agy-send", this.threadId, this.cwd || "", text]
            : [script, "--send", this.threadId, text];
        const result = await exec("node", args, { timeout: 600000 });
        if (result.code !== 0) {
          throw new Error(result.stderr?.trim() || "Could not send instruction to subagent.");
        }
        this.sending = false;
        this.pendingPrompt = null;
        this.running = false;
        this.load(cx);
        cx.notify();
      } catch (err) {
        this.sending = false;
        this.running = false;
        this.sendError = err?.message || "Could not send instruction to subagent.";
        cx.notify();
      }
    });
  }

  bullet(t, color, spinning = false) {
    if (spinning) {
      return div().w(16).pt(2).flex_none()
        .child(svg("mods/workspace-chrome/spinner.svg").size(12).text_color(t.working).spin(900));
    }
    return div().w(16).flex_none().text_color(color ?? t.ansi8 ?? t.dim).child("•");
  }

  renderUserMessage(t, id, text) {
    return h_flex().id("subagent-message-" + id).w_full().items_start().px(10).py(10).rounded(6)
      .bg(t.ansi0 ?? t.selected)
      .child(div().w(16).flex_none().text_color(t.ansi8 ?? t.dim).child("›"))
      .child(div().flex_1().min_w(0).whitespace_normal().text_color(t.foreground).child(text));
  }

  renderAgentMessage(t, item) {
    const ink = t.ansi7 ?? t.foreground;
    return h_flex().id("subagent-message-" + item.id).w_full().items_start().px(4)
      .child(this.bullet(t, t.ansi8 ?? t.dim))
      .child(div().flex_1().min_w(0).text_color(ink)
        .child(TextView.markdown("subagent-markdown-" + item.id, item.text).raw_html(false).selectable().scrollable(false)));
  }

  renderReasoning(t, item) {
    const key = "reason-" + item.id;
    const expanded = this.expandedItems.has(key);
    const summaryText = item.summary?.length ? item.summary.join(" · ") : (item.content?.[0] ?? "Thinking");
    const hasDetails = (item.content?.length ?? 0) > 0 || (item.summary?.length ?? 0) > 1;
    return v_flex().id("subagent-reason-" + item.id).w_full().gap(4).px(4)
      .child(h_flex().w_full().items_start()
        .child(this.bullet(t, t.dim))
        .child(div().flex_1().min_w(0).text_size(this.fontSize - 1).text_color(t.dim)
          .when(hasDetails, (el) => el.child(
            Button.new("subagent-toggle-" + key).w_full().px(0).py(0).cursor_pointer()
              .on_click((_e, cx) => this.toggleExpand(key, cx))
              .child(h_flex().gap(6).items_center()
                .child(div().flex_1().min_w(0).truncate().child(summaryText))
                .child(div().flex_none().text_size(11).child(expanded ? "▾" : "▸")))
          ))
          .when(!hasDetails, (el) => el.whitespace_normal().child(summaryText))))
      .when(expanded && hasDetails, (el) => el.child(
        v_flex().ml(16).px(10).py(6).rounded(4).bg(t.chrome).border_l(2).border_color(t.border).gap(4)
          .children([...(item.summary ?? []), ...(item.content ?? [])].map((line) =>
            div().whitespace_normal().text_size(12).text_color(t.dim).child(line)
          ))
      ));
  }

  renderCommand(t, item) {
    const key = "cmd-" + item.id;
    const expanded = this.expandedItems.has(key);
    const inProgress = item.status === "inProgress";
    const failed = item.status === "failed" || (item.exitCode != null && item.exitCode !== 0);
    const dur = formatDuration(item.durationMs);
    const lines = item.output ? item.output.split("\n") : [];
    const truncated = lines.length > MAX_OUTPUT_LINES;
    const visibleLines = expanded || !truncated ? lines : lines.slice(0, MAX_OUTPUT_LINES);

    return v_flex().id("subagent-cmd-" + item.id).w_full().gap(6).px(4)
      .child(h_flex().w_full().items_start().gap(6)
        .child(this.bullet(t, failed ? (t.ansi1 ?? t.blocked) : (t.ansi2 ?? t.done), inProgress))
        .child(h_flex().flex_1().min_w(0).gap(6).items_baseline()
          .child(div().flex_none().font_semibold().text_color(t.foreground).child(inProgress ? "Running" : "Ran"))
          .child(div().flex_1().min_w(0).whitespace_normal().text_color(t.ansi4 ?? t.foreground).child(item.command || "(command)")))
        .when(Boolean(dur), (el) => el.child(div().flex_none().text_size(11).text_color(t.dim).child(dur)))
        .when(item.exitCode != null, (el) => el.child(
          div().flex_none().px(5).py(1).rounded(4).text_size(11)
            .bg((item.exitCode === 0 ? (t.ansi2 ?? t.done) : (t.ansi1 ?? t.blocked)) + "20")
            .text_color(item.exitCode === 0 ? (t.ansi2 ?? t.done) : (t.ansi1 ?? t.blocked))
            .child(`exit ${item.exitCode}`)
        )))
      .when(lines.length > 0, (el) => el.child(
        v_flex().ml(16).px(10).py(6).rounded(4).bg(t.chrome)
          .border_l(2).border_color(failed ? (t.ansi1 ?? t.blocked) : t.border)
          .gap(2)
          .children(visibleLines.map((line) =>
            div().whitespace_normal().text_size(12).text_color(t.muted).child(line || " ")
          ))
          .when(truncated, (el) => el.child(
            Button.new("subagent-cmd-more-" + item.id).mt(4).px(0).py(2).cursor_pointer()
              .text_size(11).text_color(t.dim).hover((s) => s.text_color(t.foreground))
              .on_click((_e, cx) => this.toggleExpand(key, cx))
              .child(expanded ? "Collapse output" : `Show all ${lines.length} lines`)
          ))
      ));
  }

  renderFileChange(t, item) {
    const inProgress = item.status === "inProgress";
    return v_flex().id("subagent-files-" + item.id).w_full().gap(8).px(4)
      .children((item.changes ?? []).map((change, idx) => {
        const key = `diff-${item.id}-${idx}`;
        const expanded = this.expandedItems.has(key);
        const { added, removed } = diffStats(change.diff);
        const lines = change.diff ? change.diff.split("\n") : [];
        const truncated = lines.length > MAX_DIFF_LINES;
        const visibleLines = expanded || !truncated ? lines : lines.slice(0, MAX_DIFF_LINES);
        const verb = changeVerb(change.kind);
        const addColor = t.ansi2 ?? t.done;
        const delColor = t.ansi1 ?? t.blocked;

        return v_flex().w_full().gap(6)
          .child(h_flex().w_full().items_center().gap(6)
            .child(this.bullet(t, addColor, inProgress))
            .child(div().flex_none().font_semibold().text_color(t.foreground).child(verb))
            .child(div().flex_1().min_w(0).truncate().text_color(t.muted).child(change.path || "(file)"))
            .when(added > 0, (el) => el.child(div().flex_none().text_size(11.5).text_color(addColor).child(`+${added}`)))
            .when(removed > 0, (el) => el.child(div().flex_none().text_size(11.5).text_color(delColor).child(`-${removed}`))))
          .when(lines.length > 0, (el) => el.child(
            v_flex().ml(16).rounded(6).bg(t.chrome).border(1).border_color(t.border).py(6).px(8).gap(1)
              .children(visibleLines.map((line) => {
                const isAdd = line.startsWith("+") && !line.startsWith("+++");
                const isDel = line.startsWith("-") && !line.startsWith("---");
                const isHunk = line.startsWith("@@");
                return div().w_full().px(4).rounded(2).whitespace_normal().text_size(12)
                  .when(isAdd, (el) => el.bg(addColor + "18").text_color(addColor))
                  .when(isDel, (el) => el.bg(delColor + "18").text_color(delColor))
                  .when(isHunk, (el) => el.text_color(t.ansi6 ?? t.dim))
                  .when(!isAdd && !isDel && !isHunk, (el) => el.text_color(t.muted))
                  .child(line || " ");
              }))
              .when(truncated, (el) => el.child(
                Button.new("subagent-diff-more-" + key).mt(4).px(4).py(2).cursor_pointer()
                  .text_size(11).text_color(t.dim).hover((s) => s.text_color(t.foreground))
                  .on_click((_e, cx) => this.toggleExpand(key, cx))
                  .child(expanded ? "Collapse diff" : `Show full diff (${lines.length} lines)`)
              ))
          ));
      }));
  }

  renderToolCall(t, item) {
    const key = "tool-" + item.id;
    const expanded = this.expandedItems.has(key);
    const inProgress = item.status === "inProgress";
    const name = item.server ? `${item.server}.${item.tool}` : item.tool;
    const dur = formatDuration(item.durationMs);
    const detailText = item.error || item.result || item.output || item.args || "";

    return v_flex().id("subagent-tool-" + item.id).w_full().gap(4).px(4)
      .child(h_flex().w_full().items_center().gap(6)
        .child(this.bullet(t, item.error ? (t.ansi1 ?? t.blocked) : (t.ansi4 ?? t.dim), inProgress))
        .child(div().flex_none().font_semibold().text_color(t.foreground).child(inProgress ? "Calling" : "Called"))
        .child(div().flex_1().min_w(0).truncate().text_color(t.muted).child(name || "tool"))
        .when(Boolean(dur), (el) => el.child(div().flex_none().text_size(11).text_color(t.dim).child(dur)))
        .when(Boolean(detailText), (el) => el.child(
          Button.new("subagent-tool-toggle-" + item.id).px(4).py(1).cursor_pointer()
            .text_size(11).text_color(t.dim).hover((s) => s.text_color(t.foreground))
            .on_click((_e, cx) => this.toggleExpand(key, cx))
            .child(expanded ? "Hide" : "Details")
        )))
      .when(expanded && Boolean(detailText), (el) => el.child(
        v_flex().ml(16).px(10).py(6).rounded(4).bg(t.chrome).border_l(2).border_color(t.border).gap(4)
          .when(Boolean(item.args), (el) => el.child(div().whitespace_normal().text_size(11.5).text_color(t.dim).child(item.args)))
          .when(Boolean(item.error), (el) => el.child(div().whitespace_normal().text_size(12).text_color(t.ansi1 ?? t.blocked).child(item.error)))
          .when(Boolean(item.result || item.output), (el) => el.child(div().whitespace_normal().text_size(12).text_color(t.muted).child(item.result || item.output)))
      ));
  }

  renderItem(t, item) {
    switch (item.type) {
      case "userMessage":
        return this.renderUserMessage(t, item.id, item.text);
      case "agentMessage":
        return this.renderAgentMessage(t, item);
      case "reasoning":
        return this.renderReasoning(t, item);
      case "commandExecution":
        return this.renderCommand(t, item);
      case "fileChange":
        return this.renderFileChange(t, item);
      case "mcpToolCall":
      case "dynamicToolCall":
        return this.renderToolCall(t, item);
      case "collabAgentToolCall":
        return h_flex().id("subagent-collab-" + item.id).w_full().items_start().px(4).gap(6)
          .child(this.bullet(t, t.ansi5 ?? t.dim, item.status === "inProgress"))
          .child(div().flex_1().min_w(0).whitespace_normal().text_color(t.muted)
            .child(`${item.tool || "Subagent"}${item.prompt ? ": " + item.prompt : ""}`));
      case "webSearch":
        return h_flex().id("subagent-search-" + item.id).w_full().items_start().px(4).gap(6)
          .child(this.bullet(t, t.dim))
          .child(div().flex_1().min_w(0).whitespace_normal().text_color(t.muted).child(`Searched ${item.query}`));
      case "plan":
        return h_flex().id("subagent-plan-" + item.id).w_full().items_start().px(4)
          .child(this.bullet(t, t.ansi6 ?? t.dim))
          .child(v_flex().flex_1().min_w(0).p(10).rounded(6).bg(t.chrome).border(1).border_color(t.border).gap(4)
            .child(div().text_size(11).font_semibold().text_color(t.dim).child("Plan"))
            .child(TextView.markdown("subagent-plan-md-" + item.id, item.text).raw_html(false).selectable().scrollable(false)));
      case "imageView":
        return h_flex().id("subagent-img-" + item.id).w_full().items_center().px(4).gap(6)
          .child(this.bullet(t, t.dim))
          .child(div().flex_1().min_w(0).truncate().text_color(t.muted).child(`Viewed image ${item.path}`));
      case "enteredReviewMode":
      case "exitedReviewMode":
        return h_flex().id("subagent-review-" + item.id).w_full().items_center().px(4).gap(6)
          .child(this.bullet(t, t.dim))
          .child(div().flex_1().min_w(0).text_color(t.dim).child(item.review || item.type));
      case "contextCompaction":
        return h_flex().id("subagent-compact-" + item.id).w_full().items_center().px(4).gap(6)
          .child(this.bullet(t, t.dim))
          .child(div().text_size(12).text_color(t.dim).child("Context compacted"));
      default:
        return h_flex().id("subagent-other-" + item.id).w_full().items_start().px(4).gap(6)
          .child(this.bullet(t, t.dim))
          .child(div().flex_1().min_w(0).whitespace_normal().text_size(12).text_color(t.dim).child(item.raw || item.type));
    }
  }

  turn(t, turn) {
    const items = turn.items ?? [];
    const finished = Number.isFinite(turn.durationMs);
    return v_flex().id("subagent-turn-" + turn.id).flex_none().gap(12)
      .children(items.map((item) => this.renderItem(t, item)))
      .when(finished, (el) => el.child(
        h_flex().w_full().px(4).pt(2).items_center().gap(8)
          .child(div().h(1).flex_1().bg(t.border))
          .child(div().flex_none().text_size(11).text_color(t.dim).child(workLabel(turn)))
          .child(div().h(1).flex_1().bg(t.border))
      ));
  }

  render(t) {
    const turns = (this.snapshot?.turns ?? []).filter((turn) => (turn.items ?? []).length);
    const active = this.running || this.sending;
    const canSend = Boolean(this.input.value().trim()) && !this.sending;

    return v_flex().size_full().min_h(0).bg(t.background).font_family(this.font).text_size(this.fontSize)
      .child(h_flex().h(42).flex_none().px(14).gap(10).items_center().bg(t.chrome).border_b(1).border_color(t.border)
        .when(active, (el) => el.child(svg("mods/workspace-chrome/spinner.svg").size(13).flex_none().text_color(t.working).spin(900)))
        .when(!active, (el) => el.child(div().size(7).flex_none().rounded(4).bg(t.done)))
        .child(div().flex_1().min_w(0).truncate().font_medium().text_color(t.foreground).child(this.name))
        .when(Boolean(KIND_LABEL[this.kind]), (el) => el.child(
          div().flex_none().px(6).py(2).rounded(4).bg(t.raised).text_size(10.5).text_color(t.dim)
            .child(KIND_LABEL[this.kind])
        ))
        .child(div().text_size(11).text_color(active ? t.working : t.muted).child(active ? "Working" : "Idle"))
        .child(Button.new("subagent-refresh").size(28).rounded(6).cursor_pointer()
          .flex().items_center().justify_center().hover((el) => el.bg(t.hover))
          .disabled(this.loading)
          .accessibility_label("Refresh").tooltip("Refresh")
          .on_click((_e, cx) => this.load(cx))
          .child(svg("mods/agents-services/refresh.svg").size(13).text_color(t.muted)))
        .child(Button.new("subagent-close").size(28).rounded(6).cursor_pointer()
          .flex().items_center().justify_center().hover((el) => el.bg(t.hover))
          .accessibility_label("Close").tooltip("Close")
          .on_click(() => closeOverlay(props().overlay))
          .child(svg("mods/pane/close.svg").size(13).text_color(t.muted))))
      .child(v_flex().id("subagent-messages").flex_1().min_h(0).overflow_y_scrollbar().px(14).py(12).gap(16)
        .when(this.error, (el) => el.child(h_flex().gap(12).items_center()
          .child(div().text_color(t.muted).child("Could not load subagent messages."))
          .child(Button.new("subagent-retry").px(8).py(4).rounded(5).bg(t.raised).cursor_pointer()
            .on_click((_e, cx) => this.load(cx)).child("Retry"))))
        .when(this.snapshot?.hasMore, (el) => el.child(div().text_size(12).text_color(t.dim).child("Showing recent turns.")))
        .when(!this.error && !turns.length && !this.pendingPrompt, (el) => el.child(div().text_color(t.muted)
          .child(this.snapshot ? "No messages yet." : "Loading subagent activity…")))
        .children(turns.map((turn) => this.turn(t, turn)))
        .when(Boolean(this.pendingPrompt), (el) => el.child(this.renderUserMessage(t, "pending", this.pendingPrompt)))
        .when(active, (el) => el.child(
          h_flex().px(4).gap(8).items_center().text_size(12).text_color(t.working)
            .child(svg("mods/workspace-chrome/spinner.svg").size(12).text_color(t.working).spin(900))
            .child(div().child("Working…"))
        )))
      .child(v_flex().flex_none().px(14).py(10).gap(6).bg(t.chrome).border_t(1).border_color(t.border)
        .when(Boolean(this.sendError), (el) => el.child(h_flex().gap(8).items_center().px(4)
          .child(div().flex_1().min_w(0).whitespace_normal().text_size(12).text_color(t.ansi1 ?? t.blocked).child(this.sendError))
          .child(Button.new("subagent-send-dismiss").px(6).py(2).rounded(4).text_size(11).text_color(t.dim)
            .hover((s) => s.bg(t.hover).text_color(t.foreground)).cursor_pointer()
            .on_click((_e, cx) => { this.sendError = null; cx.notify(); }).child("Dismiss"))))
        .child(h_flex().items_end().gap(8).px(10).py(7).rounded(8).bg(t.background).border(1).border_color(t.border)
          .child(div().pb(3).flex_none().text_color(t.ansi8 ?? t.dim).child("›"))
          .child(Textarea.new(this.input).flex_1().min_w(0).text_size(this.fontSize).text_color(t.foreground)
            .accessibility_label(`Instruction for ${this.name}`))
          .child(Button.new("subagent-send").h(28).px(12).rounded(6).flex_none().flex().items_center().justify_center()
            .text_size(12).font_medium().cursor_pointer().disabled(!canSend)
            .bg(canSend ? t.solid : t.raised)
            .text_color(canSend ? t.solid_foreground : t.dim)
            .on_click((_e, cx) => this.send(cx))
            .child(this.sending ? "Sending…" : "Send")))
        .child(div().px(2).text_size(11).text_color(t.dim).child("Cmd+Enter or Send to give instructions to this subagent")));
  }
}

export { SubagentView as CodexSubagent };
