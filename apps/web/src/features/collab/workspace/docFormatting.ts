import { Extension, Node, mergeAttributes, type Editor } from '@tiptap/react';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import type { Node as PmNode } from '@tiptap/pm/model';
// Sub-path imports on purpose: the staff entry bundle already loads the main
// modules of these packages (rich-text editor, StarterKit), and anything new
// taken from a main module would be bundled into that entry. Sub-paths are
// separate files, so they stay in the lazy collab chunk.
import { TextStyle } from '@tiptap/extension-text-style';
import { Color } from '@tiptap/extension-text-style/color';
import { FontFamily } from '@tiptap/extension-text-style/font-family';
import { FontSize } from '@tiptap/extension-text-style/font-size';
import TextAlign from '@tiptap/extension-text-align';
import Highlight from '@tiptap/extension-highlight';
import Subscript from '@tiptap/extension-subscript';
import Superscript from '@tiptap/extension-superscript';
import { TaskList } from '@tiptap/extension-list/task-list';
import { TaskItem } from '@tiptap/extension-list/task-item';
import { TableKit } from '@tiptap/extension-table';
import { CharacterCount } from '@tiptap/extensions/character-count';
import { pagesExtension } from './docPages';

/**
 * Google Docs style formatting for the shared document (PI request,
 * 4 December 2026): fonts and sizes, colours and highlight, alignment,
 * sub- and superscript, checklists, tables, page breaks, find and replace,
 * word count, and A4-shaped pages. Every extension is MIT licensed. Pages are
 * drawn with decorations only (docPages.ts), so they never change the shared
 * Yjs document.
 */

export const FONTS: Array<[string, string]> = [
  ['', 'Default'],
  ['Arial, Helvetica, sans-serif', 'Arial'],
  ['Calibri, Carlito, sans-serif', 'Calibri'],
  ['Georgia, serif', 'Georgia'],
  ["'Times New Roman', Times, serif", 'Times New Roman'],
  ['Verdana, Geneva, sans-serif', 'Verdana'],
  ["'Courier New', Courier, monospace", 'Courier New'],
];
export const SIZES = [
  '10px',
  '11px',
  '12px',
  '14px',
  '16px',
  '18px',
  '20px',
  '24px',
  '30px',
  '36px',
];

/** Page geometry for a page width: A4 proportions (1 : 1.414), margins about 1 inch on a 794 px page. */
export function pageGeometry(width: number) {
  const w = Math.max(360, Math.min(794, Math.round(width)));
  const h = Math.round(w * 1.4142);
  const side = Math.round(w * 0.11);
  const topBottom = Math.round(h * 0.06);
  return { width: w, height: h, side, topBottom, gap: 20 };
}

/** A manual page break: a new page when printed; a labelled line on screen. */
export const PageBreak = Node.create({
  name: 'pageBreak',
  // Above HardBreak, which also binds Mod-Enter: Ctrl+Enter is a page break, as in Google Docs
  // (Shift+Enter stays a line break).
  priority: 1000,
  group: 'block',
  atom: true,
  selectable: true,
  parseHTML() {
    return [{ tag: 'div[data-page-break]' }];
  },
  renderHTML({ HTMLAttributes }) {
    return [
      'div',
      mergeAttributes(HTMLAttributes, {
        'data-page-break': '',
        class: 'collab-page-break',
        contenteditable: 'false',
      }),
    ];
  },
  addKeyboardShortcuts() {
    return { 'Mod-Enter': () => insertPageBreak(this.editor) };
  },
});

interface Match {
  from: number;
  to: number;
}
interface FindState {
  term: string;
  caseSensitive: boolean;
  matches: Match[];
  current: number;
}
export const findKey = new PluginKey<FindState>('collabFind');

function findMatches(doc: PmNode, term: string, caseSensitive: boolean): Match[] {
  if (!term) return [];
  const needle = caseSensitive ? term : term.toLowerCase();
  const out: Match[] = [];
  doc.descendants((node, pos) => {
    if (!node.isTextblock) return true;
    // Text of the block with a map back to document positions.
    let text = '';
    const at: number[] = [];
    node.forEach((child, offset) => {
      if (child.isText) {
        for (let i = 0; i < child.text!.length; i++) at.push(pos + 1 + offset + i);
        text += child.text;
      } else {
        at.push(-1);
        text += '￼';
      }
    });
    const hay = caseSensitive ? text : text.toLowerCase();
    let i = hay.indexOf(needle);
    while (i >= 0 && out.length < 1000) {
      const from = at[i]!;
      const last = at[i + needle.length - 1]!;
      if (from >= 0 && last >= 0) out.push({ from, to: last + 1 });
      i = hay.indexOf(needle, i + Math.max(1, needle.length));
    }
    return false;
  });
  return out;
}

/** Find and replace: matches highlighted with decorations; replacements are ordinary edits. */
export const FindReplace = Extension.create({
  name: 'findReplace',
  addProseMirrorPlugins() {
    return [
      new Plugin<FindState>({
        key: findKey,
        state: {
          init: () => ({ term: '', caseSensitive: false, matches: [], current: 0 }),
          apply(tr, prev) {
            const meta = tr.getMeta(findKey) as Partial<FindState> | undefined;
            if (!meta && !tr.docChanged) return prev;
            const term = meta?.term ?? prev.term;
            const caseSensitive = meta?.caseSensitive ?? prev.caseSensitive;
            const matches = findMatches(tr.doc, term, caseSensitive);
            const current = Math.min(
              meta?.current ?? prev.current,
              Math.max(0, matches.length - 1),
            );
            return { term, caseSensitive, matches, current };
          },
        },
        props: {
          decorations(state) {
            const s = findKey.getState(state);
            if (!s?.matches.length) return null;
            return DecorationSet.create(
              state.doc,
              s.matches.map((m, i) =>
                Decoration.inline(m.from, m.to, {
                  class: i === s.current ? 'collab-find-current' : 'collab-find-match',
                }),
              ),
            );
          },
        },
      }),
    ];
  },
});

/** Insert a manual page break and an empty paragraph after it. */
export function insertPageBreak(editor: Editor): boolean {
  return editor
    .chain()
    .focus()
    .insertContent([{ type: 'pageBreak' }, { type: 'paragraph' }])
    .run();
}

export function findState(editor: Editor | null): FindState | null {
  return editor ? (findKey.getState(editor.state) ?? null) : null;
}

export function setSearch(editor: Editor, term: string, caseSensitive = false) {
  editor.view.dispatch(editor.state.tr.setMeta(findKey, { term, caseSensitive, current: 0 }));
}

export function nextMatch(editor: Editor, step = 1) {
  const s = findState(editor);
  if (!s?.matches.length) return;
  const current = (s.current + step + s.matches.length) % s.matches.length;
  const m = s.matches[current]!;
  editor.view.dispatch(editor.state.tr.setMeta(findKey, { current }));
  editor.view.domAtPos(m.from).node.parentElement?.scrollIntoView({ block: 'center' });
}

/** Replacements are ordinary edits by this member (logged and attributed like typing). */
export function replaceCurrent(editor: Editor, replacement: string) {
  const s = findState(editor);
  const m = s?.matches[s.current];
  if (!m || !editor.isEditable) return;
  editor.view.dispatch(editor.state.tr.insertText(replacement, m.from, m.to));
}

export function replaceAll(editor: Editor, replacement: string): number {
  const s = findState(editor);
  if (!s?.matches.length || !editor.isEditable) return 0;
  const tr = editor.state.tr;
  for (const m of [...s.matches].reverse()) tr.insertText(replacement, m.from, m.to);
  editor.view.dispatch(tr);
  return s.matches.length;
}

/** The formatting extensions added to the collab editor (StarterKit, Collaboration and the collab marks come from DocEditor). */
export function formattingExtensions() {
  const page = pageGeometry(794);
  return [
    TextStyle,
    Color,
    FontFamily,
    FontSize,
    TextAlign.configure({ types: ['heading', 'paragraph'] }),
    Highlight.configure({ multicolor: true }),
    Subscript,
    Superscript,
    TaskList,
    TaskItem.configure({ nested: true }),
    TableKit.configure({ table: { resizable: false } }),
    CharacterCount,
    PageBreak,
    FindReplace,
    pagesExtension(page),
  ];
}

/** Word and character counts from CharacterCount. */
export function counts(editor: Editor | null): { words: number; characters: number } {
  const s = editor?.storage as
    | { characterCount?: { words: () => number; characters: () => number } }
    | undefined;
  return {
    words: s?.characterCount?.words() ?? 0,
    characters: s?.characterCount?.characters() ?? 0,
  };
}
