import { useEffect, useState } from "react";
import { api, relTime, TrashItem } from "./api";
import { Icon } from "./Icon";

export default function TrashDialog({ onClose, onRestored, onError }: { onClose: () => void; onRestored: (root: string) => void; onError: (e: any) => void }) {
  const [items, setItems] = useState<TrashItem[] | null>(null);
  const load = () => api.trash().then(setItems).catch(onError);
  useEffect(() => { load(); }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  async function restore(t: TrashItem) {
    try { await api.restore(t.id); onRestored(t.root); await load(); } catch (e) { onError(e); }
  }
  async function purge(t: TrashItem) {
    if (!confirm(`Permanently delete "${t.name}"? This can't be undone.`)) return;
    try { await api.purge(t.id); await load(); } catch (e) { onError(e); }
  }
  async function empty() {
    if (!confirm(`Permanently delete everything in the Trash (${items?.length})? This can't be undone.`)) return;
    try { await api.emptyTrash(); await load(); } catch (e) { onError(e); }
  }

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal" role="dialog" aria-modal="true" aria-label="Trash">
        <div className="modal-head"><strong>Trash</strong><button className="icon-btn" onClick={onClose}><Icon name="x" /></button></div>
        <div className="dirs trash-list">
          {items === null && <div className="muted pad">Loading…</div>}
          {items?.length === 0 && <div className="muted pad">The trash is empty. Deleted notes stay here for 30 days.</div>}
          {items?.map((t) => (
            <div key={t.id} className="trash-row">
              <Icon name={t.type === "folder" ? "folder" : "file"} />
              <div className="grow">
                <div className="trash-name">{t.name}</div>
                <div className="muted small">{t.rootName} / {t.path.split("/").slice(0, -1).join(" / ") || "top level"} · deleted {relTime(t.deletedAt)}</div>
              </div>
              <button className="btn" onClick={() => restore(t)}>Restore</button>
              <button className="icon-btn" title="Delete forever" onClick={() => purge(t)}><Icon name="trash" size={15} /></button>
            </div>
          ))}
        </div>
        <div className="pad row end">
          {!!items?.length && <button className="btn danger" onClick={empty}>Empty trash</button>}
          <button className="btn" onClick={onClose}>Close</button>
        </div>
      </div>
    </div>
  );
}
