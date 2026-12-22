import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, AppConfig, dirname, NoteInfo, Root, TreeNode } from "./api";
import Dashboard from "./Dashboard";
import FolderView from "./FolderView";
import MoveDialog from "./MoveDialog";
import Settings from "./Settings";
import TrashDialog from "./TrashDialog";
import UnsyncedDialog from "./UnsyncedDialog";
import { useOffline, warmNotes } from "./offline";
import { SORT_LABELS, SortMode } from "./sort";
import Sidebar, { Actions } from "./Sidebar";
import NoteEditor, { flushNotes, imageUrls } from "./Editor";
import FolderPicker from "./FolderPicker";
import { Icon } from "./Icon";

type Selected = { root: string; path: string; key: number; fresh?: boolean } | null;
const LS = {
  get: <T,>(k: string, d: T): T => { try { return JSON.parse(localStorage.getItem(k) || "") as T; } catch { return d; } },
  set: (k: string, v: unknown) => localStorage.setItem(k, JSON.stringify(v)),
};
const hashOf = (s: Selected) => (s ? "#" + encodeURIComponent(s.root) + "/" + s.path.split("/").map(encodeURIComponent).join("/") : "");
function parseHash(): { root: string; path: string } | null {
  const m = location.hash.slice(1).match(/^([^/]+)\/(.+)$/);
  return m ? { root: decodeURIComponent(m[1]), path: m[2].split("/").map(decodeURIComponent).join("/") } : null;
}

const initialHash = parseHash();

function NoteView({ root, path, r2, rootName, onRename, pinned, onPin, fresh }: { fresh?: boolean; root: string; path: string; r2: boolean; rootName: string; onRename: (n: string) => void; pinned: boolean; onPin: () => void }) {
  const [content, setContent] = useState<string | null>(null);
  const [mtime, setMtime] = useState(0);
  const [err, setErr] = useState("");
  useEffect(() => { api.read(root, path).then((r) => { setMtime(r.mtime); setContent(r.content); }).catch((e) => setErr(e.message)); }, []);
  const base = path.split("/").pop()!.replace(/\.md$/i, "");
  const [title, setTitle] = useState(base);
  useEffect(() => setTitle(base), [base]);
  const titleRef = useRef<HTMLTextAreaElement>(null);
  const loaded = content !== null;
  useEffect(() => { if (fresh && loaded) { titleRef.current?.focus(); titleRef.current?.select(); } }, [loaded]);
  const toBody = (el: HTMLElement) => (el.closest(".editor-wrap")?.querySelector(".ProseMirror, textarea.source") as HTMLElement | null)?.focus();
  if (err) return <div className="empty"><div className="error">{err}</div></div>;
  if (content === null) return <div className="empty muted">Loading…</div>;
  const crumbs = [rootName, ...dirname(path).split("/").filter(Boolean)].join(" / ");
  const head = (
      <div className="note-head">
        <div className="crumbs">{crumbs}</div>
        <div className="title-row">
        <div className="title-grow" data-value={title + " "}>
        <textarea ref={titleRef} className="title" rows={1} aria-label="Title" enterKeyHint="next" value={title} onChange={(e) => setTitle(e.target.value.replace(/[\r\n]+/g, " "))}
          onBlur={() => title.trim() && title.trim() !== base ? onRename(title.trim()) : setTitle(base)}
          onKeyDown={(e) => {
            const t = e.currentTarget;
            if (e.nativeEvent.isComposing) return;
            if (e.key === "Enter" || (e.key === "ArrowDown" && t.selectionStart === t.value.length)) { e.preventDefault(); toBody(t); }
          }} />
        </div>
        <button className={"icon-btn pin" + (pinned ? " on" : "")} title={pinned ? "Unpin from sidebar" : "Pin to sidebar"} onClick={onPin}><Icon name="star" size={20} fill={pinned} /></button>
        </div>
      </div>
  );
  return (
    <div className="note">
      <NoteEditor root={root} path={path} initial={content} initialMtime={mtime} r2={r2} head={head} />
    </div>
  );
}

export default function App() {
  const [config, setConfig] = useState<AppConfig | null>(null);
  const [roots, setRoots] = useState<Root[]>([]);
  const [trees, setTrees] = useState<Record<string, TreeNode[]>>({});
  const [selected, setSelected] = useState<Selected>(null);
  const [expanded, setExpanded] = useState<Set<string>>(new Set(LS.get<string[]>("expanded", [])));
  const [renaming, setRenaming] = useState<string | null>(null);
  const [filter, setFilter] = useState("");
  const [picker, setPicker] = useState(false);
  const [settings, setSettings] = useState(false);
  const [trashOpen, setTrashOpen] = useState(false);
  const [unsynced, setUnsynced] = useState(false);
  const [sideOpen, setSideOpen] = useState(false);
  const [dark, setDark] = useState(document.documentElement.classList.contains("dark"));
  const [toast, setToast] = useState<{ msg: string; ok: boolean; action?: { label: string; fn: () => void } } | null>(null);
  const [pending, setPending] = useState<{ count: number; bytes: number; r2: boolean } | null>(null);
  const [pushing, setPushing] = useState(false);
  const [folderView, setFolderView] = useState<{ root: string; path: string } | null>(null);
  const [pinned, setPinned] = useState<NoteInfo[]>([]);
  const [sort, setSortState] = useState<SortMode>(LS.get<SortMode>("sort", "az"));
  const [moveDlg, setMoveDlg] = useState<{ root: string; paths: string[] } | null>(null);
  const setSort = (m: SortMode) => { setSortState(m); LS.set("sort", m); };
  const refreshPins = useCallback(() => { api.pins().then(setPinned).catch(() => {}); }, []);
  const pinnedKeys = useMemo(() => new Set(pinned.map((n) => `${n.root}:${n.path}`)), [pinned]);
  let keySeq = useMemo(() => ({ n: 0 }), []);

  const say = (msg: string, ok = false, action?: { label: string; fn: () => void }) => { setToast({ msg, ok, action }); setTimeout(() => setToast((t) => (t?.msg === msg ? null : t)), action ? 9000 : ok ? 5000 : 4000); };
  const fail = (e: any) => say(e.message || String(e));

  const refreshPending = useCallback(() => { api.pendingAssets().then(setPending).catch(() => {}); }, []);
  useEffect(() => {
    refreshPending(); refreshPins();
    let t: number | undefined;
    const soon = () => { window.clearTimeout(t); t = window.setTimeout(refreshPending, 1500); };
    window.addEventListener("focus", refreshPending);
    window.addEventListener("reptar:saved", soon);
    return () => { window.removeEventListener("focus", refreshPending); window.removeEventListener("reptar:saved", soon); };
  }, [refreshPending, refreshPins]);

  async function pushAssets() {
    if (!pending || pushing) return;
    if (!confirm(`Upload ${pending.count} local file${pending.count > 1 ? "s" : ""} (${(pending.bytes / 1048576).toFixed(1)} MB) to R2?\nLinks in your notes will be rewritten to the R2 URLs and the local copies deleted.`)) return;
    setPushing(true);
    try {
      await flushNotes();
      const r = await api.uploadAssets();
      if (selected && r.changed.some((c) => c.root === selected.root && c.path === selected.path)) setSelected({ ...selected, key: ++keySeq.n });
      if (r.failed.length) say(`Uploaded ${r.uploaded}, ${r.failed.length} failed: ${r.failed[0].error}`);
      else say(`Uploaded ${r.uploaded} file${r.uploaded === 1 ? "" : "s"} to R2 · updated ${r.notesUpdated} note${r.notesUpdated === 1 ? "" : "s"}`, true);
    } catch (e) { fail(e); }
    finally { setPushing(false); refreshPending(); }
  }
  const persistExpanded = (s: Set<string>) => { setExpanded(s); LS.set("expanded", [...s]); };
  const expand = (k: string) => persistExpanded(new Set(expanded).add(k));
  const toggle = (k: string) => { const s = new Set(expanded); s.has(k) ? s.delete(k) : s.add(k); persistExpanded(s); };

  const refreshTree = useCallback(async (root: string) => {
    try { const t = await api.tree(root); setTrees((p) => ({ ...p, [root]: t })); } catch { setTrees((p) => ({ ...p, [root]: [] })); }
  }, []);
  const loadRoots = useCallback(async () => {
    const r = await api.roots();
    setRoots(r);
    await Promise.all(r.filter((x) => x.exists).map((x) => refreshTree(x.id)));
    return r;
  }, [refreshTree]);

  const off = useOffline();
  useEffect(() => {
    const t = (e: Event) => { const d = (e as CustomEvent).detail; say(d.msg, d.ok); };
    const on = () => { loadRoots().catch(() => {}); refreshPending(); };
    const mv = (e: Event) => { const d = (e as CustomEvent).detail; remap(d.root, d.from, d.to); };
    window.addEventListener("reptar:moved", mv); window.addEventListener("reptar:toast", t); window.addEventListener("reptar:online", on);
    return () => { window.removeEventListener("reptar:moved", mv); window.removeEventListener("reptar:toast", t); window.removeEventListener("reptar:online", on); };
  });
  useEffect(() => {
    const all: { root: string; path: string; mtime?: number }[] = [];
    const walk = (root: string, ns: TreeNode[]) => ns.forEach((n) => n.type === "note" ? all.push({ root, path: n.path, mtime: n.mtime }) : walk(root, n.children ?? []));
    Object.entries(trees).forEach(([r, t]) => walk(r, t));
    if (!all.length) return;
    const id = setTimeout(() => warmNotes(all, api.read, imageUrls), 2500);
    return () => clearTimeout(id);
  }, [trees]);

  useEffect(() => {
    const h = (e: Event) => refreshTree((e as CustomEvent).detail.root);
    window.addEventListener("reptar:refresh-tree", h);
    return () => window.removeEventListener("reptar:refresh-tree", h);
  }, [refreshTree]);

  const open = useCallback((root: string, path: string, fresh = false) => {
    setFolderView(null);
    setSelected({ root, path, key: ++keySeq.n, fresh });
    LS.set("last", { root, path }); setSideOpen(false);
  }, [keySeq]);

  useEffect(() => {
    api.config().then(setConfig).catch(fail);
    loadRoots().then((r) => {
      const want = initialHash || LS.get<{ root: string; path: string } | null>("last", null);
      if (want && r.some((x) => x.id === want.root)) {
        open(want.root, want.path);
        const s = new Set(expanded); s.add(`${want.root}:`);
        let acc = ""; for (const part of dirname(want.path).split("/").filter(Boolean)) { acc = acc ? acc + "/" + part : part; s.add(`${want.root}:${acc}`); }
        persistExpanded(s);
      } else if (r.length) expand(`${r[0].id}:`);
    }).catch(fail);
  }, []);

  useEffect(() => { history.replaceState(null, "", selected ? hashOf(selected) : location.pathname); }, [selected?.root, selected?.path]);
  useEffect(() => {
    document.documentElement.classList.toggle("dark", dark);
    document.querySelector<HTMLMetaElement>('meta[name="theme-color"]')?.setAttribute("content", dark ? "#161618" : "#f6efd9");
    localStorage.setItem("theme", dark ? "dark" : "light");
  }, [dark]);
  useEffect(() => {
    const t = selected ? selected.path.split("/").pop()!.replace(/\.md$/i, "") : "";
    document.title = t ? `${t} — Reptar` : "Reptar";
  }, [selected?.path]);

  const remap = (root: string, from: string, to: string, changed: string[] = []) =>
    setSelected((s) => {
      if (!s || s.root !== root) return s;
      const path = s.path === from || s.path.startsWith(from + "/") ? to + s.path.slice(from.length) : s.path;
      return changed.includes(path) ? { ...s, path, fresh: false, key: ++keySeq.n } : path === s.path ? s : { ...s, path };
    });
  const isInside = (root: string, path: string) => selected && selected.root === root && (selected.path === path || selected.path.startsWith(path + "/"));

  const actions: Actions = {
    select: (root, path) => open(root, path),
    newNote: async (root, parent) => {
      try {
        const { path } = await api.createNode(root, parent, "note", "Untitled");
        await refreshTree(root); expand(`${root}:${parent}`); open(root, path, true);
      } catch (e) { fail(e); }
    },
    newFolder: async (root, parent) => {
      try {
        const { path } = await api.createNode(root, parent, "folder", "New folder");
        await refreshTree(root); expand(`${root}:${parent}`); setRenaming(`${root}:${path}`);
      } catch (e) { fail(e); }
    },
    rename: async (root, path, name) => {
      try {
        await flushNotes();
        const r = await api.rename(root, path, name);
        remap(root, path, r.path, r.changed); await refreshTree(root); refreshPins();
        setFolderView((f) => f && f.root === root && (f.path === path || f.path.startsWith(path + "/")) ? { root, path: r.path + f.path.slice(path.length) } : f);
        if (expanded.has(`${root}:${path}`)) { const s = new Set(expanded); s.delete(`${root}:${path}`); s.add(`${root}:${r.path}`); persistExpanded(s); }
      } catch (e) { fail(e); }
    },
    remove: async (root, path, type) => {
      const name = path.split("/").pop()!.replace(/\.md$/i, "");
      if (type === "folder" && !confirm(`Move folder "${name}" and everything in it to the Trash?`)) return;
      try {
        await flushNotes();
        if (isInside(root, path)) setSelected(null);
        setFolderView((f) => f && f.root === root && (f.path === path || f.path.startsWith(path + "/")) ? null : f);
        const r = await api.remove(root, path); await refreshTree(root); refreshPins();
        say(`Moved “${name}” to the Trash`, true, { label: "Undo", fn: async () => { try { await api.restore(r.trashId); await refreshTree(root); setToast(null); } catch (e) { fail(e); } } });
      } catch (e) { fail(e); }
    },
    move: async (root, path, newParent) => {
      if (dirname(path) === newParent) return;
      try {
        await flushNotes();
        const r = await api.move(root, path, newParent);
        remap(root, path, r.path, r.changed); await refreshTree(root); expand(`${root}:${newParent}`); refreshPins();
      } catch (e) { fail(e); }
    },
    openFolder: (root, path) => {
      setSelected(null); setFolderView({ root, path }); setSideOpen(false);
      const s2 = new Set(expanded); s2.add(`${root}:${path}`); persistExpanded(s2);
    },
    moveTo: (root, path) => setMoveDlg({ root, paths: [path] }),
    togglePin: async (root, path) => {
      try { await api.setPin(root, path, !pinnedKeys.has(`${root}:${path}`)); refreshPins(); } catch (e) { fail(e); }
    },
    renameRoot: async (id, name) => { try { await api.renameRoot(id, name); await loadRoots(); } catch (e) { fail(e); } },
    removeRoot: async (id) => {
      const r = roots.find((x) => x.id === id);
      if (!confirm(`Remove "${r?.name}" from the sidebar?\nYour files stay on disk.`)) return;
      try { if (selected?.root === id) setSelected(null); await api.removeRoot(id); await loadRoots(); } catch (e) { fail(e); }
    },
    addRoot: () => setPicker(true),
  };

  async function moveMany(root: string, paths: string[], dest: string) {
    try {
      await flushNotes();
      for (const path of paths) {
        if (dirname(path) === dest) continue;
        const r = await api.move(root, path, dest);
        remap(root, path, r.path, r.changed);
      }
      await refreshTree(root); expand(`${root}:${dest}`); refreshPins();
    } catch (e) { fail(e); }
  }
  async function removeMany(root: string, paths: string[]) {
    if (!confirm(`Move ${paths.length} item${paths.length > 1 ? "s" : ""} to the Trash? Folders go with everything inside.`)) return;
    try {
      await flushNotes();
      if (paths.some((p) => isInside(root, p))) setSelected(null);
      const ids: string[] = [];
      for (const path of paths) ids.push((await api.remove(root, path)).trashId);
      await refreshTree(root); refreshPins();
      say(`Moved ${paths.length} item${paths.length > 1 ? "s" : ""} to the Trash`, true, { label: "Undo", fn: async () => { try { for (const id of ids) await api.restore(id); await refreshTree(root); setToast(null); } catch (e) { fail(e); } } });
    } catch (e) { fail(e); }
  }
  const nodesAt = (root: string, path: string): TreeNode[] => {
    let nodes = trees[root] || [];
    for (const part of path.split("/").filter(Boolean)) nodes = nodes.find((n) => n.type === "folder" && n.name === part)?.children || [];
    return nodes;
  };

  const rootName = roots.find((r) => r.id === selected?.root)?.name || "";

  return (
    <div className={"app" + (sideOpen ? " side-open" : "")}>
      <aside className="side">
        <div className="side-head">
          <img className="logo" src="/icon-192.png" alt="" /><span className="brand">Reptar</span>
          <span style={{ flex: 1 }} />
          <button className="icon-btn" title="Add folder" onClick={() => setPicker(true)}><Icon name="folderPlus" /></button>
          <button className="icon-btn" title="Trash" onClick={() => setTrashOpen(true)}><Icon name="trash" /></button>
          <button className="icon-btn" title="Settings — Cloudflare R2" onClick={() => setSettings(true)}><Icon name="gear" /></button>
          <button className="icon-btn" title="Toggle theme" onClick={() => setDark(!dark)}><Icon name={dark ? "sun" : "moon"} /></button>
        </div>
        {pending && pending.count > 0 && (
          <button className="btn upload-assets" disabled={pushing} onClick={() => (pending.r2 ? pushAssets() : setSettings(true))}
            title={pending.r2 ? "Upload locally stored images/files to R2 and rewrite the links in your notes" : "R2 isn't set up yet — click to configure"}>
            <Icon name="upload" size={15} /> {pushing ? "Uploading…" : pending.r2 ? `Upload assets (${pending.count})` : `Set up R2 to upload (${pending.count})`}
          </button>
        )}
        <button className={"home-btn" + (!selected && !folderView ? " on" : "")} onClick={() => { setSelected(null); setFolderView(null); setSideOpen(false); }}>
          <Icon name="home" size={16} /> Home
        </button>
        <div className="search-row">
          <input className="input search" placeholder="Filter notes…" value={filter} onChange={(e) => setFilter(e.target.value)} />
          <label className="sort-wrap" title={`Sort: ${SORT_LABELS[sort]}`}>
            <Icon name="sort" size={16} />
            <select value={sort} onChange={(e) => setSort(e.target.value as SortMode)}>
              {Object.entries(SORT_LABELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
          </label>
        </div>
        <Sidebar roots={roots} trees={trees} selected={selected} actions={actions} expanded={expanded} toggle={toggle}
          renaming={renaming} setRenaming={setRenaming} filter={filter} sort={sort} pinned={pinned} />
        <button className="side-foot muted small" onClick={() => setSettings(true)}>{config?.r2 ? "R2 ready — files stay local until you upload assets" : "R2 not configured — click to set up"}</button>
      </aside>
      <div className="scrim" onClick={() => setSideOpen(false)} />
      <main className="main">
        <button className="icon-btn menu-btn" onClick={() => setSideOpen(true)}><Icon name="menu" size={20} /></button>
        {selected && config ? (
          <NoteView key={selected.key} fresh={selected.fresh} root={selected.root} path={selected.path} r2={config.r2} rootName={rootName}
            onRename={(n) => actions.rename(selected.root, selected.path, n)}
            pinned={pinnedKeys.has(`${selected.root}:${selected.path}`)} onPin={() => actions.togglePin(selected.root, selected.path)} />
        ) : folderView && roots.some((r) => r.id === folderView.root) ? (
          <FolderView key={folderView.root + folderView.path} root={folderView.root} rootName={roots.find((r) => r.id === folderView.root)!.name}
            path={folderView.path} nodes={nodesAt(folderView.root, folderView.path)} sort={sort} setSort={setSort} pinned={pinnedKeys}
            open={(r, p) => open(r, p)} openFolder={actions.openFolder}
            newNote={() => actions.newNote(folderView.root, folderView.path)} newFolder={() => actions.newFolder(folderView.root, folderView.path)}
            togglePin={(path) => actions.togglePin(folderView.root, path)}
            rename={(path, cur) => { const n = window.prompt("Rename", cur); if (n && n.trim() && n.trim() !== cur) actions.rename(folderView.root, path, n.trim()); }}
            remove={(path, type) => actions.remove(folderView.root, path, type)}
            moveMany={(paths) => setMoveDlg({ root: folderView.root, paths })} removeMany={(paths) => removeMany(folderView.root, paths)} />
        ) : (
          <Dashboard roots={roots} onOpen={(r, p) => open(r, p)} onOpenFolder={actions.openFolder} onNewNote={(r) => actions.newNote(r, "")} onAddRoot={() => setPicker(true)} />
        )}
      </main>
      {unsynced && <UnsyncedDialog roots={roots} onClose={() => setUnsynced(false)} onOpen={(r, p) => { setUnsynced(false); open(r, p); }} onChanged={(r, p) => { if (isInside(r, p)) setSelected(null); refreshTree(r); }} />}
      {trashOpen && <TrashDialog onClose={() => setTrashOpen(false)} onError={fail} onRestored={(r) => { refreshTree(r); say("Restored", true); }} />}
      {settings && <Settings onClose={() => setSettings(false)} onSaved={() => { api.config().then(setConfig).catch(() => {}); refreshPending(); say("R2 settings saved", true); }} />}
      {moveDlg && (
        <MoveDialog rootName={roots.find((r) => r.id === moveDlg.root)?.name || ""} tree={trees[moveDlg.root] || []} paths={moveDlg.paths}
          onClose={() => setMoveDlg(null)} onMove={(dest) => { const d = moveDlg; setMoveDlg(null); moveMany(d.root, d.paths, dest); }} />
      )}
      {picker && config && <FolderPicker config={config} onDone={() => setPicker(false)} onAdded={async (id) => { await loadRoots(); expand(`${id}:`); }} />}
      {(off.offline || off.pending > 0) && (
        <button className={"offline-pill" + (off.offline ? "" : off.error ? " bad" : " sync")} onClick={() => setUnsynced(true)}>
          {off.offline ? "Offline" : off.error ? "Couldn’t sync" : "Syncing…"}{off.pending > 0 && ` · ${off.pending} unsynced`}
        </button>
      )}
      {toast && <div className={"toast" + (toast.ok ? " ok" : "")}>{toast.msg}{toast.action && <button className="toast-act" onClick={toast.action.fn}>{toast.action.label}</button>}</div>}
    </div>
  );
}
