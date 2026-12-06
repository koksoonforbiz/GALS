import type { Cell, Sheet } from '@fortune-sheet/core';

/**
 * Charts for group spreadsheets (PI request, 6 December 2026). FortuneSheet
 * 1.0.4 has no charts, so a chart is our own record in the shared Yjs
 * document (map `sheetCharts`, one entry per chart): which sheet and cell
 * range it draws, its type and title. The picture is drawn from the live
 * cells on every member's screen, so it follows edits and formula results.
 * Ranges are fixed cell addresses: inserting rows above a chart's range does
 * not move it (as with a typed range in other spreadsheets).
 */

export type ChartType = 'column' | 'bar' | 'line' | 'scatter' | 'pie';
export const CHART_TYPES: Array<{ id: ChartType; label: string }> = [
  { id: 'column', label: 'Column' },
  { id: 'bar', label: 'Bar' },
  { id: 'line', label: 'Line' },
  { id: 'scatter', label: 'Scatter' },
  { id: 'pie', label: 'Pie' },
];

export interface CellRange {
  r0: number;
  c0: number;
  r1: number;
  c1: number;
}

export interface ChartSpec {
  id: string;
  sheetId: string;
  type: ChartType;
  range: CellRange;
  title: string;
  /** The first row (or column, for series in rows) holds the series names. */
  headerRow: boolean;
  /** The first column (or row) holds the category labels. */
  labelCol: boolean;
  seriesIn: 'columns' | 'rows';
  /** Who last saved it (user id, name) and when; when it was first inserted (panel order). */
  u: string;
  n: string;
  t: number;
  created: number;
}

export interface Series {
  name: string;
  values: Array<number | null>;
}
export interface ChartData {
  categories: string[];
  /** Scatter: the x value of each row. */
  xs?: Array<number | null>;
  series: Series[];
  /** Series left out because the chart type shows fewer (see SERIES_CAP). */
  dropped: number;
  /** Rows left out past MAX_POINTS. */
  truncated: number;
}

/**
 * Categorical colours in fixed order (validated palette: every adjacent pair
 * stays apart for colour-blind readers). A series keeps its colour by
 * position in the range, never by rank.
 */
export const PALETTE = [
  '#257de0',
  '#f47230',
  '#00b894',
  '#f2a600',
  '#ee7fac',
  '#008a17',
  '#6a4ce2',
  '#ec4647',
];
/**
 * Most series per chart. Scatter points mix freely, so only the first three
 * colours (the ones that stay apart in every pair) are used there.
 */
export const SERIES_CAP: Record<ChartType, number> = {
  column: 8,
  bar: 8,
  line: 8,
  scatter: 3,
  pie: 1,
};
export const PIE_SLICES = 8;
export const MAX_POINTS = 500;

/** 0 -> A, 25 -> Z, 26 -> AA. */
export function colName(c: number): string {
  let s = '';
  let n = c + 1;
  while (n > 0) {
    const m = (n - 1) % 26;
    s = String.fromCharCode(65 + m) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

export function rangeToA1(r: CellRange): string {
  const a = `${colName(r.c0)}${r.r0 + 1}`;
  const b = `${colName(r.c1)}${r.r1 + 1}`;
  return a === b ? a : `${a}:${b}`;
}

const REF = /^\$?([A-Za-z]{1,3})\$?(\d{1,7})$/;
function parseRef(s: string): { r: number; c: number } | null {
  const m = REF.exec(s.trim());
  if (!m) return null;
  let c = 0;
  for (const ch of m[1]!.toUpperCase()) c = c * 26 + (ch.charCodeAt(0) - 64);
  const r = Number(m[2]);
  if (r < 1) return null;
  return { r: r - 1, c: c - 1 };
}

/** "B2:D9" (or "D9:B2", "$B$2:$D$9", "B2") as a range; null if not a range. */
export function parseA1(text: string): CellRange | null {
  const parts = text.replace(/^.*!/, '').split(':');
  if (parts.length > 2) return null;
  const a = parseRef(parts[0] ?? '');
  const b = parts.length === 2 ? parseRef(parts[1]!) : a;
  if (!a || !b) return null;
  return {
    r0: Math.min(a.r, b.r),
    c0: Math.min(a.c, b.c),
    r1: Math.max(a.r, b.r),
    c1: Math.max(a.c, b.c),
  };
}

function cellAt(sheet: Sheet, r: number, c: number): Cell | null {
  if (sheet.data) return sheet.data[r]?.[c] ?? null;
  return sheet.celldata?.find((x) => x.r === r && x.c === c)?.v ?? null;
}

const NUM = /^-?\d+(\.\d+)?([eE][-+]?\d+)?$/;
/** A cell's number (formula cells by their result), or null for text and blanks. */
export function cellNumber(cell: Cell | null): number | null {
  const v = cell?.v;
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'string') {
    const t = v.trim().replace(/,/g, '');
    return NUM.test(t) ? Number(t) : null;
  }
  return null;
}

/** A cell as shown (formula cells by their result). */
export function cellLabel(cell: Cell | null): string {
  if (!cell) return '';
  const v = cell.f ? (cell.v ?? cell.m) : (cell.m ?? cell.v);
  return v === undefined || v === null ? '' : String(v);
}

/** The smallest range holding every non-empty cell of a sheet, or null for an empty sheet. */
export function usedRange(sheet: Sheet): CellRange | null {
  let out: CellRange | null = null;
  const take = (r: number, c: number, v: Cell | null | undefined) => {
    if (!v || cellLabel(v) === '') return;
    if (!out) out = { r0: r, c0: c, r1: r, c1: c };
    else {
      out.r0 = Math.min(out.r0, r);
      out.c0 = Math.min(out.c0, c);
      out.r1 = Math.max(out.r1, r);
      out.c1 = Math.max(out.c1, c);
    }
  };
  if (sheet.data) sheet.data.forEach((row, r) => row?.forEach((v, c) => take(r, c, v)));
  else sheet.celldata?.forEach(({ r, c, v }) => take(r, c, v));
  return out;
}

/** The cells of a range as rows; series in rows are turned into columns. */
function grid(
  sheet: Sheet,
  spec: Pick<ChartSpec, 'range' | 'seriesIn'>,
): Array<Array<Cell | null>> {
  const { r0, c0, r1, c1 } = spec.range;
  const rows: Array<Array<Cell | null>> = [];
  for (let r = r0; r <= r1; r++) {
    const row: Array<Cell | null> = [];
    for (let c = c0; c <= c1; c++) row.push(cellAt(sheet, r, c));
    rows.push(row);
  }
  if (spec.seriesIn === 'columns') return rows;
  return rows[0]?.map((_, j) => rows.map((row) => row[j] ?? null)) ?? [];
}

/**
 * Guess the options for a freshly selected range, as other spreadsheets do:
 * a first row with text above numbers names the series, and a first column
 * of text labels the categories.
 */
export function guessOptions(
  sheet: Sheet,
  range: CellRange,
): Pick<ChartSpec, 'headerRow' | 'labelCol' | 'seriesIn'> {
  const rows = grid(sheet, { range, seriesIn: 'columns' });
  const width = rows[0]?.length ?? 0;
  const textIn = (cells: Array<Cell | null>) =>
    cells.some((x) => cellLabel(x) !== '' && cellNumber(x) === null);
  const headerRow = rows.length > 1 && textIn(rows[0]!.slice(width > 1 ? 1 : 0));
  const body = headerRow ? rows.slice(1) : rows;
  const labelCol = width > 1 && textIn(body.map((r) => r[0] ?? null));
  return { headerRow, labelCol, seriesIn: 'columns' };
}

/** What a chart draws, read from the sheet's current cells. */
export function chartData(
  sheet: Sheet,
  spec: Pick<ChartSpec, 'type' | 'range' | 'headerRow' | 'labelCol' | 'seriesIn'>,
): ChartData {
  const rows = grid(sheet, spec);
  const header = spec.headerRow ? (rows[0] ?? []) : null;
  let body = spec.headerRow ? rows.slice(1) : rows;
  const truncated = Math.max(0, body.length - MAX_POINTS);
  body = body.slice(0, MAX_POINTS);
  const width = rows[0]?.length ?? 0;
  const seriesName = (j: number) => {
    const named = header ? cellLabel(header[j] ?? null).trim() : '';
    if (named) return named;
    return spec.seriesIn === 'columns'
      ? `Column ${colName(spec.range.c0 + j)}`
      : `Row ${spec.range.r0 + j + 1}`;
  };
  const column = (j: number): Series => ({
    name: seriesName(j),
    values: body.map((row) => cellNumber(row[j] ?? null)),
  });
  const hasNumbers = (s: Series) => s.values.some((v) => v !== null);

  if (spec.type === 'scatter') {
    // The first column is x; each further column with numbers is a series of y values.
    const xs = body.map((row) => cellNumber(row[0] ?? null));
    const all: Series[] = [];
    for (let j = 1; j < width; j++) {
      const s = column(j);
      if (hasNumbers(s)) all.push(s);
    }
    const cap = SERIES_CAP.scatter;
    return {
      categories: xs.map((x) => (x === null ? '' : String(x))),
      xs,
      series: all.slice(0, cap),
      dropped: Math.max(0, all.length - cap),
      truncated,
    };
  }

  const first = spec.labelCol ? 1 : 0;
  const categories = body.map((row, i) =>
    spec.labelCol ? cellLabel(row[0] ?? null) : String(i + 1),
  );
  const all: Series[] = [];
  for (let j = first; j < width; j++) {
    const s = column(j);
    if (hasNumbers(s)) all.push(s);
  }
  const cap = SERIES_CAP[spec.type];
  const series = all.slice(0, cap);
  const dropped = Math.max(0, all.length - cap);

  if (spec.type === 'pie') {
    // Slices are the positive values of the first series; past PIE_SLICES the
    // smallest are folded into "Other" (sheet order is kept for the rest).
    const s = series[0];
    if (!s) return { categories: [], series: [], dropped, truncated };
    const slices = categories
      .map((name, i) => ({ name: name || `Item ${i + 1}`, value: s.values[i] ?? 0, i }))
      .filter((x) => x.value > 0);
    let kept = slices;
    if (slices.length > PIE_SLICES) {
      const keep = new Set(
        [...slices]
          .sort((a, b) => b.value - a.value)
          .slice(0, PIE_SLICES - 1)
          .map((x) => x.i),
      );
      kept = slices.filter((x) => keep.has(x.i));
      const other = slices.filter((x) => !keep.has(x.i)).reduce((t, x) => t + x.value, 0);
      kept.push({ name: 'Other', value: other, i: -1 });
    }
    return {
      categories: kept.map((x) => x.name),
      series: [{ name: s.name, values: kept.map((x) => x.value) }],
      dropped,
      truncated,
    };
  }
  return { categories, series, dropped, truncated };
}

/** Round axis steps (1, 2, 5 x 10^n) covering min..max, with zero on the axis. */
export function niceTicks(min: number, max: number, count = 5): number[] {
  let lo = Math.min(0, min);
  let hi = Math.max(0, max);
  if (lo === hi) hi = lo + 1;
  const raw = (hi - lo) / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) ?? 10 * mag;
  lo = Math.floor(lo / step) * step;
  hi = Math.ceil(hi / step) * step;
  const out: number[] = [];
  for (let v = lo; v <= hi + step / 1e6; v += step) out.push(Number(v.toFixed(10)));
  return out;
}

/** Ticks for an axis that need not include zero (scatter x). */
export function spanTicks(min: number, max: number, count = 5): number[] {
  if (min === max) return niceTicks(min - 1, max + 1, count).filter((v) => v >= min - 1);
  const raw = (max - min) / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) ?? 10 * mag;
  const out: number[] = [];
  for (
    let v = Math.floor(min / step) * step;
    v <= Math.ceil(max / step) * step + step / 1e6;
    v += step
  )
    out.push(Number(v.toFixed(10)));
  return out;
}

const plain = new Intl.NumberFormat('en', { maximumFractionDigits: 2 });
const compactFmt = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 });
/** A value as shown in tooltips and tables. */
export const formatValue = (v: number | null) => (v === null ? 'blank' : plain.format(v));
/** An axis label (compact past 10,000: 12K, 1.5M). */
export const formatTick = (v: number) =>
  Math.abs(v) >= 10_000 ? compactFmt.format(v) : plain.format(v);

/** Download a drawn chart as a PNG (twice the on-screen size, white background). */
export async function downloadChartPng(svg: SVGSVGElement, name: string): Promise<void> {
  const w = svg.width.baseVal.value;
  const h = svg.height.baseVal.value;
  const xml = new XMLSerializer().serializeToString(svg);
  const url = URL.createObjectURL(new Blob([xml], { type: 'image/svg+xml;charset=utf-8' }));
  try {
    const img = new Image();
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error('chart image'));
      img.src = url;
    });
    const canvas = document.createElement('canvas');
    canvas.width = w * 2;
    canvas.height = h * 2;
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/png'));
    if (!blob) return;
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${name.replace(/[\\/:*?"<>|]+/g, ' ').trim() || 'chart'}.png`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
  } finally {
    URL.revokeObjectURL(url);
  }
}
