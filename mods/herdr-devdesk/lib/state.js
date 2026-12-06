import { shared, setShared } from "herdr";

const KEYS = ["locale", "projects", "editors", "dirty", "editorRequest", "filesRefresh", "agentProjects", "historyProjects", "review", "diffPick"];

export function migrateSharedState() {
  for (const key of KEYS) {
    const currentName = "herdr-devdesk." + key;
    if (shared(currentName) !== undefined && shared(currentName) !== null) continue;
    const previous = shared("2code." + key);
    if (previous !== undefined && previous !== null) setShared(currentName, previous);
  }
}
