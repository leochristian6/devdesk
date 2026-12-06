import { div, svg } from "gpui-kit";
import { Button, Input, InputState, h_flex, v_flex } from "gpui-base";
import { appHome, checking, exec, notify, panes, run, shared, spaces, terminals } from "herdr";

const STEP = 50;
const base = (path) => path.split("/").filter(Boolean).at(-1) || "/";
const sessionId = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;
const contains = (root, cwd) => cwd === root || cwd.startsWith(`${root}/`);
const normalized = (path) => typeof path === "string" && path.startsWith("/") ? path.replace(/\/+$/, "") : "";
const PROVIDER = { codex: "Codex", claude: "Claude", antigravity: "Antigravity", opencode: "OpenCode" };

function liveSession(provider, argv, id) {
  if (!Array.isArray(argv) || !argv.includes(id)) return false;
  if (provider === "claude") return base(argv[0]) === "claude" && argv.includes("--resume");
  if (provider === "antigravity") return base(argv[0]) === "agy" && argv.includes("--conversation");
  if (provider === "opencode") return argv.includes("-s") || argv.includes("--session");
  return base(argv[0]) === "codex" && argv[1] === "resume" && argv[2] === id;
}

function localSpace(cwd, locals) {
  return locals.find(({ folder }) => contains(folder, cwd));
}

function projectScope(allSpaces, bySpace, projects) {
  const roots = new Map();
  for (const project of projects) {
    for (const path of project.paths) {
      const root = normalized(path);
      if (root) roots.set(root, project);
    }
  }
  for (const space of allSpaces) {
    const project = bySpace[space.id];
    const root = normalized(project?.checkout || space.folder);
    if (space.machine == null && root && project) roots.set(root, project);
  }
  // Nested repos belong to the deepest matching project, not the outer folder.
  const ordered = [...roots].sort(([a], [b]) => b.length - a.length);
  const projectFor = (cwd) => ordered.find(([root]) => contains(root, cwd))?.[1];
  const space = allSpaces.find((s) => s.active);
  const active = space && (bySpace[space.id] ?? (space.machine == null ? projectFor(space.folder || "") : null));
  return { projectFor, active };
}

function dateLabel(seconds) {
  const date = new Date(seconds * 1000);
  if (!seconds || !Number.isFinite(date.getTime())) return "";
  const day = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  return day(date) === day(new Date()) ? `Today ${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}` : day(date);
}

export class CodexHistory {
  constructor() {
    this.rows = null;
    this.nextCursor = null;
    this.limit = STEP;
    this.openProjects = new Set();
    this.loading = false;
    this.error = false;
  }

  show(cx) {
    if (!this.input) {
      this.input = InputState.new({ placeholder: "Search title or project" });
      this.input.on("change", (_e, cx) => { this.limit = STEP; cx.notify(); });
    }
    if (!this.rows) this.load(cx);
  }

  hide() { this.input?.blur(); }

  load(cx, more = false) {
    if (this.loading || checking() || (more && !this.nextCursor)) return;
    this.loading = true;
    this.error = false;
    const cursor = more ? this.nextCursor : null;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const args = [`${appHome()}/mods/agents-services/history-cli.cjs`];
        if (cursor) args.push(cursor);
        const response = await exec("node", args, { timeout: 15000 });
        if (response.code !== 0) throw new Error("Codex history unavailable");
        const result = JSON.parse(response.stdout);
        const unique = new Map((more ? this.rows ?? [] : []).map((row) => [row.id, row]));
        for (const row of result.rows) unique.set(row.id, row);
        this.rows = [...unique.values()].sort((a, b) => b.updatedAt - a.updatedAt);
        this.nextCursor = result.nextCursor;
        if (more) this.limit += STEP;
      } catch {
        this.error = true;
      } finally {
        this.loading = false;
        cx.notify();
      }
    });
  }

  open(row, locals) {
    const provider = row.provider ?? "codex";
    const id = row.sessionId ?? row.id;
    if (typeof row.cwd !== "string" || !row.cwd.startsWith("/") || !sessionId.test(id)) return;
    const argv = provider === "claude" ? ["claude", "--resume", id]
      : provider === "antigravity" ? ["agy", "--conversation", id]
        : provider === "opencode" ? [row.command || "opencode", "run", "-s", id, "-i"]
          : ["codex", "resume", id];
    const error = { title: `Could not reopen the ${PROVIDER[provider] ?? "session"} session`, body: "Check that the original working folder still exists.", level: "warning" };
    try {
      const shown = new Set(panes().map((p) => p.terminal));
      const live = terminals().find((t) => t.state === "live" && shown.has(t.address) && !t.address.includes("/") &&
        Array.isArray(t.argv) && liveSession(provider, t.argv, id));
      if (live) return run("pane.focus", { terminal: live.address });
      const space = localSpace(row.cwd, locals);
      const args = { folder: row.cwd, argv };
      return space ? run("tab.new", { ...args, space: space.id }) : run("space.new", { ...args, machine: "" });
    } catch {
      notify(error);
    }
  }

  render(t) {
    const allSpaces = spaces();
    const lookup = shared("herdr-devdesk.agentProjects") ?? {};
    const { projectFor, active } = projectScope(allSpaces, lookup, shared("herdr-devdesk.historyProjects") ?? []);
    const locals = allSpaces.filter((s) => s.machine == null && normalized(s.folder))
      .map((s) => ({ ...s, folder: normalized(s.folder) })).sort((a, b) => b.folder.length - a.folder.length);
    const query = this.input.value().trim().toLowerCase().split(/\s+/).filter(Boolean);
    // Scope the list to the sidebar's saved projects and their worktrees.
    // With no saved projects yet, fall back to every folder that has sessions.
    const historyProjects = shared("herdr-devdesk.historyProjects") ?? [];
    const scoped = historyProjects.length > 0;
    const savedRoots = historyProjects
      .flatMap((project) => (project.paths ?? []).map((path) => [normalized(path), project]))
      .sort(([a], [b]) => b.length - a.length);
    const savedFor = (cwd) => savedRoots.find(([root]) => root && contains(root, cwd))?.[1] ?? null;
    const rows = (this.rows ?? []).flatMap((row) => {
      const provider = PROVIDER[row.provider] ?? PROVIDER.codex;
      const saved = row.cwd ? savedFor(row.cwd) : null;
      if (scoped && !saved) return [];
      const project = saved ?? (row.cwd
        ? { key: `folder:${row.cwd}`, name: base(row.cwd) }
        : { key: `provider:${row.provider ?? "codex"}`, name: provider });
      const text = `${row.title} ${project.name} ${provider} ${row.cwd ?? ""}`.toLowerCase();
      return query.every((word) => text.includes(word)) ? [{ row, project }] : [];
    });

    const rowButton = ({ row, project }) => {
      const date = dateLabel(row.updatedAt);
      const provider = PROVIDER[row.provider] ?? PROVIDER.codex;
      const meta = [provider, date].filter(Boolean).join(" · ");
      return Button.new(`history-thread-${row.id}`)
        .w_full().h(48).flex_none().px(8).pl(20).rounded(7).flex().items_center()
        .cursor_pointer().hover((s) => s.bg(t.hover)).tab_index(0)
        .accessibility_label(`Resume ${row.title}, ${provider}, ${project.name}${date ? `, ${date}` : ""}`)
        .tooltip(row.cwd ? `${row.title}\n${row.cwd}` : row.title)
        .on_click(() => this.open(row, locals))
        .child(v_flex().flex_1().min_w(0).gap(3)
          .child(div().min_w(0).truncate().text_size(13).text_color(t.foreground).child(row.title))
          .child(div().text_size(11).text_color(t.muted).child(meta)));
    };
    const groups = new Map();
    for (const entry of rows) {
      const { key, name } = entry.project;
      if (!groups.has(key)) groups.set(key, { name, entries: [] });
      groups.get(key).entries.push(entry);
    }
    if (!this.defaulted) {
      this.defaulted = true;
      if (active) this.openProjects.add(active.key);
    }
    let more = false;
    const visible = [...groups].flatMap(([key, { name, entries }]) => {
      const open = this.openProjects.has(key);
      const count = entries.length;
      if (open && count > this.limit) more = true;
      return [
        Button.new(`history-project-${key}`).w_full().h(32).px(8).gap(7).flex().flex_none().items_center().rounded(6)
          .text_size(12).text_color(t.muted).cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground))
          .tab_index(0).accessibility_label(`${name}, ${count} ${count === 1 ? "session" : "sessions"}, ${open ? "expanded" : "collapsed"}`)
          .on_click((_e, cx) => { if (open) this.openProjects.delete(key); else this.openProjects.add(key); cx.notify(); })
          .child(svg(`mods/workspace-chrome/chevron-${open ? "down" : "right"}.svg`).size(12).flex_none().text_color(t.dim))
          .child(div().flex_1().min_w(0).truncate().child(name))
          .child(div().flex_none().text_size(11).text_color(t.dim).child(String(count))),
        ...(open ? entries.slice(0, this.limit).map(rowButton) : []),
      ];
    });
    return v_flex().flex_1().min_h(0)
      .child(h_flex().h(34).mx(8).mb(5).px(8).gap(7).flex_none().items_center().rounded(6).bg(t.raised)
        .child(svg("mods/herdr-devdesk/icons/search.svg").size(13).flex_none().text_color(t.dim))
        .child(Input.new(this.input).h(32).flex_1().min_w(0).text_size(12).text_color(t.foreground)
          .accessibility_label("Search sessions by title or project")))
      .when(this.error, (el) => el.child(div().px(16).py(8).text_size(12).text_color(t.muted).child("Could not load history. Use Refresh to try again.")))
      .when(!rows.length && !this.error, (el) => el.child(div().px(16).py(8).text_size(12).text_color(t.muted)
        .child(this.loading ? "Loading history…" : query.length ? "No matching sessions. Try a shorter search." : "No saved sessions.")))
      .child(v_flex().id("history-list").flex_1().min_h(0).px(8).overflow_y_scrollbar()
        .children(visible)
        .when(more || Boolean(this.nextCursor), (el) => el.child(Button.new("history-more").h(34).flex_none().w_full().px(8).rounded(6)
          .text_size(12).text_color(t.muted).hover((s) => s.bg(t.hover)).tab_index(0).disabled(this.loading)
          .on_click((_e, cx) => { if (more) { this.limit += STEP; cx.notify(); } else this.load(cx, true); })
          .child(this.loading ? "Loading…" : more ? "Show more sessions" : "Load older sessions"))));
  }
}
