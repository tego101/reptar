export type Backlink = { path: string; name: string; snippet: string };

const LINK = /\[\[([^[\]|\n]+?)(\\?\|[^[\]\n]*)?\]\]/g;
const CODE = /(^|\n)[ \t>]*(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:\n[ \t>]*\2[^\n]*|$)|(`+)[^`\n](?:[^\n]*?[^`\n])?\3(?!`)/g;
const maskCode = (text: string) => text.replace(CODE, (m) => m.replace(/[^\n]/g, " "));
const fold = (s: string) => s.normalize().toLowerCase();
const bare = (path: string) => path.replace(/\.md$/i, "");
const dirOf = (path: string) => (path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "");
export const noteName = (path: string) => bare(path.slice(path.lastIndexOf("/") + 1));
export const wikiLabel = (ref: string, alias?: string | null) => alias || (ref.startsWith("#") ? ref.slice(1) : ref);

export function findNote(ref: string, paths: string[], from: string): { path: string | null; heading: string } {
  const look = (raw: string) => {
    const want = bare(raw.trim().replace(/^\/+/, "")), key = fold(want);
    if (!key) return null;
    const rank = (p: string) => { const b = bare(p); return [b === want ? 0 : 1, fold(b) === key ? 0 : 1, dirOf(p) === dirOf(from) ? 0 : 1, p.split("/").length]; };
    return paths.filter((p) => { const k = fold(bare(p)); return k === key || k.endsWith("/" + key); })
      .map((p) => ({ p, r: rank(p) }))
      .sort((a, b) => { for (let i = 0; i < 4; i++) if (a.r[i] !== b.r[i]) return a.r[i] - b.r[i]; return a.p < b.p ? -1 : 1; })[0]?.p ?? null;
  };
  const whole = look(ref), at = ref.indexOf("#");
  if (whole || at < 0) return { path: whole, heading: "" };
  return { path: at === 0 ? from : look(ref.slice(0, at)), heading: ref.slice(at + 1).trim() };
}
export const linkable = (path: string) => !/[[\]|]/.test(path);
export function refTo(path: string, paths: string[], from: string) {
  const name = noteName(path), alone = paths.filter((p) => fold(noteName(p)) === fold(name)).length === 1;
  return alone && findNote(name, paths, from).path === path ? name : bare(path);
}

export function mapWiki(text: string, change: (ref: string) => string | null): string {
  let out = "", at = 0;
  for (const m of maskCode(text).matchAll(LINK)) {
    const next = change(m[1]);
    if (next === null) continue;
    out += text.slice(at, m.index) + `[[${next}${m[2] ?? ""}]]`;
    at = m.index + m[0].length;
  }
  return out + text.slice(at);
}

function resolveUrl(url: string, from: string): string | null {
  if (/^([a-z][a-z0-9+.-]*:|[/#?])/i.test(url)) return null;
  let rel = url.replace(/[?#][\s\S]*$/, "");
  try { rel = decodeURIComponent(rel); } catch {}
  const out = dirOf(from).split("/").filter(Boolean);
  for (const part of rel.split("/")) { if (part === "..") out.pop(); else if (part && part !== ".") out.push(part); }
  return out.join("/");
}
function excerpt(text: string, at: number) {
  const start = text.lastIndexOf("\n", at - 1) + 1, end = text.indexOf("\n", at);
  const line = text.slice(start, end < 0 ? undefined : end)
    .replace(LINK, (_m, ref: string, alias?: string) => wikiLabel(ref, alias?.replace(/^\\?\|/, "")))
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/^\s*(?:#{1,6}\s+|>\s*|[-*+]\s+(?:\[[ xX]\]\s+)?|\d+[.)]\s+)/, "").replace(/[*`~]/g, "").trim();
  return line.length > 180 ? line.slice(0, 180).replace(/\s+\S*$/, "") + "…" : line;
}
export function mentionOf(text: string, from: string, target: string, paths: string[]): string | null {
  const masked = maskCode(text);
  for (const m of masked.matchAll(LINK)) if (findNote(m[1], paths, from).path === target) return excerpt(text, m.index);
  for (const m of masked.matchAll(/\]\(\s*(<[^>\n]+>|[^)\s]+)/g))
    if (resolveUrl(m[1].replace(/^<|>$/g, ""), from) === target) return excerpt(text, m.index);
  return null;
}
