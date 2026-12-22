import "fake-indexeddb/auto";
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn, ChildProcess } from "node:child_process";
import net from "node:net";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "reptar-offline-")), dir = path.join(tmp, "notes");
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const disk = (p: string) => fs.readFileSync(path.join(dir, p), "utf8");
let port = 0, root = "", down = false, dropReplies = false, server: ChildProcess;
let hook: ((url: string, init?: RequestInit) => Promise<void> | void) | null = null;
let api: typeof import("../src/api").api, off: typeof import("../src/offline");
const toasts: string[] = [], moved: any[] = [];

before(async () => {
  fs.mkdirSync(path.join(dir, "Sub"), { recursive: true });
  port = await new Promise<number>((res) => { const s = net.createServer().listen(0, () => { const p = (s.address() as net.AddressInfo).port; s.close(() => res(p)); }); });
  server = spawn(process.execPath, ["--import", "tsx", "server/index.ts"], { env: { ...process.env, PORT: String(port), HOST: "127.0.0.1", REPTAR_HOME: path.join(tmp, "home") }, stdio: "ignore" });
  const real = globalThis.fetch, base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 60; i++) { try { await real(base + "/api/config"); break; } catch { await wait(250); } }
  root = (await (await real(base + "/api/roots", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ path: dir }) })).json() as any).id;
  (globalThis as any).window = new EventTarget();
  if (typeof navigator === "undefined") (globalThis as any).navigator = { onLine: true };
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    if (down) throw new TypeError("Failed to fetch");
    const r = await real(base + url, init);
    await hook?.(url, init);
    if (dropReplies && init?.method) throw new TypeError("connection lost after the server handled it");
    return r;
  }) as any;
  off = await import("../src/offline"); ({ api } = await import("../src/api"));
  window.addEventListener("reptar:toast", (e: any) => toasts.push(e.detail.msg));
  window.addEventListener("reptar:moved", (e: any) => moved.push(e.detail));
  await api.roots(); await api.tree(root);
});
after(() => { server?.kill(); fs.rmSync(tmp, { recursive: true, force: true }); });

const goOffline = async () => { down = true; await api.stat(root, "x").catch(() => {}); assert.equal(off.getState().offline, true); };
const goOnline = async () => { down = false; await off.syncNow(); await off.flushQueue(); await off.flushQueue(); };
const seed = async (p: string, text: string) => { fs.writeFileSync(path.join(dir, p), text); return api.read(root, p); };
const left = async () => (await off.queueAll()).length;

test("offline edits are readable, then sync", async () => {
  const n = await seed("Edit.md", "one");
  await goOffline();
  assert.equal((await api.write(root, "Edit.md", "two", n.mtime)).queued, true);
  await api.write(root, "Edit.md", "three", n.mtime);
  assert.equal((await api.read(root, "Edit.md")).content, "three");
  assert.deepEqual((await api.search("three")).map((x) => x.path), ["Edit.md"]);
  assert.equal(disk("Edit.md"), "one");
  await goOnline();
  assert.equal(disk("Edit.md"), "three"); assert.equal(await left(), 0);
});

test("a note changed elsewhere is kept, ours becomes a copy", async () => {
  const n = await seed("Clash.md", "base");
  await goOffline(); await api.write(root, "Clash.md", "mine", n.mtime);
  await wait(20); fs.writeFileSync(path.join(dir, "Clash.md"), "theirs");
  await goOnline();
  assert.equal(disk("Clash.md"), "theirs"); assert.equal(disk("Clash (offline copy).md"), "mine"); assert.equal(await left(), 0);
});

test("text typed while a sync is in flight is not lost", async () => {
  const n = await seed("Race.md", "a");
  await goOffline(); await api.write(root, "Race.md", "b", n.mtime);
  let once = true;
  hook = async (url, init) => { if (once && url === "/api/file" && init?.method === "PUT") { once = false; await api.write(root, "Race.md", "b and more", n.mtime); } };
  await goOnline(); hook = null;
  assert.equal(disk("Race.md"), "b and more"); assert.equal(await left(), 0);
  assert.equal(fs.existsSync(path.join(dir, "Race (offline copy).md")), false);
});

test("a save whose reply got lost doesn't create a false conflict or a duplicate", async () => {
  const n = await seed("Lost.md", "a");
  dropReplies = true;
  assert.equal((await api.write(root, "Lost.md", "b", n.mtime)).queued, true);
  assert.equal(disk("Lost.md"), "b");
  await api.createNode(root, "", "note", "Once", "hello");
  dropReplies = false; await goOnline();
  assert.equal(await left(), 0);
  assert.deepEqual(fs.readdirSync(dir).filter((f) => /^(Lost|Once)/.test(f)).sort(), ["Lost.md", "Once.md"]);
});

test("notes can be created, renamed, moved, deleted and undone offline", async () => {
  await goOffline();
  const a = await api.createNode(root, "", "note", "Untitled");
  assert.equal(a.path, "Untitled.md");
  await api.write(root, a.path, "written on the train");
  const b = await api.rename(root, a.path, "Train");
  assert.equal((await api.createNode(root, "", "note", "Untitled")).path, "Untitled.md");
  assert.equal((await api.read(root, "Untitled.md")).content, "");
  const c = await api.move(root, b.path, "Sub");
  assert.ok((await api.tree(root)).find((x) => x.name === "Sub")!.children!.some((x) => x.path === "Sub/Train.md"));
  const t = await api.remove(root, c.path);
  assert.equal(await left(), 1);
  await api.restore(t.trashId);
  await goOnline();
  assert.equal(disk("Sub/Train.md"), "written on the train"); assert.equal(disk("Untitled.md"), ""); assert.equal(await left(), 0);
});

test("a new note whose name was taken meanwhile gets a free one and the editor is told", async () => {
  await goOffline(); await api.createNode(root, "", "note", "Taken", "mine");
  fs.writeFileSync(path.join(dir, "Taken.md"), "theirs"); moved.length = 0;
  await goOnline();
  assert.equal(disk("Taken.md"), "theirs"); assert.equal(disk("Taken 1.md"), "mine");
  assert.deepEqual(moved, [{ root, from: "Taken.md", to: "Taken 1.md" }]);
  assert.equal((await api.read(root, "Taken.md")).content, "theirs");
});

test("one change that can't sync is reported and doesn't block the rest", async () => {
  const n = await seed("Fine.md", "a");
  await goOffline();
  await off.enqueue("gone-root", "X.md", "stuck", { baseMtime: 1 });
  await api.write(root, "Fine.md", "b", n.mtime);
  await goOnline();
  assert.equal(disk("Fine.md"), "b"); assert.equal(await left(), 1); assert.match(off.getState().error, /Unknown folder/);
  await off.discard("gone-root", "X.md"); assert.equal(off.getState().error, "");
});

test("says so when the browser can't store the change", async () => {
  await goOffline();
  const real = IDBObjectStore.prototype.put;
  IDBObjectStore.prototype.put = () => { throw new Error("quota"); };
  try { await assert.rejects(api.write(root, "Edit.md", "never stored", 1), /wouldn't store/); } finally { IDBObjectStore.prototype.put = real; }
  await goOnline();
});

test("edits left from a previous session sync on startup", async () => {
  const n = await seed("Later.md", "a");
  await off.enqueue(root, "Later.md", "b", { baseMtime: n.mtime });
  off.startSync({ write: (r, p, content, baseMtime) => fetch("/api/file", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ root: r, path: p, content, baseMtime }) }).then((x) => x.json()) as any, create: async () => { throw new Error("no"); }, read: (r, p) => api.read(r, p) });
  for (let i = 0; i < 40 && disk("Later.md") !== "b"; i++) await wait(50);
  assert.equal(disk("Later.md"), "b");
});
