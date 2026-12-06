import * as Y from 'yjs';
import {
  CATEGORIES,
  gini,
  sheetAuthorship,
  textAuthorship,
  toRuns,
  topSequences,
  topShare,
  transitions,
  RUN_GAP_MS,
  SESSION_GAP_MS,
} from './collab-dashboard';

/** Two members typing into one shared text, synced through updates (as the collab service does). */
function twoAuthors() {
  const a = new Y.Doc({ gc: false });
  const b = new Y.Doc({ gc: false });
  const sync = () => {
    Y.applyUpdate(b, Y.encodeStateAsUpdate(a));
    Y.applyUpdate(a, Y.encodeStateAsUpdate(b));
  };
  const ta = a.getText('t');
  const tb = b.getText('t');
  ta.insert(0, 'Hello world'); // a: 11
  sync();
  tb.insert(11, ', from Bea'); // b: 10
  sync();
  tb.delete(0, 6); // b deletes "Hello " (a's text)
  sync();
  const users = new Map([
    [a.clientID, 'user-a'],
    [b.clientID, 'user-b'],
  ]);
  return { a, users };
}

describe('textAuthorship', () => {
  it('counts surviving and authored characters per member', () => {
    const { a, users } = twoAuthors();
    expect(a.getText('t').toString()).toBe('world, from Bea');
    const out = textAuthorship(a, users);
    expect(out.surviving).toEqual({ 'user-a': 5, 'user-b': 10 });
    expect(out.authored).toEqual({ 'user-a': 11, 'user-b': 10 });
  });

  it('counts compacted deleted text by its length, and unknown clients apart', () => {
    const { a } = twoAuthors();
    // A server document with garbage collection: deleted text keeps only its length.
    const server = new Y.Doc();
    Y.applyUpdate(server, Y.encodeStateAsUpdate(a));
    const out = textAuthorship(server, new Map());
    expect(out.surviving).toEqual({ unknown: 15 });
    expect(out.authored).toEqual({ unknown: 21 });
  });
});

describe('sheetAuthorship', () => {
  it('batches, cell changes and the cells now showing each member input', () => {
    const out = sheetAuthorship([
      {
        u: 'a',
        kind: 'init',
        sheets: [{ id: 's', celldata: [{ r: 0, c: 0, v: { v: 'Year' } }] }],
      },
      {
        u: 'a',
        kind: 'ops',
        imp: true,
        ops: [{ op: 'replace', id: 's', path: ['data', 1, 0], value: { v: 1 } }],
      },
      {
        u: 'a',
        kind: 'ops',
        ops: [{ op: 'replace', id: 's', path: ['data', 1, 1], value: { v: 2 } }],
      },
      {
        u: 'b',
        kind: 'ops',
        ops: [
          { op: 'replace', id: 's', path: ['data', 1, 1, 'v'], value: 3 },
          { op: 'replace', id: 's', path: ['data', 2, 1], value: { v: 4 } },
          { op: 'replace', id: 's', path: ['config', 'columnlen'], value: {} },
        ],
      },
      { u: 'a', kind: 'ops', ops: [{ op: 'replace', id: 's', path: ['data', 2, 1], value: null }] },
    ]);
    expect(out.batches).toEqual({ a: 2, b: 1 });
    expect(out.cellOps).toEqual({ a: 2, b: 2 });
    // B1 by b (overwrote a), B2 cleared, A1 and A2 from the import.
    expect(out.cellsShown).toEqual({ imported: 2, b: 1 });
  });
});

describe('balance', () => {
  it('gini and top share', () => {
    expect(gini([10, 10, 10, 10])).toBe(0);
    expect(gini([0, 0, 0, 40])).toBe(0.75);
    expect(gini([])).toBe(0);
    expect(gini([0, 0])).toBe(0);
    expect(topShare([1, 1, 2])).toBe(0.5);
    expect(topShare([0, 0])).toBe(0);
  });
});

describe('sequences', () => {
  const t0 = Date.UTC(2026, 11, 6, 2, 0, 0);
  const at = (min: number, action: string) => ({ t: t0 + min * 60_000, action });
  const events = [
    at(0, 'COLLAB_WORKSPACE_OPENED'),
    at(1, 'COLLAB_DOC_OPENED'),
    at(1.5, 'COLLAB_DOC_VIEWPORT'),
    at(2, 'COLLAB_AI_MESSAGE_SENT'),
    at(2.2, 'COLLAB_AI_REPLY_RECEIVED'),
    at(3, 'COLLAB_DOC_EDIT_BATCH'),
    at(4, 'COLLAB_DOC_EDIT_BATCH'),
    at(4.5, 'PAGE_VIEW'), // not a workspace action: ignored
    at(5, 'COLLAB_CHAT_MESSAGE_SENT'),
    // a long pause: a new work session
    at(60, 'COLLAB_DOC_OPENED'),
    at(61, 'COLLAB_AI_MESSAGE_SENT'),
    at(62, 'COLLAB_DOC_EDIT_BATCH'),
    at(62 + RUN_GAP_MS / 60_000 + 1, 'COLLAB_DOC_EDIT_BATCH'), // same category, but a gap: new run
  ];
  const runs = toRuns(events);
  const idx = (c: string) => CATEGORIES.indexOf(c as (typeof CATEGORIES)[number]);

  it('merges same-category actions into runs and marks work sessions', () => {
    expect(runs.map((r) => CATEGORIES[r.c])).toEqual([
      'Navigate',
      'Read',
      'AI',
      'Write',
      'Discuss',
      'Read',
      'AI',
      'Write',
      'Write',
    ]);
    expect(runs.map((r) => r.n)).toEqual([1, 2, 2, 2, 1, 1, 1, 1, 1]);
    expect(runs.filter((r) => r.start).length).toBe(2);
    expect(runs[5]!.s - runs[4]!.e).toBeGreaterThan(SESSION_GAP_MS);
  });

  it('counts transitions within sessions only', () => {
    const m = transitions(runs);
    expect(m[idx('Read')]![idx('AI')]).toBe(2);
    expect(m[idx('AI')]![idx('Write')]).toBe(2);
    expect(m[idx('Write')]![idx('Discuss')]).toBe(1);
    expect(m[idx('Discuss')]![idx('Read')]).toBe(0); // across the pause
    expect(m[idx('Write')]![idx('Write')]).toBe(1);
    expect(m.flat().reduce((a, b) => a + b, 0)).toBe(7);
  });

  it('finds the most frequent three-step sequences', () => {
    const top = topSequences(runs, 3);
    expect(top[0]).toEqual({ steps: ['Read', 'AI', 'Write'], count: 2 });
    // No sequence spans the pause.
    expect(top.some((s) => s.steps.join() === 'Write,Discuss,Read')).toBe(false);
  });
});
