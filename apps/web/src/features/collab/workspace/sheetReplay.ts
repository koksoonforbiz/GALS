import type { Op, Sheet } from '@fortune-sheet/core';

/**
 * Applies FortuneSheet change batches to sheets without a grid on screen, so a
 * spreadsheet opens (or is rebuilt) with its finished contents instead of
 * replaying changes into a grid that is still loading.
 *
 * FortuneSheet's ops address a sheet by id and a JSON path inside it
 * (["data", row, col, ...], ["config", "columnlen", "3"], ["name"], ...), plus
 * four structural ops (insertRowCol, deleteRowCol, addSheet, deleteSheet).
 * Cells are kept as a matrix while applying and returned as a cell list.
 */

type Cell = NonNullable<NonNullable<Sheet['data']>[number][number]>;
type Matrix = (Cell | null)[][];
type Working = Sheet & { data: Matrix };

const clone = <T>(v: T): T => (v === undefined ? v : (JSON.parse(JSON.stringify(v)) as T));

function toMatrix(s: Sheet): Matrix {
  if (s.data) return clone(s.data) as Matrix;
  const m: Matrix = [];
  for (const { r, c, v } of s.celldata ?? []) {
    while (m.length <= r) m.push([]);
    m[r]![c] = clone(v) as Cell;
  }
  return m;
}

function setPath(target: Record<string, unknown>, path: (string | number)[], value: unknown) {
  let obj: Record<string | number, unknown> = target;
  for (let i = 0; i < path.length - 1; i++) {
    const k = path[i]!;
    if (obj[k] === null || typeof obj[k] !== 'object')
      obj[k] = typeof path[i + 1] === 'number' ? [] : {};
    obj = obj[k] as Record<string | number, unknown>;
  }
  obj[path[path.length - 1]!] = clone(value);
}

function removePath(target: Record<string, unknown>, path: (string | number)[]) {
  let obj: Record<string | number, unknown> | undefined = target;
  for (let i = 0; i < path.length - 1 && obj; i++) obj = obj[path[i]!] as typeof obj;
  if (!obj) return;
  const last = path[path.length - 1]!;
  if (Array.isArray(obj) && typeof last === 'number' && path[0] === 'data' && path.length === 3)
    obj[last] = null;
  else delete obj[last];
}

/** Insert or delete rows or columns in a matrix (merges and row heights are left to the grid). */
function rowCol(
  s: Working,
  v: {
    type?: string;
    index?: number;
    count?: number;
    direction?: string;
    start?: number;
    end?: number;
  },
  insert: boolean,
) {
  const isRow = v.type === 'row';
  if (insert) {
    const count = v.count ?? 1;
    const at = (v.index ?? 0) + (v.direction === 'rightbottom' ? 1 : 0);
    if (isRow) s.data.splice(at, 0, ...Array.from({ length: count }, () => [] as (Cell | null)[]));
    else
      s.data.forEach(
        (row) => row && row.splice(at, 0, ...Array.from({ length: count }, () => null)),
      );
    if (isRow && s.row) s.row += count;
    if (!isRow && s.column) s.column += count;
  } else {
    const start = v.start ?? v.index ?? 0;
    const end = v.end ?? start;
    const count = end - start + 1;
    if (isRow) s.data.splice(start, count);
    else s.data.forEach((row) => row && row.splice(start, count));
  }
}

export function applyEntries(base: Sheet[], batches: Op[][]): Sheet[] {
  let sheets: Working[] = base.map((s) => ({
    ...clone(s),
    data: toMatrix(s),
    celldata: undefined,
  }));
  for (const ops of batches) {
    for (const o of ops) {
      try {
        if (o.op === 'addSheet') {
          const v = o.value as Sheet;
          sheets.push({ ...clone(v), data: toMatrix(v), celldata: undefined });
          continue;
        }
        if (o.op === 'deleteSheet') {
          const id = (o.value as { id?: string } | undefined)?.id ?? o.id;
          sheets = sheets.filter((s) => s.id !== id);
          continue;
        }
        const s = sheets.find((x) => x.id === o.id) ?? (o.id ? undefined : sheets[0]);
        if (!s) continue;
        if (o.op === 'insertRowCol' || o.op === 'deleteRowCol') {
          rowCol(s, (o.value ?? {}) as Parameters<typeof rowCol>[1], o.op === 'insertRowCol');
          continue;
        }
        if (!o.path.length) continue;
        if (o.op === 'remove') removePath(s as unknown as Record<string, unknown>, o.path);
        else setPath(s as unknown as Record<string, unknown>, o.path, o.value);
      } catch {
        // one malformed op never stops the rest
      }
    }
  }
  return sheets.map(({ data, ...rest }) => {
    const celldata: NonNullable<Sheet['celldata']> = [];
    data.forEach((row, r) => row?.forEach((v, c) => v && celldata.push({ r, c, v })));
    return { ...rest, celldata, calcChain: undefined };
  });
}

/**
 * The collab service refuses any single change over 256 KB (and a document
 * over 5 MB), so a large starting sheet (an imported dataset) is shared as a
 * starting entry plus further change batches, each well under the limit.
 * Rows past the overall budget are left out; `rowsKept` says how many data
 * rows (after the header row) made it in.
 */
export const BATCH_CHARS = 150_000;
export const IMPORT_CHARS = 3_000_000;
export function splitSheet(
  sheet: Sheet,
  batchChars = BATCH_CHARS,
  totalChars = IMPORT_CHARS,
): { first: Sheet; batches: Op[][]; rowsKept: number; rowsLeftOut: number } {
  const cells = [...(sheet.celldata ?? [])].sort((a, b) => a.r - b.r || a.c - b.c);
  const size = (x: unknown) => JSON.stringify(x).length;
  const { celldata: _all, ...shell } = sheet;
  let used = size(shell);
  let firstUsed = used;
  const firstCells: NonNullable<Sheet['celldata']> = [];
  const batches: Op[][] = [];
  let batch: Op[] = [];
  let batchUsed = 0;
  let lastRow = -1;
  let cut = Number.POSITIVE_INFINITY;
  let i = 0;
  // A row goes in whole or not at all.
  while (i < cells.length) {
    const r = cells[i]!.r;
    let j = i;
    while (j < cells.length && cells[j]!.r === r) j++;
    const row = cells.slice(i, j);
    const rowChars = row.reduce((t, x) => t + size(x) + 40, 0);
    if (used + rowChars > totalChars) {
      cut = r;
      break;
    }
    used += rowChars;
    if (!batches.length && !batch.length && firstUsed + rowChars <= batchChars) {
      firstCells.push(...row);
      firstUsed += rowChars;
    } else {
      if (batchUsed + rowChars > batchChars && batch.length) {
        batches.push(batch);
        batch = [];
        batchUsed = 0;
      }
      for (const x of row)
        batch.push({ op: 'replace', id: sheet.id, path: ['data', x.r, x.c], value: x.v } as Op);
      batchUsed += rowChars;
    }
    lastRow = r;
    i = j;
  }
  if (batch.length) batches.push(batch);
  const dataRows = new Set(cells.filter((x) => x.r > 0).map((x) => x.r));
  const kept = [...dataRows].filter((r) => r <= lastRow && r < cut).length;
  return {
    first: { ...shell, celldata: firstCells } as Sheet,
    batches,
    rowsKept: kept,
    rowsLeftOut: dataRows.size - kept,
  };
}
