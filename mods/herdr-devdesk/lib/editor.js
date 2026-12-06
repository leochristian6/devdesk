// Files open as tabs, beside the terminals, as in Herdr Devdesk: each file is a Herdr
// tab whose only pane is the `editor` part. Herdr keeps those tabs (and their
// props) with the space, so open files come back after a restart.
// shared "herdr-devdesk.editors": { [tabId]: { path, on, root } } maps tabs to files, and
// shared "herdr-devdesk.dirty": { [fileKey]: true } marks unsaved ones.
import { spaces, run, shared, setShared } from "herdr";

export const fileKey = (path, on) => `${on ?? ""}:${path}`;
export const baseName = (path) => path.split(/[\\/]/).pop() || path;

export function editorTabs() {
  const v = shared("herdr-devdesk.editors");
  return v && typeof v === "object" ? v : {};
}

export function editorOf(tabId) {
  return editorTabs()[tabId] ?? null;
}

export function isDirty(path, on) {
  return Boolean((shared("herdr-devdesk.dirty") ?? {})[fileKey(path, on)]);
}

export function setDirty(path, on, dirty) {
  const all = { ...(shared("herdr-devdesk.dirty") ?? {}) }, key = fileKey(path, on);
  if (Boolean(all[key]) === dirty) return;
  if (dirty) all[key] = true; else delete all[key];
  setShared("herdr-devdesk.dirty", all);
}

// Forgets tabs that no longer exist.
export function pruneEditors() {
  const live = new Set(spaces().flatMap((s) => s.tabs.map((t) => t.id)));
  const all = editorTabs(), kept = Object.fromEntries(Object.entries(all).filter(([id]) => live.has(id)));
  if (Object.keys(kept).length !== Object.keys(all).length) setShared("herdr-devdesk.editors", kept);
}

// Shows a file: its tab if one is open in the space, else a new tab.
export async function openFile(cx, { space, path, on = null, root, location = null }) {
  const s = spaces().find((x) => x.id === space) ?? spaces().find((x) => x.active);
  if (!s) return;
  const mine = new Set(s.tabs.map((t) => t.id));
  const open = Object.entries(editorTabs()).find(([id, e]) => mine.has(id) && e.path === path && (e.on ?? null) === (on ?? null));
  if (open) {
    run("tab.select", { id: open[0] });
    if (location) requestEditor(path, on, "reveal", { tab: open[0], location });
    return;
  }
  run("tab.new", { space: s.id, name: baseName(path), mod: "herdr-devdesk", props: { part: "editor", path, on, root, location } });
  for (let i = 0; i < 40; i++) {
    const tab = spaces().find((x) => x.id === s.id)?.tabs.find((t) => !mine.has(t.id));
    if (tab) { setShared("herdr-devdesk.editors", { ...editorTabs(), [tab.id]: { path, on, root } }); return; }
    await cx.sleep(50);
  }
}

// Asks the shown editor to handle an action after the tab receives focus.
export function requestEditor(path, on, action, details = {}) {
  setShared("herdr-devdesk.editorRequest", { key: fileKey(path, on), action, ...details, nonce: Date.now() + Math.random() });
}
