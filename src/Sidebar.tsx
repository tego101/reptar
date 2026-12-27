import { useEffect, useRef, useState } from "react";
import { dirname, NoteInfo, Root, TreeNode } from "./api";
import { SortMode, sortNodes } from "./sort";
import { Icon } from "./Icon";

export type Sel = { root: string; path: string } | null;
export type Actions = {
  select: (root: string, path: string) => void;
  newNote: (root: string, parent: string) => void;
  newFolder: (root: string, parent: string) => void;
  rename: (root: string, path: string, name: string) => Promise<boolean>;
  remove: (root: string, path: string, type: "note" | "folder") => void;
  move: (root: string, path: string, newParent: string) => void;
  place: (root: string, path: string, dir: string, beside: string, after: boolean) => void;
  renameRoot: (id: string, name: string) => void;
  removeRoot: (id: string) => void;
  addRoot: () => void;
  openFolder: (root: string, path: string) => void;
  moveTo: (root: string, path: string) => void;
  togglePin: (root: string, path: string) => void;
};
type Props = {
  roots: Root[]; trees: Record<string, TreeNode[]>; selected: Sel; actions: Actions;
  expanded: Set<string>; toggle: (key: string) => void;
  renaming: string | null; setRenaming: (k: string | null) => void; filter: string;
  sort: SortMode; pinned: NoteInfo[]; pinnedKeys: Set<string>;
};
const key = (root: string, path: string) => `${root}:${path}`;
let dragged: { root: string; path: string } | null = null;
const isSelfOrChild = (from: string, target: string) => target === from || target.startsWith(from + "/");

function matches(n: TreeNode, q: string): boolean {
  return n.name.toLowerCase().includes(q) || (n.children?.some((c) => matches(c, q)) ?? false);
}

function Rename({ initial, onDone }: { initial: string; onDone: (v: string | null) => void }) {
  const ref = useRef<HTMLInputElement>(null);
  const done = useRef(false);
  const finish = (v: string | null) => { if (done.current) return; done.current = true; onDone(v); };
  useEffect(() => { ref.current?.focus(); ref.current?.select(); }, []);
  return (
    <input ref={ref} className="rename" defaultValue={initial}
      onClick={(e) => e.stopPropagation()}
      onBlur={(e) => finish(e.target.value)}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing) return;
        if (e.key === "Enter") { e.preventDefault(); finish((e.target as HTMLInputElement).value); }
        if (e.key === "Escape") { e.preventDefault(); finish(null); }
      }} />
  );
}

export default function Sidebar(p: Props) {
  const q = p.filter.trim().toLowerCase();
  const [over, setOver] = useState<string | null>(null);

  const dropOn = (root: string, parent: string) => (e: React.DragEvent) => {
    e.preventDefault(); e.stopPropagation(); setOver(null);
    if (dragged && dragged.root === root && !isSelfOrChild(dragged.path, parent)) p.actions.move(root, dragged.path, parent);
    dragged = null;
  };
  const dragOverRoot = (root: string, k: string) => (e: React.DragEvent) => {
    if (dragged && dragged.root === root) { e.preventDefault(); e.stopPropagation(); setOver(k); }
  };

  const manual = p.sort === "manual" && !q;
  const zoneOf = (e: React.DragEvent, n: TreeNode): "" | "before" | "after" | null => {
    if (!manual) return n.type === "folder" ? "" : null;
    const box = e.currentTarget.getBoundingClientRect(), y = (e.clientY - box.top) / box.height;
    return n.type === "folder" && y > 0.25 && y < 0.75 ? "" : y < 0.5 ? "before" : "after";
  };
  const overRow = (root: string, n: TreeNode) => (e: React.DragEvent) => {
    const zone = zoneOf(e, n);
    if (!dragged || dragged.root !== root || zone === null || isSelfOrChild(dragged.path, n.path)) return;
    e.preventDefault(); e.stopPropagation(); setOver(key(root, n.path) + (zone && `|${zone}`));
  };
  const dropRow = (root: string, n: TreeNode) => (e: React.DragEvent) => {
    const zone = zoneOf(e, n);
    if (zone === null) return;
    if (!zone) return dropOn(root, n.path)(e);
    e.preventDefault(); e.stopPropagation(); setOver(null);
    if (dragged && dragged.root === root && !isSelfOrChild(dragged.path, n.path)) p.actions.place(root, dragged.path, dirname(n.path), n.path, zone === "after");
    dragged = null;
  };

  function renderNode(root: string, n: TreeNode, depth: number): React.ReactNode {
    if (q && !matches(n, q)) return null;
    const k = key(root, n.path);
    const isOpen = q ? true : p.expanded.has(k);
    const sel = p.selected?.root === root && p.selected.path === n.path;
    const renaming = p.renaming === k;
    const finish = (v: string | null) => {
      p.setRenaming(null);
      if (v && v.trim() && v.trim() !== n.name) p.actions.rename(root, n.path, v.trim());
    };
    const pinnedHere = n.type === "note" && p.pinnedKeys.has(k);
    return (
      <div key={n.path}>
        <div
          className={"row-item" + (sel ? " sel" : "") + (over === k ? " over" : over === `${k}|before` ? " drop-before" : over === `${k}|after` ? " drop-after" : "")}
          style={{ paddingLeft: 8 + depth * 14 }}
          draggable={!renaming}
          onDragStart={(e) => { dragged = { root, path: n.path }; e.dataTransfer.effectAllowed = "move"; }}
          onDragEnd={() => { dragged = null; setOver(null); }}
          onDragOver={overRow(root, n)}
          onDragLeave={() => setOver((o) => (o === k || o?.startsWith(k + "|") ? null : o))}
          onDrop={dropRow(root, n)}
          onClick={() => (n.type === "folder" ? p.actions.openFolder(root, n.path) : p.actions.select(root, n.path))}
          onDoubleClick={() => p.setRenaming(k)}
        >
          <span className={"chev" + (n.type === "folder" && isOpen ? " open" : "")} onClick={n.type === "folder" ? (e) => { e.stopPropagation(); p.toggle(k); } : undefined}>{n.type === "folder" && <Icon name="chevron" size={14} />}</span>
          <span className="ico"><Icon name={n.type === "folder" ? "folder" : "file"} size={15} /></span>
          {renaming ? <Rename initial={n.name} onDone={finish} /> : <span className="label">{n.name}</span>}
          {!renaming && (
            <span className="acts">
              {n.type === "folder" && <>
                <button title="New note" onClick={(e) => { e.stopPropagation(); p.actions.newNote(root, n.path); }}><Icon name="filePlus" size={14} /></button>
                <button title="New folder" onClick={(e) => { e.stopPropagation(); p.actions.newFolder(root, n.path); }}><Icon name="folderPlus" size={14} /></button>
              </>}
              {n.type === "note" && <button title={pinnedHere ? "Unpin" : "Pin"} className={pinnedHere ? "on" : ""} onClick={(e) => { e.stopPropagation(); p.actions.togglePin(root, n.path); }}><Icon name="star" size={14} fill={pinnedHere} /></button>}
              <button title="Move to…" onClick={(e) => { e.stopPropagation(); p.actions.moveTo(root, n.path); }}><Icon name="move" size={14} /></button>
              <button title="Rename" onClick={(e) => { e.stopPropagation(); p.setRenaming(k); }}><Icon name="pencil" size={14} /></button>
              <button title="Delete" onClick={(e) => { e.stopPropagation(); p.actions.remove(root, n.path, n.type); }}><Icon name="trash" size={14} /></button>
            </span>
          )}
        </div>
        {n.type === "folder" && isOpen && sortNodes(n.children, p.sort).map((c) => renderNode(root, c, depth + 1))}
      </div>
    );
  }

  return (
    <div className="tree">
      {!q && p.pinned.length > 0 && (
        <div className="root-block pinned-block">
          <div className="section-label">Pinned</div>
          {p.pinned.map((n) => {
            const sel = p.selected?.root === n.root && p.selected.path === n.path;
            return (
              <div key={n.root + n.path} className={"row-item" + (sel ? " sel" : "")} style={{ paddingLeft: 12 }} onClick={() => p.actions.select(n.root, n.path)} title={`${n.rootName} / ${n.path}`}>
                <span className="ico on"><Icon name="star" size={14} fill /></span>
                <span className="label">{n.name}</span>
                <span className="acts"><button title="Unpin" onClick={(e) => { e.stopPropagation(); p.actions.togglePin(n.root, n.path); }}><Icon name="x" size={14} /></button></span>
              </div>
            );
          })}
        </div>
      )}
      {p.roots.map((r) => {
        const k = key(r.id, "");
        const isOpen = q ? true : p.expanded.has(k);
        const renaming = p.renaming === k;
        const kids = sortNodes(p.trees[r.id], p.sort);
        const shown = q ? kids.filter((c) => matches(c, q)) : kids;
        if (q && !shown.length && !r.name.toLowerCase().includes(q)) return null;
        return (
          <div key={r.id} className="root-block">
            <div className={"row-item root" + (over === k ? " over" : "")} onClick={() => p.actions.openFolder(r.id, "")}
              onDragOver={dragOverRoot(r.id, k)} onDragLeave={() => setOver((o) => (o === k ? null : o))} onDrop={dropOn(r.id, "")}
              onDoubleClick={() => p.setRenaming(k)} title={r.path}>
              <span className={"chev" + (isOpen ? " open" : "")} onClick={(e) => { e.stopPropagation(); p.toggle(k); }}><Icon name="chevron" size={14} /></span>
              <span className="ico"><Icon name="folder" size={15} /></span>
              {renaming
                ? <Rename initial={r.name} onDone={(v) => { p.setRenaming(null); if (v && v.trim() && v.trim() !== r.name) p.actions.renameRoot(r.id, v.trim()); }} />
                : <span className="label">{r.name}{!r.exists && <em className="muted"> (missing)</em>}</span>}
              {!renaming && (
                <span className="acts">
                  <button title="New note" onClick={(e) => { e.stopPropagation(); p.actions.newNote(r.id, ""); }}><Icon name="filePlus" size={14} /></button>
                  <button title="New folder" onClick={(e) => { e.stopPropagation(); p.actions.newFolder(r.id, ""); }}><Icon name="folderPlus" size={14} /></button>
                  <button title="Rename display name" onClick={(e) => { e.stopPropagation(); p.setRenaming(k); }}><Icon name="pencil" size={14} /></button>
                  <button title="Remove from sidebar (files are kept)" onClick={(e) => { e.stopPropagation(); p.actions.removeRoot(r.id); }}><Icon name="x" size={14} /></button>
                </span>
              )}
            </div>
            {isOpen && shown.map((c) => renderNode(r.id, c, 1))}
            {isOpen && !shown.length && !q && <div className="empty-hint" style={{ paddingLeft: 36 }}>Empty — use the icons above to add a note</div>}
          </div>
        );
      })}
      {!p.roots.length && (
        <div className="empty-side">
          <p className="muted">No folders yet.</p>
          <button className="btn primary" onClick={p.actions.addRoot}>Add a folder</button>
        </div>
      )}
    </div>
  );
}
