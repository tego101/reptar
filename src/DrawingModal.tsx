import { useEffect, useRef, useState } from "react";
import { Excalidraw, exportToSvg, loadFromBlob } from "@excalidraw/excalidraw";
import "@excalidraw/excalidraw/index.css";

export default function DrawingModal({ initialSvg, onSave, onClose }: {
  initialSvg: string | null; onSave: (svg: string) => Promise<void> | void; onClose: () => void;
}) {
  const apiRef = useRef<any>(null);
  const [initial, setInitial] = useState<any>(initialSvg ? undefined : null);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState("");
  const dark = document.documentElement.classList.contains("dark");

  useEffect(() => {
    if (!initialSvg) return;
    loadFromBlob(new Blob([initialSvg], { type: "image/svg+xml" }), null, null)
      .then((d: any) => setInitial({ elements: d.elements, files: d.files, appState: { ...d.appState, collaborators: new Map() } }))
      .catch(() => setInitial(null));
  }, [initialSvg]);

  async function save() {
    const api = apiRef.current;
    if (!api || saving) return;
    const elements = api.getSceneElements().filter((e: any) => !e.isDeleted);
    if (!elements.length) return onClose();
    setSaving(true); setErr("");
    try {
      const svg = await exportToSvg({
        elements, files: api.getFiles(), exportPadding: 16,
        appState: { ...api.getAppState(), exportEmbedScene: true, exportBackground: false, exportWithDarkMode: false },
      });
      await onSave(svg.outerHTML);
    } catch (e: any) {
      setErr(e?.message || "Couldn't save drawing");
      setSaving(false);
    }
  }

  return (
    <div className="modal-backdrop draw" role="dialog" aria-modal="true" aria-label="Drawing">
      <div className="draw-shell">
        <div className="draw-bar">
          <strong>Drawing</strong>
          <span className={err ? "error small" : "muted"}>{err || "Saved into the note as an editable SVG"}</span>
          <span style={{ flex: 1 }} />
          <button className="btn" disabled={saving} onClick={onClose}>Cancel</button>
          <button className="btn primary" disabled={saving} onClick={save}>{saving ? "Saving…" : "Save drawing"}</button>
        </div>
        <div className="draw-canvas">
          {initial === undefined ? <div className="muted pad">Loading…</div> : (
            <Excalidraw excalidrawAPI={(a: any) => (apiRef.current = a)} initialData={initial} theme={dark ? "dark" : "light"} />
          )}
        </div>
      </div>
    </div>
  );
}
