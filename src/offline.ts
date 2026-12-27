import { useSyncExternalStore } from "react";

export type Queued = {
  key: string; root: string; path: string; content: string; at: number;
  rev: string;
  baseMtime?: number; force?: boolean;
  create?: boolean;
};
type State = { offline: boolean; pending: number; syncing: boolean; error: string };

let state: State = { offline: typeof navigator !== "undefined" && navigator.onLine === false, pending: 0, syncing: false, error: "" };
const subs = new Set<() => void>();
const set = (p: Partial<State>) => { state = { ...state, ...p }; subs.forEach((f) => f()); };
export const getState = () => state;
export const useOffline = () => useSyncExternalStore((f) => { subs.add(f); return () => subs.delete(f); }, getState);
const emit = (name: string, detail?: unknown) => window.dispatchEvent(new CustomEvent("reptar:" + name, { detail }));

let dbp: Promise<IDBDatabase> | null = null;
function db(): Promise<IDBDatabase> {
  return (dbp ??= new Promise<IDBDatabase>((res, rej) => {
    const r = indexedDB.open("reptar-offline", 1);
    r.onupgradeneeded = () => { r.result.createObjectStore("cache"); r.result.createObjectStore("queue", { keyPath: "key" }); };
    r.onsuccess = () => { r.result.onclose = () => { dbp = null; }; res(r.result); };
    r.onerror = () => rej(r.error);
  }).catch((e) => { dbp = null; throw e; }));
}
async function run<T>(store: "cache" | "queue", mode: IDBTransactionMode, f: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const d = await db();
  return new Promise<T>((res, rej) => {
    const t = d.transaction(store, mode), q = f(t.objectStore(store));
    t.oncomplete = () => res(q.result); t.onerror = t.onabort = () => rej(t.error ?? q.error);
  });
}
const soft = <T,>(p: Promise<T>) => p.catch(() => undefined);
export const cacheGet = <T,>(k: string) => soft(run<T>("cache", "readonly", (s) => s.get(k)));
export const cachePut = (k: string, v: unknown) => soft(run("cache", "readwrite", (s) => s.put(v, k)));
export const cacheDel = (k: string) => soft(run("cache", "readwrite", (s) => s.delete(k)));
export const cacheKeys = async () => ((await soft(run<IDBValidKey[]>("cache", "readonly", (s) => s.getAllKeys()))) ?? []).map(String);

const qKey = (root: string, path: string) => root + "\u0000" + path;
const newRev = () => Date.now() + "-" + Math.random();
export const queueGet = (root: string, path: string) => soft(run<Queued | undefined>("queue", "readonly", (s) => s.get(qKey(root, path))));
export const queueAll = async () => (await soft(run<Queued[]>("queue", "readonly", (s) => s.getAll()))) ?? [];
const refreshCount = async () => { const n = (await queueAll()).length; set(n ? { pending: n } : { pending: 0, error: "" }); };

async function mutate(key: string, f: (cur?: Queued) => Queued | null): Promise<void> {
  const d = await db();
  await new Promise<void>((res, rej) => {
    const t = d.transaction("queue", "readwrite"), s = t.objectStore("queue"), g = s.get(key);
    g.onsuccess = () => { const v = f(g.result); if (v) s.put(v); else s.delete(key); };
    t.oncomplete = () => res(); t.onerror = t.onabort = () => rej(t.error);
  });
}
export async function enqueue(root: string, path: string, content: string, o: { baseMtime?: number; force?: boolean; create?: boolean } = {}) {
  const key = qKey(root, path);
  try {
    await mutate(key, (cur) => ({
      key, root, path, content, at: Date.now(), rev: newRev(),
      baseMtime: cur ? cur.baseMtime : o.baseMtime, force: o.force || cur?.force, create: cur ? cur.create : o.create,
    }));
  } catch { throw new Error("You're offline and this browser wouldn't store the change — copy your text before closing."); }
  void navigator.storage?.persist?.().catch(() => {});
  await refreshCount();
}
export async function discard(root: string, path: string) { await mutate(qKey(root, path), () => null); await refreshCount(); }
export async function relocate(q: Queued, path: string) {
  await mutate(qKey(q.root, path), () => ({ ...q, key: qKey(q.root, path), path, rev: newRev() }));
  await mutate(q.key, () => null);
  emit("moved", { root: q.root, from: q.path, to: path });
  await refreshCount();
}
export async function syncAndLocate(root: string, path: string) {
  let now = path;
  const h = (e: Event) => { const d = (e as CustomEvent).detail; if (d.root === root && d.from === now) now = d.to; };
  window.addEventListener("reptar:moved", h);
  try { await flushQueue(); } finally { window.removeEventListener("reptar:moved", h); }
  return now;
}

let probeTimer: ReturnType<typeof setTimeout> | undefined;
export function markOffline(off: boolean) {
  if (off === state.offline) return;
  set({ offline: off });
  clearTimeout(probeTimer);
  if (off) probeTimer = setTimeout(probe, 2000);
  else void flushQueue().finally(() => emit("online"));
}
async function probe() {
  clearTimeout(probeTimer);
  if (!state.offline) return;
  try { const r = await fetch("/api/config", { cache: "no-store", signal: AbortSignal.timeout(4000) }); if (r.ok) return markOffline(false); } catch {}
  clearTimeout(probeTimer);
  if (state.offline) probeTimer = setTimeout(probe, 5000);
}
export const syncNow = () => (state.offline ? probe() : flushQueue());

type Replay = {
  write: (root: string, path: string, content: string, baseMtime?: number, force?: boolean) => Promise<{ mtime: number }>;
  create: (root: string, parent: string, name: string, content: string) => Promise<{ path: string }>;
  read: (root: string, path: string) => Promise<{ content: string; mtime: number }>;
};
let replay: Replay | null = null, listening = false;
export function startSync(r: Replay) {
  replay = r;
  if (state.offline) { clearTimeout(probeTimer); probeTimer = setTimeout(probe, 2000); }
  if (!listening) {
    listening = true;
    window.addEventListener("offline", () => markOffline(true));
    window.addEventListener("online", () => void probe());
    window.addEventListener("focus", () => void probe());
  }
  void refreshCount().then(() => { if (state.pending) void flushQueue(); });
}

const split = (p: string) => { const i = p.lastIndexOf("/"); return { dir: i < 0 ? "" : p.slice(0, i), name: p.slice(i + 1).replace(/\.md$/i, "") }; };

async function settle(q: Queued, path: string, mtime: number) {
  let newer: Queued | undefined;
  await mutate(q.key, (cur) => {
    if (!cur || cur.rev === q.rev) return null;
    newer = { ...cur, key: qKey(q.root, path), path, baseMtime: mtime, create: false, force: false };
    return path === q.path ? newer : null;
  });
  if (newer && path !== q.path) { const n = newer; await mutate(n.key, () => n); }
  if (path !== q.path) emit("moved", { root: q.root, from: q.path, to: path });
  await cachePut(`file:${q.root}:${path}`, { content: q.content, mtime });
  emit("replayed", { root: q.root, path, mtime });
}
async function createIn(r: Replay, q: Queued, name: string) {
  const { dir } = split(q.path);
  try { return await r.create(q.root, dir, name, q.content); }
  catch (e: any) { if (e.status === 404 && dir) return r.create(q.root, "", name, q.content); throw e; }
}
async function syncOne(r: Replay, q: Queued): Promise<"synced" | "copied"> {
  if (q.create) {
    const there = await r.read(q.root, q.path).catch((e) => { if (e.offline) throw e; return null; });
    const path = there?.content === q.content ? q.path : (await createIn(r, q, split(q.path).name)).path;
    await settle(q, path, (path === q.path && there?.content === q.content ? there : await r.read(q.root, path)).mtime);
    emit("refresh-tree", { root: q.root });
    return "synced";
  }
  try { await settle(q, q.path, (await r.write(q.root, q.path, q.content, q.baseMtime, q.force)).mtime); return "synced"; }
  catch (e: any) {
    if (e.status === 409 && e.data?.content === q.content) { await settle(q, q.path, e.data.mtime); return "synced"; }
    if (e.status !== 409 && e.status !== 404) throw e;
    await createIn(r, q, `${split(q.path).name} (offline copy)`);
    await mutate(q.key, (cur) => (cur && cur.rev !== q.rev ? cur : null));
    emit("refresh-tree", { root: q.root });
    return "copied";
  }
}

let running: Promise<void> | null = null, again = false, retry: ReturnType<typeof setTimeout> | undefined;
export function flushQueue(): Promise<void> {
  if (running) { again = true; return running; }
  return (running = doFlush().finally(() => { running = null; if (again) { again = false; void flushQueue(); } }));
}
async function doFlush() {
  const r = replay;
  if (!r || state.offline || !(await queueAll()).length) return;
  clearTimeout(retry);
  set({ syncing: true });
  let synced = 0, copied = 0, error = "";
  for (const q of await queueAll()) {
    try { (await syncOne(r, q)) === "copied" ? copied++ : synced++; }
    catch (e: any) { if (e.offline) break; error = e.message || "Sync failed"; }
  }
  set({ syncing: false, error });
  await refreshCount();
  if (error) retry = setTimeout(() => void flushQueue(), 30000);
  if (copied) emit("toast", { msg: `${copied} note${copied > 1 ? "s" : ""} also changed elsewhere — your offline version was saved as “(offline copy)”`, ok: false });
  else if (synced) emit("toast", { msg: `Synced ${synced} offline change${synced > 1 ? "s" : ""}`, ok: true });
}

const seenImages = new Set<string>();
let warming = false;
export async function warmNotes(
  items: { root: string; path: string; mtime?: number }[],
  read: (root: string, path: string) => Promise<{ content: string }>,
  imagesOf: (root: string, path: string, content: string) => string[],
  rootIds?: string[],
) {
  if (warming || state.offline) return;
  warming = true;
  try {
    const live = new Set(items.map((n) => `file:${n.root}:${n.path}`)), roots = new Set(rootIds ?? items.map((n) => n.root));
    for (const k of await cacheKeys()) if (k.startsWith("file:") && roots.has(k.split(":")[1]) && !live.has(k)) await cacheDel(k);

    const images = !!navigator.serviceWorker?.controller && !(navigator as any).connection?.saveData;
    const list = items.slice(0, 2000);
    let i = 0;
    await Promise.all(Array.from({ length: 3 }, async () => {
      while (i < list.length && !state.offline) {
        const n = list[i++];
        try {
          let c = await cacheGet<{ content: string; mtime: number }>(`file:${n.root}:${n.path}`);
          if (!c || (n.mtime && Math.abs(c.mtime - n.mtime) > 1)) c = (await read(n.root, n.path)) as typeof c;
          if (!images || !c) continue;
          for (const url of imagesOf(n.root, n.path, c.content)) {
            if (seenImages.has(url) || seenImages.size >= 500) continue;
            seenImages.add(url);
            if (!(await caches.match(url))) await fetch(url).then((r) => r.blob()).catch(() => {});
          }
        } catch {}
      }
    }));
  } finally { warming = false; }
}
