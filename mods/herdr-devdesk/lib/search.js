import { exec } from "herdr";

const RESULT_LIMIT = 250;

function matcher(query) {
  return new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "giu");
}

export function textMatches(text, query) {
  if (!query) return [];
  return Array.from(text.matchAll(matcher(query)), (match) => ({ start: match.index, end: match.index + match[0].length }));
}

export function rangeAtLine(text, { line, start, end }) {
  let offset = 0;
  for (let row = 1; row < line; row++) {
    const newline = text.indexOf("\n", offset);
    if (newline === -1) return null;
    offset = newline + 1;
  }
  const newline = text.indexOf("\n", offset);
  const limit = newline === -1 ? text.length : newline;
  return { start: Math.min(offset + start, limit), end: Math.min(offset + end, limit) };
}

export function searchLocation(row, query) {
  const match = matcher(query).exec(row.text);
  const start = match?.index ?? 0;
  return { line: row.line, start, end: start + (match?.[0].length ?? 0) };
}

export function searchExcerpt(text, query) {
  const match = matcher(query).exec(text);
  if (!match) return { before: text.trimStart().slice(0, 170), match: "", after: "" };
  const start = Math.max(0, match.index - 55), end = match.index + match[0].length;
  return {
    before: (start ? "…" : "") + text.slice(start, match.index).trimStart(),
    match: match[0],
    after: text.slice(end, end + 100) + (text.length > end + 100 ? "…" : ""),
  };
}

export async function findSearchRoot(cwd, on) {
  const result = await exec("git", ["rev-parse", "--show-toplevel"], { cwd, on });
  return { root: result.code === 0 ? result.stdout.trimEnd() : cwd, on, inRepo: result.code === 0 };
}

export async function searchProject(query, { root, on, inRepo }) {
  const scope = inRepo ? ["--untracked", "--full-name"] : ["--no-index"];
  const result = await exec("git", ["--no-optional-locks", "-c", "grep.column=false", "grep", ...scope,
    "--exclude-standard", "--no-color", "-n", "-z", "-I", "-F", "-i", "-e", query, "--"], { cwd: root, on });
  if (result.code > 1) throw new Error(result.stderr.trim() || "git grep failed");

  const rows = [];
  const records = /([^\0]+)\0(\d+)\0([^\n]*)\n/gy;
  for (const [, path, line, text] of result.stdout.matchAll(records)) {
    if (rows.length === RESULT_LIMIT) return { rows, limited: true };
    rows.push({ path, line: Number(line), text: text.replace(/\r$/, "") });
  }
  return { rows, limited: false };
}
