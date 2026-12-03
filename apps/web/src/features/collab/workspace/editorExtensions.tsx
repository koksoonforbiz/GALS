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
