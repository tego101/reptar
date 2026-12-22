import express from "express";
import multer from "multer";
import fs from "node:fs/promises";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import mime from "mime-types";
import { S3Client, PutObjectCommand, DeleteObjectCommand } from "@aws-sdk/client-s3";

try { process.loadEnvFile(".env"); } catch {}

const PORT = Number(process.env.PORT || 7777);
const HOST_SPEC = process.env.HOST || "localhost,tailscale";
const HOME_DIR = process.env.REPTAR_HOME || path.join(os.homedir(), ".reptar");
const CONFIG_FILE = path.join(HOME_DIR, "config.json");
const DEFAULT_NOTES_DIR = process.env.REPTAR_NOTES_DIR || path.join(os.homedir(), "Notes");
const ASSETS = ".assets";

type Root = { id: string; name: string; path: string };
type Pin = { root: string; path: string };
type R2Cfg = { accountId: string; accessKeyId: string; secretAccessKey: string; bucket: string; publicUrl: string; prefix?: string; endpoint?: string };
type Config = { roots: Root[]; pins?: Pin[]; r2?: R2Cfg };

async function loadConfig(): Promise<Config> {
  try { return JSON.parse(await fs.readFile(CONFIG_FILE, "utf8")); } catch { return { roots: [] }; }
}
async function saveConfig(c: Config) {
  await fs.mkdir(HOME_DIR, { recursive: true });
  await fs.writeFile(CONFIG_FILE, JSON.stringify(c, null, 2), { mode: 0o600 });
  await fs.chmod(CONFIG_FILE, 0o600).catch(() => {});
}

const complete = (c?: Partial<R2Cfg> | null): c is R2Cfg => !!(c && (c.accountId || c.endpoint) && c.accessKeyId && c.secretAccessKey && c.bucket && c.publicUrl);
function envR2(): Partial<R2Cfg> {
  const e = process.env;
  return { accountId: e.R2_ACCOUNT_ID, accessKeyId: e.R2_ACCESS_KEY_ID, secretAccessKey: e.R2_SECRET_ACCESS_KEY, bucket: e.R2_BUCKET, publicUrl: e.R2_PUBLIC_URL, prefix: e.R2_PREFIX, endpoint: e.R2_ENDPOINT };
}
let r2Cache: { key: string; val: { bucket: string; pub: string; prefix: string; client: S3Client } } | null = null;
async function getR2() {
  const cfg = (await loadConfig()).r2;
  const c = complete(cfg) ? cfg : (complete(envR2()) ? (envR2() as R2Cfg) : null);
  if (!c) return null;
  const key = JSON.stringify(c);
  if (r2Cache?.key !== key) {
    r2Cache = { key, val: {
      bucket: c.bucket, pub: c.publicUrl.replace(/\/$/, ""), prefix: (c.prefix || "notes").replace(/^\/|\/$/g, ""),
      client: new S3Client({ region: "auto", forcePathStyle: true, endpoint: c.endpoint || `https://${c.accountId}.r2.cloudflarestorage.com`, credentials: { accessKeyId: c.accessKeyId, secretAccessKey: c.secretAccessKey } }),
    } };
  }
  return r2Cache.val;
}

async function putR2(body: Buffer, filename: string, contentType: string) {
  const r2 = await getR2();
  if (!r2) throw new HttpError(400, "R2 is not configured — open Settings (gear icon) to add it");
  const key = `${r2.prefix}/${new Date().toISOString().slice(0, 7)}/${filename}`;
  await r2.client.send(new PutObjectCommand({ Bucket: r2.bucket, Key: key, Body: body, ContentType: contentType }));
  return `${r2.pub}/${key}`;
}

class HttpError extends Error { constructor(public status: number, msg: string, public data?: Record<string, unknown>) { super(msg); } }
const wrap = (fn: express.RequestHandler): express.RequestHandler => (req, res, next) =>
  Promise.resolve(fn(req, res, next)).catch(next);

async function getRoot(id: unknown): Promise<Root> {
  const r = (await loadConfig()).roots.find((x) => x.id === id);
  if (!r) throw new HttpError(404, "Unknown folder");
  return r;
}
function inside(root: Root, rel: unknown = ""): string {
  const abs = path.resolve(root.path, String(rel || ""));
  if (abs !== root.path && !abs.startsWith(root.path + path.sep)) throw new HttpError(400, "Path escapes folder");
  return abs;
}
const cleanName = (n: unknown) => {
  const s = String(n ?? "").replace(/[\\/\0]/g, "-").trim();
  if (!s || s === "." || s === ".." || s.startsWith(".")) throw new HttpError(400, "Invalid name");
  return s;
};
async function uniquePath(dir: string, base: string, ext = "") {
  let i = 0, p: string;
  do { p = path.join(dir, i ? `${base} ${i}${ext}` : `${base}${ext}`); i++; } while (existsSync(p));
  return p;
}

type TreeNode = { name: string; path: string; type: "folder" | "note"; mtime?: number; children?: TreeNode[] };
async function readTree(abs: string, rel: string): Promise<TreeNode[]> {
  const entries = await fs.readdir(abs, { withFileTypes: true });
  const out: TreeNode[] = [];
  for (const e of entries) {
    if (e.name.startsWith(".")) continue;
    const childRel = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) out.push({ name: e.name, path: childRel, type: "folder", children: await readTree(path.join(abs, e.name), childRel) });
    else if (e.isFile() && e.name.toLowerCase().endsWith(".md"))
      out.push({ name: e.name.replace(/\.md$/i, ""), path: childRel, type: "note", mtime: (await fs.stat(path.join(abs, e.name))).mtimeMs });
  }
  const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
  return out.sort((a, b) => (a.type === b.type ? collator.compare(a.name, b.name) : a.type === "folder" ? -1 : 1));
}

async function remapPins(rootId: string, from: string, to: string | null) {
  const cfg = await loadConfig();
  if (!cfg.pins?.length) return;
  cfg.pins = cfg.pins.flatMap((p) => {
    if (p.root !== rootId || (p.path !== from && !p.path.startsWith(from + "/"))) return [p];
    return to === null ? [] : [{ root: rootId, path: to + p.path.slice(from.length) }];
  });
  await saveConfig(cfg);
}

const clip = (t: string, n: number) => (t.length <= n ? t : t.slice(0, n).replace(/\s+\S*$/, "") + "…");
type NoteInfo = { root: string; rootName: string; path: string; name: string; mtime: number; snippet: string; tags: string[] };
const FM = /^\uFEFF?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/;
function parseNote(text: string) {
  const m = text.match(FM);
  const body = m ? text.slice(m[0].length) : text;
  let tags: string[] = [];
  if (m) {
    const inline = m[1].match(/^tags:\s*\[(.*)\]\s*$/m);
    if (inline) tags = inline[1].split(",").map((t) => t.trim().replace(/^["']|["']$/g, "")).filter(Boolean);
    else { const block = m[1].match(/^tags:\s*\r?\n((?:\s*-\s*.+\r?\n?)+)/m); if (block) tags = [...block[1].matchAll(/-\s*(.+)/g)].map((x) => x[1].trim().replace(/^["']|["']$/g, "")); }
  }
  const plain = body
    .replace(/^\s*#\s+.*(?:\r?\n|$)/, "")
    .replace(/```[\s\S]*?```/g, " ").replace(/!\[[^\]]*\]\([^)]*\)/g, " ").replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^\s*\|?[\s:|-]+\|?\s*$/gm, " ")
    .replace(/^\s*(?:#{1,6}\s+|>\s*|[-*+]\s+(?:\[[ xX]\]\s+)?|\d+[.)]\s+)/gm, "")
    .replace(/\|/g, " ").replace(/[*_`~]/g, "").replace(/\s+/g, " ").trim();
  return { body, plain, tags };
}
async function noteInfo(root: Root, abs: string, mtime?: number): Promise<NoteInfo> {
  const text = await fs.readFile(abs, "utf8");
  const { plain, tags } = parseNote(text);
  return {
    root: root.id, rootName: root.name, path: path.relative(root.path, abs).split(path.sep).join("/"),
    name: path.basename(abs).replace(/\.md$/i, ""), mtime: mtime ?? (await fs.stat(abs)).mtimeMs, snippet: clip(plain, 220), tags,
  };
}
const tagCache = new Map<string, { mtime: number; tags: string[] }>();
async function tagsOf(abs: string, mtime: number): Promise<string[]> {
  const hit = tagCache.get(abs);
  if (hit && hit.mtime === mtime) return hit.tags;
  const tags = parseNote(await fs.readFile(abs, "utf8")).tags;
  tagCache.set(abs, { mtime, tags });
  return tags;
}
async function collect(root: Root) {
  const notes: { abs: string; mtime: number }[] = [];
  const folders = new Map<string, number>();
  for (const abs of await walkNotes(root.path)) {
    notes.push({ abs, mtime: (await fs.stat(abs)).mtimeMs });
    let dir = path.dirname(path.relative(root.path, abs));
    while (dir && dir !== ".") { const k = dir.split(path.sep).join("/"); folders.set(k, (folders.get(k) || 0) + 1); dir = path.dirname(dir); }
  }
  const addEmpty = async (dir: string, rel: string) => {
    for (const e of await fs.readdir(dir, { withFileTypes: true }).catch(() => [])) {
      if (!e.isDirectory() || e.name.startsWith(".")) continue;
      const r = rel ? `${rel}/${e.name}` : e.name; if (!folders.has(r)) folders.set(r, 0); await addEmpty(path.join(dir, e.name), r);
    }
  };
  await addEmpty(root.path, "");
  return { notes, folders };
}

const TRASH_DIR = path.join(HOME_DIR, "trash");
const TRASH_DAYS = 30;
type TrashMeta = { id: string; root: string; rootName: string; path: string; name: string; type: "note" | "folder"; deletedAt: number };
async function moveAny(from: string, to: string) {
  try { await fs.rename(from, to); }
  catch (e: any) { if (e.code !== "EXDEV") throw e; await fs.cp(from, to, { recursive: true }); await fs.rm(from, { recursive: true }); }
}
async function moveToTrash(root: Root, abs: string, rel: string): Promise<TrashMeta> {
  const stat = await fs.stat(abs);
  const id = `${Date.now()}-${crypto.randomBytes(3).toString("hex")}`;
  const dir = path.join(TRASH_DIR, id);
  await fs.mkdir(dir, { recursive: true });
  await moveAny(abs, path.join(dir, "item"));
  const meta: TrashMeta = { id, root: root.id, rootName: root.name, path: rel, name: path.basename(abs).replace(/\.md$/i, ""), type: stat.isDirectory() ? "folder" : "note", deletedAt: Date.now() };
  await fs.writeFile(path.join(dir, "meta.json"), JSON.stringify(meta));
  return meta;
}
async function listTrash(): Promise<TrashMeta[]> {
  const out: TrashMeta[] = [];
  for (const id of await fs.readdir(TRASH_DIR).catch(() => [] as string[])) {
    try { out.push(JSON.parse(await fs.readFile(path.join(TRASH_DIR, id, "meta.json"), "utf8"))); } catch {}
  }
  return out.sort((a, b) => b.deletedAt - a.deletedAt);
}
async function purgeOldTrash() {
  const cutoff = Date.now() - TRASH_DAYS * 86400_000;
  for (const m of await listTrash()) if (m.deletedAt < cutoff) await fs.rm(path.join(TRASH_DIR, m.id), { recursive: true }).catch(() => {});
}

const app = express();
app.disable("x-powered-by");

const localAddrs = () => new Set(Object.values(os.networkInterfaces()).flat().map((i) => i?.address).filter(Boolean) as string[]);
const extraHosts = (process.env.ALLOWED_HOSTS || "").split(",").map((h) => h.trim().toLowerCase()).filter(Boolean);
function hostAllowed(header: string | undefined): boolean {
  if (!header) return false;
  const h = header.toLowerCase().replace(/:\d+$/, "").replace(/^\[|\]$/g, "");
  return ["localhost", "127.0.0.1", "::1", os.hostname().toLowerCase()].includes(h) || localAddrs().has(h) ||
    h.endsWith(".ts.net") || h.endsWith(".local") || h.endsWith(".localhost") || extraHosts.includes(h);
}
app.use((req, res, next) => {
  if (!hostAllowed(req.headers.host)) return res.status(403).json({ error: `Host "${req.headers.host}" is not allowed. Add it to ALLOWED_HOSTS.` });
  const origin = req.headers.origin;
  if (origin && !["GET", "HEAD", "OPTIONS"].includes(req.method)) {
    let ok = false; try { ok = new URL(origin).host === req.headers.host; } catch {}
    if (!ok) return res.status(403).json({ error: "Cross-origin request blocked" });
  }
  next();
});
app.use(express.json({ limit: "20mb" }));
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 100 * 1024 * 1024 } });

app.get("/api/config", wrap(async (_req, res) => { res.json({ r2: !!(await getR2()), home: os.homedir(), defaultNotesDir: DEFAULT_NOTES_DIR }); }));

app.get("/api/roots", wrap(async (_req, res) => {
  const { roots } = await loadConfig();
  res.json(roots.map((r) => ({ ...r, exists: existsSync(r.path) })));
}));
app.post("/api/roots", wrap(async (req, res) => {
  const cfg = await loadConfig();
  let abs: string;
  if (req.body.create) {
    const base = req.body.parent ? path.resolve(String(req.body.parent)) : DEFAULT_NOTES_DIR;
    abs = path.join(base, cleanName(req.body.name));
    await fs.mkdir(abs, { recursive: true });
  } else {
    abs = path.resolve(String(req.body.path || ""));
    if (!(await fs.stat(abs).catch(() => null))?.isDirectory()) throw new HttpError(400, "Not a folder");
  }
  const existing = cfg.roots.find((r) => r.path === abs);
  if (existing) return res.json(existing);
  const root = { id: crypto.randomUUID().slice(0, 8), name: req.body.name?.trim() || path.basename(abs), path: abs };
  cfg.roots.push(root);
  await saveConfig(cfg);
  res.json(root);
}));
app.patch("/api/roots/:id", wrap(async (req, res) => {
  const cfg = await loadConfig();
  const r = cfg.roots.find((x) => x.id === req.params.id);
  if (!r) throw new HttpError(404, "Unknown folder");
  r.name = cleanName(req.body.name);
  await saveConfig(cfg);
  res.json(r);
}));
app.delete("/api/roots/:id", wrap(async (req, res) => {
  const cfg = await loadConfig();
  cfg.roots = cfg.roots.filter((r) => r.id !== req.params.id);
  await saveConfig(cfg);
  res.json({ ok: true });
}));

app.get("/api/fs", wrap(async (req, res) => {
  const dir = path.resolve(String(req.query.path || os.homedir()));
  const showHidden = req.query.hidden === "1";
  const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => { throw new HttpError(400, "Cannot read folder"); });
  const vis = entries.filter((e) => showHidden || !e.name.startsWith("."));
  const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name, undefined, { numeric: true });
  const dirs = await Promise.all(vis.filter((e) => e.isDirectory()).map(async (e) => {
    const inner = await fs.readdir(path.join(dir, e.name)).catch(() => [] as string[]);
    return { name: e.name, md: inner.filter((n) => /\.md$/i.test(n)).length };
  }));
  const files = vis.filter((e) => e.isFile()).map((e) => ({ name: e.name, md: /\.md$/i.test(e.name) })).sort(byName).slice(0, 300);
  res.json({ path: dir, parent: path.dirname(dir) === dir ? null : path.dirname(dir), dirs: dirs.sort(byName), files });
}));
app.post("/api/fs/mkdir", wrap(async (req, res) => {
  const p = path.join(path.resolve(String(req.body.path)), cleanName(req.body.name));
  await fs.mkdir(p, { recursive: true });
  res.json({ path: p });
}));

app.get("/api/tree/:root", wrap(async (req, res) => {
  const root = await getRoot(req.params.root);
  res.json(await readTree(root.path, ""));
}));
app.post("/api/node", wrap(async (req, res) => {
  const root = await getRoot(req.body.root);
  const parent = inside(root, req.body.parent);
  const name = cleanName(req.body.name || (req.body.type === "folder" ? "New folder" : "Untitled"));
  if (req.body.type === "folder") {
    const p = await uniquePath(parent, name);
    await fs.mkdir(p);
    return res.json({ path: path.relative(root.path, p).split(path.sep).join("/") });
  }
  const p = await uniquePath(parent, name.replace(/\.md$/i, ""), ".md");
  await fs.writeFile(p, req.body.content ?? "");
  res.json({ path: path.relative(root.path, p).split(path.sep).join("/") });
}));
app.patch("/api/node", wrap(async (req, res) => {
  const root = await getRoot(req.body.root);
  const from = inside(root, req.body.path);
  if (from === root.path) throw new HttpError(400, "Cannot rename the root here");
  const isNote = (await fs.stat(from)).isFile();
  let to: string;
  if (req.body.newParent !== undefined) {
    to = path.join(inside(root, req.body.newParent), path.basename(from));
    if (to === from) return res.json({ path: req.body.path });
    if (to.startsWith(from + path.sep)) throw new HttpError(400, "Cannot move a folder into itself");
  } else {
    const n = cleanName(req.body.name);
    to = path.join(path.dirname(from), isNote ? n.replace(/\.md$/i, "") + ".md" : n);
  }
  if (existsSync(to) && to !== from) throw new HttpError(409, "Something with that name already exists");
  await fs.rename(from, to);
  const newRel = path.relative(root.path, to).split(path.sep).join("/");
  await remapPins(root.id, path.relative(root.path, from).split(path.sep).join("/"), newRel);
  res.json({ path: newRel });
}));
app.delete("/api/node", wrap(async (req, res) => {
  const root = await getRoot(req.query.root);
  const p = inside(root, req.query.path);
  if (p === root.path) throw new HttpError(400, "Cannot delete the root");
  const rel = path.relative(root.path, p).split(path.sep).join("/");
  const meta = await moveToTrash(root, p, rel);
  await remapPins(root.id, rel, null);
  res.json({ ok: true, trashId: meta.id });
}));

app.get("/api/file", wrap(async (req, res) => {
  const root = await getRoot(req.query.root);
  const p = inside(root, req.query.path);
  res.json({ content: await fs.readFile(p, "utf8"), mtime: (await fs.stat(p)).mtimeMs });
}));
app.get("/api/stat", wrap(async (req, res) => {
  const root = await getRoot(req.query.root);
  res.json({ mtime: (await fs.stat(inside(root, req.query.path))).mtimeMs });
}));
app.get("/api/download", wrap(async (req, res) => {
  const root = await getRoot(req.query.root);
  const p = inside(root, req.query.path);
  res.download(p, path.basename(p));
}));
app.put("/api/file", wrap(async (req, res) => {
  const root = await getRoot(req.body.root);
  const p = inside(root, req.body.path);
  if (!existsSync(p)) throw new HttpError(404, "Note no longer exists");
  const base = req.body.baseMtime, cur = (await fs.stat(p)).mtimeMs;
  if (typeof base === "number" && !req.body.force && Math.abs(cur - base) > 1)
    throw new HttpError(409, "This note changed on disk", { conflict: true, mtime: cur, content: await fs.readFile(p, "utf8") });
  await fs.writeFile(p, String(req.body.content ?? ""));
  res.json({ ok: true, mtime: (await fs.stat(p)).mtimeMs });
}));

const MEDIA_EXT = /\.(png|jpe?g|gif|webp|avif|svg|ico|bmp|mp4|webm|mov|mp3|wav|ogg|pdf)$/i;
async function findSiteAsset(root: Root, urlPath: string): Promise<string | null> {
  let rel = urlPath; try { rel = decodeURI(urlPath); } catch {}
  rel = rel.split(/[?#]/)[0].replace(/^\/+/, "");
  if (!rel || rel.split("/").includes("..") || !MEDIA_EXT.test(rel)) return null;
  let dir = root.path;
  for (let i = 0; i < 8; i++) {
    for (const sub of ["public", "static", "src/assets", ""]) {
      const cand = path.join(dir, sub, rel);
      if (existsSync(cand) && (await fs.stat(cand)).isFile()) return cand;
    }
    const up = path.dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  return null;
}
app.get("/api/asset", wrap(async (req, res) => {
  const root = await getRoot(req.query.root);
  const raw = String(req.query.path || "");
  const p = raw.startsWith("/") ? await findSiteAsset(root, raw) : inside(root, raw);
  if (!p) throw new HttpError(404, "Asset not found");
  res.type(mime.lookup(p) || "application/octet-stream");
  res.setHeader("Cache-Control", "no-cache");
  res.send(await fs.readFile(p));
}));
app.put("/api/asset", wrap(async (req, res) => {
  const root = await getRoot(req.body.root);
  const p = inside(root, req.body.path);
  if (!p.includes(path.sep + ASSETS + path.sep)) throw new HttpError(400, "Assets must live in a .assets folder");
  await fs.mkdir(path.dirname(p), { recursive: true });
  await fs.writeFile(p, String(req.body.content));
  res.json({ ok: true });
}));

app.post("/api/upload", upload.single("file"), wrap(async (req, res) => {
  const f = req.file;
  if (!f) throw new HttpError(400, "No file");
  const ext = path.extname(f.originalname) || (mime.extension(f.mimetype) ? "." + mime.extension(f.mimetype) : "");
  const stem = path.basename(f.originalname, path.extname(f.originalname)).replace(/[^\w.-]+/g, "-").slice(0, 60) || "file";
  const unique = `${stem}-${crypto.randomBytes(3).toString("hex")}${ext}`;
  if (req.body.target === "r2") {
    return res.json({ url: await putR2(f.buffer, unique, f.mimetype), name: f.originalname, mime: f.mimetype, remote: true });
  }
  const root = await getRoot(req.body.root);
  const dir = path.join(inside(root, req.body.dir), ASSETS);
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(dir, unique), f.buffer);
  res.json({ url: `${ASSETS}/${unique}`, name: f.originalname, mime: f.mimetype, remote: false });
}));

async function resolvePins(): Promise<NoteInfo[]> {
  const cfg = await loadConfig();
  const out: NoteInfo[] = [];
  for (const pin of cfg.pins || []) {
    const root = cfg.roots.find((r) => r.id === pin.root);
    if (!root) continue;
    const abs = path.join(root.path, pin.path);
    if (existsSync(abs)) out.push(await noteInfo(root, abs));
  }
  return out;
}
app.get("/api/pins", wrap(async (_req, res) => res.json(await resolvePins())));
app.post("/api/pins", wrap(async (req, res) => {
  const cfg = await loadConfig();
  const { root, path: p, pinned } = req.body as { root: string; path: string; pinned: boolean };
  cfg.pins = (cfg.pins || []).filter((x) => !(x.root === root && x.path === p));
  if (pinned) cfg.pins.unshift({ root, path: p });
  await saveConfig(cfg);
  res.json({ ok: true });
}));
app.get("/api/overview", wrap(async (_req, res) => {
  const cfg = await loadConfig();
  const all: { root: Root; abs: string; mtime: number }[] = [];
  const stats = [];
  for (const root of cfg.roots) {
    if (!existsSync(root.path)) { stats.push({ root: root.id, name: root.name, path: root.path, missing: true, notes: 0, folders: [] }); continue; }
    const { notes, folders } = await collect(root);
    notes.forEach((n) => all.push({ root, ...n }));
    stats.push({
      root: root.id, name: root.name, path: root.path, notes: notes.length,
      folders: [...folders].filter(([k]) => !k.includes("/")).map(([k, n]) => ({ path: k, name: k, notes: n })).sort((a, b) => a.name.localeCompare(b.name)),
    });
  }
  all.sort((a, b) => b.mtime - a.mtime);
  const recent = await Promise.all(all.slice(0, 24).map((n) => noteInfo(n.root, n.abs, n.mtime)));
  const counts = new Map<string, number>();
  for (const n of all) for (const t of await tagsOf(n.abs, n.mtime)) counts.set(t, (counts.get(t) || 0) + 1);
  const tags = [...counts].sort((x, y) => y[1] - x[1] || x[0].localeCompare(y[0])).slice(0, 60).map(([tag, count]) => ({ tag, count }));
  res.json({ recent, pinned: await resolvePins(), stats, total: all.length, tags });
}));
app.get("/api/search", wrap(async (req, res) => {
  const q = String(req.query.q || "").trim().toLowerCase();
  if (!q) return res.json([]);
  const hits: (NoteInfo & { score: number })[] = [];
  for (const root of (await loadConfig()).roots) {
    if (!existsSync(root.path)) continue;
    for (const abs of await walkNotes(root.path)) {
      const name = path.basename(abs).replace(/\.md$/i, "");
      const text = await fs.readFile(abs, "utf8");
      const { plain, tags } = parseNote(text);
      const inName = name.toLowerCase().includes(q), idx = plain.toLowerCase().indexOf(q);
      const inTag = tags.some((t) => t.toLowerCase().includes(q));
      if (!inName && idx < 0 && !inTag) continue;
      const info = await noteInfo(root, abs);
      if (idx >= 0) { const start = Math.max(0, idx - 60); info.snippet = (start ? "…" : "") + plain.slice(start, idx + 120); }
      hits.push({ ...info, score: (inName ? 4 : 0) + (inTag ? 2 : 0) + (idx >= 0 ? 1 : 0) });
    }
  }
  hits.sort((a, b) => b.score - a.score || b.mtime - a.mtime);
  res.json(hits.slice(0, 50).map(({ score, ...h }) => h));
}));

const LINK_RE = /(\]\()([^)\s]+)/g;
async function walkNotes(dir: string, out: string[] = []) {
  for (const e of await fs.readdir(dir, { withFileTypes: true }).catch(() => [])) {
    if (e.name.startsWith(".")) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) await walkNotes(p, out); else if (e.isFile() && /\.md$/i.test(e.name)) out.push(p);
  }
  return out;
}
function localAsset(root: Root, noteAbs: string, url: string): string | null {
  if (/^[a-z][a-z0-9+.-]*:|^\/\//i.test(url) || url.startsWith("#")) return null;
  let rel = url; try { rel = decodeURI(url); } catch {}
  rel = rel.split(/[?#]/)[0];
  if (!/(^|\/)\.assets\//.test(rel) || /\.excalidraw\.svg$/i.test(rel)) return null;
  const abs = path.resolve(path.dirname(noteAbs), rel);
  return abs.startsWith(root.path + path.sep) && existsSync(abs) ? abs : null;
}
async function scanPending() {
  const files = new Map<string, { root: Root; notes: Set<string> }>();
  for (const root of (await loadConfig()).roots) {
    if (!existsSync(root.path)) continue;
    for (const note of await walkNotes(root.path)) {
      const text = await fs.readFile(note, "utf8");
      for (const m of text.matchAll(LINK_RE)) {
        const abs = localAsset(root, note, m[2]);
        if (!abs) continue;
        if (!files.has(abs)) files.set(abs, { root, notes: new Set() });
        files.get(abs)!.notes.add(note);
      }
    }
  }
  return files;
}
app.get("/api/assets/pending", wrap(async (_req, res) => {
  const files = await scanPending();
  let bytes = 0; const notes = new Set<string>();
  for (const [abs, v] of files) { bytes += (await fs.stat(abs)).size; v.notes.forEach((n) => notes.add(n)); }
  res.json({ count: files.size, bytes, notes: notes.size, r2: !!(await getR2()) });
}));
let uploading = false;
app.post("/api/assets/upload", wrap(async (_req, res) => {
  if (!(await getR2())) throw new HttpError(400, "R2 is not configured — open Settings (gear icon) to add it");
  if (uploading) throw new HttpError(409, "An upload is already running");
  uploading = true;
  try {
    const files = await scanPending();
    const urls = new Map<string, string>();
    const failed: { file: string; error: string }[] = [];
    for (const [abs] of files) {
      try { urls.set(abs, await putR2(await fs.readFile(abs), path.basename(abs), (mime.lookup(abs) as string) || "application/octet-stream")); }
      catch (e: any) { failed.push({ file: path.basename(abs), error: e.message }); }
    }
    const changed: { root: string; path: string }[] = [];
    const notes = new Map<string, Root>();
    for (const [abs, v] of files) if (urls.has(abs)) v.notes.forEach((n) => notes.set(n, v.root));
    for (const [note, root] of notes) {
      const text = await fs.readFile(note, "utf8");
      const next = text.replace(LINK_RE, (all, open, url) => {
        const abs = localAsset(root, note, url);
        return abs && urls.has(abs) ? open + urls.get(abs) : all;
      });
      if (next !== text) {
        await fs.writeFile(note, next);
        changed.push({ root: root.id, path: path.relative(root.path, note).split(path.sep).join("/") });
      }
    }
    for (const abs of urls.keys()) await fs.rm(abs).catch(() => {});
    res.json({ uploaded: urls.size, failed, notesUpdated: changed.length, changed });
  } finally { uploading = false; }
}));

app.get("/api/trash", wrap(async (_req, res) => res.json(await listTrash())));
app.post("/api/trash/:id/restore", wrap(async (req, res) => {
  const id = String(req.params.id).replace(/[^\w-]/g, "");
  const dir = path.join(TRASH_DIR, id);
  const meta: TrashMeta = JSON.parse(await fs.readFile(path.join(dir, "meta.json"), "utf8").catch(() => { throw new HttpError(404, "Not in the trash"); }));
  const root = await getRoot(meta.root).catch(() => { throw new HttpError(404, `The folder "${meta.rootName}" isn't in the sidebar any more — add it back first`); });
  let target = inside(root, meta.path);
  await fs.mkdir(path.dirname(target), { recursive: true });
  if (existsSync(target)) { const ext = meta.type === "note" ? ".md" : ""; target = await uniquePath(path.dirname(target), path.basename(target, ext) + " (restored)", ext); }
  await moveAny(path.join(dir, "item"), target);
  await fs.rm(dir, { recursive: true });
  res.json({ root: root.id, path: path.relative(root.path, target).split(path.sep).join("/"), type: meta.type });
}));
app.delete("/api/trash/:id", wrap(async (req, res) => {
  await fs.rm(path.join(TRASH_DIR, String(req.params.id).replace(/[^\w-]/g, "")), { recursive: true, force: true });
  res.json({ ok: true });
}));
app.delete("/api/trash", wrap(async (_req, res) => { await fs.rm(TRASH_DIR, { recursive: true, force: true }); res.json({ ok: true }); }));

const publicR2 = (c: Partial<R2Cfg> | undefined, source: "app" | "env" | null) => ({
  source, configured: source !== null,
  accountId: c?.accountId || "", accessKeyId: c?.accessKeyId || "", bucket: c?.bucket || "", publicUrl: c?.publicUrl || "",
  prefix: c?.prefix || "notes", endpoint: c?.endpoint || "", hasSecret: !!c?.secretAccessKey,
});
app.get("/api/settings/r2", wrap(async (_req, res) => {
  const saved = (await loadConfig()).r2;
  if (complete(saved)) return res.json(publicR2(saved, "app"));
  if (complete(envR2())) return res.json(publicR2(envR2(), "env"));
  res.json(publicR2(saved, null));
}));
app.put("/api/settings/r2", wrap(async (req, res) => {
  const cfg = await loadConfig();
  const b = req.body || {};
  const str = (v: unknown) => String(v ?? "").trim();
  if (b.clear) { delete cfg.r2; await saveConfig(cfg); return res.json(publicR2(undefined, complete(envR2()) ? "env" : null)); }
  const prev = cfg.r2;
  const next: R2Cfg = {
    accountId: str(b.accountId), accessKeyId: str(b.accessKeyId), bucket: str(b.bucket),
    publicUrl: str(b.publicUrl), prefix: str(b.prefix) || "notes", endpoint: str(b.endpoint) || undefined,
    secretAccessKey: str(b.secretAccessKey) || prev?.secretAccessKey || "",
  };
  if (next.publicUrl && !/^https?:\/\//i.test(next.publicUrl)) next.publicUrl = "https://" + next.publicUrl;
  cfg.r2 = next; await saveConfig(cfg);
  res.json(publicR2(next, complete(next) ? "app" : null));
}));
app.post("/api/settings/r2/test", wrap(async (req, res) => {
  const prev = (await loadConfig()).r2 || (complete(envR2()) ? (envR2() as R2Cfg) : undefined);
  const b = req.body || {}, str = (v: unknown) => String(v ?? "").trim();
  const c: Partial<R2Cfg> = {
    accountId: str(b.accountId), accessKeyId: str(b.accessKeyId), bucket: str(b.bucket), publicUrl: str(b.publicUrl),
    prefix: str(b.prefix) || "notes", endpoint: str(b.endpoint) || undefined, secretAccessKey: str(b.secretAccessKey) || prev?.secretAccessKey || "",
  };
  const missing = (["accountId", "accessKeyId", "secretAccessKey", "bucket", "publicUrl"] as const).filter((k) => !c[k] && !(k === "accountId" && c.endpoint));
  if (missing.length) return res.json({ ok: false, error: `Missing: ${missing.join(", ")}` });
  const client = new S3Client({ region: "auto", forcePathStyle: true, endpoint: c.endpoint || `https://${c.accountId}.r2.cloudflarestorage.com`, credentials: { accessKeyId: c.accessKeyId!, secretAccessKey: c.secretAccessKey! } });
  const key = `${(c.prefix || "notes").replace(/^\/|\/$/g, "")}/.reptar-connection-test`;
  try {
    await client.send(new PutObjectCommand({ Bucket: c.bucket, Key: key, Body: "ok", ContentType: "text/plain" }));
    await client.send(new DeleteObjectCommand({ Bucket: c.bucket, Key: key }));
    res.json({ ok: true });
  } catch (e: any) {
    const code = e?.name || e?.Code || "Error";
    const hint = /InvalidAccessKeyId|SignatureDoesNotMatch|Unauthorized|AccessDenied|403/i.test(`${code} ${e?.message}`) ? " — check the keys have Object Read & Write on this bucket"
      : /NoSuchBucket/i.test(code) ? " — bucket name not found" : "";
    res.json({ ok: false, error: `${code}: ${e?.message || "failed"}${hint}` });
  }
}));

const dist = path.resolve("dist");
if (existsSync(dist)) {
  app.use(express.static(dist, { setHeaders: (res, f) => { if (f.endsWith("sw.js")) res.setHeader("Cache-Control", "no-cache"); } }));
  app.get(/^\/(?!api\/).*/, (_req, res) => res.sendFile(path.join(dist, "index.html")));
}

app.use((err: any, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  const status = err instanceof HttpError ? err.status : err?.code === "ENOENT" ? 404 : 500;
  if (status === 500) console.error(err);
  res.status(status).json({ error: err.message || "Server error", ...(err instanceof HttpError ? err.data : {}) });
});

const tailscaleIPs = () => Object.values(os.networkInterfaces()).flat()
  .filter((i) => i && i.family === "IPv4" && /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(i.address)).map((i) => i!.address);
const bound = new Set<string>();
function bind(host: string) {
  if (bound.has(host)) return;
  bound.add(host);
  const srv = app.listen(PORT, host, () => console.log(`Reptar listening on http://${host.includes(":") ? `[${host}]` : host}:${PORT}${host === "0.0.0.0" ? "  (open to your whole network!)" : ""}`));
  srv.on("error", (e: any) => { bound.delete(host); console.error(`Could not listen on ${host}:${PORT} — ${e.code || e.message}`); });
}
function bindAll() {
  for (const token of HOST_SPEC.split(",").map((t) => t.trim()).filter(Boolean)) {
    if (token === "localhost") bind("127.0.0.1");
    else if (token === "tailscale") tailscaleIPs().forEach(bind);
    else bind(token);
  }
  if (!bound.size) bind("127.0.0.1");
}
bindAll();
if (HOST_SPEC.includes("tailscale")) setInterval(bindAll, 30_000).unref(); // Tailscale may start after us (e.g. at login)
purgeOldTrash().catch(() => {});
