import type { Cell, Sheet } from '@fortune-sheet/core';

/**
 * Charts for group spreadsheets (PI requests, 6 December 2026). FortuneSheet
 * 1.0.4 has no charts, so a chart is our own record in the shared Yjs
 * document (map `sheetCharts`, one entry per chart): which sheet and cell
 * range it draws, how it looks (Excel's chart types and chart elements) and
 * where it sits on the sheet. The picture is drawn from the live cells on
 * every member's screen, so it follows edits and formula results. Ranges are
 * fixed cell addresses: inserting rows above a chart's range does not move it
 * (as with a typed range in other spreadsheets).
 */

export type ChartType = 'column' | 'bar' | 'line' | 'area' | 'scatter' | 'pie' | 'doughnut';
export const CHART_TYPES: Array<{ id: ChartType; label: string }> = [
  { id: 'column', label: 'Column' },
  { id: 'bar', label: 'Bar' },
  { id: 'line', label: 'Line' },
  { id: 'area', label: 'Area' },
  { id: 'scatter', label: 'Scatter' },
  { id: 'pie', label: 'Pie' },
  { id: 'doughnut', label: 'Doughnut' },
];
/** Column, bar and area charts: side by side, stacked, or stacked to 100%. */
export type Variant = 'clustered' | 'stacked' | 'percent';
export type LegendPos = 'bottom' | 'top' | 'right' | 'left' | 'none';

export interface CellRange {
  r0: number;
  c0: number;
  r1: number;
  c1: number;
}

/**
 * How a chart looks: its type and Excel's chart elements. Everything but
 * `type` and `title` is optional, so charts saved before these options keep
 * their old look.
 */
export interface ChartLook {
  type: ChartType;
  variant?: Variant;
  /** Line: a dot on every point (Excel's "Line with Markers"). Unset: dots up to 40 points. */
  markers?: boolean;
  /** Scatter: points joined by straight lines. */
  lines?: boolean;
  title: string;
  /** Chart Title element. Unset: shown when there is a title. */
  showTitle?: boolean;
  /** Axis Titles element (text, or null/unset for none). Horizontal and vertical as drawn. */
  xTitle?: string | null;
  yTitle?: string | null;
  /** Legend element. Unset: at the bottom for two or more series (and pie slices), else none. */
  legend?: LegendPos;
  /** Data Labels element: the value on every bar, point or slice. */
  dataLabels?: boolean;
  /** Gridlines element (on unless switched off). */
  gridlines?: boolean;
  /** Axes element: the axis labels (on unless switched off). */
  axes?: boolean;
}

/** Where a chart sits on its sheet: pixels from the top-left of cell A1 (at 100% zoom). */
export interface ChartPos {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface ChartSpec extends ChartLook {
  id: string;
  sheetId: string;
  range: CellRange;
  /** The first row (or column, for series in rows) holds the series names. */
  headerRow: boolean;
  /** The first column (or row) holds the category labels. */
  labelCol: boolean;
  seriesIn: 'columns' | 'rows';
  /** Unset for charts made before charts sat on the sheet: placed beside the data. */
  pos?: ChartPos;
  /** Who last saved it (user id, name) and when; when it was first inserted. */
  u: string;
  n: string;
  t: number;
  created: number;
}

/** The look fields copied with a chart into a document. */
export const LOOK_KEYS = [
  'type',
  'variant',
  'markers',
  'lines',
  'title',
  'showTitle',
  'xTitle',
  'yTitle',
  'legend',
  'dataLabels',
  'gridlines',
  'axes',
] as const;
export function lookOf(spec: ChartLook): ChartLook {
  const out: Record<string, unknown> = {};
  for (const k of LOOK_KEYS) if (spec[k] !== undefined) out[k] = spec[k];
  return out as unknown as ChartLook;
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
  area: 8,
  scatter: 3,
  pie: 1,
  doughnut: 1,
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

  if (spec.type === 'pie' || spec.type === 'doughnut') {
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

/** A drawn chart as a PNG (twice the on-screen size, white background). */
export async function chartPng(svg: SVGSVGElement): Promise<Blob | null> {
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
    return await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/png'));
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** Download a drawn chart as a PNG. */
export async function downloadChartPng(svg: SVGSVGElement, name: string): Promise<void> {
  const blob = await chartPng(svg);
  if (!blob) return;
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `${name.replace(/[\\/:*?"<>|]+/g, ' ').trim() || 'chart'}.png`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
}

// ---------------------------------------------------------------------------
// Excel-style chart gallery, chart elements and placement

export interface GalleryItem {
  key: string;
  group: 'Column' | 'Bar' | 'Line' | 'Area' | 'Pie' | 'Scatter';
  label: string;
  look: Pick<ChartLook, 'type'> & Partial<ChartLook>;
}

/** The chart types of Excel's Insert Chart gallery that are built here. */
export const GALLERY: GalleryItem[] = [
  {
    key: 'column-clustered',
    group: 'Column',
    label: 'Clustered Column',
    look: { type: 'column', variant: 'clustered' },
  },
  {
    key: 'column-stacked',
    group: 'Column',
    label: 'Stacked Column',
    look: { type: 'column', variant: 'stacked' },
  },
  {
    key: 'column-percent',
    group: 'Column',
    label: '100% Stacked Column',
    look: { type: 'column', variant: 'percent' },
  },
  {
    key: 'bar-clustered',
    group: 'Bar',
    label: 'Clustered Bar',
    look: { type: 'bar', variant: 'clustered' },
  },
  {
    key: 'bar-stacked',
    group: 'Bar',
    label: 'Stacked Bar',
    look: { type: 'bar', variant: 'stacked' },
  },
  {
    key: 'bar-percent',
    group: 'Bar',
    label: '100% Stacked Bar',
    look: { type: 'bar', variant: 'percent' },
  },
  { key: 'line', group: 'Line', label: 'Line', look: { type: 'line', markers: false } },
  {
    key: 'line-markers',
    group: 'Line',
    label: 'Line with Markers',
    look: { type: 'line', markers: true },
  },
  { key: 'area', group: 'Area', label: 'Area', look: { type: 'area', variant: 'clustered' } },
  {
    key: 'area-stacked',
    group: 'Area',
    label: 'Stacked Area',
    look: { type: 'area', variant: 'stacked' },
  },
  {
    key: 'area-percent',
    group: 'Area',
    label: '100% Stacked Area',
    look: { type: 'area', variant: 'percent' },
  },
  { key: 'pie', group: 'Pie', label: 'Pie', look: { type: 'pie' } },
  { key: 'doughnut', group: 'Pie', label: 'Doughnut', look: { type: 'doughnut' } },
  { key: 'scatter', group: 'Scatter', label: 'Scatter', look: { type: 'scatter', lines: false } },
  {
    key: 'scatter-lines',
    group: 'Scatter',
    label: 'Scatter with Straight Lines and Markers',
    look: { type: 'scatter', lines: true },
  },
];

/** The gallery item a chart's look matches (for highlighting its current type). */
export function galleryKey(look: ChartLook): string {
  const v = look.variant ?? 'clustered';
  switch (look.type) {
    case 'column':
    case 'bar':
      return `${look.type}-${v}`;
    case 'area':
      return v === 'clustered' ? 'area' : `area-${v}`;
    case 'line':
      return look.markers === false ? 'line' : 'line-markers';
    case 'scatter':
      return look.lines ? 'scatter-lines' : 'scatter';
    default:
      return look.type;
  }
}

/** Stacking applies to column, bar and area charts. */
export const stackable = (t: ChartType) => t === 'column' || t === 'bar' || t === 'area';
export const isRound = (t: ChartType) => t === 'pie' || t === 'doughnut';

/**
 * Excel's "Recommended Charts" in short: one series over a few categories
 * reads well as a column chart, many points over time as a line, two numeric
 * columns as a scatter.
 */
export function recommended(
  sheet: Sheet,
  range: CellRange,
  opts: Pick<ChartSpec, 'headerRow' | 'labelCol' | 'seriesIn'>,
): GalleryItem {
  const byKey = (k: string) => GALLERY.find((g) => g.key === k)!;
  const data = chartData(sheet, { type: 'column', range, ...opts });
  if (!opts.labelCol && data.series.length === 2 && data.categories.length >= 5)
    return byKey('scatter');
  if (data.categories.length > 12) return byKey('line');
  return byKey('column-clustered');
}

/** What a chart's chart elements resolve to (unset options take Excel's defaults). */
export function resolvedLook(look: ChartLook, data: ChartData) {
  const round = isRound(look.type);
  const many = round ? data.categories.length >= 2 : data.series.length >= 2;
  return {
    variant: stackable(look.type) ? (look.variant ?? 'clustered') : 'clustered',
    showTitle: look.showTitle ?? look.title !== '',
    legend: look.legend ?? (many ? 'bottom' : 'none'),
    // Pie and doughnut charts show their percentages unless switched off.
    dataLabels: look.dataLabels ?? round,
    gridlines: look.gridlines ?? true,
    axes: look.axes ?? true,
    xTitle: round ? null : (look.xTitle ?? null),
    yTitle: round ? null : (look.yTitle ?? null),
  };
}

/** A new chart's look, as Excel sets it: titled with the series name or "Chart Title". */
export function insertedLook(item: GalleryItem, data: ChartData): ChartLook {
  const round = isRound(item.look.type);
  const one = data.series.length === 1;
  return {
    ...item.look,
    title: one || round ? (data.series[0]?.name ?? 'Chart Title') : 'Chart Title',
    showTitle: true,
    legend: (round ? data.categories.length >= 2 : data.series.length >= 2) ? 'bottom' : 'none',
  };
}

/** A new type for an existing chart: keeps the chart elements, takes the type's own options. */
export function withType(look: ChartLook, item: GalleryItem): ChartLook {
  const next: ChartLook = { ...look, ...item.look };
  if (!stackable(next.type)) delete next.variant;
  if (next.type !== 'line') delete next.markers;
  if (next.type !== 'scatter') delete next.lines;
  return next;
}

/**
 * Excel's current region: the block of filled cells around a cell, grown
 * until it is bordered by empty rows and columns (what Excel charts when one
 * cell is selected). Null when the cell and its neighbours are all empty.
 */
export function currentRegion(sheet: Sheet, r: number, c: number, limit = 5000): CellRange | null {
  const filled = (rr: number, cc: number) =>
    rr >= 0 && cc >= 0 && cellLabel(cellAt(sheet, rr, cc)) !== '';
  const box = { r0: r, c0: c, r1: r, c1: c };
  let any = filled(r, c);
  for (let guard = 0; guard < limit; guard++) {
    let grew = false;
    for (let cc = box.c0 - 1; cc <= box.c1 + 1; cc++) {
      if (box.r0 > 0 && filled(box.r0 - 1, cc)) {
        box.r0--;
        grew = true;
        break;
      }
    }
    for (let cc = box.c0 - 1; cc <= box.c1 + 1; cc++) {
      if (filled(box.r1 + 1, cc)) {
        box.r1++;
        grew = true;
        break;
      }
    }
    for (let rr = box.r0 - 1; rr <= box.r1 + 1; rr++) {
      if (box.c0 > 0 && filled(rr, box.c0 - 1)) {
        box.c0--;
        grew = true;
        break;
      }
    }
    for (let rr = box.r0 - 1; rr <= box.r1 + 1; rr++) {
      if (filled(rr, box.c1 + 1)) {
        box.c1++;
        grew = true;
        break;
      }
    }
    if (grew) any = true;
    else break;
  }
  return any ? box : null;
}

/**
 * Stacked layout: for each category, where each series' segment starts and
 * ends. Positive values stack up from zero and negative values down, as in
 * Excel; "percent" scales each category's positives (and negatives) to 100.
 */
export function stackLayout(
  series: Series[],
  n: number,
  variant: Variant,
): Array<Array<{ from: number; to: number } | null>> {
  const out = series.map(() =>
    Array.from({ length: n }, () => null as { from: number; to: number } | null),
  );
  for (let i = 0; i < n; i++) {
    let pos = 0;
    let neg = 0;
    let posTotal = 0;
    let negTotal = 0;
    for (const s of series) {
      const v = s.values[i];
      if (v === null || v === undefined) continue;
      if (v >= 0) posTotal += v;
      else negTotal -= v;
    }
    series.forEach((s, j) => {
      const raw = s.values[i];
      if (raw === null || raw === undefined) return;
      let v = raw;
      if (variant === 'percent') {
        const total = v >= 0 ? posTotal : negTotal;
        v = total ? (v / total) * 100 : 0;
      }
      if (v >= 0) {
        out[j]![i] = { from: pos, to: pos + v };
        pos += v;
      } else {
        out[j]![i] = { from: neg, to: neg + v };
        neg += v;
      }
    });
  }
  return out;
}

/** Default size of a new chart (Excel's 5 x 3 inches) and the smallest it can be resized to. */
export const DEFAULT_SIZE = { w: 480, h: 288 };
export const MIN_SIZE = { w: 220, h: 150 };

/** Sheet geometry: where rows and columns start, in pixels at 100% zoom (FortuneSheet's rules). */
export interface Geometry {
  colLeft: (c: number) => number;
  rowTop: (r: number) => number;
}
export function geometry(sheet: Sheet, defaultCol = 73, defaultRow = 19): Geometry {
  const cfg = (sheet.config ?? {}) as {
    columnlen?: Record<string, number>;
    rowlen?: Record<string, number>;
    colhidden?: Record<string, number>;
    rowhidden?: Record<string, number>;
  };
  const colW = (c: number) =>
    cfg.colhidden?.[c] != null
      ? 0
      : (cfg.columnlen?.[c] ?? sheet.defaultColWidth ?? defaultCol) + 1;
  const rowH = (r: number) =>
    cfg.rowhidden?.[r] != null ? 0 : (cfg.rowlen?.[r] ?? sheet.defaultRowHeight ?? defaultRow) + 1;
  const memo = (size: (i: number) => number) => {
    const at: number[] = [0];
    return (i: number) => {
      for (let k = at.length; k <= i; k++) at[k] = at[k - 1]! + size(k - 1);
      return at[i]!;
    };
  };
  return { colLeft: memo(colW), rowTop: memo(rowH) };
}

/** Where a chart without a saved position sits: to the right of its data, like a new Excel chart. */
export function defaultPos(spec: Pick<ChartSpec, 'range'>, geo: Geometry, offset = 0): ChartPos {
  return {
    x: geo.colLeft(spec.range.c1 + 1) + 16 + offset * 24,
    y: geo.rowTop(spec.range.r0) + offset * 24,
    w: DEFAULT_SIZE.w,
    h: DEFAULT_SIZE.h,
  };
}

/** A chart's data as tab-separated text (pasting into a text box or another spreadsheet). */
export function chartTsv(data: ChartData, title = ''): string {
  const head = [data.xs ? 'x' : '', ...data.series.map((s) => s.name)];
  const rows = data.categories.map((c, i) => [
    c,
    ...data.series.map((s) => (s.values[i] === null ? '' : String(s.values[i]))),
  ]);
  return [title, head.join('\t'), ...rows.map((r) => r.join('\t'))].filter(Boolean).join('\n');
}
