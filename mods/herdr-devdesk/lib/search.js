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
