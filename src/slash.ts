import { Extension, Editor, Range } from "@tiptap/core";
import Suggestion, { SuggestionProps } from "@tiptap/suggestion";

export type SlashItem = { title: string; hint: string; keywords: string; run: (editor: Editor, range: Range) => void };

export function popupMenu() {
  let el: HTMLDivElement, items: SlashItem[] = [], idx = 0, pick: (i: SlashItem) => void;
  const draw = () => {
    el.innerHTML = "";
    if (!items.length) { el.innerHTML = '<div class="slash-empty">No matches</div>'; return; }
    items.forEach((it, i) => {
      const b = document.createElement("button");
      b.className = "slash-item" + (i === idx ? " on" : "");
      b.setAttribute("role", "option");
      b.setAttribute("aria-selected", String(i === idx));
      const t = document.createElement("b"); t.textContent = it.title;
      const h = document.createElement("span"); h.textContent = it.hint;
      b.append(t, h);
      b.onmousedown = (e) => { e.preventDefault(); pick(it); };
      b.onmouseenter = () => { idx = i; el.querySelectorAll(".slash-item").forEach((n, j) => { n.classList.toggle("on", j === i); n.setAttribute("aria-selected", String(j === i)); }); };
      el.appendChild(b);
    });
    el.querySelector(".on")?.scrollIntoView({ block: "nearest" });
  };
  const place = (rect?: DOMRect | null) => {
    if (!rect) return;
    const h = el.offsetHeight, below = (window.visualViewport?.height ?? window.innerHeight) - rect.bottom;
    el.style.left = Math.max(8, Math.min(rect.left, window.innerWidth - 292)) + "px";
    el.style.top = (below >= h + 16 ? rect.bottom + 6 : rect.top > h + 16 ? rect.top - h - 6 : Math.max(8, rect.bottom + below - h - 8)) + "px";
  };
  return {
    onStart: (p: SuggestionProps<SlashItem, SlashItem>) => {
      el = document.createElement("div"); el.className = "slash-menu"; el.setAttribute("role", "listbox"); document.body.appendChild(el);
      items = p.items; idx = 0; pick = (i) => p.command(i); draw(); place(p.clientRect?.());
    },
    onUpdate: (p: SuggestionProps<SlashItem, SlashItem>) => { items = p.items; idx = Math.min(idx, Math.max(items.length - 1, 0)); pick = (i) => p.command(i); draw(); place(p.clientRect?.()); },
    onKeyDown: ({ event }: { event: KeyboardEvent }) => {
      if (!items.length) return false;
      if (event.key === "ArrowDown") { idx = (idx + 1) % items.length; draw(); return true; }
      if (event.key === "ArrowUp") { idx = (idx - 1 + items.length) % items.length; draw(); return true; }
      if (event.key === "Enter" || event.key === "Tab") { pick(items[idx]); return true; }
      return false;
    },
    onExit: () => el?.remove(),
  };
}

export const SlashCommand = Extension.create<{ items: () => SlashItem[] }>({
  name: "slashCommand",
  addOptions() { return { items: () => [] }; },
  addProseMirrorPlugins() {
    const getItems = this.options.items;
    return [
      Suggestion<SlashItem, SlashItem>({
        editor: this.editor,
        char: "/",
        allow: ({ state, range }) => !state.doc.resolve(range.from).parent.type.spec.code,
        items: ({ query }) => {
          const q = query.toLowerCase().trim();
          return getItems().filter((i) => !q || (i.title + " " + i.keywords).toLowerCase().includes(q)).slice(0, 14);
        },
        command: ({ editor, range, props }) => props.run(editor, range),
        render: () => popupMenu(),
      }),
    ];
  },
});
