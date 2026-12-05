# Herdr Devdesk

A project-centered Herdr workspace that keeps saved projects and their Git worktree profiles on the left, a terminal and file/changes tools in the middle, and agent, service, and session-history views on the right.

![Herdr Devdesk](preview.png)

## What you see

- A 250 px left sidebar with the Herdr/2Code brand header and the saved project list. Expanding a project shows its main checkout and Git worktree profiles. The header is 52 px tall.
- A 52 px top bar above the workspace. It shows the selected repository, current branch, file/changes panel controls, and repository actions.
- A 260 px stack beside the terminal, with Files and Changes views.
- A 34 px terminal tab strip over the active Herdr tab and its terminal panes.
- A 250 px Agents and Services sidebar on the right. Its panels are Agents, Services, and Codex History.
- JetBrains Mono at 13 px, 8 by 10 px terminal padding, and the bundled 2Code light/dark themes. The layout hides the system title bar and leaves space for macOS window controls.

## How it behaves

- Select a project to open its active profile. Expand it to select an existing space or open a main/worktree checkout; project and profile context menus provide related actions.
- Files and Changes switch in the top bar. Files browses the selected repository; Changes shows its Git state and opens diffs and review actions. File and terminal tabs share the center workspace.
- Agents can be sorted by priority or grouped by space. Status sections are Needs you (blocked), Done, Working, and Idle; pinned agents remain at the top. Clicking an agent focuses its terminal.
- Services shows Composer processes reported as agents, with Running, Needs you, or Stopped status.
- History lists local Codex sessions. Selecting a session reopens or focuses it; the panel can load messages when opened.
- Notifications remain in Herdr. On macOS, the custom toast can also send a generic system notification for an agent that needs attention while the app is in the background.

## Built from

- layouts/herdr-devdesk.json defines the 250 px project sidebar, 52 px header/top bar, 260 px Files/Changes stack, 34 px tab strip, terminal area, and 250 px Agents and Services pane.
- mods/herdr-devdesk is the renamed local 2Code project/worktree, Files, Changes, and tab mod. It uses Herdr project, space, pane, Git, editor, theme, and file APIs. Its Files and Changes implementations retain the supplied Herdr Apache-2.0 notice.
- mods/2code provides the brand header and editor-related overlays.
- mods/agents-services supplies the Agents, Services, Codex History, and subagent views. Its local Node helpers query Codex's app server and read local metadata when those views are used.
- mods/native-agent-toast replaces the layout's toast presentation and uses terminal-notifier on supported macOS setups.
- themes/2code-light.json and themes/2code-dark.json provide the included terminal and interface palettes. Other visual assets retain their accompanying Lucide ISC and Material Icon Theme MIT notices.
- The layout uses Herdr's built-in workspace-chrome icons. Git and gh are used for repository state and pull-request status; Node and Codex are used for the optional history/subagent features.

## Watch out

- The sidebar panels need enough window width to remain comfortable; their starting widths are 250 px and 260 px. The split panes remain resizable.
- Pull-request status requires GitHub's gh CLI to be installed and authenticated. Without it, the rest of the layout still works.
- Codex History requires the Codex CLI/app server. Reading subagent metadata is macOS-oriented because its helper uses lsof and Node's SQLite support. These optional views may be unavailable on other setups.
- The system notification path is macOS-specific. Other platforms continue to use Herdr's in-app toast.
- Mods can run programs and read the selected project's files. Review them and the privacy notes in README.md before installing.
- The preview is the generic 2Code sample image, not a capture of a live personal workspace.

## Done when

- Herdr accepts each included mod with herdr-app check.
- Herdr lists Herdr Devdesk as a layout and renders the project/worktree sidebar, Files/Changes stack, terminal, and right-hand panels.
- Selecting Agents, Services, and History displays their corresponding views; priority and grouped-by-space sorting are available in Agents.
- The bundled light and dark themes both load, and a missing gh or terminal-notifier does not prevent the main workspace from rendering.
