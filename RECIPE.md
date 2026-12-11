# Herdr Devdesk

A project-centered Herdr workspace that keeps saved projects and their Git worktree profiles on the left, a terminal and file/changes tools in the middle, and agent, service, and session-history views on the right.

![Herdr Devdesk](preview.png)

## What you see

- A 250 px left sidebar with the Herdr Devdesk brand header and the saved project list. Expanding a project shows its main checkout and Git worktree profiles. The header is 52 px tall.
- A 52 px top bar above the workspace. It shows the selected repository, current branch, file/changes panel controls, and repository actions.
- A 260 px stack beside the terminal, with Files and Changes views.
- A 34 px terminal tab strip over the active Herdr tab and its terminal panes.
- A 250 px Agents and Services sidebar on the right. Its panels are Agents, Services, and Codex History.
- JetBrains Mono at 13 px, 8 by 10 px terminal padding, and the bundled Herdr Devdesk light/dark themes. The layout hides the system title bar and leaves space for macOS window controls.

## How it behaves

- Select a project to open its active profile. Expand it to select an existing space or open a main/worktree checkout; project and profile context menus provide related actions.
- Files and Changes switch in the top bar. Files browses the selected repository; Changes shows its Git state and opens diffs and review actions. The top bar's commit-graph button opens the Graph tab, which draws lanes for every branch, tag, and remote; selecting a commit shows its files and diff. File and terminal tabs share the center workspace.
- In a file tab, cmd-s / ctrl-s saves the editor (keys.json binds `herdr-devdesk.save`). Unsaved edits show a dot; saving writes the file and clears it.
- Search: cmd-f / ctrl-f opens a find bar in the file editor with match count, previous/next, Enter/Shift-Enter, and Escape to close. The binding lives in `layout:herdr-devdesk` in keys.json (`herdr-devdesk.findInFile`), so it overrides Herdr's global cmd-f only while this layout is active; the always-shown tab strip receives that command and routes it — a focused file tab asks its editor through shared state (`editorRequest`), a terminal tab runs `terminal.search`. Request actions have to be deferred (timer) because `handleRequest` runs during render and `cx.notify()` is not allowed there. cmd-shift-f / ctrl-shift-f (`herdr-devdesk.projectSearch`, also in `layout:herdr-devdesk`) opens project search over everything git tracks (plus untracked files), reachable from the top bar's search button too; Enter opens the hit at its line, arrow keys move through results, Escape closes.
- `mod.json` sets `"focusable": true` and main.js forwards the `"focus"` command to the part, so a focused mod pane accepts raw keys (Escape closes the editor's find bar); key-shortcut presses reach the mod through keys.json and `nextCommand()`.
- The file editor's footer shows the last commit for the line under the cursor: author, relative time, short hash, and summary. It refreshes as the cursor moves and uses `git blame` on the file's folder, so it works on remote machines too.
- Agents can be sorted by priority or grouped by space. Status sections are Needs you (blocked), Done, Working, and Idle; pinned agents remain at the top. Clicking an agent focuses its terminal.
- Services shows Composer processes reported as agents, with Running, Needs you, or Stopped status.
- History lists local Codex, Claude Code, Antigravity, and OpenCode sessions for the saved projects and their worktrees. Selecting a session reopens it in its agent.
- Notifications remain in Herdr. On macOS, the custom toast can also send a generic system notification for an agent that needs attention while the app is in the background.

## Built from

- layouts/herdr-devdesk.json defines the 250 px project sidebar, 52 px header/top bar, 260 px Files/Changes stack, 34 px tab strip, terminal area, and 250 px Agents and Services pane.
- mods/herdr-devdesk provides the Devdesk header, project/worktree sidebar, Files, Changes, tabs, and editor overlays. It uses Herdr project, space, pane, Git, editor, theme, and file APIs. Its Files and Changes implementations retain the supplied Herdr Apache-2.0 notice.
- mods/agents-services supplies the Agents, Services, Codex History, and subagent views. Its local Node helpers query Codex's app server and read local metadata when those views are used.
- mods/native-agent-toast replaces the layout's toast presentation and uses terminal-notifier on supported macOS setups.
- themes/herdr-devdesk-light.json and themes/herdr-devdesk-dark.json provide the included terminal and interface palettes. Other visual assets retain their accompanying Lucide ISC and Material Icon Theme MIT notices.
- The layout uses Herdr's built-in workspace-chrome icons. Git and gh are used for repository state and pull-request status; Node and Codex are used for the optional history/subagent features.

## Watch out

- The sidebar panels need enough window width to remain comfortable; their starting widths are 250 px and 260 px. The split panes remain resizable.
- Pull-request status requires GitHub's gh CLI to be installed and authenticated. Without it, the rest of the layout still works.
- Codex History requires the Codex CLI/app server. Reading subagent metadata is macOS-oriented because its helper uses lsof and Node's SQLite support. These optional views may be unavailable on other setups.
- The system notification path is macOS-specific. Other platforms continue to use Herdr's in-app toast.
- Mods can run programs and read the selected project's files. Review them and the privacy notes in README.md before installing.

## Done when

- Herdr accepts each included mod with herdr-app check.
- Herdr lists Herdr Devdesk as a layout and renders the project/worktree sidebar, Files/Changes stack, terminal, and right-hand panels.
- Selecting Agents, Services, and History displays their corresponding views; priority and grouped-by-space sorting are available in Agents.
- The bundled light and dark themes both load, and a missing gh or terminal-notifier does not prevent the main workspace from rendering.
