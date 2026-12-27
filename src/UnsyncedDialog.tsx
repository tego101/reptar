import { useEffect, useState } from "react";
import { relTime, Root } from "./api";
import { discard, Queued, queueAll, syncNow, useOffline } from "./offline";
import { Icon } from "./Icon";

export default function UnsyncedDialog({ roots, onClose, onOpen, onChanged }: { roots: Root[]; onClose: () => void; onOpen: (root: string, path: string) => void; onChanged: (root: string, path: string) => void }) {
  const off = useOffline();
  const [items, setItems] = useState<Queued[]>([]);
  const [busy, setBusy] = useState(false);
  useEffect(() => { queueAll().then(setItems); }, [off]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  async function drop(q: Queued) {
    if (!confirm(`Discard the unsynced ${q.create ? "note" : "changes to"} "${q.path}"? This can't be undone.`)) return;
    await discard(q.root, q.path); onChanged(q.root, q.path);
  }
  function download(q: Queued) {
    const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([q.content], { type: "text/markdown" }));
    a.download = q.path.split("/").pop()!; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }
  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal" role="dialog" aria-modal="true" aria-label="Unsynced changes">
        <div className="modal-head"><strong>{off.offline ? "You’re offline" : "Unsynced changes"}</strong><button className="icon-btn" onClick={onClose}><Icon name="x" /></button></div>
        <div className="pad small muted">
          {off.offline ? "You can read, search, write and create notes. Changes sync when your Reptar server is reachable." : items.length ? "These are on this device but not on your server yet." : "Everything is synced."}
          {off.error && <div className="error">{off.error}</div>}
        </div>
        <div className="dirs trash-list">
          {!items.length && <div className="muted pad">No unsynced changes.</div>}
          {items.map((q) => (
            <div key={q.key} className="trash-row">
              <Icon name="file" />
              <button className="linklike grow" onClick={() => onOpen(q.root, q.path)}>
                <div className="trash-name">{q.path.split("/").pop()!.replace(/\.md$/i, "")}</div>
                <div className="muted small">{roots.find((r) => r.id === q.root)?.name ?? "Removed folder"} · {q.create ? "new" : "edited"} {relTime(q.at)}</div>
              </button>
              <button className="icon-btn" title="Download a copy" onClick={() => download(q)}><Icon name="download" size={15} /></button>
              <button className="icon-btn" title="Discard" onClick={() => drop(q)}><Icon name="trash" size={15} /></button>
            </div>
          ))}
        </div>
        <div className="pad row end">
          <button className="btn primary" disabled={busy} onClick={async () => { setBusy(true); await syncNow(); setBusy(false); }}>{busy ? "Trying…" : "Try now"}</button>
        </div>
      </div>
    </div>
  );
}
