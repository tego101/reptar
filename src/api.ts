import { Backlink, mentionOf, noteName } from "./wiki";
import { cacheDel, cacheGet, cacheKeys, cachePut, discard, enqueue, flushQueue, getState, markOffline, Queued, queueAll, queueGet, relocate, startSync, syncAndLocate } from "./offline";

export type Root = { id: string; name: string; path: string; exists: boolean };
export type TreeNode = { name: string; path: string; type: "folder" | "note"; mtime?: number; pos?: number; children?: TreeNode[] };
export type NoteInfo = { root: string; rootName: string; path: string; name: string; mtime: number; snippet: string; tags: string[] };
export type TrashItem = { id: string; root: string; rootName: string; path: string; name: string; type: "note" | "folder" | "file"; deletedAt: number };
export type Overview = {
  tags: { tag: string; count: number }[];
  recent: NoteInfo[]; pinned: NoteInfo[]; total: number;
  stats: { root: string; name: string; path: string; missing?: boolean; notes: number; folders: { path: string; name: string; notes: number }[] }[];
};
export type FsListing = { path: string; parent: string | null; dirs: { name: string; md: number }[]; files: { name: string; md: boolean }[] };
export type R2Settings = { source: "app" | "env" | null; configured: boolean; accountId: string; accessKeyId: string; bucket: string; publicUrl: string; prefix: string; endpoint: string; hasSecret: boolean };
export type R2Form = Omit<R2Settings, "source" | "configured" | "hasSecret"> & { secretAccessKey: string };
export type AppConfig = { r2: boolean; home: string; defaultNotesDir: string };

const offlineError = () => Object.assign(new Error("You're offline — this needs a connection to your Reptar server."), { offline: true });
async function req<T>(url: string, init?: RequestInit): Promise<T> {
  let res: Response;
  const ms = init?.body instanceof FormData || url === "/api/assets/upload" ? 600000 : getState().offline ? 3000 : 15000;
  try { res = await fetch(url, { ...init, signal: AbortSignal.timeout(ms) }); }
  catch { markOffline(true); throw offlineError(); }
  if (res.status >= 502 && res.status <= 504) { markOffline(true); throw offlineError(); } // proxy (tailscale serve) is up, Reptar isn't
  markOffline(false);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || res.statusText), { status: res.status, data });
  return data as T;
}
async function cached<T>(key: string, f: () => Promise<T>): Promise<T> {
  const have = await cacheGet<T>(key);
  if (have !== undefined && getState().offline) return have;
  let late = false;
  const net = f().then((v) => {
    void cachePut(key, v);
    if (late && !key.startsWith("file:") && JSON.stringify(v) !== JSON.stringify(have)) window.dispatchEvent(new Event("reptar:online"));
    return v;
  });
  if (have === undefined) return net;
  let t: ReturnType<typeof setTimeout> | undefined;
  const slow = new Promise<T>((res) => { t = setTimeout(() => { late = true; res(have); }, 2500); });
  return Promise.race([net.catch((e) => { if (e.offline) return have; throw e; }), slow]).finally(() => clearTimeout(t));
}

const baseName = (path: string) => path.split("/").pop()!.replace(/\.md$/i, "");
const cleanName = (n: string) => { const s = n.replace(/[\\/\0]/g, "-").trim(); if (!s || s.startsWith(".")) throw new Error("Invalid name"); return s; };
function withLocal(tree: TreeNode[], local: Queued[]): TreeNode[] {
  if (!local.length) return tree;
  const out = structuredClone(tree);
  for (const q of local) {
    let at = out;
    for (const part of dirname(q.path).split("/").filter(Boolean)) at = at.find((n) => n.type === "folder" && n.name === part)?.children ?? at;
    if (!at.some((n) => n.path === q.path)) at.push({ name: baseName(q.path), path: q.path, type: "note", mtime: q.at });
  }
  return out;
}
const localNotes = async (root?: string) => (await queueAll()).filter((q) => q.create && (!root || q.root === root));
async function freePath(root: string, parent: string, name: string) {
  const taken = new Set<string>();
  const walk = (ns: TreeNode[]) => ns.forEach((n) => { taken.add(n.path.toLowerCase()); walk(n.children ?? []); });
  walk(withLocal((await cacheGet<TreeNode[]>(`tree:${root}`)) ?? [], await localNotes(root)));
  const base = (parent ? parent + "/" : "") + cleanName(name).replace(/\.md$/i, "");
  for (let i = 0; ; i++) { const p = `${base}${i ? " " + i : ""}.md`; if (!taken.has(p.toLowerCase())) return p; }
}
async function locate(root: string, path: string) {
  const now = !getState().offline && (await queueGet(root, path)) ? await syncAndLocate(root, path) : path, q = await queueGet(root, now);
  return { path: now, local: q?.create ? q : null };
}
const localTrash = new Map<string, Queued>();
const FM = /^\uFEFF?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/;
function parseLocal(content: string) {
  const m = content.match(FM);
  const body = m ? content.slice(m[0].length) : content;
  let tags: string[] = [];
  if (m) {
    const inline = m[1].match(/^tags:\s*\[(.*)\]\s*$/m);
    if (inline) tags = inline[1].split(",").map((t) => t.trim().replace(/^["']|["']$/g, "")).filter(Boolean);
    else {
      const block = m[1].match(/^tags:\s*\r?\n((?:\s*-\s*.+\r?\n?)+)/m);
      if (block) tags = [...block[1].matchAll(/^\s*-\s*(.+)/gm)].map((x) => x[1].trim().replace(/^["']|["']$/g, "")).filter(Boolean);
      else {
        const single = m[1].match(/^tags:\s*([^\[\r\n#]+?)\s*$/m);
        if (single) { const v = single[1].trim().replace(/^["']|["']$/g, ""); if (v) tags = [v]; }
      }
    }
  }
  const plain = body
    .replace(/^\s*#\s+.*(?:\r?\n|$)/, "")
    .replace(/```[\s\S]*?```/g, " ").replace(/!\[[^\]]*\]\([^)]*\)/g, " ").replace(/\[\[(?:[^[\]|\n]*\|)?([^[\]|\n]*)\]\]/g, "$1").replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^\s*\|?[\s:|-]+\|?\s*$/gm, " ")
    .replace(/^\s*(?:#{1,6}\s+|>\s*|[-*+]\s+(?:\[[ xX]\]\s+)?|\d+[.)]\s+)/gm, "")
    .replace(/\|/g, " ").replace(/[*_`~]/g, "").replace(/\s+/g, " ").trim();
  return { plain, tags };
}
async function info(root: string, path: string, content: string, mtime: number, names: Record<string, string>): Promise<NoteInfo> {
  const { plain, tags } = parseLocal(content);
  const snippet = plain.length <= 220 ? plain : plain.slice(0, 220).replace(/\s+\S*$/, "") + "…";
  return { root, rootName: names[root] ?? "", path, name: baseName(path), mtime, snippet, tags };
}
async function storedNotes(only?: string) {
  const notes = new Map<string, { root: string; path: string; content: string; mtime: number }>();
  for (const k of await cacheKeys()) {
    if (!k.startsWith(only ? `file:${only}:` : "file:")) continue;
    const [, root, ...rest] = k.split(":"), f = await cacheGet<{ content: string; mtime: number }>(k);
    if (f) notes.set(k, { root, path: rest.join(":"), ...f });
  }
  for (const e of await queueAll()) if (!only || e.root === only) notes.set(`file:${e.root}:${e.path}`, { root: e.root, path: e.path, content: e.content, mtime: e.at });
  return [...notes.values()];
}
const rootNames = async () => Object.fromEntries(((await cacheGet<Root[]>("roots")) ?? []).map((r) => [r.id, r.name])) as Record<string, string>;
const json = (method: string, body: unknown): RequestInit => ({
  method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
});
const qs = (o: Record<string, string>) => new URLSearchParams(o).toString();

const rawWrite = (root: string, path: string, content: string, baseMtime?: number, force = false) =>
  req<{ ok: boolean; mtime: number }>("/api/file", json("PUT", { root, path, content, baseMtime, force }));

const rawRead = (root: string, path: string) => req<{ content: string; mtime: number }>(`/api/file?${qs({ root, path })}`);

export const assetUrl = (root: string, rel: string) => `/api/asset?${new URLSearchParams({ root, path: rel })}`;

export const api = {
  overview: async () => {
    const ov = await cached("overview", () => req<Overview>("/api/overview")), queued = await queueAll();
    if (!queued.length) return ov;
    const names = await rootNames(), mine = await Promise.all(queued.map((q) => info(q.root, q.path, q.content, q.at, names)));
    const isMine = (n: NoteInfo) => mine.some((m) => m.root === n.root && m.path === n.path);
    return { ...ov, total: ov.total + queued.filter((q) => q.create).length, recent: [...mine, ...ov.recent.filter((n) => !isMine(n))].sort((a, b) => b.mtime - a.mtime) };
  },
  search: async (q: string): Promise<NoteInfo[]> => {
    if (!getState().offline) try { return await req<NoteInfo[]>(`/api/search?${qs({ q })}`); } catch (e: any) { if (!e.offline) throw e; }
    const names = await rootNames(), needle = q.trim().toLowerCase();
    if (!needle) return [];
    const hits: (NoteInfo & { score: number })[] = [];
    for (const n of await storedNotes()) {
      const name = baseName(n.path), { plain, tags } = parseLocal(n.content);
      const inName = name.toLowerCase().includes(needle), idx = plain.toLowerCase().indexOf(needle);
      const inTag = tags.some((t) => t.toLowerCase().includes(needle));
      if (!inName && idx < 0 && !inTag) continue;
      let snippet = plain.length <= 220 ? plain : plain.slice(0, 220).replace(/\s+\S*$/, "") + "…";
      if (idx >= 0) {
        const start = Math.max(0, idx - 60), end = idx + 120;
        snippet = (start ? "…" : "") + plain.slice(start, end) + (plain.length > end ? "…" : "");
      }
      hits.push({ root: n.root, rootName: names[n.root] ?? "", path: n.path, name, mtime: n.mtime, snippet, tags, score: (inName ? 4 : 0) + (inTag ? 2 : 0) + (idx >= 0 ? 1 : 0) });
    }
    hits.sort((a, b) => b.score - a.score || b.mtime - a.mtime);
    return hits.slice(0, 50).map(({ score, ...h }) => h);
  },
  backlinks: async (root: string, path: string, paths: string[]): Promise<Backlink[]> => {
    if (!getState().offline) try { return await req<Backlink[]>(`/api/backlinks?${qs({ root, path })}`); } catch (e: any) { if (!e.offline) throw e; }
    return (await storedNotes(root)).filter((n) => n.path !== path).sort((a, b) => b.mtime - a.mtime).flatMap((n) => {
      const snippet = mentionOf(n.content, n.path, path, paths);
      return snippet === null ? [] : [{ path: n.path, name: noteName(n.path), snippet }];
    });
  },
  setOrder: (root: string, dir: string, names: string[]) => req("/api/order", json("PUT", { root, dir, names })),
  pins: () => req<NoteInfo[]>("/api/pins"),
  setPin: (root: string, path: string, pinned: boolean) => req("/api/pins", json("POST", { root, path, pinned })),
  getR2: () => req<R2Settings>("/api/settings/r2"),
  saveR2: (f: R2Form) => req<R2Settings>("/api/settings/r2", json("PUT", f)),
  clearR2: () => req<R2Settings>("/api/settings/r2", json("PUT", { clear: true })),
  testR2: (f: R2Form) => req<{ ok: boolean; error?: string }>("/api/settings/r2/test", json("POST", f)),
  config: () => cached("config", () => req<AppConfig>("/api/config")),
  roots: () => cached("roots", () => req<Root[]>("/api/roots")),
  addRoot: (b: { path?: string; create?: boolean; name?: string; parent?: string }) => req<Root>("/api/roots", json("POST", b)),
  renameRoot: (id: string, name: string) => req<Root>(`/api/roots/${id}`, json("PATCH", { name })),
  removeRoot: (id: string) => req(`/api/roots/${id}`, { method: "DELETE" }),
  tree: async (root: string) => withLocal(await cached(`tree:${root}`, () => req<TreeNode[]>(`/api/tree/${root}`)), await localNotes(root)),
  fs: (path?: string, hidden = false) => req<FsListing>(`/api/fs?${qs({ ...(path ? { path } : {}), hidden: hidden ? "1" : "0" })}`),
  mkdirFs: (path: string, name: string) => req<{ path: string }>("/api/fs/mkdir", json("POST", { path, name })),
  createNode: async (root: string, parent: string, type: "note" | "folder", name?: string, content?: string): Promise<{ path: string }> => {
    if (type === "folder" || !getState().offline)
      try { return await req<{ path: string }>("/api/node", json("POST", { root, parent, type, name, content })); }
      catch (e: any) { if (!e.offline || type === "folder") throw e; }
    const path = await freePath(root, parent, name || "Untitled");
    await enqueue(root, path, content ?? "", { create: true });
    return { path };
  },
  rename: async (root: string, path: string, name: string): Promise<{ path: string; changed?: string[] }> => {
    const n = await locate(root, path);
    if (!n.local) return req<{ path: string; changed?: string[] }>("/api/node", json("PATCH", { root, path: n.path, name }));
    const to = await freePath(root, dirname(n.path), name);
    await relocate(n.local, to); return { path: to };
  },
  move: async (root: string, path: string, newParent: string): Promise<{ path: string; changed?: string[] }> => {
    const n = await locate(root, path);
    if (!n.local) return req<{ path: string; changed?: string[] }>("/api/node", json("PATCH", { root, path: n.path, newParent }));
    const to = await freePath(root, newParent, baseName(n.path));
    await relocate(n.local, to); return { path: to };
  },
  remove: async (root: string, path: string): Promise<{ ok: boolean; trashId: string }> => {
    const n = await locate(root, path);
    if (!n.local) {
      const r = await req<{ ok: boolean; trashId: string }>(`/api/node?${qs({ root, path: n.path })}`, { method: "DELETE" });
      void cacheDel(`file:${root}:${n.path}`); return r;
    }
    const id = "local:" + n.local.rev; localTrash.set(id, n.local);
    await discard(root, n.path); return { ok: true, trashId: id };
  },
  trash: () => req<TrashItem[]>("/api/trash"),
  restore: async (id: string): Promise<{ root: string; path: string; type: TrashItem["type"] }> => {
    const q = localTrash.get(id);
    if (!q) return req(`/api/trash/${id}/restore`, { method: "POST" });
    const path = await freePath(q.root, dirname(q.path), baseName(q.path));
    await enqueue(q.root, path, q.content, { create: true }); localTrash.delete(id); void flushQueue();
    return { root: q.root, path, type: "note" };
  },
  purge: (id: string) => req(`/api/trash/${id}`, { method: "DELETE" }),
  emptyTrash: () => req("/api/trash", { method: "DELETE" }),
  stat: (root: string, path: string) => req<{ mtime: number }>(`/api/stat?${qs({ root, path })}`),
  downloadUrl: (root: string, path: string) => `/api/download?${qs({ root, path })}`,
  read: async (root: string, path: string) => {
    const q = await queueGet(root, path);
    if (q) return { content: q.content, mtime: q.baseMtime ?? 0 };
    return cached(`file:${root}:${path}`, () => rawRead(root, path));
  },
  write: async (root: string, path: string, content: string, baseMtime?: number, force = false): Promise<{ mtime: number; queued?: boolean }> => {
    if (!getState().offline && !(await queueGet(root, path))) {
      try {
        const r = await rawWrite(root, path, content, baseMtime, force);
        void cachePut(`file:${root}:${path}`, { content, mtime: r.mtime });
        return r;
      } catch (e: any) { if (!e.offline) throw e; }
    }
    await enqueue(root, path, content, { baseMtime, force });
    void flushQueue();
    return { mtime: baseMtime ?? 0, queued: true };
  },
  writeAsset: (root: string, path: string, content: string) => req("/api/asset", json("PUT", { root, path, content })),
  pendingAssets: () => req<{ count: number; bytes: number; notes: number; r2: boolean }>("/api/assets/pending"),
  uploadAssets: () => req<{ uploaded: number; failed: { file: string; error: string }[]; notesUpdated: number; changed: { root: string; path: string }[] }>("/api/assets/upload", { method: "POST" }),
  upload: (file: File, target: "r2" | "local", root: string, dir: string) => {
    const f = new FormData();
    f.append("target", target); f.append("root", root); f.append("dir", dir); f.append("file", file);
    return req<{ url: string; name: string; mime: string; remote: boolean; error?: string }>("/api/upload", { method: "POST", body: f });
  },
};

export const dirname = (p: string) => (p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "");

export function joinPath(dir: string, rel: string) {
  const out: string[] = [];
  for (const part of [...dir.split("/"), ...rel.split("/")]) {
    if (!part || part === ".") continue;
    if (part === "..") out.pop(); else out.push(part);
  }
  return out.join("/");
}

export function relTime(ms: number) {
  const d = (Date.now() - ms) / 1000;
  if (d < 60) return "just now";
  if (d < 3600) return `${Math.floor(d / 60)}m ago`;
  if (d < 86400) return `${Math.floor(d / 3600)}h ago`;
  if (d < 86400 * 7) return `${Math.floor(d / 86400)}d ago`;
  return new Date(ms).toLocaleDateString(undefined, { month: "short", day: "numeric", year: new Date(ms).getFullYear() === new Date().getFullYear() ? undefined : "numeric" });
}

startSync({ write: rawWrite, read: rawRead, create: (root, parent, name, content) => req("/api/node", json("POST", { root, parent, type: "note", name, content })) });
