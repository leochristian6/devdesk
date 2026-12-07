import test from "node:test";
import assert from "node:assert/strict";
import { ago, lineAt, parseBlame } from "./blame.js";

test("lineAt counts from one and ignores text after the cursor", () => {
  const text = "one\ntwo\nthree";
  assert.equal(lineAt(text, 0), 1);
  assert.equal(lineAt(text, 4), 2);
  assert.equal(lineAt(text, 8), 3);
  assert.equal(lineAt(text, 8), 3);
  assert.equal(lineAt(text, 3), 1);
});

test("ago formats common spans", () => {
  const now = 1_700_000_000_000;
  assert.equal(ago(now / 1000 - 10, now), "now");
  assert.equal(ago(now / 1000 - 120, now), "2m ago");
  assert.equal(ago(now / 1000 - 7200, now), "2h ago");
  assert.equal(ago(now / 1000 - 172800, now), "2d ago");
});

test("parseBlame reads the author, time, summary and short hash", () => {
  const out = [
    "abcdef0123456789abcdef0123456789abcdef01 7 7 1",
    "author Ada Lovelace",
    "author-mail <ada@example.com>",
    "author-time 1700000000",
    "author-tz +0000",
    "committer Ada Lovelace",
    "committer-mail <ada@example.com>",
    "committer-time 1700000000",
    "committer-tz +0000",
    "summary Fix the parser",
    "filename src/app.js",
    "\tconst answer = 42;",
  ].join("\n");
  const info = parseBlame(out, 1_700_000_000_000);
  assert.deepEqual(info, { hash: "abcdef0", author: "Ada Lovelace", when: "now", summary: "Fix the parser" });
});

test("parseBlame tolerates an empty or failed output", () => {
  assert.deepEqual(parseBlame("", 0), { hash: "", author: "Unknown", when: "", summary: "" });
});
