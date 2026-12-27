import { useEffect, useState } from "react";
import { api, AppConfig, FsListing } from "./api";
import { Icon } from "./Icon";

type Props = { config: AppConfig; onDone: () => void; onAdded: (rootId: string) => void };

export default function FolderPicker({ config, onDone, onAdded }: Props) {
  const [mode, setMode] = useState<"open" | "create">("open");
  const [cur, setCur] = useState<FsListing | null>(null);
  const [hidden, setHidden] = useState(false);
  const [err, setErr] = useState("");
  const [name, setName] = useState("");
  const [typed, setTyped] = useState("");

  const go = (p?: string, h = hidden) =>
    api.fs(p, h).then((r) => { setCur(r); setTyped(r.path); setErr(""); }).catch((e) => setErr(e.message));
  useEffect(() => { go(config.home); }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onDone(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onDone]);

  async function add(body: Parameters<typeof api.addRoot>[0]) {
    try { const r = await api.addRoot(body); onAdded(r.id); onDone(); } catch (e: any) { setErr(e.message); }
  }
  async function newSubfolder() {
    const n = window.prompt("New folder name");
    if (!n || !cur) return;
    try { const r = await api.mkdirFs(cur.path, n); go(r.path); } catch (e: any) { setErr(e.message); }
  }
  const sep = "/";
  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onDone()}>
      <div className="modal picker" role="dialog" aria-modal="true" aria-label="Add notes folder">
        <div className="modal-head">
          <strong>Add notes folder</strong>
          <button className="icon-btn" onClick={onDone}><Icon name="x" /></button>
        </div>
        <div className="tabs">
          <button className={mode === "open" ? "on" : ""} onClick={() => setMode("open")}>Open existing folder</button>
          <button className={mode === "create" ? "on" : ""} onClick={() => setMode("create")}>Create new</button>
        </div>
        {mode === "create" ? (
          <div className="pad col">
            <label className="muted">Name</label>
            <input autoFocus className="input" value={name} placeholder="My Notes" onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && name.trim() && add({ create: true, name })} />
            <div className="muted small">Will be created in <code>{config.defaultNotesDir}</code></div>
            <div className="row end"><button className="btn primary" disabled={!name.trim()} onClick={() => add({ create: true, name })}>Create</button></div>
          </div>
        ) : (
          <>
            <div className="pad row">
              <button className="icon-btn" title="Up one level" disabled={!cur?.parent} onClick={() => cur?.parent && go(cur.parent)}><Icon name="up" /></button>
              <button className="icon-btn" title="Home" onClick={() => go(config.home)}><Icon name="hdd" /></button>
              <input className="input mono" value={typed} onChange={(e) => setTyped(e.target.value)} onKeyDown={(e) => e.key === "Enter" && go(typed)} />
            </div>
            <div className="dirs">
              {cur?.dirs.map((d) => (
                <button key={d.name} className="dir" onClick={() => go(cur.path.replace(/\/$/, "") + sep + d.name)}>
                  <Icon name="folder" /> <span className="grow">{d.name}</span>
                  {d.md > 0 && <span className="badge">{d.md} note{d.md > 1 ? "s" : ""}</span>}
                </button>
              ))}
              {cur?.files.map((f) => (
                <div key={f.name} className={"file" + (f.md ? " md" : "")}><Icon name="file" /> <span className="grow">{f.name}</span></div>
              ))}
              {cur && !cur.dirs.length && !cur.files.length && <div className="muted pad">Empty folder</div>}
            </div>
            {cur && <div className="muted small pad" style={{ paddingTop: 6, paddingBottom: 0 }}>
              {cur.files.filter((f) => f.md).length} Markdown file(s) in this folder
            </div>}
            <div className="pad row">
              <label className="muted small"><input type="checkbox" checked={hidden} onChange={(e) => { setHidden(e.target.checked); go(cur?.path, e.target.checked); }} /> hidden</label>
              <button className="btn" onClick={newSubfolder}>New folder here</button>
              <span style={{ flex: 1 }} />
              <button className="btn primary" disabled={!cur} onClick={() => cur && add({ path: cur.path })}>Use this folder</button>
            </div>
          </>
        )}
        {err && <div className="error pad">{err}</div>}
      </div>
    </div>
  );
}
