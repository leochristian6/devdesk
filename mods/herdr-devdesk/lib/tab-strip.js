// Only group tabs in the view. The app's tab order and split tree stay intact.
export function tabStripItems(tabs, panes) {
  const category = new Map();
  const composerTabs = new Set(), otherTabs = new Set();
  for (const pane of panes) {
    (pane.terminal && pane.app === "composer" ? composerTabs : otherTabs).add(pane.tab);
    if (!pane.terminal || category.get(pane.tab) === "ai") continue;
    category.set(pane.tab, pane.app || pane.status || pane.program?.agent ? "ai" : "terminal");
  }

  const groups = { terminal: [], ai: [], other: [] };
  for (const tab of tabs) {
    const service = composerTabs.has(tab.id) && !otherTabs.has(tab.id);
    // Keep a service with a changed status or a newly mixed tab reachable.
    if (service && tab.settled && tab.status === "working") continue;
    groups[category.get(tab.id) ?? "other"].push({ tab, service: service && tab.status === "working" });
  }

  const items = [];
  for (const group of ["terminal", "ai", "other"]) {
    if (!groups[group].length) continue;
    items.push({ group, count: groups[group].length });
    items.push(...groups[group].map((item) => ({ ...item, group })));
  }
  return items;
}
