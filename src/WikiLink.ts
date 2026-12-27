import { InputRule, mergeAttributes, Node, nodePasteRule } from "@tiptap/core";
import Suggestion from "@tiptap/suggestion";
import { PluginKey } from "@tiptap/pm/state";
import { ResolvedPos } from "@tiptap/pm/model";
import { popupMenu, SlashItem } from "./slash";
import { findNote, linkable, noteName, refTo, wikiLabel } from "./wiki";

export type WikiHost = { paths: () => string[]; from: () => string; open: (ref: string) => void };
const parts = (inner: string) => { const at = inner.indexOf("|"); return { ref: (at < 0 ? inner : inner.slice(0, at)).trim(), alias: at < 0 ? null : inner.slice(at + 1).trim() || null }; };
const inCode = ($pos: ResolvedPos) => $pos.parent.type.spec.code || $pos.marks().some((m) => m.type.spec.code) ||
  ($pos.parent.textBetween(0, $pos.parentOffset, " ", " ").match(/`/g)?.length ?? 0) % 2 === 1;
const drawn = new Set<() => void>();
export const refreshWikiLinks = () => drawn.forEach((f) => f());

export const WikiLink = Node.create<{ host: WikiHost }>({
  name: "wikiLink",
  group: "inline",
  inline: true,
  atom: true,
  addOptions() { return { host: { paths: () => [], from: () => "", open: () => {} } }; },
  addAttributes() {
    return {
      ref: { default: "", parseHTML: (el) => el.getAttribute("data-ref"), renderHTML: (a) => ({ "data-ref": a.ref }) },
      alias: { default: null, parseHTML: (el) => el.getAttribute("data-alias"), renderHTML: (a) => (a.alias ? { "data-alias": a.alias } : {}) },
    };
  },
  parseHTML() { return [{ tag: "span[data-ref]" }]; },
  renderHTML({ node, HTMLAttributes }) { return ["span", mergeAttributes(HTMLAttributes, { class: "wikilink" }), wikiLabel(node.attrs.ref, node.attrs.alias)]; },
  renderText({ node }) { return wikiLabel(node.attrs.ref, node.attrs.alias); },
  markdownTokenName: "wikiLink",
  markdownTokenizer: {
    name: "wikiLink", level: "inline", start: "[[",
    tokenize(src: string) {
      const m = src.match(/^\[\[([^[\]\n]+)\]\]/);
      return m && parts(m[1]).ref ? { type: "wikiLink", raw: m[0], text: m[1] } : undefined;
    },
  },
  parseMarkdown(token: any, helpers: any) { return helpers.createNode("wikiLink", parts(token.text)); },
  renderMarkdown(node: any) { return `[[${node.attrs.ref}${node.attrs.alias ? `|${node.attrs.alias}` : ""}]]`; },
  addInputRules() {
    return [new InputRule({
      find: /\[\[([^[\]\n]+)\]\]$/,
      handler: ({ state, range, match }) => { const a = parts(match[1]); if (a.ref && !inCode(state.doc.resolve(range.from))) state.tr.replaceWith(range.from, range.to, this.type.create(a)); },
    })];
  },
  addPasteRules() { return [nodePasteRule({ find: /\[\[([^[\]\n]+)\]\]/g, type: this.type, getAttributes: (m) => parts(m[1]) })]; },
  addNodeView() {
    const { host } = this.options;
    return ({ node }) => {
      const dom = document.createElement("span");
      let cur = node;
      const draw = () => {
        const { ref, alias } = cur.attrs, found = findNote(ref, host.paths(), host.from()).path;
        dom.className = "wikilink" + (found ? "" : " missing");
        dom.textContent = wikiLabel(ref, alias);
        dom.title = found ? `Open ${found}` : `“${ref}” doesn't exist yet. Click to create it`;
      };
      dom.onclick = (e) => { e.preventDefault(); host.open(cur.attrs.ref); };
      draw(); drawn.add(draw);
      return { dom, ignoreMutation: () => true, update: (n) => { if (n.type !== cur.type) return false; cur = n; draw(); return true; }, destroy: () => { drawn.delete(draw); } };
    };
  },
  addProseMirrorPlugins() {
    const { host } = this.options, type = this.type;
    return [Suggestion<SlashItem, SlashItem>({
      editor: this.editor, pluginKey: new PluginKey("wikiSuggestion"), char: "[[", allowSpaces: true, allowedPrefixes: null,
      allow: ({ state, range }) => !inCode(state.doc.resolve(range.from)),
      items: ({ query }) => {
        if (/[[\]]/.test(query)) return [];
        const { ref, alias } = parts(query), q = ref.toLowerCase(), paths = host.paths(), from = host.from();
        const insert = (to: string): SlashItem["run"] => (ed, range) => { ed.chain().focus().deleteRange(range).insertContentAt(range.from, type.create({ ref: to, alias }).toJSON()).run(); };
        const score = (p: string) => { const n = noteName(p).toLowerCase(); return n === q ? 0 : n.startsWith(q) ? 1 : n.includes(q) ? 2 : 3; };
        const hits: SlashItem[] = paths.filter((p) => p !== from && linkable(p) && p.toLowerCase().includes(q)).map((p) => ({ p, s: score(p) }))
          .sort((a, b) => a.s - b.s || a.p.localeCompare(b.p, undefined, { numeric: true })).slice(0, 8)
          .map(({ p }) => ({ title: noteName(p), hint: p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "Top level", keywords: "", run: insert(refTo(p, paths, from)) }));
        if (ref && !findNote(ref, paths, from).path) hits.push({ title: ref, hint: "Link to a note that doesn't exist yet", keywords: "", run: insert(ref) });
        return hits;
      },
      command: ({ editor, range, props }) => props.run(editor, range),
      render: () => popupMenu(),
    })];
  },
});
