import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn, ChildProcess } from "node:child_process";
import net from "node:net";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { findNote, mapWiki, mentionOf, refTo } from "../src/wiki";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "reptar-links-")), dir = path.join(tmp, "notes");
let server: ChildProcess, base = "", root = "";
const freePort = () => new Promise<number>((res) => { const s = net.createServer().listen(0, () => { const p = (s.address() as net.AddressInfo).port; s.close(() => res(p)); }); });
const api = async (method: string, url: string, body?: unknown) => {
  const r = await fetch(base + url, { method, headers: body ? { "Content-Type": "application/json" } : {}, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, json: (await r.json().catch(() => ({}))) as any };
};
const put = (p: string, text: string) => { fs.mkdirSync(path.dirname(path.join(dir, p)), { recursive: true }); fs.writeFileSync(path.join(dir, p), text); };
const get = (p: string) => fs.readFileSync(path.join(dir, p), "utf8");
const patch = (p: string, change: object) => api("PATCH", "/api/node", { root, path: p, ...change });
const listed = async (at = "") => {
  let nodes = (await api("GET", `/api/tree/${root}`)).json as any[];
  for (const part of at.split("/").filter(Boolean)) nodes = nodes.find((n) => n.name === part).children;
  return nodes.filter((n) => n.pos !== undefined).sort((a, b) => a.pos - b.pos).map((n) => n.name);
};

before(async () => {
  fs.mkdirSync(dir, { recursive: true });
  const port = await freePort();
  server = spawn(process.execPath, ["--import", "tsx", "server/index.ts"], { env: { ...process.env, PORT: String(port), HOST: "127.0.0.1", REPTAR_HOME: path.join(tmp, "home"), REPTAR_NOTES_DIR: dir }, stdio: "ignore" });
  base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 60; i++) { try { await fetch(base + "/api/config"); break; } catch { await new Promise((r) => setTimeout(r, 250)); } }
  root = (await api("POST", "/api/roots", { path: dir })).json.id;
});
after(() => { server?.kill(); fs.rmSync(tmp, { recursive: true, force: true }); });

test("a [[link]] finds its note by name, path, case and heading", () => {
  const paths = ["Plan.md", "a/Plan.md", "a/Trip.md", "b/Trip.md", "C# tips.md"];
  assert.deepEqual(findNote("plan", paths, "b/Trip.md"), { path: "Plan.md", heading: "" });
  assert.equal(findNote("a/plan.md", paths, "x.md").path, "a/Plan.md");
  assert.equal(findNote("Trip", paths, "b/Other.md").path, "b/Trip.md");
  assert.deepEqual(findNote("Trip#Day 2", paths, "a/Plan.md"), { path: "a/Trip.md", heading: "Day 2" });
  assert.deepEqual(findNote("#Here", paths, "a/Plan.md"), { path: "a/Plan.md", heading: "Here" });
  assert.equal(findNote("C# tips", paths, "x.md").path, "C# tips.md");
  assert.equal(findNote("rip", paths, "x.md").path, null);
  assert.equal(refTo("a/Plan.md", paths, "x.md"), "a/Plan");
  for (const p of paths) assert.equal(findNote(refTo(p, paths, "q.md"), paths, "q.md").path, p);
});

test("links in code are left alone; aliases and table pipes are kept", () => {
  const text = "[[A]] `[[A]]` ``x [[A]] ` y`` [[A|see]] | [[A\\|t]] |\n\n```md\n[[A]]\n```\n\n[[A#H]]\n";
  assert.equal(mapWiki(text, (r) => r.replace("A", "B")), "[[B]] `[[A]]` ``x [[A]] ` y`` [[B|see]] | [[B\\|t]] |\n\n```md\n[[A]]\n```\n\n[[B#H]]\n");
  assert.equal(mentionOf("```\n[[A]]\n```", "x.md", "A.md", ["A.md", "x.md"]), null);
  assert.equal(mentionOf("- [ ] ask [[A|her]] **soon**", "x.md", "A.md", ["A.md", "x.md"]), "ask her soon");
});

test("backlinks list wiki links and ordinary Markdown links", async () => {
  put("Target.md", "me"); put("one.md", "see [[target]]"); put("sub/two.md", "and [this](../Target.md#x)"); put("three.md", "`[[Target]]` and Target");
  const r = await api("GET", `/api/backlinks?root=${root}&path=Target.md`);
  assert.deepEqual(r.json.map((b: any) => b.path).sort(), ["one.md", "sub/two.md"]);
  assert.equal((await api("GET", `/api/backlinks?root=${root}&path=../../x.md`)).status, 400);
});

test("renaming and moving notes and folders keeps [[links]] pointing at them", async () => {
  put("r/Old.md", "[[#Top]] [[Friend]]"); put("r/Friend.md", "[[Old]] [[Old#Part|why]] [[Nowhere]] `[[Old]]`"); put("r/Quiet.md", "nothing");
  const quiet = fs.statSync(path.join(dir, "r/Quiet.md")).mtimeMs;
  const ren = await patch("r/Old.md", { name: "New" });
  assert.deepEqual(ren.json, { path: "r/New.md", changed: ["r/Friend.md"] });
  assert.equal(get("r/Friend.md"), "[[New]] [[New#Part|why]] [[Nowhere]] `[[Old]]`");
  assert.equal(get("r/New.md"), "[[#Top]] [[Friend]]");
  assert.equal(fs.statSync(path.join(dir, "r/Quiet.md")).mtimeMs, quiet);

  put("s/Friend.md", "other"); put("t.md", "[[r/Friend]]");
  assert.deepEqual((await patch("r", { name: "r2" })).json.changed, ["t.md"]);
  assert.equal(get("t.md"), "[[r2/Friend]]");

  put("u/Solo.md", "x"); put("v.md", "[[Solo]]");
  assert.deepEqual((await patch("u/Solo.md", { newParent: "s" })).json.changed, []);
  await patch("s/Friend.md", { name: "Solo2" });
  assert.equal(get("v.md"), "[[Solo]]");
});

test("a rename that would hijack someone else's link fixes that link", async () => {
  put("h/Alpha.md", "real"); put("h/x/Beta.md", "b"); put("w.md", "[[Alpha]]");
  await patch("h/x/Beta.md", { name: "Alpha" });
  assert.equal(get("w.md"), "[[Alpha]]");
  await patch("h/x/Alpha.md", { newParent: "" });
  assert.equal(get("w.md"), "[[h/Alpha]]");
});

test("manual order is remembered and follows renames, moves and folders", async () => {
  for (const n of ["a", "b", "c"]) put(`o/${n}.md`, n);
  put("o/d/z.md", "z"); put("o/d/y.md", "y");
  assert.equal((await api("PUT", "/api/order", { root, dir: "o", names: ["c.md", "d", "a.md", "b.md", "ghost.md", "a.md"] })).status, 200);
  await api("PUT", "/api/order", { root, dir: "o/d", names: ["z.md", "y.md"] });
  assert.deepEqual(await listed("o"), ["c", "d", "a", "b"]);
  await patch("o/a.md", { name: "aa" });
  assert.deepEqual(await listed("o"), ["c", "d", "aa", "b"]);
  await patch("o/c.md", { newParent: "" });
  assert.deepEqual(await listed("o"), ["d", "aa", "b"]);
  await patch("o", { name: "o2" });
  assert.deepEqual(await listed("o2"), ["d", "aa", "b"]);
  assert.deepEqual(await listed("o2/d"), ["z", "y"]);
  const del = await api("DELETE", `/api/node?root=${root}&path=o2/aa.md`);
  await api("POST", `/api/trash/${del.json.trashId}/restore`);
  assert.deepEqual(await listed("o2"), ["d", "aa", "b"]);
  assert.equal((await api("PUT", "/api/order", { root, dir: "../..", names: [] })).status, 400);
  assert.equal((await api("PUT", "/api/order", { root, dir: "o2" })).status, 400);
});
