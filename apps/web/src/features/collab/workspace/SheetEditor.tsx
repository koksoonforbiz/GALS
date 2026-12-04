import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { Workbook, type WorkbookInstance } from '@fortune-sheet/react';
import type { Op, Sheet } from '@fortune-sheet/core';
import '@fortune-sheet/react/dist/index.css';
import { HocuspocusProvider } from '@hocuspocus/provider';
import { applyEntries } from './sheetReplay';
import { IndexeddbPersistence } from 'y-indexeddb';
import * as Y from 'yjs';
import { api } from '../../../lib/api';
import { useActivityLog } from '../../../lib/activity-log';

/**
 * A group spreadsheet (Google Sheets style; PI request, 4 December 2026),
 * built on FortuneSheet (MIT): formulas, formatting, number formats, merge,
 * freeze, sort and filter, several sheets, insert and delete rows and columns.
 *
 * Shared through the same collab service, ticket and Yjs document as the text
 * documents (room doc:<id>), so saving, offline edits, access rules and the
 * per-author update log work unchanged. The Yjs document holds an append-only
 * list of change batches (`sheetOps`, each with the author's id) plus an
 * occasional full snapshot (`sheetSnap`). Every member applies the batches in
 * the list's order; when two members' batches cross, the order Yjs settles on
 * differs from the order a member saw them, and that member's sheet is
 * rebuilt from the snapshot and the list, so everyone ends with the same sheet.
 */

export interface ImportTable {
  columns: string[];
  rows: string[][];
}
interface Entry {
  id: string;
  /** Author (user id) and display name. */
  u: string;
  n: string;
  t: number;
  kind: 'init' | 'ops';
  ops?: Op[];
  sheets?: Sheet[];
}
interface Snapshot {
  count: number;
  lastId: string;
  sheets: Sheet[];
}

const SNAPSHOT_EVERY = 300;
/**
 * A new empty sheet. The sheet id must be fixed when the spreadsheet is
 * created: FortuneSheet invents a random id for a sheet without one, and each
 * member would then address their changes to a different sheet.
 */
const emptySheets = (): Sheet[] => [
  {
    id: crypto.randomUUID(),
    name: 'Sheet1',
    order: 0,
    row: 100,
    column: 26,
    celldata: [],
    status: 1,
  },
];

function wsUrl(): string {
  const proto = window.location.protocol === 'https:' ? 'wss' : 'ws';
  return `${proto}://${window.location.host}/collab/doc`;
}

const NUM = /^-?\d+(\.\d+)?$/;
/** A dataset (header row and rows) as the first sheet: header bold and frozen, numbers as numbers. */
export function tableToSheets(t: ImportTable, name = 'Data'): Sheet[] {
  const celldata: NonNullable<Sheet['celldata']> = [];
  t.columns.forEach((h, c) =>
    celldata.push({ r: 0, c, v: { v: h, m: h, bl: 1, ct: { fa: 'General', t: 'g' } } }),
  );
  t.rows.forEach((row, i) =>
    row.forEach((cell, c) => {
      if (cell === '') return;
      const n = NUM.test(cell.trim()) ? Number(cell) : null;
      celldata.push({
        r: i + 1,
        c,
        v:
          n !== null
            ? { v: n, m: cell, ct: { fa: 'General', t: 'n' } }
            : { v: cell, m: cell, ct: { fa: 'General', t: 'g' } },
      });
    }),
  );
  return [
    {
      id: crypto.randomUUID(),
      name: name.slice(0, 30) || 'Data',
      order: 0,
      row: Math.max(100, t.rows.length + 20),
      column: Math.max(26, t.columns.length + 5),
      celldata,
      status: 1,
      frozen: { type: 'row' },
    } as Sheet,
  ];
}

/** Current sheets in the compact form used for snapshots (cell list instead of the full matrix). */
function compact(sheets: Sheet[]): Sheet[] {
  return sheets.map((s) => {
    const { data, luckysheet_select_save: _sel, luckysheet_selection_range: _rng, ...rest } = s;
    const celldata: NonNullable<Sheet['celldata']> = [];
    data?.forEach((row, r) => row?.forEach((v, c) => v && celldata.push({ r, c, v })));
    return { ...rest, celldata: data ? celldata : (s.celldata ?? []) };
  });
}

/** A cell as shown: formula cells by their computed value (their formatted text can lag behind). */
const shown = (v: { v?: unknown; m?: unknown; f?: string }) =>
  String((v.f ? (v.v ?? v.m) : (v.m ?? v.v)) ?? '');

/** CSV of one sheet (values as shown). */
function sheetCsv(sheet: Sheet): string {
  const rows: string[][] = [];
  const put = (r: number, c: number, val: string) => {
    while (rows.length <= r) rows.push([]);
    const row = rows[r]!;
    while (row.length <= c) row.push('');
    row[c] = val;
  };
  if (sheet.data) sheet.data.forEach((row, r) => row?.forEach((v, c) => v && put(r, c, shown(v))));
  else sheet.celldata?.forEach(({ r, c, v }) => v && put(r, c, shown(v)));
  const esc = (s: string) => (/[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
  return rows.map((r) => r.map(esc).join(',')).join('\r\n');
}

/**
 * The cells a batch writes ("sheet:row:col"), or null when it changes more
 * than cell contents (rows, columns, sheets, settings): such batches do not
 * commute with others, so a crossing forces a rebuild.
 */
function cellsOf(e: Entry): Set<string> | null {
  if (e.kind !== 'ops') return null;
  const out = new Set<string>();
  for (const o of e.ops ?? []) {
    if (o.path[0] !== 'data' || typeof o.path[1] !== 'number' || typeof o.path[2] !== 'number')
      return null;
    if (o.op !== 'replace' && o.op !== 'add' && o.op !== 'remove') return null;
    out.add(`${o.id ?? ''}:${o.path[1]}:${o.path[2]}`);
  }
  return out;
}

/** Do two groups of batches write disjoint cells (so their order does not matter)? */
function commute(a: Entry[], b: Entry[]): boolean {
  const cells = new Set<string>();
  for (const e of a) {
    const c = cellsOf(e);
    if (!c) return false;
    c.forEach((k) => cells.add(k));
  }
  for (const e of b) {
    const c = cellsOf(e);
    if (!c) return false;
    for (const k of c) if (cells.has(k)) return false;
  }
  return true;
}

export default function SheetEditor({
  documentId,
  groupId,
  courseId,
  access,
  me,
  title,
  importTable,
  onImported,
}: {
  documentId: string;
  groupId: string;
  courseId: string;
  access: 'write' | 'read';
  me: { id: string; name: string };
  title: string;
  /** A dataset to start this (new, empty) spreadsheet with. */
  importTable?: ImportTable | null;
  onImported?: () => void;
}) {
  const { track } = useActivityLog();
  const [conn, setConn] = useState<{ ydoc: Y.Doc; provider: HocuspocusProvider } | null>(null);
  const [status, setStatus] = useState<'connecting' | 'live' | 'offline'>('connecting');
  const [synced, setSynced] = useState(false);
  const [base, setBase] = useState<{ key: number; sheets: Sheet[]; replay: Entry[] } | null>(null);
  const wb = useRef<WorkbookInstance | null>(null);
  const applied = useRef<string[]>([]);
  const applyingRemote = useRef(false);
  const pendingReplay = useRef<Entry[]>([]);
  const editsInWindow = useRef(0);
  const readyRef = useRef(false);
  const cellOpsInWindow = useRef(0);

  useEffect(() => {
    const ydoc = new Y.Doc({ gc: false });
    const store = new IndexeddbPersistence(`gals-collab-${documentId}`, ydoc);
    const provider = new HocuspocusProvider({
      url: wsUrl(),
      name: `doc:${documentId}`,
      document: ydoc,
      token: async () =>
        (await api.post<{ token: string }>(`/collab/documents/${documentId}/ticket`)).token,
    });
    provider.on('status', ({ status: s }: { status: string }) =>
      setStatus(s === 'connected' ? 'live' : navigator.onLine ? 'connecting' : 'offline'),
    );
    provider.on('synced', () => setSynced(true));
    setConn({ ydoc, provider });
    return () => {
      provider.destroy();
      void store.destroy();
      ydoc.destroy();
      setConn(null);
    };
  }, [documentId]);

  const list = conn?.ydoc.getArray<Entry>('sheetOps');
  const snapMap = conn?.ydoc.getMap<Snapshot>('sheetSnap');

  /** Starting point (snapshot or the first init entry) and the batches after it, in the shared order. */
  const plan = useCallback((): { sheets: Sheet[]; replay: Entry[] } | null => {
    if (!list) return null;
    const all = list.toArray();
    const snap = snapMap?.get('latest');
    if (snap && snap.count <= all.length && all[snap.count - 1]?.id === snap.lastId) {
      return { sheets: snap.sheets, replay: all.slice(snap.count).filter((e) => e.kind === 'ops') };
    }
    const first = all.findIndex((e) => e.kind === 'init');
    if (first < 0) return null;
    return {
      sheets: all[first]!.sheets ?? emptySheets(),
      replay: all.slice(first + 1).filter((e) => e.kind === 'ops'),
    };
  }, [list, snapMap]);

  const rebuild = useCallback(() => {
    const p = plan();
    if (!p || !list) return;
    applied.current = list.toArray().map((e) => e.id);
    // The grid mounts with the finished sheet (changes applied here, not
    // replayed into a grid that is still loading). Only batches that arrive
    // while it mounts wait in pendingReplay.
    const sheets = applyEntries(
      p.sheets,
      p.replay.map((e) => e.ops ?? []),
    );
    pendingReplay.current = [];
    setBase((b) => ({ key: (b?.key ?? 0) + 1, sheets, replay: [] }));
  }, [plan, list]);

  // Bursts of changes (the first sync, a reconnect) cause one rebuild, not one each.
  const rebuildTimer = useRef(0);
  const scheduleRebuild = useCallback(() => {
    window.clearTimeout(rebuildTimer.current);
    rebuildTimer.current = window.setTimeout(rebuild, 80);
  }, [rebuild]);
  useEffect(() => () => window.clearTimeout(rebuildTimer.current), []);

  // First open: start the sheet if nobody has (empty, or the imported dataset).
  useEffect(() => {
    if (!conn || !list || !synced) return;
    if (!list.toArray().some((e) => e.kind === 'init')) {
      if (access !== 'write') return;
      const sheets = importTable ? tableToSheets(importTable, title) : emptySheets();
      list.push([
        { id: crypto.randomUUID(), u: me.id, n: me.name, t: Date.now(), kind: 'init', sheets },
      ]);
      if (importTable) onImported?.();
    }
    rebuild();
  }, [conn, synced]); // eslint-disable-line react-hooks/exhaustive-deps

  /**
   * Formulas again after teammates' changes: a batch carries the values its
   * author's sheet computed, which may predate a teammate's crossing change.
   * Every member computes from the same cells, so all end with the same
   * results; the recomputed values are not sent again.
   */
  const recalc = useCallback(() => {
    const w = wb.current;
    if (!w) return;
    for (const sheet of w.getAllSheets()) {
      try {
        w.calculateFormula(sheet.id);
      } catch {
        // a sheet without formulas
      }
    }
  }, []);

  // Teammates' batches: apply them, or rebuild if the shared order changed under ours.
  useEffect(() => {
    if (!list) return;
    const onChange = (_e: Y.YArrayEvent<Entry>, tr: Y.Transaction) => {
      if (tr.local && tr.origin === 'sheet-local') return;
      const all = list.toArray();
      const ids = all.map((e) => e.id);
      const mine = applied.current;
      let fresh: Entry[];
      if (mine.every((id, i) => ids[i] === id)) {
        fresh = all.slice(mine.length);
      } else {
        // The shared order placed teammates' batches before some of ours. If
        // they write other cells, the order does not matter: just apply them.
        // Otherwise rebuild from the shared order (rare; it closes an open cell edit).
        let common = 0;
        while (common < mine.length && mine[common] === ids[common]) common++;
        const seen = new Set(mine);
        const ours = all.filter((e) => seen.has(e.id) && ids.indexOf(e.id) >= common);
        fresh = all.slice(common).filter((e) => !seen.has(e.id));
        if (!wb.current || !commute(ours, fresh)) {
          scheduleRebuild();
          return;
        }
      }
      if (!wb.current) {
        scheduleRebuild();
        return;
      }
      applied.current = ids;
      const ops = fresh.filter((e) => e.kind === 'ops').flatMap((e) => e.ops ?? []);
      if (fresh.some((e) => e.kind === 'init') && !base) {
        scheduleRebuild();
        return;
      }
      if (!readyRef.current) {
        pendingReplay.current.push(...fresh.filter((e) => e.kind === 'ops'));
        return;
      }
      if (ops.length) {
        applyingRemote.current = true;
        try {
          wb.current.applyOp(ops);
          recalc();
        } finally {
          applyingRemote.current = false;
        }
      }
    };
    list.observe(onChange);
    return () => list.unobserve(onChange);
  }, [list, scheduleRebuild, base, recalc]);

  // After a (re)mount, replay the batches after the starting point, once
  // FortuneSheet has loaded the sheets (it turns the cell list into its grid
  // in its own first renders; changes applied before that would be lost).
  const [ready, setReady] = useState(false);
  useEffect(() => {
    if (!base) return;
    readyRef.current = false;
    setReady(false);
    let frame = 0;
    let tries = 0;
    const loaded = () => {
      const sheets = wb.current?.getAllSheets();
      return !!sheets?.length && sheets.every((sh) => Array.isArray(sh.data));
    };
    const attempt = () => {
      if (!loaded() && tries++ < 300) {
        frame = window.requestAnimationFrame(attempt);
        return;
      }
      const ops = pendingReplay.current.flatMap((e) => e.ops ?? []);
      pendingReplay.current = [];
      if (wb.current) {
        applyingRemote.current = true;
        try {
          if (ops.length) wb.current.applyOp(ops);
          recalc(); // stored formula results may predate later changes
        } finally {
          applyingRemote.current = false;
        }
      }
      readyRef.current = true;
      setReady(true);
    };
    frame = window.requestAnimationFrame(attempt);
    return () => window.cancelAnimationFrame(frame);
  }, [base, recalc]);

  // Capture (counts only): edits made in the sheet, every 10 s.
  useEffect(() => {
    const timer = window.setInterval(() => {
      if (!editsInWindow.current) return;
      track('COLLAB_DOC_EDIT_BATCH', {
        courseId,
        metadata: {
          documentId,
          groupId,
          charsInserted: 0,
          charsDeleted: 0,
          kind: 'sheet',
          sheetOpBatches: editsInWindow.current,
          sheetCellOps: cellOpsInWindow.current,
          windowMs: 10_000,
        },
      });
      editsInWindow.current = 0;
      cellOpsInWindow.current = 0;
    }, 10_000);
    return () => window.clearInterval(timer);
  }, [track, courseId, documentId, groupId]);

  const lastPushed = useRef<{ json: string; at: number }>({ json: '', at: 0 });
  const onOp = useCallback(
    (raw: Op[]) => {
      if (applyingRemote.current || !list || !conn || access !== 'write' || !raw.length) return;
      // Share what members typed and formatted, not what their sheet derived:
      // the formula dependency list (calcChain) and recalculated formula
      // results are worked out again by every member (recalc). Sharing them
      // made members bounce recalculations back and forth endlessly.
      const sheets = new Map((wb.current?.getAllSheets() ?? []).map((sh) => [sh.id, sh]));
      const ops = raw.filter((o) => {
        if (o.path[0] === 'calcChain') return false;
        if (
          o.path[0] === 'data' &&
          o.path.length === 4 &&
          (o.path[3] === 'v' || o.path[3] === 'm')
        ) {
          const r = o.path[1] as number;
          const c = o.path[2] as number;
          if (sheets.get(o.id)?.data?.[r]?.[c]?.f) return false;
        }
        return true;
      });
      if (!ops.length) return;
      // React's development mode runs FortuneSheet's update twice: skip an exact repeat.
      const json = JSON.stringify(ops);
      if (json === lastPushed.current.json && Date.now() - lastPushed.current.at < 200) return;
      lastPushed.current = { json, at: Date.now() };
      const entry: Entry = {
        id: crypto.randomUUID(),
        u: me.id,
        n: me.name,
        t: Date.now(),
        kind: 'ops',
        ops,
      };
      conn.ydoc.transact(() => list.push([entry]), 'sheet-local');
      applied.current = [...applied.current, entry.id];
      editsInWindow.current += 1;
      cellOpsInWindow.current += ops.filter((o) => o.path[0] === 'data').length;
      // An occasional snapshot keeps opening a long-used sheet fast.
      const snap = snapMap?.get('latest');
      const all = list.length;
      if (all - (snap?.count ?? 0) >= SNAPSHOT_EVERY && wb.current) {
        const ids = list.toArray().map((e) => e.id);
        if (applied.current.every((id, i) => ids[i] === id)) {
          snapMap?.set('latest', {
            count: all,
            lastId: ids[all - 1]!,
            sheets: compact(wb.current.getAllSheets()),
          });
        }
      }
    },
    [list, conn, access, me.id, me.name, snapMap],
  );

  const blockEdit = (e: { preventDefault: () => void; stopPropagation: () => void }) => {
    e.preventDefault();
    e.stopPropagation();
  };
  const blockEditKeys = (e: KeyboardEvent) => {
    const navigation = /^(Arrow|Page|Home|End|Tab|Shift|Control|Alt|Meta|Escape)/.test(e.key);
    const copy = (e.ctrlKey || e.metaKey) && ['c', 'a', 'f'].includes(e.key.toLowerCase());
    if (!navigation && !copy) blockEdit(e);
  };

  const downloadCsv = () => {
    const sheets = wb.current?.getAllSheets() ?? [];
    const current = sheets.find((s) => s.status === 1) ?? sheets[0];
    if (!current) return;
    const blob = new Blob(['\uFEFF', sheetCsv(current)], { type: 'text/csv;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${title.replace(/[\\/:*?"<>|]+/g, ' ').trim() || 'spreadsheet'} - ${current.name}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
  };

  const workbook = useMemo(
    () =>
      base ? (
        <Workbook
          key={base.key}
          ref={wb}
          data={base.sheets}
          onOp={onOp}
          lang="en"
          // Always on: FortuneSheet 1.0.4 loops forever with allowEdit off (an
          // input-box layout effect updates its own state on every render).
          // Read only is enforced here instead: editing input is blocked
          // below and a read-only viewer's changes are never recorded (onOp).
          allowEdit
          showToolbar={access === 'write'}
          showFormulaBar
          showSheetTabs
        />
      ) : null,
    [base, onOp, access],
  );

  return (
    <div
      className="flex h-full min-h-0 flex-col"
      data-testid="collab-sheet-editor"
      data-document-id={documentId}
      data-sheet-status={status}
      data-sheet-ready={ready ? '1' : '0'}
      data-sheet-builds={base?.key ?? 0}
    >
      <div className="flex items-center gap-2 border-b border-gray-200 px-3 py-1.5 text-xs">
        <span
          className={`rounded px-2 py-0.5 ${status === 'live' ? 'bg-green-50 text-green-700' : 'bg-amber-50 text-amber-800'}`}
          data-testid="collab-sheet-status"
        >
          {status === 'live'
            ? 'All changes saved'
            : status === 'offline'
              ? 'You are offline. Your changes are kept on this computer and will be shared when you reconnect.'
              : 'Connecting...'}
        </span>
        {access !== 'write' && <span className="text-gray-500">Read only</span>}
        <button
          type="button"
          onClick={downloadCsv}
          className="ml-auto rounded border border-gray-300 px-2 py-0.5 hover:bg-gray-50"
          data-testid="collab-sheet-csv"
        >
          Download sheet as CSV
        </button>
      </div>
      <div
        className="relative min-h-0 flex-1"
        data-replay-region={`collab-sheet:${documentId}`}
        // Read only (staff): editing input never reaches the sheet. Selecting,
        // scrolling, arrow keys and copying still work.
        onDoubleClickCapture={access === 'write' ? undefined : blockEdit}
        onKeyDownCapture={access === 'write' ? undefined : blockEditKeys}
        onPasteCapture={access === 'write' ? undefined : blockEdit}
        onCutCapture={access === 'write' ? undefined : blockEdit}
        onContextMenuCapture={access === 'write' ? undefined : blockEdit}
        onDropCapture={access === 'write' ? undefined : blockEdit}
      >
        {workbook ?? <p className="p-6 text-sm text-gray-500">Opening the spreadsheet...</p>}
      </div>
    </div>
  );
}
