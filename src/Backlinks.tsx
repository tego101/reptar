import { useEffect, useState } from "react";
import { api } from "./api";
import { Backlink } from "./wiki";

export default function Backlinks({ root, path, paths, open }: { root: string; path: string; paths: string[]; open: (path: string) => void }) {
  const [links, setLinks] = useState<Backlink[]>([]);
  useEffect(() => {
    let live = true;
    api.backlinks(root, path, paths).then((l) => { if (live) setLinks(l); }).catch(() => {});
    return () => { live = false; };
  }, [root, path, paths]);
  if (!links.length) return null;
  return (
    <section className="backlinks" aria-label="Linked from">
      <div className="backlinks-title">Linked from {links.length} note{links.length === 1 ? "" : "s"}</div>
      {links.map((l) => (
        <button key={l.path} className="backlink" title={l.path} onClick={() => open(l.path)}><b>{l.name}</b>{l.snippet && <span>{l.snippet}</span>}</button>
      ))}
    </section>
  );
}
