import type { Cell, Sheet } from '@fortune-sheet/core';
import { ERROR_REF, Parser } from '@fortune-sheet/formula-parser';
import type { CellRange } from './sheetChartData';

/**
 * Formula results for a spreadsheet rebuilt without a grid (a chart linked
 * into a document). The shared change list carries what members typed, not
 * the results their grids recalculated, so a formula cell's stored result can
 * predate later edits. Here every formula a chart reads is worked out again
 * with FortuneSheet's own formula parser (the engine the grid uses), each
 * referenced formula first (memoised; a circular reference gives #REF!).
 *
 * The parser is not re-entrant (one lexer per instance), so each level of
 * nested formula gets its own instance.
 */

type Matrix = Array<Array<Cell | null> | undefined>;

const MAX_DEPTH = 64;
const MAX_RANGE_CELLS = 200_000;

export function withFormulaResults(
  sheets: Sheet[],
  sheetId: string,
  range: CellRange,
): Sheet | null {
  const byId = new Map(sheets.map((s) => [s.id, s]));
  const byName = new Map(sheets.map((s) => [s.name, s]));
  const target = byId.get(sheetId);
  if (!target) return null;
  const matrixOf = (s: Sheet): Matrix => {
    if (s.data) return s.data as Matrix;
    const m: Matrix = [];
    for (const { r, c, v } of s.celldata ?? []) (m[r] ??= [])[c] = v;
    return m;
  };
  const matrices = new Map<string, Matrix>();
  const cells = (id: string) => {
    let m = matrices.get(id);
    if (!m) {
      const s = byId.get(id);
      m = s ? matrixOf(s) : [];
      matrices.set(id, m);
    }
    return m;
  };

  const memo = new Map<string, unknown>();
  const busy = new Set<string>();
  const parsers: Parser[] = [];
  let depth = 0;

  const raw = (cell: Cell | null | undefined): unknown => {
    if (!cell) return null;
    if (cell.ct?.t === 'n' || typeof cell.v === 'number') {
      const n = Number(cell.v);
      return Number.isFinite(n) ? n : cell.v;
    }
    return cell.v ?? null;
  };

  const value = (id: string, r: number, c: number): unknown => {
    const cell = cells(id)[r]?.[c];
    if (!cell?.f) return raw(cell);
    const key = `${id}:${r}:${c}`;
    if (memo.has(key)) return memo.get(key);
    if (busy.has(key) || depth >= MAX_DEPTH) return '#REF!';
    busy.add(key);
    depth++;
    try {
      const parser = (parsers[depth] ??= makeParser());
      const formula = String(cell.f).replace(/^=/, '');
      const out = parser.parse(formula, { sheetId: id });
      let result: unknown = out.error ?? out.result;
      if (result instanceof Date) result = result.toString();
      memo.set(key, result);
      return result;
    } catch {
      memo.set(key, '#ERROR!');
      return '#ERROR!';
    } finally {
      depth--;
      busy.delete(key);
    }
  };

  const sheetFor = (name: string | null | undefined, fallback?: string) => {
    const id = name ? byName.get(name)?.id : fallback;
    if (!id) throw Error(ERROR_REF);
    return id;
  };

  function makeParser(): Parser {
    const p = new Parser();
    p.on('callCellValue', (coord, options, done) => {
      done(value(sheetFor(coord.sheetName, options.sheetId), coord.row.index, coord.column.index));
    });
    p.on('callRangeValue', (start, end, options, done) => {
      const id = sheetFor(start.sheetName, options.sheetId);
      const m = cells(id);
      let r0 = start.row.index;
      let r1 = end.row.index;
      let c0 = start.column.index;
      let c1 = end.column.index;
      // Whole columns (A:A) or rows (1:1).
      if (r0 === -1 || r1 === -1) {
        r0 = 0;
        r1 = Math.max(0, m.length - 1);
      }
      if (c0 === -1 || c1 === -1) {
        c0 = 0;
        c1 = Math.max(0, ...m.map((row) => (row ? row.length - 1 : 0)));
      }
      if ((r1 - r0 + 1) * (c1 - c0 + 1) > MAX_RANGE_CELLS) throw Error(ERROR_REF);
      const out: unknown[][] = [];
      for (let r = r0; r <= r1; r++) {
        const row: unknown[] = [];
        for (let c = c0; c <= c1; c++) row.push(value(id, r, c));
        out.push(row);
      }
      done(out);
    });
    return p;
  }

  // A copy of the target sheet whose formula cells in the range carry fresh results.
  const source = cells(sheetId);
  const data: Matrix = source.slice();
  for (let r = range.r0; r <= range.r1; r++) {
    const row = source[r];
    if (!row) continue;
    let copy: Array<Cell | null> | null = null;
    for (let c = range.c0; c <= range.c1; c++) {
      const cell = row[c];
      if (!cell?.f) continue;
      const v = value(sheetId, r, c);
      copy ??= row.slice();
      copy[c] = {
        ...cell,
        v: v as Cell['v'],
        m: v === null || v === undefined ? '' : String(v),
      };
    }
    if (copy) data[r] = copy;
  }
  return { ...target, data: data as Sheet['data'], celldata: undefined };
}
