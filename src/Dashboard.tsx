import { useEffect, useState } from "react";
import { api, NoteInfo, Overview, relTime, Root } from "./api";
import { Icon } from "./Icon";

type Props = {
  roots: Root[]; onOpen: (root: string, path: string) => void; onOpenFolder: (root: string, path: string) => void;
  onNewNote: (root: string) => void; onAddRoot: () => void;
};

function Card({ n, onOpen, showRoot = true }: { n: NoteInfo; onOpen: () => void; showRoot?: boolean }) {
  const folder = [showRoot ? n.rootName : "", ...n.path.split("/").slice(0, -1)].filter(Boolean).join(" / ");
  return (
    <button className="card" onClick={onOpen}>
      <div className="card-top"><Icon name="file" size={15} /><span className="card-title">{n.name}</span></div>
      <div className="card-snip">{n.snippet || <span className="muted">Empty note</span>}</div>
      {n.tags.length > 0 && <div className="tags">{n.tags.slice(0, 4).map((t) => <span key={t} className="tag">{t}</span>)}</div>}
      <div className="card-meta"><span className="grow">{folder}</span><span>{relTime(n.mtime)}</span></div>
    </button>
  );
}

export default function Dashboard({ roots, onOpen, onOpenFolder, onNewNote, onAddRoot }: Props) {
  const [ov, setOv] = useState<Overview | null>(null);
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<NoteInfo[] | null>(null);
  const [target, setTarget] = useState(roots[0]?.id || "");

  useEffect(() => {
    let live = true;
    const refresh = () => { api.overview().then((v) => { if (live) setOv(v); }).catch(() => {}); };
    refresh();
    window.addEventListener("reptar:online", refresh);
    window.addEventListener("reptar:refresh-tree", refresh);
    return () => { live = false; window.removeEventListener("reptar:online", refresh); window.removeEventListener("reptar:refresh-tree", refresh); };
  }, [roots]);
  useEffect(() => { if (!roots.some((r) => r.id === target)) setTarget(roots[0]?.id || ""); }, [roots, target]);
  useEffect(() => {
    if (!q.trim()) return setHits(null);
    let live = true;
    const t = setTimeout(() => { api.search(q).then((r) => { if (live) setHits(r); }).catch(() => { if (live) setHits([]); }); }, 200);
    return () => { live = false; clearTimeout(t); };
  }, [q]);

  if (!roots.length) return (
    <div className="empty"><img className="hero" src="/icon-192.png" alt="" /><h2>Welcome to Reptar</h2>
      <p className="muted">Add a folder of Markdown files, or create a fresh one.</p>
      <button className="btn primary" onClick={onAddRoot}>Add a folder</button></div>
  );

  return (
    <div className="dash">
      <div className="dash-head">
        <img className="hero-sm" src="/icon-192.png" alt="" />
        <div className="dash-title"><h1>Home</h1><div className="muted small">{ov ? `${ov.total} note${ov.total === 1 ? "" : "s"} · ${roots.length} folder${roots.length > 1 ? "s" : ""}` : "Loading…"}</div></div>
        <span className="grow" />
        {roots.length > 1 && <select className="input pick" aria-label="Create new notes in" value={target} onChange={(e) => setTarget(e.target.value)}>{roots.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}</select>}
        <button className="btn primary new-note" onClick={() => target && onNewNote(target)}><Icon name="filePlus" size={15} /> <span>New note</span></button>
      </div>

      <div className="searchbox">
        <Icon name="search" />
        <input autoFocus={!window.matchMedia("(pointer: coarse)").matches} placeholder="Search notes, text and tags…" value={q}
          onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => { if (e.key === "Escape" && q) setQ(""); }} />
        {q && <button className="icon-btn" title="Clear search" aria-label="Clear search" onClick={() => setQ("")}><Icon name="x" size={15} /></button>}
      </div>

      {hits ? (
        <section>
          <h3>{hits.length} result{hits.length === 1 ? "" : "s"}</h3>
          <div className="cards">{hits.map((n) => <Card key={n.root + n.path} n={n} onOpen={() => onOpen(n.root, n.path)} />)}</div>
        </section>
      ) : ov && (
        <>
          {ov.pinned.length > 0 && (
            <section><h3><Icon name="star" size={14} fill /> Pinned</h3>
              <div className="cards">{ov.pinned.map((n) => <Card key={n.root + n.path} n={n} onOpen={() => onOpen(n.root, n.path)} />)}</div></section>
          )}
          {ov.tags.length > 0 && (
            <section><h3>Tags <span className="count">{ov.tags.length}</span></h3>
              <div className="tag-cloud">{ov.tags.map((t) => <button key={t.tag} className="tag big" onClick={() => setQ(t.tag)}>{t.tag} <span>{t.count}</span></button>)}</div></section>
          )}
          <section><h3>Recent</h3>
            {ov.recent.length ? <div className="cards">{ov.recent.slice(0, 12).map((n) => <Card key={n.root + n.path} n={n} onOpen={() => onOpen(n.root, n.path)} />)}</div>
              : <p className="muted">No notes yet — create one with “New note”.</p>}</section>
          <section><h3>Folders</h3>
            <div className="folder-cards">
              {ov.stats.map((s) => (
                <div key={s.root} className="fcard">
                  <button className="fcard-head" onClick={() => onOpenFolder(s.root, "")}>
                    <Icon name="folder" size={18} /><span className="grow">{s.name}</span><span className="badge">{s.notes} note{s.notes === 1 ? "" : "s"}</span>
                  </button>
                  <div className="muted small mono fpath" title={s.path}>{s.path.replace(/^\/(Users|home)\/[^/]+/, "~")}</div>
                  {s.folders.map((f) => (
                    <button key={f.path} className="fsub" onClick={() => onOpenFolder(s.root, f.path)}>
                      <Icon name="folder" size={14} /><span className="grow">{f.name}</span><span className="muted small">{f.notes}</span>
                    </button>
                  ))}
                </div>
              ))}
            </div>
          </section>
        </>
      )}
    </div>
  );
}
