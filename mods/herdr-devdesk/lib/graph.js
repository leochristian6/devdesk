// Commit graph lanes: newest first in, one row of lane segments out.
// `before` is the lanes that arrive from the row above; `edges` leave the node
// at the row's center for each parent. Rendering lives in parts/diff.js.
const COLORS = ["ansi4", "ansi1", "ansi2", "ansi3", "ansi5", "ansi6", "accent"];

export function laneColor(theme, lane) {
  return theme[COLORS[lane % COLORS.length]] ?? theme.accent;
}

function freeLane(lanes, skip) {
  for (let i = 0; i < lanes.length; i++) if (lanes[i] == null && i !== skip) return i;
  lanes.push(null);
  return lanes.length - 1;
}

export function layoutGraph(commits) {
  const lanes = [];
  const rows = [];
  for (const commit of commits) {
    const before = lanes.slice();
    let lane = lanes.indexOf(commit.hash);
    // A ref tip may not be expected by any earlier row: it gets a node with no
    // line from above.
    if (lane < 0) {
      lane = freeLane(lanes, -1);
      lanes[lane] = commit.hash;
    }
    const parents = [...new Set(commit.parents ?? [])];
    lanes[lane] = null;
    const edges = [];
    for (let i = 0; i < parents.length; i++) {
      const parent = parents[i];
      let target = lanes.indexOf(parent);
      if (target < 0) {
        // The first parent keeps the commit's lane; later parents take another
        // free lane so a merge does not look like a straight continuation.
        target = i === 0 ? lane : freeLane(lanes, lane);
        lanes[target] = parent;
      }
      edges.push({ from: lane, to: target });
    }
    let maxLane = lane;
    for (const edge of edges) maxLane = Math.max(maxLane, edge.to);
    for (let i = 0; i < before.length; i++) if (before[i] != null) maxLane = Math.max(maxLane, i);
    rows.push({
      lane,
      before: before.map((hash, i) => (hash == null ? -1 : i)).filter((i) => i >= 0),
      edges,
      maxLane,
    });
  }
  return rows;
}
