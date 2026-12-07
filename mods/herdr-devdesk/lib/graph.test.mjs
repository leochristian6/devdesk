import test from "node:test";
import assert from "node:assert/strict";
import { layoutGraph } from "./graph.js";

const h = (hash, ...parents) => ({ hash, parents });
const shape = (rows) => rows.map((r) => ({ lane: r.lane, before: r.before, edges: r.edges, maxLane: r.maxLane }));

test("linear history stays in one lane", () => {
  assert.deepEqual(shape(layoutGraph([h("c", "b"), h("b", "a"), h("a")])), [
    { lane: 0, before: [], edges: [{ from: 0, to: 0 }], maxLane: 0 },
    { lane: 0, before: [0], edges: [{ from: 0, to: 0 }], maxLane: 0 },
    { lane: 0, before: [0], edges: [], maxLane: 0 },
  ]);
});

test("a fork keeps new tips off the existing lane", () => {
  assert.deepEqual(shape(layoutGraph([h("c", "b"), h("d", "b"), h("b", "a"), h("a")])), [
    { lane: 0, before: [], edges: [{ from: 0, to: 0 }], maxLane: 0 },
    { lane: 1, before: [0], edges: [{ from: 1, to: 0 }], maxLane: 1 },
    { lane: 0, before: [0], edges: [{ from: 0, to: 0 }], maxLane: 0 },
    { lane: 0, before: [0], edges: [], maxLane: 0 },
  ]);
});

test("a merge gives each parent a lane and rejoins the shared parent", () => {
  assert.deepEqual(shape(layoutGraph([h("m", "a", "b"), h("a", "r"), h("b", "r"), h("r")])), [
    { lane: 0, before: [], edges: [{ from: 0, to: 0 }, { from: 0, to: 1 }], maxLane: 1 },
    { lane: 0, before: [0, 1], edges: [{ from: 0, to: 0 }], maxLane: 1 },
    { lane: 1, before: [0, 1], edges: [{ from: 1, to: 0 }], maxLane: 1 },
    { lane: 0, before: [0], edges: [], maxLane: 0 },
  ]);
});

test("a first parent that already has a lane merges instead of duplicating it", () => {
  assert.deepEqual(shape(layoutGraph([h("c", "a"), h("m", "a", "b"), h("a"), h("b")])), [
    { lane: 0, before: [], edges: [{ from: 0, to: 0 }], maxLane: 0 },
    { lane: 1, before: [0], edges: [{ from: 1, to: 0 }, { from: 1, to: 2 }], maxLane: 2 },
    { lane: 0, before: [0, 2], edges: [], maxLane: 2 },
    { lane: 2, before: [2], edges: [], maxLane: 2 },
  ]);
});

test("a new ref tip has no phantom line from above", () => {
  const rows = layoutGraph([h("tip"), h("other", "base"), h("base")]);
  assert.deepEqual(rows[0].before, []);
  assert.deepEqual(rows[0].edges, []);
  assert.deepEqual(rows[1].before, []);
  assert.equal(rows[1].lane, 0);
});
