import { useEffect, useRef, useState } from "react";
import { Icon } from "./Icon";

export type Writing = { size: number; font: "sans" | "serif" | "mono"; width: "narrow" | "normal" | "wide"; centred: boolean; spell: boolean };
const DEFAULTS: Writing = { size: 17, font: "sans", width: "normal", centred: false, spell: true };
const MIN = 14, MAX = 24;
const FONTS: Record<Writing["font"], string> = {
  sans: "var(--font)",
  serif: 'ui-serif, "New York", "Iowan Old Style", Charter, Georgia, serif',
  mono: "ui-monospace, SFMono-Regular, Menlo, monospace",
};
const WIDTHS: Record<Writing["width"], string> = { narrow: "32", normal: "38", wide: "56" };

function load(): Writing {
  let s: Partial<Writing> = {};
  try { s = JSON.parse(localStorage.getItem("writing") || "{}") || {}; } catch {}
  return {
    size: Math.min(MAX, Math.max(MIN, Number(s.size) || DEFAULTS.size)),
    font: s.font && s.font in FONTS ? s.font : DEFAULTS.font,
    width: s.width && s.width in WIDTHS ? s.width : DEFAULTS.width,
    centred: !!s.centred, spell: s.spell !== false,
  };
}

export function useWriting() {
  const [w, setW] = useState<Writing>(load);
  useEffect(() => {
    const st = document.documentElement.style;
    st.setProperty("--w-size", `${w.size}px`); st.setProperty("--w-font", FONTS[w.font]); st.setProperty("--w-width", WIDTHS[w.width]);
    try { localStorage.setItem("writing", JSON.stringify(w)); } catch {}
  }, [w]);
  return [w, (p: Partial<Writing>) => setW((cur) => ({ ...cur, ...p }))] as const;
}

export function WritingMenu({ value: w, set, info }: { value: Writing; set: (p: Partial<Writing>) => void; info: string }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const out = (e: Event) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); setOpen(false); } };
    document.addEventListener("pointerdown", out); document.addEventListener("keydown", esc, true);
    return () => { document.removeEventListener("pointerdown", out); document.removeEventListener("keydown", esc, true); };
  }, [open]);
  const seg = <K extends "font" | "width">(key: K, label: string, opts: [Writing[K], string][]) => (
    <div className="w-row"><span>{label}</span>
      <div className="seg" role="group" aria-label={label}>
        {opts.map(([v, t]) => <button key={v} className={w[key] === v ? "on" : ""} aria-pressed={w[key] === v} style={key === "font" ? { fontFamily: FONTS[v as Writing["font"]] } : undefined} onClick={() => set({ [key]: v } as Partial<Writing>)}>{t}</button>)}
      </div>
    </div>
  );
  return (
    <div className="w-wrap" ref={box}>
      <button className={"tb" + (open ? " on" : "")} title="Text size, font and width" aria-label="Text size, font and width" aria-expanded={open} onClick={() => setOpen(!open)}>Aa</button>
      {open && (
        <div className="w-menu">
          <div className="w-row"><span>Size</span>
            <div className="seg" role="group" aria-label="Text size">
              <button aria-label="Smaller text" disabled={w.size <= MIN} onClick={() => set({ size: w.size - 1 })}>−</button>
              <output>{w.size}</output>
              <button aria-label="Larger text" disabled={w.size >= MAX} onClick={() => set({ size: w.size + 1 })}>+</button>
            </div>
          </div>
          {seg("font", "Font", [["sans", "Sans"], ["serif", "Serif"], ["mono", "Mono"]])}
          <div className="w-lines">{seg("width", "Line width", [["narrow", "Narrow"], ["normal", "Normal"], ["wide", "Wide"]])}</div>
          <label className="w-row"><span>Keep my line centred</span><input type="checkbox" checked={w.centred} onChange={(e) => set({ centred: e.target.checked })} /></label>
          <label className="w-row"><span>Check spelling</span><input type="checkbox" checked={w.spell} onChange={(e) => set({ spell: e.target.checked })} /></label>
          <div className="w-info">{info}</div>
        </div>
      )}
    </div>
  );
}

export function useFocusMode() {
  const [on, setOn] = useState(false);
  useEffect(() => {
    document.documentElement.classList.toggle("focus-mode", on);
    return () => document.documentElement.classList.remove("focus-mode");
  }, [on]);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === "." && !document.querySelector(".modal-backdrop")) { e.preventDefault(); setOn((v) => !v); }
      else if (e.key === "Escape" && !document.querySelector(".modal-backdrop, .slash-menu, .w-menu")) setOn(false);
    };
    // capture: ProseMirror marks every Esc as handled, and an open menu must get its Esc first
    window.addEventListener("keydown", key, true);
    return () => window.removeEventListener("keydown", key, true);
  }, []);
  return [on, setOn] as const;
}
export const FocusButton = ({ on, set }: { on: boolean; set: (v: boolean) => void }) => (
  <button className={"tb focus-btn" + (on ? " on" : "")} title={on ? "Leave focus mode (Esc)" : "Focus mode: hide everything but the page (⌘.)"} aria-label="Focus mode" onClick={() => set(!on)}><Icon name={on ? "shrink" : "expand"} /></button>
);

const SPOTS = "scroll-spots";
const spots = (): [string, number][] => { try { const v = JSON.parse(localStorage.getItem(SPOTS) || "[]"); return Array.isArray(v) ? v : []; } catch { return []; } };
export const readSpot = (key: string) => spots().find(([k]) => k === key)?.[1] ?? 0;
export function saveSpot(key: string, top: number) {
  const rest = spots().filter(([k]) => k !== key);
  if (top > 40) rest.unshift([key, Math.round(top)]);
  try { localStorage.setItem(SPOTS, JSON.stringify(rest.slice(0, 200))); } catch {}
}

export function trackKeyboard() {
  const vv = window.visualViewport;
  if (!vv || !matchMedia("(pointer: coarse)").matches) return;
  const el = document.documentElement;
  const fit = () => {
    if (vv.scale > 1.01) return;
    const kb = window.innerHeight - vv.height > 120;
    el.classList.toggle("kb", kb);
    if (kb) el.style.setProperty("--app-h", `${Math.round(vv.height)}px`); else el.style.removeProperty("--app-h");
    if (kb && (vv.offsetTop > 0 || window.scrollY > 0)) window.scrollTo(0, 0);
  };
  vv.addEventListener("resize", fit); vv.addEventListener("scroll", fit);
}
