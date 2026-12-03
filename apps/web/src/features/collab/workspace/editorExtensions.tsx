import { Extension, Mark, Node, mergeAttributes, type Editor } from '@tiptap/react';
import { Plugin, PluginKey, type EditorState, type Transaction } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import {
  absolutePositionToRelativePosition,
  relativePositionToAbsolutePosition,
  ySyncPluginKey,
} from '@tiptap/y-tiptap';
import * as Y from 'yjs';
import { attachmentUrl } from './chatModel';

/**
 * Editor pieces for Prompt 6:
 *  - CollabImage: an image shared in the group chat, inserted into the
 *    document by attachment id (the file stays behind the membership check;
 *    each viewer fetches a short-lived link). A plain DOM node view, so the
 *    entry chunks (which already hold Tiptap) gain no React node-view code;
 *  - CommentHighlights: highlights the text of open comment threads. Anchors
 *    are Yjs relative positions, resolved against the live document on every
 *    change, so they follow the text through everyone's edits.
 */
export const CollabImage = Node.create({
  name: 'collabImage',
  group: 'block',
  atom: true,
  draggable: true,
  addAttributes() {
    return { attachmentId: { default: null }, alt: { default: '' } };
  },
  parseHTML() {
    return [
      {
        tag: 'img[data-attachment-id]',
        getAttrs: (el) => ({
          attachmentId: (el as HTMLElement).getAttribute('data-attachment-id'),
          alt: (el as HTMLElement).getAttribute('alt') ?? '',
        }),
      },
    ];
  },
  renderHTML({ HTMLAttributes }) {
    return [
      'img',
      mergeAttributes({
        'data-attachment-id': HTMLAttributes.attachmentId,
        alt: HTMLAttributes.alt,
      }),
    ];
  },
  addNodeView() {
    return ({ node }) => {
      const id = String(node.attrs.attachmentId ?? '');
      const alt = String(node.attrs.alt || 'Image');
      const dom = document.createElement('div');
      dom.className = 'my-2';
      dom.contentEditable = 'false';
      dom.setAttribute('data-testid', 'collab-doc-image');
      dom.setAttribute('data-attachment-id', id);
      const label = document.createElement('span');
      label.className = 'text-xs text-gray-500';
      label.textContent = 'Loading image...';
      dom.appendChild(label);
      let live = true;
      attachmentUrl(id)
        .then((url) => {
          if (!live) return;
          const img = document.createElement('img');
          img.src = url;
          img.alt = alt;
          img.className = 'max-h-96 max-w-full rounded';
          dom.replaceChildren(img);
        })
        .catch(() => {
          if (live) label.textContent = 'This image was removed.';
        });
      return {
        dom,
        ignoreMutation: () => true,
        destroy: () => {
          live = false;
        },
      };
    };
  },
});

export interface AnchoredThread {
  id: string;
  anchorStart: string;
  anchorEnd: string;
  resolved: boolean;
}

function fromB64(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
function toB64(bytes: Uint8Array): string {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}

/** ProseMirror range of a thread in the current document, or null if its text is gone. */
export function threadRange(
  state: EditorState,
  t: Pick<AnchoredThread, 'anchorStart' | 'anchorEnd'>,
) {
  const ys = ySyncPluginKey.getState(state);
  if (!ys?.binding || ys.snapshot) return null;
  try {
    const map = ys.binding.mapping;
    const from = relativePositionToAbsolutePosition(
      ys.doc,
      ys.type,
      Y.decodeRelativePosition(fromB64(t.anchorStart)),
      map,
    );
    const to = relativePositionToAbsolutePosition(
      ys.doc,
      ys.type,
      Y.decodeRelativePosition(fromB64(t.anchorEnd)),
      map,
    );
    if (from === null || to === null || to <= from) return null;
    return { from, to };
  } catch {
    return null;
  }
}

/** Anchor for the current selection: two encoded Yjs relative positions and the quoted text. */
export function selectionAnchor(
  editor: Editor,
): { anchorStart: string; anchorEnd: string; quote: string } | null {
  const { state } = editor;
  const { from, to, empty } = state.selection;
  if (empty) return null;
  const ys = ySyncPluginKey.getState(state);
  if (!ys?.binding || ys.snapshot) return null;
  const quote = state.doc.textBetween(from, to, ' ').trim().slice(0, 1000);
  if (!quote) return null;
  const map = ys.binding.mapping;
  // The library attaches positions to the character on their left. That is
  // right for the end (text typed just after the comment stays outside), but
  // the start must attach to the first commented character, or text typed
  // just in front of it would join the highlight.
  const startLeft = absolutePositionToRelativePosition(from, ys.type, map);
  const abs = Y.createAbsolutePositionFromRelativePosition(startLeft, ys.doc);
  const start =
    abs && abs.type instanceof Y.XmlText
      ? Y.createRelativePositionFromTypeIndex(abs.type, abs.index, 0)
      : startLeft;
  const end = absolutePositionToRelativePosition(to, ys.type, map);
  return {
    anchorStart: toB64(Y.encodeRelativePosition(start)),
    anchorEnd: toB64(Y.encodeRelativePosition(end)),
    quote,
  };
}

export const commentsKey = new PluginKey<{ threads: AnchoredThread[]; active: string | null }>(
  'collabComments',
);

export const CommentHighlights = Extension.create({
  name: 'collabCommentHighlights',
  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: commentsKey,
        state: {
          init: () => ({ threads: [] as AnchoredThread[], active: null as string | null }),
          apply: (tr, value) => (tr.getMeta(commentsKey) as typeof value | undefined) ?? value,
        },
        props: {
          decorations(state) {
            const s = commentsKey.getState(state);
            if (!s?.threads.length) return null;
            const decos: Decoration[] = [];
            for (const t of s.threads) {
              if (t.resolved) continue;
              const r = threadRange(state, t);
              if (!r) continue;
              decos.push(
                Decoration.inline(r.from, r.to, {
                  class:
                    t.id === s.active
                      ? 'collab-comment-anchor collab-comment-active'
                      : 'collab-comment-anchor',
                  'data-thread-id': t.id,
                  style: t.id === s.active ? 'background:#fde68a' : 'background:#fef3c7',
                }),
              );
            }
            return DecorationSet.create(state.doc, decos);
          },
        },
      }),
    ];
  },
});

/** Transaction meta set by "Insert into document": the only way AI text gets its mark. */
export const AI_INSERT_META = 'collabAiInsert';

/** Ranges (in the final document) that a list of local transactions inserted. */
function insertedRanges(transactions: readonly Transaction[]): Array<[number, number]> {
  const ranges: Array<[number, number]> = [];
  transactions.forEach((t, j) => {
    const remote = (t.getMeta(ySyncPluginKey) as { isChangeOrigin?: boolean } | undefined)
      ?.isChangeOrigin;
    if (!t.docChanged || remote || t.getMeta(AI_INSERT_META)) return;
    t.steps.forEach((step, i) => {
      step.getMap().forEach((_os, _oe, ns, ne) => {
        if (ne <= ns) return;
        let from = ns;
        let to = ne;
        const rest = t.mapping.slice(i + 1);
        from = rest.map(from, 1);
        to = rest.map(to, -1);
        for (const later of transactions.slice(j + 1)) {
          from = later.mapping.map(from, 1);
          to = later.mapping.map(to, -1);
        }
        if (to > from) ranges.push([from, to]);
      });
    });
  });
  return ranges;
}

/**
 * Text inserted from the student's AI assistant (Prompt 7). Shown subtly in
 * the authorship view ("From <name>'s AI assistant"). The mark is only ever
 * added by "Insert into document": anything a person types or pastes inside
 * AI text has the mark removed, so later edits stay attributable to them.
 */
export const AiSource = Mark.create({
  name: 'aiSource',
  inclusive: false,
  addAttributes() {
    return { turnId: { default: null }, by: { default: null } };
  },
  parseHTML() {
    return [{ tag: 'span[data-ai-turn]' }];
  },
  renderHTML({ mark }) {
    return [
      'span',
      {
        'data-ai-turn': mark.attrs.turnId ?? '',
        class: 'collab-ai-text',
        title: mark.attrs.by
          ? `From ${String(mark.attrs.by)}'s AI assistant`
          : 'From an AI assistant',
      },
      0,
    ];
  },
  addProseMirrorPlugins() {
    const markName = this.name;
    return [
      new Plugin({
        key: new PluginKey('collabAiSourceGuard'),
        appendTransaction(transactions, _old, state) {
          const type = state.schema.marks[markName];
          if (!type) return null;
          let tr: Transaction | null = null;
          for (const [from, to] of insertedRanges(transactions)) {
            if (to > state.doc.content.size || !state.doc.rangeHasMark(from, to, type)) continue;
            tr = (tr ?? state.tr).removeMark(from, to, type);
          }
          return tr;
        },
      }),
    ];
  },
});

/** Encoded Yjs relative position of a document position (for provenance links). */
export function positionAnchor(state: EditorState, pos: number): string | null {
  const ys = ySyncPluginKey.getState(state);
  if (!ys?.binding || ys.snapshot) return null;
  try {
    return toB64(
      Y.encodeRelativePosition(
        absolutePositionToRelativePosition(pos, ys.type, ys.binding.mapping),
      ),
    );
  } catch {
    return null;
  }
}

/**
 * Anchor for a position. 'right' attaches to the character after it (the
 * start of a pasted or commented range), 'left' to the one before it (the end).
 */
export function anchorAt(state: EditorState, pos: number, side: 'left' | 'right'): string | null {
  const ys = ySyncPluginKey.getState(state);
  if (!ys?.binding || ys.snapshot) return null;
  try {
    const left = absolutePositionToRelativePosition(pos, ys.type, ys.binding.mapping);
    if (side === 'left') return toB64(Y.encodeRelativePosition(left));
    const abs = Y.createAbsolutePositionFromRelativePosition(left, ys.doc);
    const rel =
      abs && abs.type instanceof Y.XmlText
        ? Y.createRelativePositionFromTypeIndex(abs.type, abs.index, 0)
        : left;
    return toB64(Y.encodeRelativePosition(rel));
  } catch {
    return null;
  }
}

/**
 * Reports the range a local paste inserted (Prompt 8). ProseMirror marks paste
 * transactions with the "paste" meta; the callback runs after the transaction,
 * so the paste itself is never held up.
 */
export const PasteCapture = Extension.create<{
  onRange: { current: ((from: number, to: number, state: EditorState) => void) | null };
}>({
  name: 'collabPasteCapture',
  addOptions() {
    return { onRange: { current: null } };
  },
  addProseMirrorPlugins() {
    const ref = this.options.onRange;
    return [
      new Plugin({
        key: new PluginKey('collabPasteCapture'),
        appendTransaction(transactions, _old, state) {
          if (!transactions.some((t) => t.getMeta('paste') || t.getMeta('uiEvent') === 'paste'))
            return null;
          const ranges = insertedRanges(transactions);
          if (!ranges.length || !ref.current) return null;
          const from = Math.min(...ranges.map((r) => r[0]));
          const to = Math.max(...ranges.map((r) => r[1]));
          const cb = ref.current;
          window.setTimeout(() => cb(from, to, state), 0);
          return null;
        },
      }),
    ];
  },
});

export interface PasteChipData {
  id: string;
  userId: string;
  author: string;
  method: string;
  sourceUrl: string | null;
  sourceDomain: string | null;
  sourceTitle: string | null;
  confidence: number;
  internalRef: string | null;
  startRel: string | null;
  endRel: string | null;
}

/** What a source chip says. */
export function chipLabel(
  p: PasteChipData,
  meId: string,
): { text: string; url: string | null; addable: boolean } {
  const mine = p.userId === meId;
  if (p.method === 'own_ai') {
    return {
      text: mine ? 'From my AI assistant' : `From ${p.author}'s AI assistant`,
      url: null,
      addable: false,
    };
  }
  if (p.method === 'internal') {
    return {
      text:
        p.internalRef === 'chat'
          ? 'Pasted from the group chat'
          : `Pasted from "${p.sourceTitle ?? 'another document'}"`,
      url: null,
      addable: false,
    };
  }
  if (p.sourceDomain) {
    const url = p.sourceUrl ?? `https://${p.sourceDomain}`;
    const likely = p.method === 'html_hint' && p.confidence < 0.6 ? ' (likely)' : '';
    return { text: `Pasted from ${p.sourceDomain}${likely}`, url, addable: false };
  }
  if (p.method === 'manual' && p.sourceTitle)
    return { text: `Source: ${p.sourceTitle}`, url: null, addable: false };
  return { text: 'Source unknown', url: null, addable: mine };
}

function decodeRel(b64: string) {
  return Y.decodeRelativePosition(fromB64(b64));
}

/** Range of a paste in the current document, or null once its text is gone. */
export function pasteRange(state: EditorState, p: Pick<PasteChipData, 'startRel' | 'endRel'>) {
  if (!p.startRel || !p.endRel) return null;
  const ys = ySyncPluginKey.getState(state);
  if (!ys?.binding || ys.snapshot) return null;
  try {
    const from = relativePositionToAbsolutePosition(
      ys.doc,
      ys.type,
      decodeRel(p.startRel),
      ys.binding.mapping,
    );
    const to = relativePositionToAbsolutePosition(
      ys.doc,
      ys.type,
      decodeRel(p.endRel),
      ys.binding.mapping,
    );
    if (from === null || to === null || to <= from) return null;
    return { from, to };
  } catch {
    return null;
  }
}

export const pastesKey = new PluginKey<{
  pastes: PasteChipData[];
  meId: string;
  onAddSource: ((pasteId: string) => void) | null;
}>('collabPastes');

/** A small source chip under each pasted block (Prompt 8). */
export const PasteChips = Extension.create({
  name: 'collabPasteChips',
  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: pastesKey,
        state: {
          init: () => ({
            pastes: [] as PasteChipData[],
            meId: '',
            onAddSource: null as ((id: string) => void) | null,
          }),
          apply: (tr, value) => (tr.getMeta(pastesKey) as typeof value | undefined) ?? value,
        },
        props: {
          decorations(state) {
            const s = pastesKey.getState(state);
            if (!s?.pastes.length) return null;
            const decos: Decoration[] = [];
            for (const p of s.pastes) {
              const r = pasteRange(state, p);
              if (!r) continue;
              const $end = state.doc.resolve(r.to);
              const at = $end.depth >= 1 ? $end.after(1) : r.to;
              const label = chipLabel(p, s.meId);
              const onAdd = s.onAddSource;
              decos.push(
                Decoration.widget(
                  at,
                  () => {
                    const dom = document.createElement('div');
                    dom.contentEditable = 'false';
                    dom.className = 'collab-paste-chip';
                    dom.setAttribute('data-testid', 'collab-paste-chip');
                    dom.setAttribute('data-paste-id', p.id);
                    dom.setAttribute('data-method', p.method);
                    const text = document.createElement(label.url ? 'a' : 'span');
                    text.textContent = label.text;
                    if (label.url && text instanceof HTMLAnchorElement) {
                      text.href = label.url;
                      text.target = '_blank';
                      text.rel = 'noopener noreferrer';
                    }
                    dom.appendChild(text);
                    if (label.addable && onAdd) {
                      const btn = document.createElement('button');
                      btn.type = 'button';
                      btn.textContent = 'Add source';
                      btn.addEventListener('mousedown', (e) => e.preventDefault());
                      btn.addEventListener('click', () => onAdd(p.id));
                      dom.appendChild(btn);
                    }
                    return dom;
                  },
                  { side: 1, key: `${p.id}:${label.text}:${label.addable}`, ignoreSelection: true },
                ),
              );
            }
            return DecorationSet.create(state.doc, decos);
          },
        },
      }),
    ];
  },
});
