import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn, ChildProcess } from "node:child_process";
import http from "node:http";
import net from "node:net";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "reptar-safety-"));
const home = path.join(tmp, "home"), notes = path.join(tmp, "notes"), outside = path.join(tmp, "outside");
const CONFIG = path.join(home, "config.json");
let server: ChildProcess, mock: http.Server, base = "", root = "";

const freePort = () => new Promise<number>((res) => { const s = net.createServer().listen(0, () => { const p = (s.address() as net.AddressInfo).port; s.close(() => res(p)); }); });
const api = async (method: string, url: string, body?: unknown) => {
  const r = await fetch(base + url, { method, headers: body ? { "Content-Type": "application/json" } : {}, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, json: await r.json().catch(() => ({})) as any };
};
const q = (p: string) => `root=${root}&path=${encodeURIComponent(p)}`;
const write = (rel: string, text: string) => { const p = path.join(notes, rel); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, text); };
const read = (rel: string) => fs.readFileSync(path.join(notes, rel), "utf8");
const has = (rel: string) => fs.existsSync(path.join(notes, rel));
const move = (p: string, newParent: string) => api("PATCH", "/api/node", { root, path: p, newParent });

before(async () => {
  for (const d of [notes, outside]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(outside, "secret.md"), "SECRET");
  mock = http.createServer((req, res) => { req.resume(); req.on("end", () => { res.writeHead(200, { ETag: '"x"' }); res.end(); }); });
  await new Promise<void>((r) => mock.listen(0, "127.0.0.1", () => r()));
  const port = await freePort();
  server = spawn(process.execPath, ["--import", "tsx", "server/index.ts"], {
    env: { ...process.env, PORT: String(port), HOST: "127.0.0.1", REPTAR_HOME: home, REPTAR_NOTES_DIR: notes, R2_ENDPOINT: "" }, stdio: "ignore",
  });
  base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 60; i++) { try { await fetch(base + "/api/config"); break; } catch { await new Promise((r) => setTimeout(r, 250)); } }
  root = (await api("POST", "/api/roots", { path: notes })).json.id;
});
after(() => { server?.kill(); mock?.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

test("settings survive many changes at once", async () => {
  const dirs = Array.from({ length: 20 }, (_, i) => path.join(tmp, "many", `f${i}`));
  dirs.forEach((d) => fs.mkdirSync(d, { recursive: true }));
  const added = await Promise.all(dirs.map((d) => api("POST", "/api/roots", { path: d })));
  assert.equal((await api("GET", "/api/roots")).json.length, 21);
  await Promise.all(added.map((a) => api("DELETE", `/api/roots/${a.json.id}`)));
  assert.equal((await api("GET", "/api/roots")).json.length, 1);
  assert.deepEqual(fs.readdirSync(home).filter((f) => f.endsWith(".tmp")), []);
});

test("a damaged settings file is reported, never overwritten or quoted", async () => {
  const good = fs.readFileSync(CONFIG, "utf8");
  const bad = '{"roots":[],"r2":{"secretAccessKey":"hunter2"';
  try {
    for (const text of [bad, "", "hunter2"]) {
      fs.writeFileSync(CONFIG, text);
      const r = await api("POST", "/api/roots", { path: outside });
      assert.equal(r.status, 500);
      assert.ok(!JSON.stringify(r.json).includes("hunter2"));
      assert.equal(fs.readFileSync(CONFIG, "utf8"), text);
    }
  } finally { fs.writeFileSync(CONFIG, good); }
});

test("attachments can't run as the app", async () => {
  write(".assets/evil.html", "<script>1</script>");
  write(".assets/evil.svg", "<svg xmlns='http://www.w3.org/2000/svg'><script>1</script></svg>");
  write(".assets/evil.xhtml", "<html xmlns='http://www.w3.org/1999/xhtml'/>");
  write(".assets/ok.pdf", "%PDF-1.4");
  const get = (p: string) => fetch(`${base}/api/asset?${q(p)}`);
  for (const f of ["evil.html", "evil.xhtml"]) assert.match((await get(".assets/" + f)).headers.get("content-disposition") ?? "", /^attachment/, f);
  for (const f of ["evil.html", "evil.svg", "evil.xhtml", "ok.pdf"]) assert.equal((await get(".assets/" + f)).headers.get("x-content-type-options"), "nosniff", f);
  const svg = await get(".assets/evil.svg");
  assert.match(svg.headers.get("content-security-policy") ?? "", /\bsandbox\b/);
  assert.equal(svg.headers.get("content-disposition"), null);
  assert.match(svg.headers.get("content-type") ?? "", /svg/);
});

test("symlinks can't lead out of the notes folder", async () => {
  fs.symlinkSync(path.join(outside, "secret.md"), path.join(notes, "link.md"));
  fs.symlinkSync(outside, path.join(notes, "linkdir"));
  fs.symlinkSync(path.join(outside, "new.md"), path.join(notes, "dangling.md"));
  write("Real/in.md", "inside");
  fs.symlinkSync(path.join(notes, "Real"), path.join(notes, "alias"));
  for (const p of ["link.md", "linkdir/secret.md"]) {
    assert.equal((await api("GET", `/api/file?${q(p)}`)).status, 400, p);
    assert.equal((await api("GET", `/api/download?${q(p)}`)).status, 400, p);
    assert.equal((await api("GET", `/api/asset?${q(p)}`)).status, 400, p);
    assert.equal((await api("PUT", "/api/file", { root, path: p, content: "x" })).status, 400, p);
    assert.equal((await api("DELETE", `/api/node?${q(p)}`)).status, 400, p);
  }
  assert.equal((await api("POST", "/api/node", { root, parent: "linkdir", type: "note", name: "n" })).status, 400);
  assert.equal((await api("PUT", "/api/asset", { root, path: "linkdir/.assets/a.svg", content: "x" })).status, 400);
  assert.notEqual((await api("POST", "/api/node", { root, parent: "", type: "note", name: "dangling", content: "x" })).status, 500);
  for (const p of ["link.md", "../outside/secret.md"]) await api("POST", "/api/pins", { root, path: p, pinned: true });
  assert.ok(!JSON.stringify((await api("GET", "/api/pins")).json).includes("SECRET"));
  assert.deepEqual(fs.readdirSync(outside), ["secret.md"]);
  assert.equal(fs.readFileSync(path.join(outside, "secret.md"), "utf8"), "SECRET");
  assert.equal((await api("GET", `/api/file?${q("alias/in.md")}`)).json.content, "inside");
});

test("a save without text is refused; permissions are kept", async () => {
  write("Keep.md", "precious"); fs.chmodSync(path.join(notes, "Keep.md"), 0o640);
  for (const content of [undefined, null, 5, {}]) assert.equal((await api("PUT", "/api/file", { root, path: "Keep.md", content })).status, 400);
  assert.equal(read("Keep.md"), "precious");
  assert.equal((await api("PUT", "/api/file", { root, path: "Keep.md", content: "" })).status, 200);
  assert.equal((await api("PUT", "/api/file", { root, path: "Keep.md", content: "new" })).status, 200);
  assert.equal(read("Keep.md"), "new");
  assert.equal(fs.statSync(path.join(notes, "Keep.md")).mode & 0o777, 0o640);
  assert.deepEqual(fs.readdirSync(notes).filter((f) => f.endsWith(".tmp")), []);
});

test("moving a note takes its images along and leaves shared ones for the others", async () => {
  fs.mkdirSync(path.join(notes, "R&D (new)"), { recursive: true });
  write("A/.assets/own-1.png", "OWN"); write("A/.assets/shared-2.png", "SHARED"); write("A/.assets/html-3.png", "HTML"); write("A/.assets/d-4.excalidraw.svg", "<svg/>");
  write("A/One.md", '![o|300](.assets/own-1.png "t")\n![s](.assets/shared-2.png)\n<img alt="h" src=".assets/html-3.png">\n![d](.assets/d-4.excalidraw.svg)\n[two](Two.md#part)\n[web](https://x.com/own-1.png)\n![gone](.assets/missing.png)\n');
  write("A/Two.md", "![s](.assets/shared-2.png)\n");
  write("R&D (new)/.assets/own-1.png", "DIFFERENT");
  const r = await move("A/One.md", "R&D (new)");
  assert.equal(r.json.path, "R&D (new)/One.md");
  assert.deepEqual(r.json.changed, ["R&D (new)/One.md"]);
  const t = read("R&D (new)/One.md");
  assert.ok(t.includes('![o|300](.assets/own-1%201.png "t")'), t);
  assert.ok(t.includes("![s](../A/.assets/shared-2.png)"), t);
  assert.ok(t.includes('<img alt="h" src=".assets/html-3.png">'), t);
  assert.ok(t.includes("[two](../A/Two.md#part)"), t);
  assert.ok(t.includes("https://x.com/own-1.png") && t.includes(".assets/missing.png"), t);
  assert.equal(read("R&D (new)/.assets/own-1 1.png"), "OWN");
  assert.equal(read("R&D (new)/.assets/own-1.png"), "DIFFERENT");
  assert.ok(has("R&D (new)/.assets/html-3.png") && has("R&D (new)/.assets/d-4.excalidraw.svg") && has("A/.assets/shared-2.png"));
  assert.ok(!has("A/.assets/own-1.png") && !has("A/.assets/html-3.png"));
  const back = await move("R&D (new)/One.md", "A");
  assert.deepEqual(back.json.changed, []);
  assert.ok(has(path.join("A", read(back.json.path).match(/!\[s\]\((.+?)\)/)![1])));
  assert.ok(has("A/.assets/own-1 1.png"));
});

test("moving or renaming a folder keeps images working on both sides", async () => {
  write("F/G/.assets/g-1.png", "G"); write("F/G/In.md", "![g](.assets/g-1.png) ![o](../../O/.assets/o-1.png)");
  write("O/.assets/o-1.png", "O"); write("O/Out.md", "![g](../F/G/.assets/g-1.png)");
  const r = await move("F/G", "");
  assert.equal(r.json.path, "G");
  assert.equal(read("G/In.md"), "![g](.assets/g-1.png) ![o](../O/.assets/o-1.png)");
  assert.equal(read("O/Out.md"), "![g](../G/.assets/g-1.png)");
  await api("PATCH", "/api/node", { root, path: "G", name: "New name" });
  assert.equal(read("O/Out.md"), "![g](../New%20name/.assets/g-1.png)");
  assert.equal(read("New name/In.md"), "![g](.assets/g-1.png) ![o](../O/.assets/o-1.png)");
});

test("a name can change only in upper/lower case, but not onto another note", async () => {
  write("case.md", "c"); write("taken.md", "t");
  assert.equal((await api("PATCH", "/api/node", { root, path: "case.md", name: "Case" })).json.path, "Case.md");
  assert.ok(fs.readdirSync(notes).includes("Case.md") && !fs.readdirSync(notes).includes("case.md"));
  assert.equal((await api("PATCH", "/api/node", { root, path: "Case.md", name: "taken" })).status, 409);
  assert.equal(read("taken.md"), "t");
});

test("Upload assets updates <img> tags, and keeps or trashes the local files", async () => {
  const addr = mock.address() as net.AddressInfo;
  await api("PUT", "/api/settings/r2", { accountId: "a", accessKeyId: "k", secretAccessKey: "s", bucket: "b", publicUrl: "https://cdn.example.com", endpoint: `http://127.0.0.1:${addr.port}` });
  write("U/.assets/tag-1.png", "TAG"); write("U/.assets/cover-2.png", "COVER");
  fs.symlinkSync(path.join(outside, "secret.md"), path.join(notes, "U/.assets/leak-3.png"));
  write("U/Pics.md", '---\ncover: .assets/cover-2.png\n---\n\n![m](.assets/tag-1.png)\n<img src=".assets/tag-1.png">\n![c](.assets/cover-2.png)\n![l](.assets/leak-3.png)\n');
  assert.equal((await api("POST", "/api/assets/upload")).status, 200);
  const t = read("U/Pics.md");
  assert.match(t, /<img src="https:\/\/cdn\.example\.com\/[^"]+tag-1\.png">/);
  assert.ok(t.includes("cover: .assets/cover-2.png") && has("U/.assets/cover-2.png"));
  assert.ok(t.includes("![l](.assets/leak-3.png)") && fs.existsSync(path.join(outside, "secret.md")));
  assert.ok(!has("U/.assets/tag-1.png"));
  const item = (await api("GET", "/api/trash")).json.find((x: any) => x.path === "U/.assets/tag-1.png");
  assert.equal(item?.type, "file");
  assert.equal((await api("POST", `/api/trash/${item.id}/restore`)).status, 200);
  assert.equal(read("U/.assets/tag-1.png"), "TAG");
});

test("invalid trash ids can't wipe the trash directory", async () => {
  write("KeepTrash.md", "keep");
  const del = await api("DELETE", `/api/node?${q("KeepTrash.md")}`);
  assert.ok(del.json.trashId);
  assert.equal((await api("DELETE", "/api/trash/...")).status, 400);
  assert.equal((await api("POST", "/api/trash/.../restore")).status, 400);
  assert.ok((await api("GET", "/api/trash")).json.some((t: any) => t.id === del.json.trashId));
});

test("directory requests fail cleanly and assets support Range requests", async () => {
  write("DirCheck/.assets/clip.bin", "0123456789");
  assert.equal((await api("GET", `/api/file?${q("DirCheck")}`)).status, 400);
  assert.equal((await api("GET", `/api/asset?${q("DirCheck")}`)).status, 404);
  const partial = await fetch(`${base}/api/asset?${q("DirCheck/.assets/clip.bin")}`, { headers: { Range: "bytes=2-5" } });
  assert.equal(partial.status, 206);
  assert.equal(await partial.text(), "2345");
});

test("batch R2 upload disambiguates duplicate basenames across folders", async () => {
  const uploadedUrls: string[] = [];
  const addr = mock.address() as net.AddressInfo;
  await api("PUT", "/api/settings/r2", { accountId: "a", accessKeyId: "k", secretAccessKey: "s", bucket: "b", publicUrl: "https://cdn.example.com", endpoint: `http://127.0.0.1:${addr.port}` });
  write("D1/.assets/same.png", "ONE"); write("D1/One.md", "![a](.assets/same.png)\n");
  write("D2/.assets/same.png", "TWO"); write("D2/Two.md", "![b](.assets/same.png)\n");
  const up = await api("POST", "/api/assets/upload");
  assert.equal(up.status, 200);
  assert.equal(up.json.uploaded, 2);
  const u1 = read("D1/One.md").match(/\((https:\/\/[^)]+)\)/)?.[1];
  const u2 = read("D2/Two.md").match(/\((https:\/\/[^)]+)\)/)?.[1];
  assert.ok(u1 && u2 && u1 !== u2, `Expected distinct URLs, got ${u1} and ${u2}`);
  uploadedUrls.push(u1, u2);
  assert.equal(has("D1/.assets"), false);
  assert.equal(has("D2/.assets"), false);
});
