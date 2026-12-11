# Herdr Devdesk

A project-centered Herdr layout for working across repositories, Git worktrees, coding agents, and terminal sessions.

![Herdr Devdesk preview](preview.png)

## What is included

- The Herdr Devdesk layout and its light and dark themes.
- The Herdr Devdesk project/worktree, Files, Changes, and tab panels.
- A commit graph in the Changes dialog's Graph tab: lanes, branches, tags, and remotes across all branches; select a commit to see its files and diff.
- A file editor with syntax highlighting, cmd-s / ctrl-s save, and current-line git blame (author, relative time, commit) in the editor footer.
- Required Herdr Devdesk, Agents and Services, and native toast mods.
- Original attribution and third-party license notices that accompanied the source mods.
- A Herdr recipe describing the layout so it can be rebuilt or adapted.

## Install

Copy the contents of this repository into your Herdr app home, keeping the folder names:

- Copy layouts/herdr-devdesk.json and layouts/herdr-devdesk.png into the app home's layouts folder.
- Copy each folder in mods into the app home's mods folder.
- Copy both JSON files in themes into the app home's themes folder.
- Merge the sections in keys.json into the app home's keys.json — do **not** overwrite the file, because Herdr does not fall back to default keybindings when keys.json is edited (overwriting it removes terminal shortcuts such as cmd-v paste and cmd-c copy). This adds `layout:herdr-devdesk` and `mod:herdr-devdesk` bindings for cmd-s / ctrl-s to save, cmd-f / ctrl-f to find (opens the editor's find bar in a file tab, or runs the terminal's search in a terminal tab), and cmd-shift-f / ctrl-shift-f to search the whole project, without altering other shortcuts. One exception: if your `global` section binds `cmd-f` (the default `terminal.search`), move it to the `terminal` section — a global binding also becomes a macOS menu shortcut, which swallows cmd-f before layout and mod bindings see it.
- In Herdr, select Herdr Devdesk from the layout picker.

On macOS and Linux the default app home is usually ~/.config/herdr-app. Use your configured Herdr app home on other setups. Check for existing folders before copying; do not overwrite a mod that you have already customized.

The layout uses Herdr's built-in workspace-chrome assets. It also needs Git and Node. GitHub pull-request status uses the local gh CLI and its existing authentication when available.

## Privacy and runtime behavior

Herdr mods are trusted JavaScript and can use Herdr's host commands. Review the source before installing it.

- The project panels inspect the selected repository and run Git commands to show files, changes, branches, and worktrees. The top bar may call gh pr list for the selected branch; GitHub access uses your own gh login.
- Agents and Services can run Node helpers. Its History panel reads local session titles and folders for the saved projects from the Codex app server, Claude Code transcripts, Antigravity conversations, and OpenCode's database. Subagent details use the same local metadata. These features read your machine's existing agent data; no session data is included in this repository.
- The native toast mod calls terminal-notifier on macOS only, when Herdr is in the background and an agent notification needs attention. It sends a generic message; Herdr's in-app toast remains available if terminal-notifier is missing.
- Local editor caches, generated view images, workspace selection, and Herdr state files are not included.

## Attribution and licensing

The package retains the source notices and bundled licenses for Herdr-derived Files and Changes code (Apache-2.0), Lucide icons (ISC), and Material Icon Theme assets (MIT). See the notices in mods/herdr-devdesk and its icons folders.

There is no repository-wide license yet. Keep the included notices intact and choose a license for the original project files before inviting others to reuse them.

## Herdr gallery

After publishing this repository publicly, add the GitHub topic herdr-layout so Herdr can discover it. Suggested repository description: “A project-focused Herdr workspace for grouped projects, Git worktrees, coding agents, and terminals.”
