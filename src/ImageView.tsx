import { useEffect, useRef, useState } from "react";
import { NodeViewProps, NodeViewWrapper } from "@tiptap/react";
import { Icon } from "./Icon";

const PRESETS: [string, number | null][] = [["S", 240], ["M", 480], ["L", 720], ["Full", null]];

export default function ImageView({ node, updateAttributes, selected, deleteNode, extension, getPos }: NodeViewProps) {
  const { src, alt, width } = node.attrs as { src: string; alt: string | null; width: number | null };
  const opts = extension.options as { resolve: (s: string) => string; editDrawing: (src: string, pos: number) => void };
  const imgRef = useRef<HTMLImageElement>(null);
  const [live, setLive] = useState<number | null>(null);
  const [broken, setBroken] = useState(false);
  const [altDraft, setAltDraft] = useState<string | null>(null);
  const cleanupResize = useRef<(() => void) | null>(null);
  useEffect(() => setBroken(false), [src]);
  useEffect(() => () => { cleanupResize.current?.(); }, []);
  const isDrawing = /\.excalidraw\.svg$/i.test(src || "");
  const w = live ?? width;

  function startResize(e: React.PointerEvent) {
    e.preventDefault(); e.stopPropagation();
    cleanupResize.current?.();
    const el = imgRef.current!, startX = e.clientX, startW = el.getBoundingClientRect().width;
    const max = (el.closest(".ProseMirror") as HTMLElement | null)?.clientWidth ?? 2000;
    let cur = startW;
    const move = (ev: PointerEvent) => { cur = Math.max(60, Math.min(max, startW + ev.clientX - startX)); setLive(cur); };
    const stop = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
      cleanupResize.current = null;
    };
    const up = () => { stop(); updateAttributes({ width: Math.round(cur) }); setLive(null); };
    const cancel = () => { stop(); setLive(null); };
    cleanupResize.current = stop;
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
  }

  return (
    <NodeViewWrapper className={"img-wrap" + (selected ? " sel" : "")} style={{ width: w ? `${w}px` : "fit-content" }}>
      <img ref={imgRef} src={opts.resolve(src)} data-src={src} alt={alt || ""} draggable={false}
        className={broken ? "broken" : ""} title={broken ? `Image not found: ${src}` : undefined}
        onError={() => setBroken(true)} onLoad={() => setBroken(false)} style={w ? { width: "100%" } : undefined} />
      {selected && (
        <>
          <div className="img-bar" contentEditable={false} onMouseDown={(e) => { if ((e.target as HTMLElement).tagName !== "INPUT") e.preventDefault(); }}>
            {PRESETS.map(([label, px]) => (
              <button key={label} className={"tb" + ((width ?? null) === px ? " on" : "")} title={px ? `${px}px wide` : "Natural size"} onClick={() => updateAttributes({ width: px })}>{label}</button>
            ))}
            <span className="sep" />
            <input className="alt-input" placeholder="Alt text…" value={altDraft ?? alt ?? ""} spellCheck
              onChange={(e) => setAltDraft(e.target.value)}
              onBlur={() => { if (altDraft !== null) { updateAttributes({ alt: altDraft.replace(/\|/g, "") }); setAltDraft(null); } }}
              onKeyDown={(e) => { e.stopPropagation(); if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }} />
            {isDrawing && <button className="tb" title="Edit drawing" onClick={() => opts.editDrawing(src, getPos() as number)}><Icon name="draw" size={15} /></button>}
            <button className="tb" title="Remove image" onClick={deleteNode}><Icon name="trash" size={15} /></button>
          </div>
          <span className="img-handle" contentEditable={false} onPointerDown={startResize} title="Drag to resize" />
          {live && <span className="img-size">{Math.round(live)}px</span>}
        </>
      )}
    </NodeViewWrapper>
  );
}
