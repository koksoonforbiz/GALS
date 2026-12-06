import { HocuspocusProvider } from '@hocuspocus/provider';
import * as Y from 'yjs';
import type { Sheet } from '@fortune-sheet/core';
import { api } from '../../../lib/api';
import { applyEntries, startingPoint, type Entry, type Snapshot } from './sheetReplay';
import { withFormulaResults } from './sheetFormulas';
import {
  chartData,
  lookOf,
  type ChartData,
  type ChartLook,
  type ChartSpec,
} from './sheetChartData';

/**
 * Live spreadsheets behind the charts pasted into documents (Excel's linked
 * charts in Word). One read-only connection per spreadsheet, shared by every
 * chart that links to it and closed shortly after the last one goes. The
 * sheet is rebuilt from its shared change list (sheetReplay.ts) and formula
 * results are worked out again (sheetFormulas.ts), since the change list
 * carries what members typed, not what their grids calculated.
 *
 * Nothing is ever written to the spreadsheet from here.
 */

export type LinkState =
  | { status: 'loading' }
  /** The member cannot open the spreadsheet, or too many are open: the saved picture stays. */
  | { status: 'unavailable' }
  /** The chart (or its spreadsheet) was deleted. */
  | { status: 'missing' }
  | { status: 'live'; look: ChartLook; data: ChartData; sheetName: string };

type Listener = (s: LinkState) => void;

interface Source {
  ydoc: Y.Doc;
  provider: HocuspocusProvider;
  listeners: Map<string, Set<Listener>>;
  last: Map<string, LinkState>;
  synced: boolean;
  failed: boolean;
  timer: number;
  closeTimer: number;
}

/** A member's linked spreadsheets open at once (each is a live connection). */
export const MAX_SOURCES = 6;
const sources = new Map<string, Source>();

function wsUrl(): string {
  const proto = window.location.protocol === 'https:' ? 'wss' : 'ws';
  return `${proto}://${window.location.host}/collab/doc`;
}

function compute(src: Source) {
  if (!src.synced) return;
  const list = src.ydoc.getArray<Entry>('sheetOps');
  const snap = src.ydoc.getMap<Snapshot>('sheetSnap').get('latest');
  const charts = src.ydoc.getMap<ChartSpec>('sheetCharts');
  let sheets: Sheet[] | null = null;
  const built = () => {
    if (sheets) return sheets;
    const p = startingPoint(list.toArray(), snap);
    sheets = p
      ? applyEntries(
          p.sheets,
          p.replay.map((e) => e.ops ?? []),
          true,
        )
      : [];
    return sheets;
  };
  for (const [chartId, set] of src.listeners) {
    const spec = charts.get(chartId);
    let state: LinkState;
    if (!spec) state = { status: 'missing' };
    else {
      const all = built();
      const sheet = withFormulaResults(all, spec.sheetId, spec.range);
      state = sheet
        ? {
            status: 'live',
            look: lookOf(spec),
            data: chartData(sheet, spec),
            sheetName: sheet.name,
          }
        : { status: 'missing' };
    }
    const before = src.last.get(chartId);
    if (before && JSON.stringify(before) === JSON.stringify(state)) continue;
    src.last.set(chartId, state);
    set.forEach((l) => l(state));
  }
}

function schedule(src: Source) {
  if (src.timer) return;
  src.timer = window.setTimeout(() => {
    src.timer = 0;
    try {
      compute(src);
    } catch {
      // a broken change list never breaks the document
    }
  }, 250);
}

function open(sheetDocId: string): Source | null {
  const have = sources.get(sheetDocId);
  if (have) {
    window.clearTimeout(have.closeTimer);
    have.closeTimer = 0;
    return have;
  }
  if (sources.size >= MAX_SOURCES) return null;
  const ydoc = new Y.Doc();
  const provider = new HocuspocusProvider({
    url: wsUrl(),
    name: `doc:${sheetDocId}`,
    document: ydoc,
    token: async () =>
      (await api.post<{ token: string }>(`/collab/documents/${sheetDocId}/ticket`)).token,
  });
  const src: Source = {
    ydoc,
    provider,
    listeners: new Map(),
    last: new Map(),
    synced: false,
    failed: false,
    timer: 0,
    closeTimer: 0,
  };
  provider.on('synced', () => {
    src.synced = true;
    schedule(src);
  });
  provider.on('authenticationFailed', () => {
    src.failed = true;
    for (const [chartId, set] of src.listeners) {
      const state: LinkState = { status: 'unavailable' };
      src.last.set(chartId, state);
      set.forEach((l) => l(state));
    }
  });
  ydoc.on('update', () => schedule(src));
  sources.set(sheetDocId, src);
  return src;
}

function close(sheetDocId: string, src: Source) {
  window.clearTimeout(src.timer);
  src.provider.destroy();
  src.ydoc.destroy();
  if (sources.get(sheetDocId) === src) sources.delete(sheetDocId);
}

/**
 * Follow one chart of a spreadsheet. The listener hears the current state at
 * once if it is known, then every change. Returns the unsubscribe function.
 */
export function watchChart(sheetDocId: string, chartId: string, listener: Listener): () => void {
  const src = open(sheetDocId);
  if (!src) {
    listener({ status: 'unavailable' });
    return () => undefined;
  }
  let set = src.listeners.get(chartId);
  if (!set) src.listeners.set(chartId, (set = new Set()));
  set.add(listener);
  const known = src.failed ? ({ status: 'unavailable' } as const) : src.last.get(chartId);
  listener(known ?? { status: 'loading' });
  if (!known && src.synced) schedule(src);
  return () => {
    const s = src.listeners.get(chartId);
    s?.delete(listener);
    if (s && !s.size) {
      src.listeners.delete(chartId);
      src.last.delete(chartId);
    }
    if (!src.listeners.size) {
      // Kept a little while: moving a chart in the document remounts it.
      src.closeTimer = window.setTimeout(() => close(sheetDocId, src), 10_000);
    }
  };
}

/** The latest known state of a chart, if its spreadsheet is open. */
export function currentState(sheetDocId: string, chartId: string): LinkState | undefined {
  return sources.get(sheetDocId)?.last.get(chartId);
}
