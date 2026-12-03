import * as Y from 'yjs';

/**
 * Editing summary for COLLAB_DOC_EDIT_BATCH (DESIGN.md section 7): counts
 * only, never text. Local transactions are summed over a 10 s window:
 * characters inserted by this client, characters deleted split into own text
 * and teammates' text (from the deleted items' Yjs client ids), and how many
 * blocks were touched.
 */
export interface EditWindow {
  charsInserted: number;
  charsDeleted: number;
  ownCharsDeleted: number;
  othersCharsDeleted: number;
  blocksTouched: number;
  startedAt: number;
}

export function emptyWindow(now = Date.now()): EditWindow {
  return {
    charsInserted: 0,
    charsDeleted: 0,
    ownCharsDeleted: 0,
    othersCharsDeleted: 0,
    blocksTouched: 0,
    startedAt: now,
  };
}

/** Adds one local transaction to the window. `ownClients` = this member's Yjs client ids. */
export function addTransaction(w: EditWindow, tr: Y.Transaction, ownClients: Set<number>): void {
  const client = tr.doc.clientID;
  const inserted = (tr.afterState.get(client) ?? 0) - (tr.beforeState.get(client) ?? 0);
  w.charsInserted += Math.max(0, inserted);
  Y.iterateDeletedStructs(tr, tr.deleteSet, (struct) => {
    if (!(struct instanceof Y.Item) || !(struct.content instanceof Y.ContentString)) return;
    const len = struct.length;
    w.charsDeleted += len;
    if (ownClients.has(struct.id.client)) w.ownCharsDeleted += len;
    else w.othersCharsDeleted += len;
  });
  const blocks = new Set<unknown>();
  tr.changedParentTypes.forEach((_events, type) => {
    if (type instanceof Y.XmlElement) blocks.add(type);
    else if (type.parent instanceof Y.XmlElement) blocks.add(type.parent);
  });
  w.blocksTouched += blocks.size;
}

export function hasEdits(w: EditWindow): boolean {
  return w.charsInserted > 0 || w.charsDeleted > 0;
}
