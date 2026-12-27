import { getState, useOffline } from "./offline";
import { lazy, ReactNode, Suspense, useEffect, useLayoutEffect, useRef, useState } from "react";
import { EditorContent, ReactNodeViewRenderer, useEditor, useEditorState } from "@tiptap/react";
import ImageView from "./ImageView";
import { mergeAttributes } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import CodeBlockLowlight from "@tiptap/extension-code-block-lowlight";
import { common, createLowlight } from "lowlight";
import { BubbleMenu } from "@tiptap/react/menus";
import { SlashCommand, SlashItem } from "./slash";
import { refreshWikiLinks, WikiLink } from "./WikiLink";
import { findNote } from "./wiki";
import Backlinks from "./Backlinks";
import { Markdown } from "@tiptap/markdown";
import Image from "@tiptap/extension-image";
import { TableKit } from "@tiptap/extension-table";
import TaskList from "@tiptap/extension-task-list";
import TaskItem from "@tiptap/extension-task-item";
import Placeholder from "@tiptap/extension-placeholder";
import { api, dirname, joinPath, assetUrl } from "./api";
import { Icon } from "./Icon";
import { FocusButton, readSpot, saveSpot, useFocusMode, useWriting, WritingMenu } from "./writing";

const lowlight = createLowlight(common);
const loadDrawing = () => import("./DrawingModal");
const DrawingModal = lazy(loadDrawing);

const isRemote = (s: string) => /^(https?:|data:|blob:|\/\/)/i.test(s);
const isSiteRoot = (s: string) => s.startsWith("/") && !s.startsWith("//");
const resolveAsset = (src: string, root: string, dir: string) => {
  if (!src || isRemote(src)) return src;
  if (isSiteRoot(src)) return assetUrl(root, src);
  return assetUrl(root, joinPath(dir, safeDecode(src)));
};
export const imageUrls = (root: string, notePath: string, content: string) =>
  [...content.matchAll(/!\[[^\]]*\]\(([^)\s]+)/g)].map((m) => m[1]).filter((u) => !isRemote(u)).map((u) => hrefUrl(u, root, notePath));
const safeDecode = (s: string) => { try { return decodeURIComponent(s); } catch { return s; } };
const hrefUrl = (href: string, root: string, notePath: string) =>
  isRemote(href) ? href : isSiteRoot(href) ? assetUrl(root, href) : assetUrl(root, joinPath(dirname(notePath), safeDecode(href)));
const looksLikeMarkdown = (t: string) =>
  /^(#{1,6} |```)/.test(t) ||
  (t.includes("\n") && /(^|\n)([-*+] |\d+\. |> |```|\|.+\|)|\*\*[^*]+\*\*|\[[^\]]+\]\([^)]+\)|!\[/.test(t));
const small = window.innerWidth <= 800, AIR = small ? { top: 24, bottom: 56, left: 0, right: 0 } : { top: 60, bottom: 140, left: 0, right: 0 };
const listItem = (ed: any) => (ed.isActive("taskItem") ? "taskItem" : "listItem");
const canMove = (ed: any, how: "sinkListItem" | "liftListItem") => (ed.isActive("taskItem") || ed.isActive("listItem")) && ed.can()[how](listItem(ed));
const isDrawing = (src?: string | null) => !!src && /\.excalidraw\.svg$/i.test(src);

const NoteImage = Image.extend({
  addOptions() { return { ...this.parent?.(), resolve: (s: string) => s, editDrawing: (_src: string, _pos: number) => {} } as any; },
  addAttributes() {
    return {
      ...this.parent?.(),
      width: {
        default: null,
        parseHTML: (el: HTMLElement) => (el.getAttribute("width") ? Number(el.getAttribute("width")) : null),
        renderHTML: (a: any) => (a.width ? { width: a.width } : {}),
      },
    };
  },
  parseHTML() {
    return [{ tag: "img[src]", getAttrs: (el) => ({
      src: (el as HTMLElement).getAttribute("data-src") || (el as HTMLElement).getAttribute("src"),
      alt: (el as HTMLElement).getAttribute("alt"), title: (el as HTMLElement).getAttribute("title"),
      width: (el as HTMLElement).getAttribute("width") ? Number((el as HTMLElement).getAttribute("width")) : null,
    }) }];
  },
  renderHTML({ HTMLAttributes }) {
    const resolve = (this.options as any).resolve as (s: string) => string;
    return ["img", mergeAttributes(HTMLAttributes, { src: resolve(HTMLAttributes.src), "data-src": HTMLAttributes.src })];
  },
  parseMarkdown(token: any, helpers: any) {
    const m = String(token.text ?? "").match(/^(.*?)\|(\d{2,4})$/);
    return helpers.createNode("image", { src: token.href, title: token.title, alt: m ? m[1] : token.text, width: m ? Number(m[2]) : null });
  },
  renderMarkdown(node: any) {
    const { src = "", alt = "", title = "", width } = node.attrs || {};
    const t = String(title || "").replace(/["\\]/g, "\\$&");
    return `![${alt || ""}${width ? `|${width}` : ""}](${src}${t ? ` "${t}"` : ""})`;
  },
  addNodeView() { return ReactNodeViewRenderer(ImageView); },
});

const FM_RE = /^\uFEFF?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/;
function splitFrontmatter(src: string): { fm: string | null; body: string } {
  const m = src.match(FM_RE);
  return m ? { fm: m[1], body: src.slice(m[0].length).replace(/^(\r?\n)+/, "") } : { fm: null, body: src };
}

const flushers = new Set<() => Promise<void>>();
export const flushNotes = () => Promise.all([...flushers].map((f) => f())).then(() => {});

type ToolbarBtnProps = { icon?: string; label: string; active?: boolean; onClick: () => void; text?: string; disabled?: boolean; cls?: string };
function B({ icon, label, active, onClick, text, disabled, cls = "" }: ToolbarBtnProps) {
  return (
    <button className={"tb" + (active ? " on" : "") + cls} title={label} aria-label={label} aria-pressed={active} disabled={disabled} onMouseDown={(e) => e.preventDefault()} onClick={onClick}>
      {icon ? <Icon name={icon} /> : text}
    </button>
  );
}

export type NoteLinks = { paths: string[]; open: (path: string, heading?: string) => void; create: (ref: string) => void };
type Props = { root: string; path: string; initial: string; initialMtime: number; r2: boolean; head?: ReactNode; links: NoteLinks; heading?: string };
type Conflict = { content: string; mtime: number } | null;
type Heading = { level: number; text: string; pos: number };
type DrawState = { svg: string | null; pos: number | null; oldSrc: string | null } | null;

export default function NoteEditor({ root, path, initial, initialMtime, r2, head, links, heading }: Props) {
  const [writing, setWriting] = useWriting();
  const writingRef = useRef(writing); writingRef.current = writing;
  const [focused, setFocused] = useFocusMode();
  const off = useOffline();
  const [status, setStatus] = useState<"saved" | "saving" | "error">("saved");
  const [errMsg, setErrMsg] = useState("");
  const [draw, setDraw] = useState<DrawState>(null);
  const [uploads, setUploads] = useState(0);
  const fileInput = useRef<HTMLInputElement>(null);
  const edRef = useRef<any>(null);
  const acts = useRef({ pickFile: () => {}, newDrawing: () => {}, openDrawing: (_s: string, _p: number) => {}, openRef: (_ref: string) => {} });
  const [stats, setStats] = useState({ words: 0, chars: 0 });
  const scroller = useRef<HTMLDivElement>(null);
  const [outlineOpen, setOutlineOpen] = useState(() => localStorage.getItem("outline") === "1");
  const [headings, setHeadings] = useState<Heading[]>([]);
  const [activeHead, setActiveHead] = useState(-1);
  const collectHeadings = (ed: any) => {
    const out: Heading[] = [];
    ed.state.doc.descendants((n: any, pos: number) => {
      if (n.type.name === "heading") { out.push({ level: n.attrs.level, text: n.textContent.trim() || "Untitled heading", pos }); return false; }
      return true;
    });
    setHeadings((prev) => (JSON.stringify(prev) === JSON.stringify(out) ? prev : out));
  };
  const computeStats = (text: string) => { const t = text.trim(); setStats({ words: t ? t.split(/\s+/).length : 0, chars: text.length }); };
  const editLink = (ed: any) => {
    const prev = ed.getAttributes("link").href || "";
    const url = window.prompt("Link URL (empty to remove)", prev);
    if (url === null) return;
    url === "" ? ed.chain().focus().extendMarkRange("link").unsetLink().run() : ed.chain().focus().extendMarkRange("link").setLink({ href: url }).run();
  };
  const linksRef = useRef(links); linksRef.current = links;
  const live = useRef({ root, path });
  live.current = { root, path };
  const resolveSrc = (src: string) => resolveAsset(src, live.current.root, dirname(live.current.path));

  const split = useRef(splitFrontmatter(initial)).current;
  const [fm, setFm] = useState<string | null>(split.fm);
  const fmRef = useRef<string | null>(split.fm);
  const timer = useRef<number | undefined>(undefined);
  const pending = useRef<string | null>(null);

  const mtimeRef = useRef(initialMtime);
  const lastDisk = useRef(initial);
  const dirty = useRef(false);
  const saving = useRef(false);
  const savingPromise = useRef<Promise<void> | null>(null);
  const [conflict, setConflict] = useState<Conflict>(null);
  const conflictRef = useRef<Conflict>(null);
  const held = useRef<string | null>(null);
  const [mode, setMode] = useState<"visual" | "source">("visual");
  const modeRef = useRef<"visual" | "source">("visual");
  const [srcText, setSrcText] = useState(initial);
  const srcRef = useRef(initial);
  const [fidelity, setFidelity] = useState<string | null>(null);
  const [notice, setNotice] = useState("");
  const okKey = `visual-ok:${root}:${path}`;
  const setConflictBoth = (c: Conflict) => { conflictRef.current = c; setConflict(c); };
  const switchMode = (m: "visual" | "source") => { modeRef.current = m; setMode(m); };
  const flash = (t: string) => { setNotice(t); window.setTimeout(() => setNotice((n) => (n === t ? "" : n)), 3500); };

  const compose = (body: string) => (fmRef.current === null ? body : `---\n${fmRef.current}\n---\n\n${body}`);
  function buildFull(): string {
    if (modeRef.current === "source") return srcRef.current;
    if (dirty.current) return compose(edRef.current.getMarkdown());
    const orig = lastDisk.current, m = orig.match(FM_RE);
    if (!m || fmRef.current === null) return orig;
    const start = (m[0].match(/^\uFEFF?---[ \t]*\r?\n/) as RegExpMatchArray)[0].length;
    return orig.slice(0, start) + fmRef.current + orig.slice(start + m[1].length);
  }
  function queueSave() {
    pending.current = buildFull();
    setStatus("saving");
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(flush, 600);
  }

  async function flush() {
    window.clearTimeout(timer.current);
    if (savingPromise.current) await savingPromise.current;
    if (pending.current === null || conflictRef.current) return;
    const run = (async () => {
      while (pending.current !== null && !conflictRef.current) {
        const content = pending.current;
        pending.current = null;
        saving.current = true;
        setStatus("saving");
        try {
          const r = await api.write(live.current.root, live.current.path, content, mtimeRef.current);
          if (!r.queued) mtimeRef.current = r.mtime;
          lastDisk.current = content;
          setStatus((st) => (pending.current === null ? "saved" : st)); setErrMsg(""); window.dispatchEvent(new Event("reptar:saved"));
        } catch (e: any) {
          if (e.status === 409 && e.data?.conflict) { held.current = content; setConflictBoth({ content: e.data.content, mtime: e.data.mtime }); setStatus("error"); setErrMsg("Changed on disk"); break; }
          else { pending.current ??= content; setStatus("error"); setErrMsg(e.message); break; }
        } finally { saving.current = false; }
      }
    })();
    savingPromise.current = run;
    try { await run; } finally { if (savingPromise.current === run) savingPromise.current = null; }
  }

  function applyDisk(content: string, mtime: number) {
    const ed = edRef.current; if (!ed) return;
    const sp = splitFrontmatter(content);
    lastDisk.current = content; mtimeRef.current = mtime; dirty.current = false; pending.current = null; held.current = null;
    fmRef.current = sp.fm; setFm(sp.fm); srcRef.current = content; setSrcText(content);
    ed.commands.setContent(sp.body, { contentType: "markdown", emitUpdate: false });
    setStatus("saved"); setConflictBoth(null);
    computeStats(modeRef.current === "source" ? content : ed.getText()); collectHeadings(ed);
  }
  function checkFidelity(ed: any, body: string) {
    const key = (l: string) => l.replace(/\s+/g, "").replace(/^[*+]/, "-").replace(/_/g, "*").replace(/-{2,}/g, "-");
    const out = new Set(String(ed.getMarkdown()).split("\n").map(key));
    const lost = body.split("\n").find((l) => l.trim() && !out.has(key(l)));
    setFidelity(lost ?? null);
    if (lost && localStorage.getItem(okKey) !== "1") { switchMode("source"); }
  }
  async function resolveConflict(how: "disk" | "mine" | "copy") {
    const c = conflictRef.current; if (!c) return;
    try {
      if (how === "disk") applyDisk(c.content, c.mtime);
      else if (how === "mine") {
        const text = held.current ?? buildFull();
        const r = await api.write(live.current.root, live.current.path, text, undefined, true);
        if (!r.queued) mtimeRef.current = r.mtime;
        lastDisk.current = text; held.current = null; setConflictBoth(null); setStatus("saved");
        flash("Kept your version");
      } else {
        const dir = dirname(live.current.path), base = live.current.path.split("/").pop()!.replace(/\.md$/i, "");
        await api.createNode(live.current.root, dir, "note", `${base} (conflict copy)`, held.current ?? buildFull());
        window.dispatchEvent(new CustomEvent("reptar:refresh-tree", { detail: { root: live.current.root } }));
        applyDisk(c.content, c.mtime); flash("Your version was saved as a copy next to this note");
      }
    } catch (e: any) { setErrMsg(e.message); setStatus("error"); }
  }

  async function uploadFiles(files: File[], dropPos?: number) {
    const ed = edRef.current;
    if (!ed || !files.length) return;
    let pos = dropPos ?? ed.state.selection.to, moved = false;
    const track = ({ transaction: tr }: any) => { pos = tr.mapping.map(pos, 1); if (tr.docChanged || tr.selectionSet) moved = true; };
    ed.on("transaction", track);
    setUploads((n) => n + 1);
    try {
      for (const f of files) {
        const image = f.type.startsWith("image/");
        const res = await api.upload(f, image && r2 ? "r2" : "local", root, dirname(live.current.path));
        const label = f.name.replace(/[[\]|\\]/g, " ").trim() || "file";
        const md = `${image ? "!" : ""}[${label}](${res.url})`;
        if (ed.isDestroyed) {
          const note = await api.read(live.current.root, live.current.path);
          await api.write(live.current.root, live.current.path, `${note.content.trimEnd()}\n\n${md}\n`, note.mtime);
        } else if (modeRef.current === "source") {
          srcRef.current = `${srcRef.current.trimEnd()}\n\n${md}\n`; setSrcText(srcRef.current); queueSave();
        } else {
          const node = image
            ? { type: "image", attrs: { src: res.url, alt: label } }
            : { type: "text", text: label, marks: [{ type: "link", attrs: { href: res.url } }] };
          if (moved) {
            ed.commands.insertContentAt(pos, node, { updateSelection: false });
            ed.state.doc.descendants((n: any, at: number) => { if (n.attrs.src === res.url) pos = at + n.nodeSize; });
          }
          else { ed.chain().focus().insertContentAt(pos, node).run(); pos = ed.state.selection.to; moved = false; }
        }
        if (res.error) flash("Couldn't reach R2, so the image was saved locally. Use Upload assets to try again.");
      }
    } catch (e: any) { window.dispatchEvent(new CustomEvent("reptar:toast", { detail: { msg: "Upload failed: " + (e.message || String(e)), ok: false } })); }
    finally { ed.off("transaction", track); setUploads((n) => n - 1); }
  }

  function centreLine(ed: any) {
    const sc = scroller.current;
    if (!sc || !writingRef.current.centred || !ed.view.hasFocus()) return;
    requestAnimationFrame(() => {
      if (ed.isDestroyed || !sc.isConnected) return;
      const box = sc.getBoundingClientRect(), line = ed.view.coordsAtPos(ed.state.selection.head);
      sc.scrollTop += (line.top + line.bottom) / 2 - (box.top + box.height * 0.45);
    });
  }

  const editor = useEditor({
    extensions: [
      StarterKit.configure({ underline: false, codeBlock: false, link: { openOnClick: false, autolink: true } }),
      CodeBlockLowlight.configure({ lowlight, enableTabIndentation: true, tabSize: 2 }),
      SlashCommand.configure({ items: () => slashItems(acts.current) }),
      WikiLink.configure({ host: { paths: () => linksRef.current.paths, from: () => live.current.path, open: (ref) => acts.current.openRef(ref) } }),
      Markdown, NoteImage.configure({ resolve: (src: string) => resolveSrc(src), editDrawing: (src: string, pos: number) => acts.current.openDrawing(src, pos) } as any), TableKit, TaskList, TaskItem.configure({ nested: true }),
      Placeholder.configure({ placeholder: "Start writing, or type / for blocks" }),
    ],
    content: split.body,
    contentType: "markdown",
    editorProps: {
      attributes: () => ({ class: "prose", spellcheck: String(writingRef.current.spell) }),
      scrollThreshold: AIR, scrollMargin: AIR,
      handlePaste(view, e) {
        const files = [...(e.clipboardData?.files || [])];
        if (files.length) { uploadFiles(files); return true; }
        const text = e.clipboardData?.getData("text/plain") || "";
        const html = e.clipboardData?.getData("text/html") || "";
        const fromCodeEditor = !!e.clipboardData?.types.includes("vscode-editor-data");
        if (text && (!html || fromCodeEditor) && looksLikeMarkdown(text) && !view.state.selection.$from.parent.type.spec.code) {
          edRef.current?.commands.insertContent(text, { contentType: "markdown" });
          return true;
        }
        return false;
      },
      handleKeyDown(_v, e) {
        const mod = e.metaKey || e.ctrlKey;
        if (mod && e.key.toLowerCase() === "k") { e.preventDefault(); if (edRef.current) editLink(edRef.current); return true; }
        if (mod && e.key.toLowerCase() === "s") { e.preventDefault(); void flush(); return true; }
        return false;
      },
      handleDrop(view, e) {
        const files = [...(e.dataTransfer?.files || [])];
        if (!files.length) return false;
        const pos = view.posAtCoords({ left: e.clientX, top: e.clientY })?.pos;
        uploadFiles(files, pos); return true;
      },
      handleDOMEvents: {
        dblclick(view, e) {
          const t = e.target as HTMLElement;
          const src = t.tagName === "IMG" ? t.getAttribute("data-src") : null;
          if (!isDrawing(src)) return false;
          acts.current.openDrawing(src!, view.posAtDOM(t, 0));
          return true;
        },
        click(_v, e) {
          const href = (e.target as HTMLElement).closest("a")?.getAttribute("href");
          if (!href || !(e.metaKey || e.ctrlKey)) return false;
          e.preventDefault();
          window.open(hrefUrl(href, live.current.root, live.current.path), "_blank", "noopener");
          return true;
        },
      },
    },
    onCreate({ editor }) { computeStats(editor.getText()); collectHeadings(editor); edRef.current = editor; checkFidelity(editor, split.body); },
    onUpdate({ editor, transaction }) { if (!transaction.docChanged) return; dirty.current = true; queueSave(); computeStats(editor.getText()); collectHeadings(editor); centreLine(editor); },
  });

  edRef.current = editor;
  useEditorState({ editor, selector: ({ editor: ed }) => ed && [
    ...["bold", "italic", "strike", "code", "bulletList", "orderedList", "taskList", "blockquote", "codeBlock", "link", "table"].map((n) => ed.isActive(n)),
    ed.isActive("heading") && ed.getAttributes("heading").level, ed.getAttributes("link").href, ed.can().undo(), ed.can().redo(), canMove(ed, "sinkListItem"), canMove(ed, "liftListItem"),
  ].join() });
  useEffect(() => { editor?.view.dom.setAttribute("spellcheck", String(writing.spell)); }, [editor, writing.spell]);
  useLayoutEffect(() => {
    const sc = scroller.current; if (!sc) return;
    sc.scrollTop = readSpot(`${live.current.root}:${live.current.path}`);
    let t: number | undefined, top = sc.scrollTop;
    const save = () => saveSpot(`${live.current.root}:${live.current.path}`, top);
    const onScroll = () => { top = sc.scrollTop; window.clearTimeout(t); t = window.setTimeout(save, 300); };
    sc.addEventListener("scroll", onScroll, { passive: true });
    return () => { sc.removeEventListener("scroll", onScroll); if (t !== undefined) { window.clearTimeout(t); save(); } };
  }, [editor, mode]);
  const startDrawing = (d: DrawState) => loadDrawing().then(() => setDraw(d),
    () => { window.dispatchEvent(new CustomEvent("reptar:toast", { detail: { msg: "Couldn't load the drawing tools. Check your connection and try again.", ok: false } })); });
  acts.current = {
    pickFile: () => fileInput.current?.click(), newDrawing: () => startDrawing({ svg: null, pos: null, oldSrc: null }),
    openDrawing: (src, pos) => {
      fetch(hrefUrl(src, live.current.root, live.current.path))
        .then((r) => { if (!r.ok) throw new Error("Couldn't open drawing"); return r.text(); })
        .then((svg) => startDrawing({ svg, pos, oldSrc: src }))
        .catch((e) => window.dispatchEvent(new CustomEvent("reptar:toast", { detail: { msg: e.message || "Couldn't open drawing", ok: false } })));
    },
    openRef: (ref) => {
      const to = findNote(ref, linksRef.current.paths, live.current.path);
      if (!to.path) linksRef.current.create(ref);
      else if (to.path !== live.current.path) linksRef.current.open(to.path, to.heading);
      else if (to.heading) jump(to.heading, "smooth");
    },
  };
  useEffect(() => {
    const sc = scroller.current;
    if (!sc || !editor || !outlineOpen) return;
    const onScroll = () => {
      const top = sc.getBoundingClientRect().top + 70;
      let idx = -1;
      headings.forEach((h, i) => { const dom = editor.view.nodeDOM(h.pos) as HTMLElement | null; if (dom && dom.getBoundingClientRect().top <= top) idx = i; });
      setActiveHead(idx);
    };
    onScroll();
    sc.addEventListener("scroll", onScroll, { passive: true });
    return () => sc.removeEventListener("scroll", onScroll);
  }, [headings, outlineOpen, editor]);
  const goToHeading = (h: Heading) => (editor?.view.nodeDOM(h.pos) as HTMLElement | null)?.scrollIntoView({ behavior: "smooth", block: "start" });
  function jump(name: string, behavior: ScrollBehavior) {
    const want = name.trim().toLowerCase();
    let at = -1;
    editor?.state.doc.descendants((n, pos) => { if (at < 0 && n.type.name === "heading" && n.textContent.trim().toLowerCase() === want) at = pos; return at < 0; });
    if (at >= 0) (editor!.view.nodeDOM(at) as HTMLElement | null)?.scrollIntoView({ behavior, block: "start" });
  }
  useEffect(() => { refreshWikiLinks(); }, [links.paths, path]);
  useEffect(() => { if (heading) { const t = window.setTimeout(() => jump(heading, "auto"), 50); return () => window.clearTimeout(t); } }, [editor]);
  const toggleOutline = () => setOutlineOpen((o) => { localStorage.setItem("outline", o ? "0" : "1"); return !o; });

  useEffect(() => {
    const check = async () => {
      if (document.hidden || conflictRef.current || saving.current || getState().offline || getState().syncing) return;
      try {
        const { mtime } = await api.stat(live.current.root, live.current.path);
        if (Math.abs(mtime - mtimeRef.current) <= 1 || saving.current) return;
        const r = await api.read(live.current.root, live.current.path);
        if (saving.current) return;
        if (r.content === lastDisk.current) { mtimeRef.current = r.mtime; return; }
        if (pending.current !== null) { held.current = pending.current; pending.current = null; window.clearTimeout(timer.current); setConflictBoth({ content: r.content, mtime: r.mtime }); setStatus("error"); setErrMsg("Changed on disk"); }
        else { applyDisk(r.content, r.mtime); flash("Updated — this note changed on disk"); }
      } catch {}
    };
    const iv = window.setInterval(check, 4000);
    window.addEventListener("focus", check);
    return () => { window.clearInterval(iv); window.removeEventListener("focus", check); };
  }, []);

  useEffect(() => {
    const h = (e: Event) => { const d = (e as CustomEvent).detail; if (d.root === live.current.root && d.path === live.current.path) mtimeRef.current = d.mtime; };
    const mv = (e: Event) => { const d = (e as CustomEvent).detail; if (d.root === live.current.root && d.from === live.current.path) live.current = { ...live.current, path: d.to }; };
    const retry = () => { if (pending.current !== null) void flush(); };
    window.addEventListener("reptar:replayed", h); window.addEventListener("reptar:online", retry); window.addEventListener("reptar:moved", mv);
    return () => { window.removeEventListener("reptar:replayed", h); window.removeEventListener("reptar:online", retry); window.removeEventListener("reptar:moved", mv); };
  }, []);

  useEffect(() => {
    flushers.add(flush);
    const onHide = () => { void flush(); };
    const onVis = () => { if (document.hidden) void flush(); };
    window.addEventListener("beforeunload", onHide); document.addEventListener("visibilitychange", onVis);
    return () => { flushers.delete(flush); window.removeEventListener("beforeunload", onHide); document.removeEventListener("visibilitychange", onVis); void flush(); };
  }, []);

  async function saveDrawing(svg: string) {
    if (!editor || !draw) return;
    const { root: r, path: p } = live.current;
    const dir = dirname(p);
    const rel = `.assets/drawing-${Math.random().toString(36).slice(2, 8)}.excalidraw.svg`;
    await api.writeAsset(r, joinPath(dir, rel), svg);
    if (draw.pos !== null && draw.oldSrc) {
      const node = editor.state.doc.nodeAt(draw.pos);
      if (node) editor.view.dispatch(editor.state.tr.setNodeMarkup(draw.pos, undefined, { ...node.attrs, src: rel }));
      api.remove(r, joinPath(dir, safeDecode(draw.oldSrc))).catch(() => {});
    } else {
      editor.chain().focus().insertContent({ type: "image", attrs: { src: rel, alt: "drawing" } }).run();
    }
    setDraw(null);
  }

  async function toggleSource() {
    const ed = edRef.current; if (!ed) return;
    if (modeRef.current === "visual") {
      const text = buildFull();
      srcRef.current = text; setSrcText(text); computeStats(text); switchMode("source");
    } else {
      await flush();
      const text = srcRef.current, sp = splitFrontmatter(text);
      fmRef.current = sp.fm; setFm(sp.fm);
      ed.commands.setContent(sp.body, { contentType: "markdown", emitUpdate: false });
      dirty.current = false; computeStats(ed.getText()); collectHeadings(ed);
      switchMode("visual");
    }
  }

  if (!editor) return null;
  const c = () => editor.chain().focus();

  return (
    <div className="editor-wrap">
      <div className="toolbar">
        <div className="tools">
        {mode === "visual" && <>
        <B icon="undo" label="Undo (⌘Z)" disabled={!editor.can().undo()} onClick={() => c().undo().run()} />
        <B icon="redo" label="Redo (⇧⌘Z)" disabled={!editor.can().redo()} onClick={() => c().redo().run()} />
        <span className="sep" />
        <B text="B" label="Bold (⌘B)" active={editor.isActive("bold")} onClick={() => c().toggleBold().run()} />
        <B text="I" label="Italic (⌘I)" active={editor.isActive("italic")} onClick={() => c().toggleItalic().run()} />
        <B text="S" label="Strikethrough" active={editor.isActive("strike")} onClick={() => c().toggleStrike().run()} />
        <B text="</>" label="Inline code" active={editor.isActive("code")} onClick={() => c().toggleCode().run()} />
        <span className="sep" />
        {[1, 2, 3].map((l) => <B key={l} text={`H${l}`} label={`Heading ${l}`} active={editor.isActive("heading", { level: l })} onClick={() => c().toggleHeading({ level: l as 1 | 2 | 3 }).run()} />)}
        <span className="sep" />
        <B text="•" label="Bullet list" active={editor.isActive("bulletList")} onClick={() => c().toggleBulletList().run()} />
        <B text="1." label="Numbered list" active={editor.isActive("orderedList")} onClick={() => c().toggleOrderedList().run()} />
        <B text="☑" label="Task list" active={editor.isActive("taskList")} onClick={() => c().toggleTaskList().run()} />
        <B icon="outdent" cls=" touch-only" label="Move list item out" disabled={!canMove(editor, "liftListItem")} onClick={() => c().liftListItem(listItem(editor)).run()} />
        <B icon="indent" cls=" touch-only" label="Move list item in" disabled={!canMove(editor, "sinkListItem")} onClick={() => c().sinkListItem(listItem(editor)).run()} />
        <B text="❝" label="Quote" active={editor.isActive("blockquote")} onClick={() => c().toggleBlockquote().run()} />
        <B text="{ }" label="Code block" active={editor.isActive("codeBlock")} onClick={() => c().toggleCodeBlock().run()} />
        <B text="―" label="Divider" onClick={() => c().setHorizontalRule().run()} />
        <span className="sep" />
        <B icon="link" label="Link (⌘K)" active={editor.isActive("link")} onClick={() => editLink(editor)} />
        {editor.isActive("link") && <B icon="open" label="Open this link (⌘-click)" onClick={() => window.open(hrefUrl(editor.getAttributes("link").href || "", root, path), "_blank", "noopener")} />}
        <B icon="table" label="Insert table" onClick={() => c().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run()} />
        <B icon="upload" label={r2 ? "Add image or file (images go to R2)" : "Add image or file"} onClick={() => fileInput.current?.click()} />
        <B icon="draw" label="New drawing (Excalidraw)" onClick={() => startDrawing({ svg: null, pos: null, oldSrc: null })} />
        <B icon="list" label="Outline" active={outlineOpen} onClick={toggleOutline} />
        </>}
        {mode === "visual" && <span className="sep" />}
        <B icon="code" label={mode === "source" ? "Back to the visual editor" : "Edit the raw Markdown source"} active={mode === "source"} onClick={toggleSource} />
        <a className="tb" title="Download .md" href={api.downloadUrl(root, path)} download><Icon name="download" /></a>
        <input ref={fileInput} type="file" multiple hidden onChange={(e) => { uploadFiles([...(e.target.files || [])]); e.target.value = ""; }} />
        </div>
        <div className="bar-end">
        {uploads > 0 && <span className="muted">Uploading…</span>}
        {notice && <span className="muted small">{notice}</span>}
        <span className={"status " + status} title={errMsg}>{status === "saved" ? (off.offline || off.pending ? "Saved on this device" : "Saved") : status === "saving" ? "Saving…" : conflict ? "Conflict" : "Save failed"}</span>
        <WritingMenu value={writing} set={setWriting} info={`${stats.words.toLocaleString()} words · ${stats.chars.toLocaleString()} characters · ${Math.max(1, Math.round(stats.words / 220))} min read`} />
        <FocusButton on={focused} set={setFocused} />
        </div>
      </div>
      {conflict && (
        <div className="banner warn">
          <span><b>This note changed on disk</b> while you had unsaved edits (another app, git, or another tab).</span>
          <span className="grow" />
          <button className="chip" onClick={() => resolveConflict("disk")}>Load the disk version</button>
          <button className="chip" onClick={() => resolveConflict("copy")}>Save mine as a copy</button>
          <button className="chip danger" onClick={() => resolveConflict("mine")}>Overwrite with mine</button>
        </div>
      )}
      {fidelity !== null && mode === "source" && (
        <div className="banner info">
          <span>Opened as <b>Markdown source</b> because the visual editor would rewrite parts of this note (for example <code>{fidelity.trim().slice(0, 70)}</code>). Edits here are saved exactly as typed.</span>
          <span className="grow" />
          <button className="chip" onClick={() => { localStorage.setItem(okKey, "1"); toggleSource(); }}>Edit visually anyway</button>
        </div>
      )}
      {editor.isActive("table") && mode === "visual" && (
        <div className="toolbar table-tools">
          <span className="muted small">Table</span>
          <button className="chip" onMouseDown={(e) => e.preventDefault()} onClick={() => c().addRowAfter().run()}>+ Row</button>
          <button className="chip" onMouseDown={(e) => e.preventDefault()} onClick={() => c().addColumnAfter().run()}>+ Column</button>
          <button className="chip" onMouseDown={(e) => e.preventDefault()} onClick={() => c().deleteRow().run()}>− Row</button>
          <button className="chip" onMouseDown={(e) => e.preventDefault()} onClick={() => c().deleteColumn().run()}>− Column</button>
          <button className="chip" onMouseDown={(e) => e.preventDefault()} onClick={() => c().toggleHeaderRow().run()}>Header row</button>
          <button className="chip danger" onMouseDown={(e) => e.preventDefault()} onClick={() => c().deleteTable().run()}>Delete table</button>
        </div>
      )}
      {mode === "visual" && <BubbleMenu editor={editor} className="bubble" options={{ placement: "top" }}
        shouldShow={({ editor: ed, state }) => !state.selection.empty && !(state.selection as any).node && !ed.isActive("codeBlock") && ed.isEditable}>
        <B text="B" label="Bold" active={editor.isActive("bold")} onClick={() => c().toggleBold().run()} />
        <B text="I" label="Italic" active={editor.isActive("italic")} onClick={() => c().toggleItalic().run()} />
        <B text="S" label="Strikethrough" active={editor.isActive("strike")} onClick={() => c().toggleStrike().run()} />
        <B text="</>" label="Code" active={editor.isActive("code")} onClick={() => c().toggleCode().run()} />
        <B icon="link" label="Link" active={editor.isActive("link")} onClick={() => editLink(editor)} />
        <span className="sep" />
        <B text="H2" label="Heading 2" active={editor.isActive("heading", { level: 2 })} onClick={() => c().toggleHeading({ level: 2 }).run()} />
        <B text="❝" label="Quote" active={editor.isActive("blockquote")} onClick={() => c().toggleBlockquote().run()} />
      </BubbleMenu>}
      {mode === "source" && head}
      <div className="editor-body">
      {mode === "source" ? (
        <textarea className="source" value={srcText} spellCheck={false} aria-label="Markdown source" autoFocus
          onChange={(e) => { srcRef.current = e.target.value; setSrcText(e.target.value); computeStats(e.target.value); queueSave(); }}
          onKeyDown={(e) => {
            if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") { e.preventDefault(); void flush(); }
            if (e.key === "Tab") { e.preventDefault(); const t = e.currentTarget, a = t.selectionStart; t.setRangeText("  ", a, t.selectionEnd, "end"); t.dispatchEvent(new Event("input", { bubbles: true })); }
          }} />
      ) : (
      <div className="editor-scroll" ref={scroller} onMouseDown={(e) => {
        if (e.target === e.currentTarget || (e.target as HTMLElement).parentElement === e.currentTarget && !(e.target as HTMLElement).closest(".ProseMirror,.props,.note-head,.backlinks")) { e.preventDefault(); editor.commands.focus("end"); }
      }}>
        {head}
        {fm !== null && (
          <details className="props">
            <summary>Properties <span className="muted">({fm.split("\n").filter((l) => /^[\w-]+:/.test(l)).length} fields)</span></summary>
            <textarea spellCheck={false} value={fm} rows={Math.min(14, fm.split("\n").length + 1)}
              onChange={(e) => { setFm(e.target.value); fmRef.current = e.target.value; queueSave(); }} />
          </details>
        )}
        <EditorContent className="page" editor={editor} />
        <Backlinks root={root} path={path} paths={links.paths} open={links.open} />
      </div>
      )}
      {outlineOpen && mode === "visual" && (
        <aside className="outline">
          <div className="outline-title"><span>Outline</span><button className="icon-btn" title="Close" onClick={toggleOutline}><Icon name="x" size={14} /></button></div>
          {headings.length ? headings.map((h, i) => (
            <button key={h.pos + h.text} className={`o-item l${h.level}` + (i === activeHead ? " on" : "")} title={h.text} onClick={() => { setActiveHead(i); goToHeading(h); }}>{h.text}</button>
          )) : <div className="muted small pad">No headings yet. Start a line with <code>#</code>, or use the H1–H3 buttons.</div>}
        </aside>
      )}
      </div>
      <div className="statusbar">
        <span>{stats.words.toLocaleString()} words</span><span>{stats.chars.toLocaleString()} chars</span>
        <span>{Math.max(1, Math.round(stats.words / 220))} min read</span>
        <span style={{ flex: 1 }} />
        <span className="hint"><kbd>/</kbd> blocks · <kbd>⌘K</kbd> link · <kbd>⌘.</kbd> focus</span>
      </div>
      {draw && (
        <Suspense fallback={<div className="modal-backdrop"><div className="modal">Loading drawing tools…</div></div>}>
          <DrawingModal initialSvg={draw.svg} onSave={saveDrawing} onClose={() => setDraw(null)} />
        </Suspense>
      )}
    </div>
  );
}

function slashItems(a: { pickFile: () => void; newDrawing: () => void }): SlashItem[] {
  const block = (title: string, hint: string, keywords: string, fn: (c: any) => any): SlashItem => ({
    title, hint, keywords, run: (ed, range) => fn(ed.chain().focus().deleteRange(range)).run(),
  });
  return [
    block("Heading 1", "Big section title", "h1 title", (c) => c.setNode("heading", { level: 1 })),
    block("Heading 2", "Section heading", "h2 subtitle", (c) => c.setNode("heading", { level: 2 })),
    block("Heading 3", "Subsection heading", "h3", (c) => c.setNode("heading", { level: 3 })),
    block("Bulleted list", "• Simple list", "ul bullets unordered", (c) => c.toggleBulletList()),
    block("Numbered list", "1. Ordered list", "ol ordered", (c) => c.toggleOrderedList()),
    block("Task list", "☐ Checklist", "todo checkbox", (c) => c.toggleTaskList()),
    block("Quote", "Pull quote", "blockquote", (c) => c.toggleBlockquote()),
    block("Code block", "Highlighted code", "pre snippet", (c) => c.toggleCodeBlock()),
    block("Table", "3 × 3 table", "grid", (c) => c.insertTable({ rows: 3, cols: 3, withHeaderRow: true })),
    block("Divider", "Horizontal rule", "hr line separator", (c) => c.setHorizontalRule()),
    { title: "Link to note", hint: "Or type [[ anywhere", keywords: "wiki internal backlink page", run: (ed, range) => { ed.chain().focus().deleteRange(range).insertContent("[[").run(); } },
    { title: "Image / file", hint: "Upload from your computer", keywords: "picture photo attach upload", run: (ed, range) => { ed.chain().focus().deleteRange(range).run(); a.pickFile(); } },
    { title: "Drawing", hint: "Sketch with Excalidraw", keywords: "draw diagram excalidraw whiteboard", run: (ed, range) => { ed.chain().focus().deleteRange(range).run(); a.newDrawing(); } },
  ];
}
