import { useEffect, useState } from "react";
import { TreeNode } from "./api";
import { Icon } from "./Icon";

type Props = { rootName: string; tree: TreeNode[]; paths: string[]; onMove: (dest: string) => void; onClose: () => void };

export default function MoveDialog({ rootName, tree, paths, onMove, onClose }: Props) {
  const [dest, setDest] = useState<string | null>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  const parentOf = (p: string) => (p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "");
  const invalid = (folder: string) => paths.some((p) => folder === p || folder.startsWith(p + "/")) || paths.every((p) => parentOf(p) === folder);
  const row = (label: string, folder: string, depth: number) => (
    <button key={folder || "/"} className={"dir" + (dest === folder ? " picked" : "")} style={{ paddingLeft: 10 + depth * 16 }}
      disabled={invalid(folder)} onClick={() => setDest(folder)}>
      <Icon name="folder" /> <span className="grow">{label}</span>
    </button>
  );
  const walk = (nodes: TreeNode[], depth: number): React.ReactNode[] =>
    nodes.filter((n) => n.type === "folder").flatMap((n) => [row(n.name, n.path, depth), ...walk(n.children || [], depth + 1)]);
  const names = paths.map((p) => p.split("/").pop()!.replace(/\.md$/i, ""));
  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal" role="dialog" aria-modal="true" aria-label="Move items">
        <div className="modal-head"><strong>Move {paths.length === 1 ? `“${names[0]}”` : `${paths.length} items`} to…</strong>
          <button className="icon-btn" onClick={onClose}><Icon name="x" /></button></div>
        <div className="dirs">{row(`${rootName} (top level)`, "", 0)}{walk(tree, 1)}</div>
        <div className="pad row end">
          <button className="btn" onClick={onClose}>Cancel</button>
          <button className="btn primary" disabled={dest === null} onClick={() => dest !== null && onMove(dest)}>Move here</button>
        </div>
      </div>
    </div>
  );
}
