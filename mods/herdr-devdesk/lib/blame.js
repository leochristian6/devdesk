// The last commit that touched one line: `git blame --line-porcelain -L n,n`.
// Used by the editor's current-line blame strip.

// 1-based line for a UTF-16 cursor offset.
export function lineAt(text, offset) {
  let line = 1;
  for (let i = 0; i < offset && i < text.length; i++) if (text.charCodeAt(i) === 10) line++;
  return line;
}

export function ago(seconds, now = Date.now()) {
  if (!Number.isFinite(seconds)) return "";
  const diff = Math.max(0, Math.floor(now / 1000 - seconds));
  if (diff < 60) return "now";
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
  if (diff < 604800) return `${Math.floor(diff / 86400)}d ago`;
  if (diff < 2592000) return `${Math.floor(diff / 604800)}w ago`;
  if (diff < 31536000) return `${Math.floor(diff / 2592000)}mo ago`;
  return `${Math.floor(diff / 31536000)}y ago`;
}

export function parseBlame(out, now = Date.now()) {
  const lines = out.split("\n");
  const hash = (lines[0] ?? "").split(" ")[0] ?? "";
  const meta = {};
  for (const line of lines.slice(1)) {
    if (line.startsWith("\t")) break;
    const at = line.indexOf(" ");
    if (at > 0) meta[line.slice(0, at)] = line.slice(at + 1);
  }
  return {
    hash: hash.slice(0, 7),
    author: meta.author || "Unknown",
    when: ago(Number(meta["author-time"]), now),
    summary: meta.summary || "",
  };
}

export async function blameLine(path, on, line) {
  // Imported here so the pure parsers can be tested without Herdr's runtime.
  const { git, READ } = await import("./git.js");
  const cut = path.lastIndexOf("/");
  const dir = cut > 0 ? path.slice(0, cut) : ".";
  const file = path.slice(cut + 1);
  const r = await git(dir, [...READ, "blame", "--line-porcelain", "-L", `${line},${line}`, "--", file], on);
  return r.ok ? parseBlame(r.out) : null;
}
