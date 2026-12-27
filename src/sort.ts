import { TreeNode } from "./api";
export type SortMode = "az" | "za" | "new" | "old" | "manual";
export const SORT_LABELS: Record<SortMode, string> = { az: "A → Z", za: "Z → A", new: "Recently modified", old: "Oldest first", manual: "Manual (drag to arrange)" };
export const newest = (n: TreeNode): number => (n.type === "note" ? n.mtime || 0 : Math.max(0, ...(n.children || []).map(newest)));
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
export function sortNodes(nodes: TreeNode[] | undefined, mode: SortMode): TreeNode[] {
  return [...(nodes || [])].sort((a, b) => {
    if (mode === "manual" && (a.pos !== undefined || b.pos !== undefined)) return (a.pos ?? 1e9) - (b.pos ?? 1e9);
    if (a.type !== b.type) return a.type === "folder" ? -1 : 1;
    switch (mode) {
      case "za": return collator.compare(b.name, a.name);
      case "new": return newest(b) - newest(a) || collator.compare(a.name, b.name);
      case "old": return newest(a) - newest(b) || collator.compare(a.name, b.name);
      default: return collator.compare(a.name, b.name);
    }
  });
}
export const fileName = (path: string) => path.slice(path.lastIndexOf("/") + 1);
export function reordered(siblings: TreeNode[], moved: string, beside: string, after: boolean): string[] {
  const names = sortNodes(siblings, "manual").map((n) => fileName(n.path)).filter((n) => n !== moved);
  const idx = names.indexOf(beside);
  if (idx < 0) names.push(moved); else names.splice(idx + (after ? 1 : 0), 0, moved);
  return names;
}
