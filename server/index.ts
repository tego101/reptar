import express from "express";
import multer from "multer";
import fs from "node:fs/promises";
import { constants, existsSync } from "node:fs";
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
  let raw: string;
  try { raw = await fs.readFile(CONFIG_FILE, "utf8"); }
  catch (e: any) { if (e.code === "ENOENT") return { roots: [] }; throw new HttpError(500, `Can't read Reptar's settings (${CONFIG_FILE}): ${e.code || "unknown error"}`); }
  let c: any = null;
  try { c = JSON.parse(raw); } catch {}
  if (!c || typeof c !== "object" || Array.isArray(c) || (c.roots !== undefined && !Array.isArray(c.roots)))
    throw new HttpError(500, `Reptar's settings file is damaged and was left untouched. Fix or remove ${CONFIG_FILE}`);
  return { ...c, roots: c.roots ?? [] };
}
let configQueue: Promise<unknown> = Promise.resolve();
function updateConfig<T>(change: (c: Config) => T | Promise<T>): Promise<T> {
  const run = configQueue.then(async () => {
    const cfg = await loadConfig(), before = JSON.stringify(cfg);
    const out = await change(cfg);
    if (JSON.stringify(cfg) !== before) {
      await fs.mkdir(HOME_DIR, { recursive: true });
      await writeAtomic(CONFIG_FILE, JSON.stringify(cfg, null, 2), 0o600);
    }
    return out;
  });
  configQueue = run.catch(() => {});
  return run;
}

async function writeAtomic(file: string, data: string, mode?: number) {
  const target = await fs.realpath(file).catch(() => file);
  const keep = mode ?? (await fs.stat(target).catch(() => null))?.mode;
  const tmp = path.join(path.dirname(target), `.reptar-${crypto.randomBytes(6).toString("hex")}.tmp`);
  try {
    const h = await fs.open(tmp, "wx", mode);
    try { await h.writeFile(data); if (keep !== undefined) await h.chmod(keep & 0o777); await h.sync(); } finally { await h.close(); }
    await fs.rename(tmp, target);
  } catch (e: any) {
    await fs.rm(tmp, { force: true }).catch(() => {});
    if (mode === undefined && keep !== undefined && ["EACCES", "EPERM"].includes(e.code)) return fs.writeFile(target, data);
    throw e;
  }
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

async function putR2(body: Buffer, filename: string, contentType: string, abortSignal?: AbortSignal) {
  const r2 = await getR2();
  if (!r2) throw new HttpError(400, "R2 is not configured — open Settings (gear icon) to add it");
  const key = `${r2.prefix}/${new Date().toISOString().slice(0, 7)}/${filename}`;
  await r2.client.send(new PutObjectCommand({ Bucket: r2.bucket, Key: key, Body: body, ContentType: contentType }), { abortSignal });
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
const within = (dir: string, abs: string) => abs === dir || abs.startsWith(dir.endsWith(path.sep) ? dir : dir + path.sep);
async function realTarget(abs: string): Promise<string> {
  try { return await fs.realpath(abs); }
  catch (e: any) {
    if (e.code !== "ENOENT") throw new HttpError(400, "Invalid path");
    if (await fs.lstat(abs).catch(() => null)) throw new HttpError(400, "Broken link");
    return path.join(await realTarget(path.dirname(abs)), path.basename(abs));
  }
}
async function inside(root: Root, rel: unknown = ""): Promise<string> {
  const abs = path.resolve(root.path, String(rel || ""));
  if (abs.includes("\0") || !within(root.path, abs) || !within(await realTarget(root.path), await realTarget(abs))) throw new HttpError(400, "Path escapes folder");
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
  await updateConfig((cfg) => {
    cfg.pins = cfg.pins?.flatMap((p) => {
      if (p.root !== rootId || (p.path !== from && !p.path.startsWith(from + "/"))) return [p];
      return to === null ? [] : [{ root: rootId, path: to + p.path.slice(from.length) }];
    });
  });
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
type TrashMeta = { id: string; root: string; rootName: string; path: string; name: string; type: "note" | "folder" | "file"; deletedAt: number };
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
  const meta: TrashMeta = { id, root: root.id, rootName: root.name, path: rel, name: path.basename(abs).replace(/\.md$/i, ""), type: stat.isDirectory() ? "folder" : /\.md$/i.test(abs) ? "note" : "file", deletedAt: Date.now() };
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
  res.setHeader("X-Content-Type-Options", "nosniff");
  if (!hostAllowed(req.headers.host)) return res.status(403).json({ error: `Host "${req.headers.host}" is not allowed. Add it to ALLOWED_HOSTS.` });
  const origin = req.headers.origin;
  if (origin && !["GET", "HEAD", "OPTIONS"].includes(req.method)) {
    let ok = false; try { ok = new URL(origin).host === req.headers.host; } catch {}
    if (!ok) return res.status(403).json({ error: "Cross-origin request blocked" });
  }
  next();
});
app.use(express.json({ limit: "20mb" }));
app.use((req, _res, next) => { req.body ??= {}; next(); });
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 100 * 1024 * 1024 } });

app.get("/api/config", wrap(async (_req, res) => { res.json({ r2: !!(await getR2()), home: os.homedir(), defaultNotesDir: DEFAULT_NOTES_DIR }); }));

app.get("/api/roots", wrap(async (_req, res) => {
  const { roots } = await loadConfig();
  res.json(roots.map((r) => ({ ...r, exists: existsSync(r.path) })));
}));
app.post("/api/roots", wrap(async (req, res) => {
  let abs: string;
  if (req.body.create) {
    const base = req.body.parent ? path.resolve(String(req.body.parent)) : DEFAULT_NOTES_DIR;
    abs = path.join(base, cleanName(req.body.name));
    await fs.mkdir(abs, { recursive: true });
  } else {
    abs = path.resolve(String(req.body.path || ""));
    if (!(await fs.stat(abs).catch(() => null))?.isDirectory()) throw new HttpError(400, "Not a folder");
  }
  const name = String(req.body.name ?? "").trim() || path.basename(abs) || abs;
  res.json(await updateConfig((cfg) => {
    let root = cfg.roots.find((r) => r.path === abs);
    if (!root) cfg.roots.push(root = { id: crypto.randomUUID().slice(0, 8), name, path: abs });
    return root;
  }));
}));
app.patch("/api/roots/:id", wrap(async (req, res) => {
  res.json(await updateConfig((cfg) => {
    const r = cfg.roots.find((x) => x.id === req.params.id);
    if (!r) throw new HttpError(404, "Unknown folder");
    r.name = cleanName(req.body.name);
    return r;
  }));
}));
app.delete("/api/roots/:id", wrap(async (req, res) => {
  await updateConfig((cfg) => { cfg.roots = cfg.roots.filter((r) => r.id !== req.params.id); });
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
  const parent = await inside(root, req.body.parent);
  const name = cleanName(req.body.name || (req.body.type === "folder" ? "New folder" : "Untitled"));
  if (req.body.type === "folder") {
    const p = await uniquePath(parent, name);
    await fs.mkdir(p);
    return res.json({ path: path.relative(root.path, p).split(path.sep).join("/") });
  }
  const content = req.body.content ?? "";
  if (typeof content !== "string") throw new HttpError(400, "Note content must be text");
  const p = await uniquePath(parent, name.replace(/\.md$/i, ""), ".md");
  await fs.writeFile(p, content, { flag: "wx" });
  res.json({ path: path.relative(root.path, p).split(path.sep).join("/") });
}));
app.patch("/api/node", wrap(async (req, res) => {
  const root = await getRoot(req.body.root);
  const from = await inside(root, req.body.path);
  if (from === root.path) throw new HttpError(400, "Cannot rename the root here");
  const isNote = (await fs.stat(from)).isFile();
  let to: string;
  if (req.body.newParent !== undefined) {
    to = path.join(await inside(root, req.body.newParent), path.basename(from));
    if (to === from) return res.json({ path: req.body.path, changed: [] });
    if (to.startsWith(from + path.sep)) throw new HttpError(400, "Cannot move a folder into itself");
  } else {
    const n = cleanName(req.body.name);
    to = path.join(path.dirname(from), isNote ? n.replace(/\.md$/i, "") + ".md" : n);
  }
  if (existsSync(to) && to !== from && !(await sameFileNewCase(from, to))) throw new HttpError(409, "Something with that name already exists");
  const changed = isNote ? await moveNote(root, from, to) : await moveFolder(root, from, to);
  const newRel = path.relative(root.path, to).split(path.sep).join("/");
  await remapPins(root.id, path.relative(root.path, from).split(path.sep).join("/"), newRel);
  res.json({ path: newRel, changed: changed.map((n) => relOf(root, n)) });
}));
app.delete("/api/node", wrap(async (req, res) => {
  const root = await getRoot(req.query.root);
  const p = await inside(root, req.query.path);
  if (p === root.path) throw new HttpError(400, "Cannot delete the root");
  const rel = path.relative(root.path, p).split(path.sep).join("/");
  const meta = await moveToTrash(root, p, rel);
  await remapPins(root.id, rel, null);
  res.json({ ok: true, trashId: meta.id });
}));

app.get("/api/file", wrap(async (req, res) => {
  const root = await getRoot(req.query.root);
  const p = await inside(root, req.query.path);
  res.json({ content: await fs.readFile(p, "utf8"), mtime: (await fs.stat(p)).mtimeMs });
}));
app.get("/api/stat", wrap(async (req, res) => {
  const root = await getRoot(req.query.root);
  res.json({ mtime: (await fs.stat(await inside(root, req.query.path))).mtimeMs });
}));
app.get("/api/download", wrap(async (req, res) => {
  const root = await getRoot(req.query.root);
  const p = await inside(root, req.query.path);
  res.download(p, path.basename(p));
}));
app.put("/api/file", wrap(async (req, res) => {
  const root = await getRoot(req.body.root);
  if (typeof req.body.content !== "string") throw new HttpError(400, "Nothing to save: the note's content is missing");
  const p = await inside(root, req.body.path);
  if (!existsSync(p)) throw new HttpError(404, "Note no longer exists");
  const base = req.body.baseMtime, cur = (await fs.stat(p)).mtimeMs;
  if (typeof base === "number" && !req.body.force && Math.abs(cur - base) > 1)
    throw new HttpError(409, "This note changed on disk", { conflict: true, mtime: cur, content: await fs.readFile(p, "utf8") });
  await writeAtomic(p, req.body.content);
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
      if (existsSync(cand) && (await fs.stat(cand)).isFile() && within(await fs.realpath(dir), await fs.realpath(cand))) return cand;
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
  const p = raw.startsWith("/") ? await findSiteAsset(root, raw) : await inside(root, raw);
  if (!p) throw new HttpError(404, "Asset not found");
  const type = mime.lookup(p) || "application/octet-stream";
  res.type(type);
  if (!/^(image|video|audio)\/|^application\/pdf$|^text\/plain$/.test(type)) res.attachment(path.basename(p));
  if (type !== "application/pdf") res.setHeader("Content-Security-Policy", "sandbox; default-src 'none'; img-src 'self' data:; media-src 'self'; style-src 'unsafe-inline'; font-src data:");
  res.setHeader("Cache-Control", "no-cache");
  res.send(await fs.readFile(p));
}));
app.put("/api/asset", wrap(async (req, res) => {
  const root = await getRoot(req.body.root);
  const p = await inside(root, req.body.path);
  if (!p.includes(path.sep + ASSETS + path.sep)) throw new HttpError(400, "Assets must live in a .assets folder");
  if (typeof req.body.content !== "string") throw new HttpError(400, "Nothing to save: the file's content is missing");
  await fs.mkdir(path.dirname(p), { recursive: true });
  await writeAtomic(p, req.body.content);
  res.json({ ok: true });
}));

app.post("/api/upload", upload.single("file"), wrap(async (req, res) => {
  const f = req.file;
  if (!f) throw new HttpError(400, "No file");
  const ext = path.extname(f.originalname) || (mime.extension(f.mimetype) ? "." + mime.extension(f.mimetype) : "");
  const stem = path.basename(f.originalname, path.extname(f.originalname)).replace(/[^\w.-]+/g, "-").slice(0, 60) || "file";
  const unique = `${stem}-${crypto.randomBytes(3).toString("hex")}${ext}`;
  let error: string | undefined;
  if (req.body.target === "r2") {
    try { return res.json({ url: await putR2(f.buffer, unique, f.mimetype, AbortSignal.timeout(90_000)), name: f.originalname, mime: f.mimetype, remote: true }); }
    catch (e: any) { error = e.message || String(e); }
  }
  const root = await getRoot(req.body.root);
  const dir = await inside(root, path.join(String(req.body.dir || ""), ASSETS));
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(dir, unique), f.buffer);
  res.json({ url: `${ASSETS}/${unique}`, name: f.originalname, mime: f.mimetype, remote: false, error });
}));

async function resolvePins(): Promise<NoteInfo[]> {
  const cfg = await loadConfig();
  const out: NoteInfo[] = [];
  for (const pin of cfg.pins || []) {
    const root = cfg.roots.find((r) => r.id === pin.root);
    if (!root) continue;
    const abs = await inside(root, pin.path).catch(() => null);
    if (abs && existsSync(abs)) out.push(await noteInfo(root, abs));
  }
  return out;
}
app.get("/api/pins", wrap(async (_req, res) => res.json(await resolvePins())));
app.post("/api/pins", wrap(async (req, res) => {
  const { root, path: p, pinned } = req.body as { root: string; path: string; pinned: boolean };
  if (pinned) await inside(await getRoot(root), p);
  await updateConfig((cfg) => {
    cfg.pins = (cfg.pins || []).filter((x) => !(x.root === root && x.path === p));
    if (pinned) cfg.pins.unshift({ root, path: p });
  });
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

const LINKS = [
  /(\]\(\s*)(<[^>\n]+>|[^)\s]+)/g,
  /^( {0,3}\[[^\]\n]+\]:\s*)(<[^>\n]+>|\S+)/gm,
  /(<(?:img|a|source|video|audio)\b[^>]*?\s(?:src|href)\s*=\s*)("[^"]*"|'[^']*')/gi,
];
function mapLinks(text: string, change: (url: string) => string | null) {
  return LINKS.reduce((t, re) => t.replace(re, (all: string, open: string, raw: string) => {
    const quoted = /^(<.*>|".*"|'.*')$/.test(raw), next = change(quoted ? raw.slice(1, -1) : raw);
    return next === null ? all : open + (quoted ? raw[0] + next + raw.at(-1) : next);
  }), text);
}
function linkTarget(dir: string, url: string): { abs: string; tail: string } | null {
  if (/^([a-z][a-z0-9+.-]*:|[/#?])/i.test(url)) return null;
  const [, rel, tail] = url.match(/^([^?#]*)([\s\S]*)$/)!;
  if (!rel) return null;
  let name = rel; try { name = decodeURIComponent(rel); } catch {}
  return { abs: path.resolve(dir, name), tail };
}
const linkTo = (dir: string, abs: string) => path.relative(dir, abs).split(path.sep)
  .map((s) => encodeURIComponent(s).replace(/[()']/g, (c) => "%" + c.charCodeAt(0).toString(16))).join("/");
const relOf = (root: Root, abs: string) => path.relative(root.path, abs).split(path.sep).join("/");
const mentions = (text: string, file: string) => { const n = path.basename(file); return text.includes(n) || text.includes(encodeURIComponent(n)) || text.includes(encodeURI(n)); };

async function sameFileNewCase(a: string, b: string) {
  if (a.normalize().toLowerCase() !== b.normalize().toLowerCase()) return false;
  const [x, y] = await Promise.all([fs.lstat(a), fs.lstat(b)]);
  return x.ino === y.ino && x.dev === y.dev;
}
async function moveNote(root: Root, from: string, to: string): Promise<string[]> {
  const oldDir = path.dirname(from), newDir = path.dirname(to);
  if (oldDir === newDir) { await fs.rename(from, to); return []; }
  const text = await fs.readFile(from, "utf8"), targets = new Set<string>();
  mapLinks(text, (url) => { const t = linkTarget(oldDir, url); if (t && within(root.path, t.abs) && existsSync(t.abs)) targets.add(t.abs); return null; });
  const mine: string[] = [];
  for (const t of targets) if (within(path.join(oldDir, ASSETS), t) && (await fs.lstat(t)).isFile()) mine.push(t);
  const shared = new Set<string>();
  if (mine.length) for (const r of (await loadConfig()).roots) for (const note of await walkNotes(r.path)) {
    if (note === from) continue;
    const other = await fs.readFile(note, "utf8");
    for (const f of mine) if (mentions(other, f)) shared.add(f);
  }
  const moved = new Map<string, string>([[from, to]]), copies: string[] = [];
  try {
    for (const f of mine) {
      if (shared.has(f)) continue;
      const dir = await inside(root, relOf(root, path.join(newDir, ASSETS))), ext = path.extname(f);
      await fs.mkdir(dir, { recursive: true });
      const dest = await uniquePath(dir, path.basename(f, ext), ext);
      await fs.copyFile(f, dest, constants.COPYFILE_EXCL);
      copies.push(dest); moved.set(f, dest);
    }
    await fs.rename(from, to);
  } catch (e) { for (const c of copies) await fs.rm(c, { force: true }).catch(() => {}); throw e; }
  const next = mapLinks(text, (url) => {
    const t = linkTarget(oldDir, url);
    if (!t || !targets.has(t.abs)) return null;
    const abs = moved.get(t.abs) ?? t.abs;
    return linkTarget(newDir, url)!.abs === abs ? null : linkTo(newDir, abs) + t.tail;
  });
  if (next !== text) await writeAtomic(to, next);
  for (const f of moved.keys()) if (f !== from) await fs.rm(f).catch(() => {});
  await fs.rmdir(path.join(oldDir, ASSETS)).catch(() => {});
  return next === text ? [] : [to];
}
async function moveFolder(root: Root, from: string, to: string): Promise<string[]> {
  await fs.rename(from, to);
  const changed: string[] = [];
  for (const note of await walkNotes(root.path)) {
    const isMoved = within(to, note), oldDir = path.dirname(isMoved ? from + note.slice(to.length) : note), dir = path.dirname(note);
    try {
      const text = await fs.readFile(note, "utf8");
      const next = mapLinks(text, (url) => {
        const t = linkTarget(oldDir, url);
        if (!t || !within(root.path, t.abs) || (!isMoved && !t.abs.includes(path.sep + ASSETS + path.sep))) return null;
        const abs = within(from, t.abs) ? to + t.abs.slice(from.length) : t.abs;
        return linkTarget(dir, url)!.abs === abs || !existsSync(abs) ? null : linkTo(dir, abs) + t.tail;
      });
      if (next !== text) { await writeAtomic(note, next); changed.push(note); }
    } catch (e) { console.error(`Could not update the links in ${note}`, e); }
  }
  return changed;
}
async function walkNotes(dir: string, out: string[] = []) {
  for (const e of await fs.readdir(dir, { withFileTypes: true }).catch(() => [])) {
    if (e.name.startsWith(".")) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) await walkNotes(p, out); else if (e.isFile() && /\.md$/i.test(e.name)) out.push(p);
  }
  return out;
}
function localAsset(root: Root, noteAbs: string, url: string): string | null {
  const abs = linkTarget(path.dirname(noteAbs), url)?.abs;
  if (!abs || !abs.includes(path.sep + ASSETS + path.sep) || /\.excalidraw\.svg$/i.test(abs)) return null;
  return within(root.path, abs) && existsSync(abs) ? abs : null;
}
async function scanPending() {
  const files = new Map<string, { root: Root; notes: Set<string> }>();
  for (const root of (await loadConfig()).roots) {
    if (!existsSync(root.path)) continue;
    for (const note of await walkNotes(root.path)) {
      const text = await fs.readFile(note, "utf8");
      const found = new Set<string>();
      mapLinks(text, (url) => { const abs = localAsset(root, note, url); if (abs) found.add(abs); return null; });
      for (const abs of found) {
        if (!(await inside(root, relOf(root, abs)).catch(() => null))) continue;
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
      const next = mapLinks(text, (url) => { const abs = localAsset(root, note, url); return (abs && urls.get(abs)) ?? null; });
      if (next !== text) {
        await writeAtomic(note, next);
        changed.push({ root: root.id, path: path.relative(root.path, note).split(path.sep).join("/") });
      }
    }
    const unused = new Set(urls.keys());
    for (const r of (await loadConfig()).roots) for (const note of await walkNotes(r.path)) {
      let text = await fs.readFile(note, "utf8");
      for (const url of urls.values()) text = text.split(url).join("");
      for (const abs of unused) if (mentions(text, abs)) unused.delete(abs);
    }
    for (const abs of unused) { const { root } = files.get(abs)!; await moveToTrash(root, abs, relOf(root, abs)).catch((e) => console.error(`Could not move ${abs} to the trash`, e)); }
    res.json({ uploaded: urls.size, failed, notesUpdated: changed.length, changed });
  } finally { uploading = false; }
}));

app.get("/api/trash", wrap(async (_req, res) => res.json(await listTrash())));
app.post("/api/trash/:id/restore", wrap(async (req, res) => {
  const id = String(req.params.id).replace(/[^\w-]/g, "");
  const dir = path.join(TRASH_DIR, id);
  const meta: TrashMeta = JSON.parse(await fs.readFile(path.join(dir, "meta.json"), "utf8").catch(() => { throw new HttpError(404, "Not in the trash"); }));
  const root = await getRoot(meta.root).catch(() => { throw new HttpError(404, `The folder "${meta.rootName}" isn't in the sidebar any more — add it back first`); });
  let target = await inside(root, meta.path);
  await fs.mkdir(path.dirname(target), { recursive: true });
  if (existsSync(target)) { const ext = meta.type === "folder" ? "" : path.extname(target); target = await uniquePath(path.dirname(target), path.basename(target, ext) + " (restored)", ext); }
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
  const b = req.body;
  const str = (v: unknown) => String(v ?? "").trim();
  if (b.clear) { await updateConfig((cfg) => { delete cfg.r2; }); return res.json(publicR2(undefined, complete(envR2()) ? "env" : null)); }
  const next: R2Cfg = {
    accountId: str(b.accountId), accessKeyId: str(b.accessKeyId), bucket: str(b.bucket),
    publicUrl: str(b.publicUrl), prefix: str(b.prefix) || "notes", endpoint: str(b.endpoint) || undefined,
    secretAccessKey: str(b.secretAccessKey),
  };
  if (next.publicUrl && !/^https?:\/\//i.test(next.publicUrl)) next.publicUrl = "https://" + next.publicUrl;
  await updateConfig((cfg) => { next.secretAccessKey ||= cfg.r2?.secretAccessKey || ""; cfg.r2 = next; });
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
  const status = err instanceof HttpError ? err.status : err?.code === "ENOENT" ? 404 : err?.code === "EEXIST" ? 409 : 500;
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
