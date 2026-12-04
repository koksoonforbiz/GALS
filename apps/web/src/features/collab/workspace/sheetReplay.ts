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
