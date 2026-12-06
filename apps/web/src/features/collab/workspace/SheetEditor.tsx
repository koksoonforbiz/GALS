import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent,
  type KeyboardEvent,
} from 'react';
import { Workbook, type WorkbookInstance } from '@fortune-sheet/react';
import type { Op, Sheet } from '@fortune-sheet/core';
import '@fortune-sheet/react/dist/index.css';
import { HocuspocusProvider } from '@hocuspocus/provider';
import { applyEntries, splitSheet, startingPoint, type Entry, type Snapshot } from './sheetReplay';
import { SheetChartLayer, type PlacedChart } from './SheetChartLayer';
import { SyncRoot } from './syncRoot';
import {
  ChartDesignBar,
  ChartGallery,
  Menu,
  SelectDataDialog,
  type DesignAction,
} from './sheetChartUi';
import type { ChartText } from './SheetChart';
import {
  chartData,
  currentRegion,
  defaultPos,
  downloadChartPng,
  geometry,
  guessOptions,
  insertedLook,
  recommended,
  usedRange,
  withType,
  type ChartLook,
  type ChartPos,
  type ChartSpec,
  type GalleryItem,
} from './sheetChartData';
import { copyChart, fillCopyEvent, makeClip, pngDataUrl, svgDataUrl } from './chartClipboard';
import { shrinkImage } from './sheetImages';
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
 *
 * Charts (6 December 2026) are records in the shared map `sheetCharts`, drawn
 * from the live cells (sheetChartData.ts). Since 7 December they work like
 * Excel's: they sit on the sheet (SheetChartLayer.tsx), are inserted from a
 * gallery, styled from a Chart Design bar, and copied into documents as
 * linked charts (chartClipboard.ts). No single change may exceed the
 * collab service's 256 KB limit: pictures are made smaller first
 * (sheetImages.ts), a large dataset is shared in parts (splitSheet), and a
 * change that is still too large is undone with a message instead of sent.
 */

export interface ImportTable {
  columns: string[];
  rows: string[][];
}
const SNAPSHOT_EVERY = 300;
/** Largest change batch sent as one update (the collab service refuses updates over 256 KB). */
const MAX_BATCH_CHARS = 200_000;
/** The FortuneSheet right-click menu without its "chart" item (not built in 1.0.4; charts are ours). */
const CELL_MENU = [
  'copy',
  'paste',
  '|',
  'insert-row',
  'insert-column',
  'delete-row',
  'delete-column',
  'delete-cell',
  'hide-row',
  'hide-column',
  'set-row-height',
  'set-column-width',
  '|',
  'clear',
  'sort',
  'orderAZ',
  'orderZA',
  'filter',
  'image',
  'link',
  'data',
  'cell-format',
];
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

/**
 * Formula cells, followed from the change batches themselves ("sheet:row:col").
 * The grid's own state can lag a moment behind the latest change, so asking
 * it whether a cell holds a formula sometimes said no, and a member then
 * shared a recalculated (possibly stale) result over everyone's.
 */
function noteFormulas(set: Set<string>, ops: Op[]) {
  for (const o of ops) {
    if (o.path[0] !== 'data' || typeof o.path[1] !== 'number' || typeof o.path[2] !== 'number')
      continue;
    const key = `${o.id ?? ''}:${o.path[1]}:${o.path[2]}`;
    if (o.path.length === 3) {
      if (o.op !== 'remove' && (o.value as { f?: string } | null)?.f) set.add(key);
      else set.delete(key);
    } else if (o.path[3] === 'f') {
      if (o.op !== 'remove' && o.value) set.add(key);
      else set.delete(key);
    }
  }
}
function formulasOf(sheets: Sheet[]): Set<string> {
  const set = new Set<string>();
  for (const sh of sheets)
    for (const x of sh.celldata ?? []) if (x.v?.f) set.add(`${sh.id}:${x.r}:${x.c}`);
  return set;
}

/**
 * Partial changes to a cell (one property each, as FortuneSheet sends a
 * value typed into a cleared cell) are sent as one write of the whole cell,
 * so a teammate whose copy of the cell is empty still gets the value.
 */
function wholeCells(ops: Op[], sheets: Map<string | undefined, Sheet>): Op[] {
  const cells = new Map<
    string,
    { id?: string; r: number; c: number; v: Record<string, unknown> }
  >();
  const out: Op[] = [];
  for (const o of ops) {
    if (
      o.path[0] !== 'data' ||
      o.path.length !== 4 ||
      typeof o.path[1] !== 'number' ||
      typeof o.path[2] !== 'number'
    ) {
      out.push(o);
      continue;
    }
    const r = o.path[1];
    const c = o.path[2];
    const key = `${o.id ?? ''}:${r}:${c}`;
    let cell = cells.get(key);
    if (!cell) {
      const now = sheets.get(o.id)?.data?.[r]?.[c];
      cell = { id: o.id, r, c, v: { ...(now ?? {}) } };
      cells.set(key, cell);
      out.push({ op: 'replace', id: o.id, path: ['data', r, c], value: cell.v } as Op);
    }
    const k = String(o.path[3]);
    if (o.op === 'remove') delete cell.v[k];
    else cell.v[k] = o.value;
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
  focusChart,
  onFocused,
}: {
  documentId: string;
  groupId: string;
  courseId: string;
  access: 'write' | 'read';
  me: { id: string; name: string };
  title: string;
  /** A chart to select once the sheet is open ("Open spreadsheet" on a linked chart). */
  focusChart?: string | null;
  onFocused?: () => void;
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
  const formulaCells = useRef(new Set<string>());
  const [charts, setCharts] = useState<ChartSpec[]>([]);
  const [sheetId, setSheetId] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [gallery, setGallery] = useState<
    | {
        mode: 'insert';
        sheetId: string;
        base: Pick<ChartSpec, 'range' | 'headerRow' | 'labelCol' | 'seriesIn'>;
        recommendedKey: string;
      }
    | { mode: 'change'; chartId: string }
    | null
  >(null);
  const [selectDataFor, setSelectDataFor] = useState<string | null>(null);
  const [tableFor, setTableFor] = useState<string | null>(null);
  const [editing, setEditing] = useState<{ id: string; part: ChartText; value: string } | null>(
    null,
  );
  const [undo, setUndo] = useState<ChartSpec | null>(null);
  const [cellArea, setCellArea] = useState<HTMLElement | null>(null);
  const gridBox = useRef<HTMLDivElement>(null);
  const svgs = useRef(new Map<string, SVGSVGElement>());
  const pngs = useRef(new Map<string, { key: string; url: string }>());
  const [notice, setNotice] = useState<string | null>(null);
  // Bumped (at most every 120 ms) when cells change, so open charts redraw.
  const [tick, setTick] = useState(0);
  const tickTimer = useRef(0);
  const bumpData = useCallback(() => {
    if (tickTimer.current) return;
    tickTimer.current = window.setTimeout(() => {
      tickTimer.current = 0;
      setTick((t) => t + 1);
    }, 120);
  }, []);
  useEffect(() => () => window.clearTimeout(tickTimer.current), []);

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
  const chartMap = conn?.ydoc.getMap<ChartSpec>('sheetCharts');

  // Charts: every member's list follows the shared map.
  useEffect(() => {
    if (!chartMap) return;
    const read = () =>
      setCharts(Array.from(chartMap.values()).sort((a, b) => a.created - b.created));
    read();
    chartMap.observe(read);
    return () => chartMap.unobserve(read);
  }, [chartMap]);

  /** Starting point (snapshot or the first init entry) and the batches after it, in the shared order. */
  const plan = useCallback((): { sheets: Sheet[]; replay: Entry[] } | null => {
    if (!list) return null;
    const p = startingPoint(list.toArray(), snapMap?.get('latest'));
    return p && { ...p, sheets: p.sheets.length ? p.sheets : emptySheets() };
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
    formulaCells.current = formulasOf(sheets);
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
      let sheets = emptySheets();
      let parts: Op[][] = [];
      if (importTable) {
        // Shared in parts, each under the collab service's size limit.
        const split = splitSheet(tableToSheets(importTable, title)[0]!);
        sheets = [split.first];
        parts = split.batches;
        if (split.rowsLeftOut)
          setNotice(
            `This dataset is too large for one spreadsheet: the first ${split.rowsKept} rows were imported and ${split.rowsLeftOut} were left out.`,
          );
      }
      list.push([
        { id: crypto.randomUUID(), u: me.id, n: me.name, t: Date.now(), kind: 'init', sheets },
      ]);
      // One push per part, so each part travels as its own update.
      for (const ops of parts)
        list.push([
          {
            id: crypto.randomUUID(),
            u: me.id,
            n: me.name,
            t: Date.now(),
            kind: 'ops',
            ops,
            imp: true,
          },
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
      noteFormulas(formulaCells.current, ops);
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
        bumpData();
      }
    };
    list.observe(onChange);
    return () => list.unobserve(onChange);
  }, [list, scheduleRebuild, base, recalc, bumpData]);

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
      bumpData(); // the charts read the loaded grid
    };
    frame = window.requestAnimationFrame(attempt);
    return () => window.cancelAnimationFrame(frame);
  }, [base, recalc, bumpData]);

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
      bumpData();
      if (applyingRemote.current || !list || !conn || access !== 'write' || !raw.length) return;
      // Share what members typed and formatted, not what their sheet derived:
      // the formula dependency list (calcChain) and recalculated formula
      // results are worked out again by every member (recalc). Sharing them
      // made members bounce recalculations back and forth endlessly.
      const sheets = new Map((wb.current?.getAllSheets() ?? []).map((sh) => [sh.id, sh]));
      const filtered = raw.filter((o) => {
        if (o.path[0] === 'calcChain') return false;
        if (
          o.path[0] === 'data' &&
          o.path.length === 4 &&
          (o.path[3] === 'v' || o.path[3] === 'm')
        ) {
          const r = o.path[1] as number;
          const c = o.path[2] as number;
          if (formulaCells.current.has(`${o.id ?? ''}:${r}:${c}`)) return false;
          if (sheets.get(o.id)?.data?.[r]?.[c]?.f) return false;
        }
        return true;
      });
      if (!filtered.length) return;
      const ops = wholeCells(filtered, sheets);
      noteFormulas(formulaCells.current, ops);
      const json = JSON.stringify(ops);
      // Over the collab service's limit the update would be refused (and the
      // connection closed) again and again: undo it here instead.
      if (json.length > MAX_BATCH_CHARS) {
        setNotice(
          'That change is too large to share in one go, so it was undone. Paste or fill fewer cells at a time, or use a smaller picture.',
        );
        scheduleRebuild();
        return;
      }
      // React's development mode runs FortuneSheet's update twice: skip an exact repeat.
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
        const snapSheets = compact(wb.current.getAllSheets());
        // A snapshot over the size limit is skipped (opening replays the list instead).
        if (
          applied.current.every((id, i) => ids[i] === id) &&
          JSON.stringify(snapSheets).length <= MAX_BATCH_CHARS
        ) {
          snapMap?.set('latest', { count: all, lastId: ids[all - 1]!, sheets: snapSheets });
        }
      }
    },
    [list, conn, access, me.id, me.name, snapMap, bumpData, scheduleRebuild],
  );

  const liveSheets = useMemo(
    () => (ready ? (wb.current?.getAllSheets() ?? []) : []),
    // tick: cells changed; base: the grid was rebuilt.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [tick, ready, base],
  );

  // The sheet on screen (charts are drawn on their own sheet only) and the
  // grid's cell area, where the charts are placed.
  useEffect(() => {
    if (!ready) {
      setCellArea(null);
      return;
    }
    setSheetId(shownSheetId());
  }, [ready, base]);
  // The grid redraws its cell area at times (switching sheets, for one): the
  // charts follow the element that is on the page now.
  useEffect(() => {
    const now = ready
      ? (gridBox.current?.querySelector<HTMLElement>('.fortune-cell-area') ?? null)
      : null;
    if (now !== cellArea) setCellArea(now);
  });
  /** The sheet on screen. FortuneSheet's getSheet throws until its first sheet is active. */
  function shownSheetId(): string | null {
    const w = wb.current;
    if (!w) return null;
    try {
      return w.getSheet().id ?? null;
    } catch {
      const all = w.getAllSheets();
      return (all.find((s) => s.status === 1) ?? all[0])?.id ?? null;
    }
  }
  const sheetIdRef = useRef(setSheetId);
  const chartsRef = useRef(charts);
  chartsRef.current = charts;
  const hooks = useMemo(
    () => ({
      afterActivateSheet: (id: string) => {
        sheetIdRef.current(id);
        // A chart stays selected only on its own sheet (the grid also reports
        // its first sheet as it loads, after a chart was asked for).
        setSelectedId((cur) =>
          cur && chartsRef.current.find((c) => c.id === cur)?.sheetId === id ? cur : null,
        );
      },
    }),
    [],
  );

  // The sheet on screen; until the grid reports it, its active (or first) sheet.
  const sheet =
    liveSheets.find((s) => s.id === sheetId) ??
    liveSheets.find((s) => s.status === 1) ??
    liveSheets[0] ??
    null;
  const zoom = (sheet as (Sheet & { zoomRatio?: number }) | null)?.zoomRatio ?? 1;
  const geo = useMemo(() => (sheet ? geometry(sheet) : null), [sheet, tick]); // eslint-disable-line react-hooks/exhaustive-deps
  const placed: PlacedChart[] = useMemo(() => {
    if (!sheet || !geo) return [];
    let unplaced = 0;
    return charts
      .filter((c) => c.sheetId === sheet.id)
      .map((spec) => ({
        spec,
        data: chartData(sheet, spec),
        pos: spec.pos ?? defaultPos(spec, geo, unplaced++),
      }));
  }, [charts, sheet, geo, tick]); // eslint-disable-line react-hooks/exhaustive-deps
  const selected = placed.find((c) => c.spec.id === selectedId) ?? null;

  const trackChart = (
    spec: ChartSpec,
    change: 'added' | 'edited' | 'deleted' | 'moved' | 'resized' | 'copied' | 'restored',
  ) =>
    track('COLLAB_SHEET_CHART_CHANGED', {
      courseId,
      metadata: {
        documentId,
        groupId,
        chartId: spec.id,
        change,
        chartType: spec.type,
        cells: (spec.range.r1 - spec.range.r0 + 1) * (spec.range.c1 - spec.range.c0 + 1),
      },
    });

  const saveChart = (
    spec: ChartSpec,
    change: 'added' | 'edited' | 'moved' | 'resized' | 'restored' = 'edited',
  ) => {
    if (!chartMap || access !== 'write') return;
    chartMap.set(spec.id, { ...spec, u: me.id, n: me.name, t: Date.now() });
    trackChart(spec, change);
  };
  const patchChart = (
    id: string,
    patch: Partial<ChartSpec>,
    change?: 'edited' | 'moved' | 'resized',
  ) => {
    const spec = chartMap?.get(id);
    if (!spec) return;
    const pos = placed.find((c) => c.spec.id === id)?.pos;
    saveChart({ ...spec, pos: spec.pos ?? pos, ...patch }, change);
  };

  /**
   * Insert chart, as in Excel: the selected cells, or (one cell selected) the
   * block of filled cells around it. The gallery opens on the recommended type.
   */
  const insertChart = () => {
    const w = wb.current;
    if (!w || !ready) return;
    const all = w.getAllSheets();
    const current = all.find((s) => s.id === shownSheetId()) ?? all[0];
    if (!current?.id) return;
    const sel = w.getSelection()?.[0];
    const single = !sel || (sel.row[0] === sel.row[1] && sel.column[0] === sel.column[1]);
    const range = single
      ? ((sel ? currentRegion(current, sel.row[0]!, sel.column[0]!) : null) ?? usedRange(current))
      : { r0: sel.row[0]!, r1: sel.row[1]!, c0: sel.column[0]!, c1: sel.column[1]! };
    if (!range) {
      setNotice(
        'Select the cells with your data first (for example a column of labels and a column of numbers).',
      );
      return;
    }
    const opts = guessOptions(current, range);
    const data = chartData(current, { type: 'column', range, ...opts });
    if (!data.series.length || !data.categories.length) {
      setNotice('The selected cells have no numbers to chart. Select a table with numbers in it.');
      return;
    }
    setGallery({
      mode: 'insert',
      sheetId: current.id,
      base: { range, ...opts },
      recommendedKey: recommended(current, range, opts).key,
    });
  };

  /**
   * A new chart goes beside its data if it fits on screen, else below it, and
   * is kept inside the visible part of the sheet (Excel puts it in view too).
   */
  const placeNew = (range: ChartSpec['range'], src: Sheet): ChartPos => {
    const g = geometry(src);
    const beside = defaultPos({ range }, g);
    const area = cellArea;
    if (!area) return beside;
    const left = area.scrollLeft / zoom;
    const top = area.scrollTop / zoom;
    const right = left + area.clientWidth / zoom - 16;
    const bottom = top + area.clientHeight / zoom - 16;
    const below = { ...beside, x: g.colLeft(range.c0), y: g.rowTop(range.r1 + 1) + 16 };
    const want = beside.x + beside.w <= right || below.y + below.h > bottom ? beside : below;
    const x = Math.max(left + 16, Math.min(want.x, right - want.w));
    const y = Math.max(top + 16, Math.min(want.y, bottom - want.h));
    return { ...want, x: Math.round(x), y: Math.round(y) };
  };

  const pickFromGallery = (item: GalleryItem) => {
    const g = gallery;
    setGallery(null);
    if (!g || access !== 'write') return;
    if (g.mode === 'change') {
      const spec = chartMap?.get(g.chartId);
      if (spec) patchChart(spec.id, withType(spec, item) as Partial<ChartSpec>);
      return;
    }
    const src = liveSheets.find((s) => s.id === g.sheetId);
    if (!src) return;
    const data = chartData(src, { ...g.base, type: item.look.type });
    const now = Date.now();
    const spec: ChartSpec = {
      id: crypto.randomUUID(),
      sheetId: g.sheetId,
      ...g.base,
      ...insertedLook(item, data),
      pos: placeNew(g.base.range, src),
      u: me.id,
      n: me.name,
      t: now,
      created: now,
    };
    saveChart(spec, 'added');
    setSelectedId(spec.id);
  };

  const deleteChart = (id: string) => {
    const spec = chartMap?.get(id);
    if (!spec || !chartMap || access !== 'write') return;
    chartMap.delete(id);
    trackChart(spec, 'deleted');
    setSelectedId(null);
    setTableFor(null);
    setUndo(spec);
    setNotice(`Chart "${spec.title || 'Untitled'}" deleted.`);
  };
  useEffect(() => {
    if (!undo) return;
    const t = window.setTimeout(() => setUndo(null), 15_000);
    return () => window.clearTimeout(t);
  }, [undo]);

  // The selected chart's picture is made ahead of time, so Ctrl+C can copy it at once.
  const pngKey = selected
    ? JSON.stringify([selected.data, selected.spec, selected.pos.w, selected.pos.h])
    : '';
  useEffect(() => {
    if (!selected) return;
    const id = selected.spec.id;
    const t = window.setTimeout(() => {
      const svg = svgs.current.get(id);
      if (!svg) return;
      void pngDataUrl(svg).then((url) => {
        if (url) pngs.current.set(id, { key: pngKey, url });
      });
    }, 250);
    return () => window.clearTimeout(t);
  }, [pngKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const clipFor = (c: PlacedChart) =>
    makeClip({
      groupId,
      sheetDocId: documentId,
      chartId: c.spec.id,
      sheetTitle: title,
      look: c.spec,
      data: c.data,
      w: c.pos.w,
      h: c.pos.h,
    });
  const pictureOf = (c: PlacedChart): string | null => {
    const cached = pngs.current.get(c.spec.id);
    const key = JSON.stringify([c.data, c.spec, c.pos.w, c.pos.h]);
    if (cached?.key === key) return cached.url;
    const svg = svgs.current.get(c.spec.id);
    return svg ? svgDataUrl(svg) : null;
  };
  const copied = (c: PlacedChart) => {
    trackChart(c.spec, 'copied');
    setNotice(
      'Chart copied. Open a document and press Ctrl+V to paste it. It stays linked to this table and updates when the numbers change.',
    );
  };
  const copyFromButton = async (c: PlacedChart) => {
    const svg = svgs.current.get(c.spec.id);
    const url = pictureOf(c)?.startsWith('data:image/png')
      ? pictureOf(c)!
      : ((svg && (await pngDataUrl(svg))) ?? pictureOf(c));
    if (!url) return;
    if (await copyChart(clipFor(c), url)) copied(c);
    else setNotice('Your browser did not allow copying. Try Ctrl+C with the chart selected.');
  };
  const onChartCopy = (id: string, e: ClipboardEvent) => {
    const c = placed.find((x) => x.spec.id === id);
    const url = c && pictureOf(c);
    if (!c || !url) return;
    e.stopPropagation();
    if (fillCopyEvent(e.nativeEvent, clipFor(c), url)) copied(c);
  };

  const onChartKey = (id: string, e: KeyboardEvent) => {
    if (editing) return;
    if ((e.key === 'Delete' || e.key === 'Backspace') && access === 'write') {
      e.preventDefault();
      deleteChart(id);
    } else if (e.key === 'Escape') {
      setSelectedId(null);
      setTableFor(null);
    }
  };

  const design = (a: DesignAction) => {
    if (!selected) return;
    const spec = selected.spec;
    switch (a) {
      case 'type':
        setGallery({ mode: 'change', chartId: spec.id });
        break;
      case 'switch':
        patchChart(spec.id, {
          seriesIn: spec.seriesIn === 'columns' ? 'rows' : 'columns',
          headerRow: spec.labelCol,
          labelCol: spec.headerRow,
        });
        break;
      case 'data':
        setSelectDataFor(spec.id);
        break;
      case 'copy':
        void copyFromButton(selected);
        break;
      case 'png': {
        const svg = svgs.current.get(spec.id);
        if (svg) void downloadChartPng(svg, spec.title || 'chart');
        break;
      }
      case 'table':
        setTableFor((t) => (t === spec.id ? null : spec.id));
        break;
      case 'delete':
        deleteChart(spec.id);
        break;
      case 'deselect':
        setSelectedId(null);
        setTableFor(null);
        break;
    }
  };

  const startTextEdit = (id: string, part: ChartText) => {
    const spec = chartMap?.get(id);
    if (!spec || access !== 'write') return;
    const value =
      part === 'title' ? spec.title || 'Chart Title' : (spec[part] ?? '') || 'Axis Title';
    setEditing({ id, part, value });
  };
  const finishTextEdit = (value: string | null) => {
    const e = editing;
    setEditing(null);
    if (!e || value === null) return;
    const text = value.trim();
    if (e.part === 'title') patchChart(e.id, { title: text || 'Chart Title', showTitle: true });
    else patchChart(e.id, { [e.part]: text || 'Axis Title' } as Partial<ChartLook>);
  };

  // A click on the grid away from the charts deselects them (as in Excel).
  useEffect(() => {
    const box = gridBox.current;
    if (!box || !selectedId) return;
    const away = (e: MouseEvent) => {
      if (!(e.target as HTMLElement).closest?.('[data-chart-object]')) {
        setSelectedId(null);
        setTableFor(null);
        setEditing(null);
      }
    };
    box.addEventListener('mousedown', away, true);
    return () => box.removeEventListener('mousedown', away, true);
  }, [selectedId]);

  /** Charts list: select one and bring it into view (on its own sheet). */
  const goToChart = (spec: ChartSpec) => {
    const w = wb.current;
    if (!w) return;
    if (spec.sheetId !== shownSheetId()) {
      w.activateSheet({ id: spec.sheetId });
      setSheetId(spec.sheetId);
    }
    window.setTimeout(() => {
      const c = placedRef.current.find((x) => x.spec.id === spec.id);
      if (c)
        w.scroll({
          scrollLeft: Math.max(0, c.pos.x * zoom - 40),
          scrollTop: Math.max(0, c.pos.y * zoom - 40),
        });
      setSelectedId(spec.id);
    }, 50);
  };
  const placedRef = useRef(placed);
  placedRef.current = placed;

  // Arriving from a linked chart in a document: its chart is selected. The
  // grid may still be rebuilding as the sheet opens, so this waits for it.
  useEffect(() => {
    if (!focusChart || !ready) return;
    let frame = 0;
    let tries = 0;
    const go = () => {
      if (!wb.current && tries++ < 300) {
        frame = window.requestAnimationFrame(go);
        return;
      }
      const spec = charts.find((c) => c.id === focusChart);
      if (spec) goToChart(spec);
      else setNotice('That chart is no longer in this spreadsheet.');
      onFocused?.();
    };
    go();
    return () => window.cancelAnimationFrame(frame);
    // Once per request, when the sheet and its charts are ready.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusChart, ready, charts.length > 0, base]);

  /**
   * Pictures from the toolbar's file picker are made smaller before the grid
   * reads them: the event is held back, the smaller file put in the picker,
   * and the event sent again.
   */
  const onPictureChosen = (e: Event) => {
    const input = e.target as unknown as HTMLInputElement;
    if (!(input instanceof HTMLInputElement) || input.type !== 'file' || input.dataset.galsShrunk)
      return;
    const file = input.files?.[0];
    if (!file) return;
    e.stopPropagation();
    void shrinkImage(file).then((small) => {
      if (!small) {
        setNotice('That picture could not be added: even made smaller it is too large.');
        input.value = '';
        return;
      }
      const dt = new DataTransfer();
      dt.items.add(small);
      input.files = dt.files;
      input.dataset.galsShrunk = '1';
      input.dispatchEvent(new Event('change', { bubbles: true }));
      delete input.dataset.galsShrunk;
    });
  };

  // A native listener: the grid has its own React root (syncRoot.tsx), whose
  // change events React does not pass through this component.
  const pictureRef = useRef(onPictureChosen);
  pictureRef.current = onPictureChosen;
  useEffect(() => {
    const box = gridBox.current;
    if (!box || access !== 'write') return;
    const listener = (e: Event) => pictureRef.current(e);
    box.addEventListener('change', listener, true);
    return () => box.removeEventListener('change', listener, true);
  }, [access]);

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
          cellContextMenu={CELL_MENU}
          hooks={hooks}
        />
      ) : null,
    [base, onOp, access, hooks],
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
        <span className="ml-auto flex items-center gap-2">
          {access === 'write' && (
            <button
              type="button"
              onClick={insertChart}
              disabled={!ready}
              className="rounded border border-gray-300 px-2 py-0.5 hover:bg-gray-50 disabled:opacity-50"
              data-testid="collab-sheet-insert-chart"
            >
              Insert chart
            </button>
          )}
          <Menu
            label={`Charts (${charts.length})`}
            testId="collab-sheet-charts-toggle"
            disabled={!charts.length}
          >
            {(close) =>
              charts.map((c) => (
                <button
                  key={c.id}
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    close();
                    goToChart(c);
                  }}
                  className="block w-full truncate px-3 py-1 text-left hover:bg-gray-100"
                  data-testid="collab-sheet-charts-item"
                >
                  {c.title || 'Untitled chart'}
                  <span className="ml-1 text-gray-500">
                    ({liveSheets.find((s) => s.id === c.sheetId)?.name ?? 'sheet'})
                  </span>
                </button>
              ))
            }
          </Menu>
          <button
            type="button"
            onClick={downloadCsv}
            className="rounded border border-gray-300 px-2 py-0.5 hover:bg-gray-50"
            data-testid="collab-sheet-csv"
          >
            Download sheet as CSV
          </button>
        </span>
      </div>
      <div className="relative flex min-h-0 flex-1">
        {notice && (
          <div
            className="absolute bottom-12 left-1/2 z-[105] flex w-[min(36rem,calc(100%-2rem))] -translate-x-1/2 items-start gap-2 rounded border border-amber-300 bg-amber-50 px-3 py-1.5 text-xs text-amber-900 shadow"
            role="status"
            data-testid="collab-sheet-notice"
          >
            <span>{notice}</span>
            {undo && access === 'write' && (
              <button
                type="button"
                onClick={() => {
                  const spec = undo;
                  setUndo(null);
                  setNotice(null);
                  if (!chartMap || chartMap.has(spec.id)) return;
                  saveChart(spec, 'restored');
                  setSelectedId(spec.id);
                }}
                className="rounded border border-amber-300 px-1.5 hover:bg-amber-100"
                data-testid="collab-sheet-chart-undo"
              >
                Undo
              </button>
            )}
            <button
              type="button"
              onClick={() => setNotice(null)}
              className="ml-auto rounded px-1 hover:bg-amber-100"
              aria-label="Dismiss"
            >
              x
            </button>
          </div>
        )}
        {selected && (
          // Over the grid's toolbar, as Excel swaps in its Chart Design tab:
          // the grid never moves under the pointer.
          <div className="absolute inset-x-0 top-0 z-[100] shadow-sm">
            <ChartDesignBar
              spec={selected.spec}
              data={selected.data}
              canEdit={access === 'write'}
              tableOpen={tableFor === selected.spec.id}
              onLook={(patch) => patchChart(selected.spec.id, patch)}
              onAction={design}
            />
          </div>
        )}
        <div
          ref={gridBox}
          className="relative isolate min-h-0 min-w-0 flex-1"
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
          {workbook ? (
            <SyncRoot element={workbook} className="h-full w-full" />
          ) : (
            <p className="p-6 text-sm text-gray-500">Opening the spreadsheet...</p>
          )}
          <SheetChartLayer
            target={cellArea}
            charts={placed}
            zoom={zoom}
            geo={geo}
            selectedId={selectedId}
            canEdit={access === 'write'}
            tableFor={tableFor}
            editing={editing}
            onSelect={(id) => {
              if (id !== selectedId) setTableFor(null);
              setSelectedId(id);
            }}
            onPlace={(id, pos, kind) => patchChart(id, { pos }, kind)}
            onEditText={startTextEdit}
            onEditDone={finishTextEdit}
            onKey={onChartKey}
            onCopy={onChartCopy}
            svgRef={(id, el) => {
              if (el) svgs.current.set(id, el);
              else svgs.current.delete(id);
            }}
          />
        </div>
      </div>
      {gallery &&
        (() => {
          if (gallery.mode === 'insert') {
            const src = liveSheets.find((s) => s.id === gallery.sheetId);
            return src ? (
              <ChartGallery
                sheet={src}
                base={gallery.base}
                recommendedKey={gallery.recommendedKey}
                onPick={pickFromGallery}
                onCancel={() => setGallery(null)}
              />
            ) : null;
          }
          const spec = charts.find((c) => c.id === gallery.chartId);
          const src = spec && liveSheets.find((s) => s.id === spec.sheetId);
          return spec && src ? (
            <ChartGallery
              sheet={src}
              base={spec}
              current={spec}
              recommendedKey={recommended(src, spec.range, spec).key}
              onPick={pickFromGallery}
              onCancel={() => setGallery(null)}
            />
          ) : null;
        })()}
      {selectDataFor &&
        (() => {
          const spec = charts.find((c) => c.id === selectDataFor);
          return spec ? (
            <SelectDataDialog
              spec={spec}
              sheets={liveSheets}
              onSave={(patch) => {
                setSelectDataFor(null);
                patchChart(spec.id, patch);
              }}
              onCancel={() => setSelectDataFor(null)}
            />
          ) : null;
        })()}
    </div>
  );
}
