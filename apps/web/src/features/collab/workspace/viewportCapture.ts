import * as Y from 'yjs';
import type { EditorView } from '@tiptap/pm/view';

/**
 * Whose text is in view (COLLAB_DOC_VIEWPORT, Prompt 9): characters per Yjs
 * client id over the top-level blocks visible in the editor's scroll area.
 * A block partly on screen counts whole (block-level, not line-level). Counts
 * come from the Yjs items themselves, so every character keeps its author;
 * nothing of the text leaves the browser.
 */
export interface ViewportCount {
  byClient: Map<number, number>;
  blocks: number;
}

export function clientsInView(
  view: EditorView,
  fragment: Y.XmlFragment,
  container: HTMLElement,
): ViewportCount {
  const byClient = new Map<number, number>();
  const box = container.getBoundingClientRect();
  if (box.height <= 0 || box.width <= 0) return { byClient, blocks: 0 };
  const seen = new Set<number>();
  for (const child of Array.from(view.dom.children)) {
    const r = child.getBoundingClientRect();
    if (r.height === 0 || r.bottom <= box.top || r.top >= box.bottom) continue;
    let index: number;
    try {
      index = view.state.doc.resolve(view.posAtDOM(child, 0)).index(0);
    } catch {
      continue; // a widget or a node mid-update
    }
    if (seen.has(index)) continue;
    seen.add(index);
    const block = fragment.get(index);
    if (block) charsByClient(block, byClient);
  }
  return { byClient, blocks: seen.size };
}

/** Adds the live characters under a Yjs type to `out`, per author client id. */
export function charsByClient(type: unknown, out: Map<number, number>): void {
  if (type instanceof Y.XmlText) {
    let item = type._start;
    while (item) {
      if (!item.deleted && item.content instanceof Y.ContentString)
        out.set(item.id.client, (out.get(item.id.client) ?? 0) + item.length);
      item = item.right;
    }
  } else if (type instanceof Y.XmlElement) {
    for (const c of type.toArray()) charsByClient(c, out);
  }
}

/**
 * Client ids to member user ids. `nameOf` is Y.PermanentUserData's mapping
 * (client id -> the name its author set); unknown authors are 'unknown'.
 */
export function authorsInView(
  byClient: Map<number, number>,
  nameOf: (client: number) => string | null,
  members: Array<{ id: string; name: string }>,
  myId: string,
): { authors: Record<string, number>; own: number; others: number } {
  const idByName = new Map(members.map((m) => [m.name, m.id]));
  const authors: Record<string, number> = {};
  let own = 0;
  let others = 0;
  byClient.forEach((n, client) => {
    const name = nameOf(client);
    const id = (name && idByName.get(name)) || 'unknown';
    authors[id] = (authors[id] ?? 0) + n;
    if (id === myId) own += n;
    else others += n;
  });
  return { authors, own, others };
}
