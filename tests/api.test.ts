import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn, ChildProcess } from "node:child_process";
import http from "node:http";
import net from "node:net";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "reptar-test-"));
const notes = path.join(tmp, "notes"), site = path.join(tmp, "site");
let server: ChildProcess, mock: http.Server, base = "", port = 0, mockPort = 0;
const mockLog: string[] = [];

const freePort = () => new Promise<number>((res) => { const s = net.createServer().listen(0, () => { const p = (s.address() as net.AddressInfo).port; s.close(() => res(p)); }); });
const api = async (method: string, url: string, body?: unknown, headers: Record<string, string> = {}) => {
  const r = await fetch(base + url, { method, headers: body ? { "Content-Type": "application/json", ...headers } : headers, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, json: await r.json().catch(() => ({})) as any };
};
const rawRequest = (headers: Record<string, string>, method = "GET", url = "/api/config") => new Promise<number>((resolve, reject) => {
  const req = http.request({ host: "127.0.0.1", port, path: url, method, headers }, (res) => { res.resume(); resolve(res.statusCode!); });
  req.on("error", reject); req.end();
});

let root = "";
before(async () => {
  fs.mkdirSync(path.join(site, "public", "img"), { recursive: true });
  fs.writeFileSync(path.join(site, "public", "img", "a.png"), "PNG");
  fs.mkdirSync(path.join(site, "src", "content", "posts"), { recursive: true });
  mock = http.createServer((req, res) => { req.resume(); req.on("end", () => { mockLog.push(`${req.method} ${req.url?.split("?")[0]}`); res.writeHead(200, { ETag: '"x"' }); res.end(); }); });
  await new Promise<void>((r) => mock.listen(0, "127.0.0.1", () => r()));
  mockPort = (mock.address() as net.AddressInfo).port;
  port = await freePort();
  server = spawn(process.execPath, ["--import", "tsx", "server/index.ts"], {
    env: { ...process.env, PORT: String(port), HOST: "127.0.0.1", REPTAR_HOME: path.join(tmp, "home"), REPTAR_NOTES_DIR: notes, R2_ENDPOINT: "", ALLOWED_HOSTS: "reptar.test" },
    stdio: "ignore",
  });
  base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 60; i++) { try { await fetch(base + "/api/config"); break; } catch { await new Promise((r) => setTimeout(r, 250)); } }
  const r = await api("POST", "/api/roots", { path: path.join(site, "src", "content", "posts") });
  root = r.json.id;
});
after(() => { server?.kill(); mock?.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

const mk = (parent: string, type: "note" | "folder", name: string, content = "") => api("POST", "/api/node", { root, parent, type, name, content });

test("creates nested folders and notes, with natural unique names", async () => {
  assert.equal((await mk("", "folder", "Test Notes")).json.path, "Test Notes");
  assert.equal((await mk("Test Notes", "note", "Note 1", "# hi")).json.path, "Test Notes/Note 1.md");
  assert.equal((await mk("Test Notes", "note", "Note 1")).json.path, "Test Notes/Note 1 1.md");
  const tree = (await api("GET", `/api/tree/${root}`)).json;
  assert.equal(tree[0].type, "folder");
  assert.deepEqual(tree[0].children.map((c: any) => c.name), ["Note 1", "Note 1 1"]);
});

test("refuses paths that escape the notes folder", async () => {
  assert.equal((await mk("../../etc", "note", "x")).status, 400);
  assert.equal((await api("GET", `/api/file?root=${root}&path=../../../etc/passwd`)).status, 400);
  assert.equal((await api("GET", `/api/asset?root=${root}&path=/../../../etc/passwd`)).status, 404);
});

test("detects a note changed on disk and does not clobber it", async () => {
  const p = (await mk("", "note", "Conflict", "v1")).json.path;
  const first = (await api("GET", `/api/file?root=${root}&path=${p}`)).json;
  const abs = path.join(site, "src", "content", "posts", p);
  await new Promise((r) => setTimeout(r, 20));
  fs.writeFileSync(abs, "edited elsewhere");
  const clash = await api("PUT", "/api/file", { root, path: p, content: "mine", baseMtime: first.mtime });
  assert.equal(clash.status, 409);
  assert.equal(clash.json.content, "edited elsewhere");
  assert.equal(fs.readFileSync(abs, "utf8"), "edited elsewhere");
  const forced = await api("PUT", "/api/file", { root, path: p, content: "mine", baseMtime: first.mtime, force: true });
  assert.equal(forced.status, 200);
  assert.equal(fs.readFileSync(abs, "utf8"), "mine");
  assert.equal((await api("PUT", "/api/file", { root, path: "ghost.md", content: "x" })).status, 404);
});

test("delete goes to the trash and can be restored (even when the name is taken)", async () => {
  const p = (await mk("", "note", "Doomed", "precious")).json.path;
  await api("POST", "/api/pins", { root, path: p, pinned: true });
  const del = await api("DELETE", `/api/node?root=${root}&path=${p}`);
  assert.ok(del.json.trashId);
  assert.equal(fs.existsSync(path.join(site, "src", "content", "posts", p)), false);
  assert.equal((await api("GET", "/api/pins")).json.length, 0);
  await mk("", "note", "Doomed", "squatter");
  assert.ok((await api("GET", "/api/trash")).json.some((t: any) => t.id === del.json.trashId));
  const back = await api("POST", `/api/trash/${del.json.trashId}/restore`);
  assert.equal(back.json.path, "Doomed (restored).md");
  assert.equal((await api("GET", `/api/file?root=${root}&path=Doomed (restored).md`)).json.content, "precious");
  assert.equal((await api("GET", "/api/trash")).json.some((t: any) => t.id === del.json.trashId), false);
});

test("blocks unknown Host headers (DNS rebinding) and cross-origin writes", async () => {
  assert.equal(await rawRequest({ Host: `127.0.0.1:${port}` }), 200);
  assert.equal(await rawRequest({ Host: "evil.example.com" }), 403);
  assert.equal(await rawRequest({ Host: "reptar.test" }), 200);
  assert.equal(await rawRequest({ Host: "my-mac.tail1234.ts.net" }), 200);
  assert.equal(await rawRequest({ Host: `127.0.0.1:${port}`, Origin: "https://evil.example.com" }, "DELETE", "/api/trash"), 403);
  assert.equal(await rawRequest({ Host: `127.0.0.1:${port}`, "Sec-Fetch-Site": "cross-site" }, "DELETE", "/api/trash"), 403);
  assert.equal(await rawRequest({ Host: "REPTAR.TEST", Origin: "http://reptar.test" }, "POST", "/api/pins"), 200);
  assert.equal(await rawRequest({ Host: `127.0.0.1:${port}`, Origin: `http://127.0.0.1:${port}` }, "GET"), 200);
});

test("serves site-root image paths from the project's public/ folder, media only", async () => {
  const ok = await fetch(`${base}/api/asset?root=${root}&path=/img/a.png`);
  assert.equal(ok.status, 200);
  assert.equal(await ok.text(), "PNG");
  assert.equal((await fetch(`${base}/api/asset?root=${root}&path=/package.json`)).status, 404);
});

test("R2: settings never echo the secret; Test connection and Upload assets work (mock S3)", async () => {
  const cfg = { accountId: "acc", accessKeyId: "AKIA", secretAccessKey: "topsecret", bucket: "bkt", publicUrl: "cdn.example.com", prefix: "notes", endpoint: `http://127.0.0.1:${mockPort}` };
  assert.equal((await api("GET", "/api/config")).json.r2, false);
  assert.equal((await api("POST", "/api/settings/r2/test", cfg)).json.ok, true);
  const saved = await api("PUT", "/api/settings/r2", cfg);
  assert.equal(JSON.stringify(saved.json).includes("topsecret"), false);
  assert.equal(saved.json.hasSecret, true);
  assert.equal((await api("GET", "/api/config")).json.r2, true);
  assert.equal(fs.statSync(path.join(tmp, "home", "config.json")).mode & 0o077, 0);

  const dir = path.join(site, "src", "content", "posts");
  fs.mkdirSync(path.join(dir, "sub", ".assets"), { recursive: true });
  fs.writeFileSync(path.join(dir, "sub", ".assets", "pic-1.png"), "PNGDATA");
  fs.writeFileSync(path.join(dir, "sub", ".assets", "d-2.excalidraw.svg"), "<svg/>");
  fs.writeFileSync(path.join(dir, "sub", "A.md"), "---\ntitle: x\n---\n\n![a](.assets/pic-1.png)\n![d](.assets/d-2.excalidraw.svg)\n![r](https://x.com/r.png)\n");
  fs.writeFileSync(path.join(dir, "B.md"), "![again](sub/.assets/pic-1.png)\n");
  assert.equal((await api("GET", "/api/assets/pending")).json.count, 1);
  const up = await api("POST", "/api/assets/upload");
  assert.equal(up.json.uploaded, 1);
  assert.equal(up.json.notesUpdated, 2);
  const a = fs.readFileSync(path.join(dir, "sub", "A.md"), "utf8");
  assert.match(a, /^---\ntitle: x\n---/);
  assert.match(a, /!\[a\]\(https:\/\/cdn\.example\.com\/notes\/\d{4}-\d{2}\/pic-1\.png\)/);
  assert.ok(a.includes(".assets/d-2.excalidraw.svg") && a.includes("https://x.com/r.png"));
  assert.equal(fs.existsSync(path.join(dir, "sub", ".assets", "pic-1.png")), false);
  assert.equal(mockLog.filter((l) => l.startsWith("PUT") && l.includes("pic-1")).length, 1);
});

test("images upload straight to R2, and are kept locally when R2 can't be reached", async () => {
  const send = async () => {
    const f = new FormData();
    f.append("target", "r2"); f.append("root", root); f.append("dir", "sub"); f.append("file", new Blob(["PNGDATA"], { type: "image/png" }), "shot.png");
    return (await fetch(`${base}/api/upload`, { method: "POST", body: f })).json() as any;
  };
  const cfg = { accountId: "acc", accessKeyId: "AKIA", secretAccessKey: "topsecret", bucket: "bkt", publicUrl: "cdn.example.com", prefix: "notes" };
  await api("PUT", "/api/settings/r2", { ...cfg, endpoint: `http://127.0.0.1:${mockPort}` });
  const up = await send();
  assert.equal(up.remote, true);
  assert.match(up.url, /^https:\/\/cdn\.example\.com\/notes\/\d{4}-\d{2}\/shot-[0-9a-f]{6}\.png$/);
  assert.ok(mockLog.some((l) => l.startsWith("PUT") && l.includes("/shot-")));

  await api("PUT", "/api/settings/r2", { ...cfg, endpoint: `http://127.0.0.1:${await freePort()}` });
  const kept = await send();
  assert.equal(kept.remote, false);
  assert.ok(kept.error);
  assert.equal(fs.readFileSync(path.join(site, "src", "content", "posts", "sub", kept.url), "utf8"), "PNGDATA");
});

test("note previews keep real text (numbers, no repeated title, no list markers)", async () => {
  const p = (await mk("", "note", "Preview", "---\ntags: [food]\n---\n\n# Sourdough\n\n500g flour, **350g** water.\n\n- [x] done item\n- 2nd item\n")).json.path;
  const ov = (await api("GET", "/api/overview")).json;
  const n = ov.recent.find((r: any) => r.path === p);
  assert.equal(n.snippet, "500g flour, 350g water. done item 2nd item");
  assert.deepEqual(n.tags, ["food"]);
  assert.ok(ov.tags.some((t: any) => t.tag === "food"));
  const p2 = (await mk("", "note", "HyphenTag", "---\ntags:\n  - food-prep\n---\n\nready")).json.path;
  const search1 = (await api("GET", "/api/search?q=food-prep")).json;
  assert.ok(search1.some((x: any) => x.path === p2));
  await api("PUT", "/api/file", { root, path: p2, content: "---\ntags: solo-tag\n---\n\nupdated-needle" });
  const search2 = (await api("GET", "/api/search?q=updated-needle")).json;
  assert.deepEqual(search2.find((x: any) => x.path === p2)?.tags, ["solo-tag"]);
});
