import { useState } from "react";
import { relTime, TreeNode } from "./api";
import { Icon } from "./Icon";
import { SORT_LABELS, SortMode, newest, sortNodes } from "./sort";

type Props = {
  root: string; rootName: string; path: string; nodes: TreeNode[]; sort: SortMode; setSort: (s: SortMode) => void;
  pinned: Set<string>;
  open: (root: string, path: string) => void; openFolder: (root: string, path: string) => void;
  newNote: () => void; newFolder: () => void; togglePin: (path: string) => void;
  place: (path: string, beside: string, after: boolean) => void;
  rename: (path: string, current: string) => void; remove: (path: string, type: "note" | "folder") => void;
  moveMany: (paths: string[]) => void; removeMany: (paths: string[]) => Promise<boolean> | boolean | void;
};
const count = (n: TreeNode): number => (n.type === "note" ? 1 : (n.children || []).reduce((a, c) => a + count(c), 0));

export default function FolderView(p: Props) {
  const [sel, setSel] = useState<Set<string>>(new Set());
  const rows = sortNodes(p.nodes, p.sort);
  const toggle = (path: string) => setSel((s) => { const n = new Set(s); n.has(path) ? n.delete(path) : n.add(path); return n; });
  const all = rows.length > 0 && rows.every((r) => sel.has(r.path));
  const chosen = rows.filter((r) => sel.has(r.path)).map((r) => r.path);
  const parts = p.path.split("/").filter(Boolean);
  const crumbs: { label: string; path: string }[] = [
    { label: p.rootName, path: "" },
    ...parts.map((label, i) => ({ label, path: parts.slice(0, i + 1).join("/") })),
  ];
  const notes = rows.filter((r) => r.type === "note").length, folders = rows.length - notes;

  return (
    <div className="fv">
      <div className="fv-head">
        <div className="crumbs">
          {crumbs.length > 1 ? crumbs.slice(0, -1).map((c, i) => (
            <span key={c.path}>{i > 0 && " / "}<button className="crumb" onClick={() => p.openFolder(p.root, c.path)}>{c.label}</button></span>
          )) : " "}
        </div>
        <h1>{crumbs[crumbs.length - 1].label}</h1>
        <div className="muted small">{folders} folder{folders === 1 ? "" : "s"} · {notes} note{notes === 1 ? "" : "s"}</div>
      </div>
      <div className="fv-bar">
        <button className="btn" onClick={p.newNote}><Icon name="filePlus" size={15} /> New note</button>
        <button className="btn" onClick={p.newFolder}><Icon name="folderPlus" size={15} /> New folder</button>
        <span className="grow" />
        {chosen.length > 0 ? (
          <>
            <span className="muted small">{chosen.length} selected</span>
            <button className="btn" onClick={() => { p.moveMany(chosen); setSel(new Set()); }}><Icon name="move" size={15} /> Move…</button>
            <button className="btn danger" onClick={async () => { if (await p.removeMany(chosen) !== false) setSel(new Set()); }}><Icon name="trash" size={15} /> Delete</button>
          </>
        ) : (
          <select className="input" value={p.sort} onChange={(e) => p.setSort(e.target.value as SortMode)}>
            {Object.entries(SORT_LABELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
        )}
      </div>
      {rows.length === 0 ? <div className="empty muted">This folder is empty.</div> : (
        <div className="fv-list">
          <div className="fv-row fv-hdr">
            <input type="checkbox" checked={all} onChange={() => setSel(all ? new Set() : new Set(rows.map((r) => r.path)))} />
            <span className="grow">Name</span><span className="col-mod">Modified</span><span className={"col-acts" + (p.sort === "manual" ? " wide" : "")} />
          </div>
          {rows.map((r, i) => {
            const key = `${p.root}:${r.path}`, isPinned = p.pinned.has(key);
            return (
              <div key={r.path} className={"fv-row" + (sel.has(r.path) ? " sel" : "")}>
                <input type="checkbox" checked={sel.has(r.path)} onChange={() => toggle(r.path)} />
                <button className="fv-name grow" onClick={() => (r.type === "folder" ? p.openFolder(p.root, r.path) : p.open(p.root, r.path))}>
                  <Icon name={r.type === "folder" ? "folder" : "file"} size={16} />
                  <span className="grow">{r.name}</span>
                  {r.type === "folder" && <span className="badge">{count(r)}</span>}
                </button>
                <span className="col-mod muted small">{newest(r) ? relTime(newest(r)) : "—"}</span>
                <span className={"col-acts" + (p.sort === "manual" ? " wide" : "")}>
                  {p.sort === "manual" && <>
                    <button className="icon-btn" title="Move up" disabled={i === 0} onClick={() => p.place(r.path, rows[i - 1].path, false)}><Icon name="up" size={15} /></button>
                    <button className="icon-btn flip" title="Move down" disabled={i === rows.length - 1} onClick={() => p.place(r.path, rows[i + 1].path, true)}><Icon name="up" size={15} /></button>
                  </>}
                  {r.type === "note" && <button className={"icon-btn" + (isPinned ? " on" : "")} title={isPinned ? "Unpin" : "Pin"} onClick={() => p.togglePin(r.path)}><Icon name="star" size={15} fill={isPinned} /></button>}
                  <button className="icon-btn" title="Move to…" onClick={() => p.moveMany([r.path])}><Icon name="move" size={15} /></button>
                  <button className="icon-btn" title="Rename" onClick={() => p.rename(r.path, r.name)}><Icon name="pencil" size={15} /></button>
                  <button className="icon-btn" title="Delete" onClick={() => p.remove(r.path, r.type)}><Icon name="trash" size={15} /></button>
                </span>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
