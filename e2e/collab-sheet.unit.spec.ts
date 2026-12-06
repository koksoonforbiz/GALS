/**
 * Group spreadsheets: applying FortuneSheet change batches without a grid
 * (sheetReplay.ts), used when a spreadsheet opens or is rebuilt; sharing a
 * large sheet in parts; chart data read from cells (sheetChartData.ts).
 *
 *   pnpm exec playwright test e2e/collab-sheet.unit.spec.ts
 */
import { test, expect } from '@playwright/test';
import type { Op, Sheet } from '@fortune-sheet/core';
import { applyEntries, splitSheet } from '../apps/web/src/features/collab/workspace/sheetReplay';
import {
  chartData,
  colName,
  guessOptions,
  niceTicks,
  parseA1,
  rangeToA1,
  usedRange,
} from '../apps/web/src/features/collab/workspace/sheetChartData';

const base = (): Sheet[] => [
  {
    id: 's1',
    name: 'Sheet1',
    order: 0,
    celldata: [{ r: 0, c: 0, v: { v: 'Revenue', m: 'Revenue' } }],
  },
];
const cells = (s: Sheet) =>
  Object.fromEntries((s.celldata ?? []).map(({ r, c, v }) => [`${r},${c}`, v?.v ?? v?.f]));

test('cell edits, partial edits and removals', () => {
  const ops: Op[][] = [
    [{ op: 'replace', id: 's1', path: ['data', 1, 0], value: { v: 120, m: '120' } }],
    [{ op: 'replace', id: 's1', path: ['data', 2, 0], value: { v: 80, m: '80' } }],
    [{ op: 'replace', id: 's1', path: ['data', 3, 0], value: { f: '=SUM(A2:A3)', v: 200 } }],
    [{ op: 'replace', id: 's1', path: ['data', 1, 0, 'v'], value: 150 }],
    [{ op: 'replace', id: 's1', path: ['data', 2, 0], value: null }],
  ];
  const [s] = applyEntries(base(), ops);
  expect(cells(s!)).toEqual({ '0,0': 'Revenue', '1,0': 150, '3,0': 200 });
  expect(s!.celldata!.find((x) => x.r === 3)!.v!.f).toBe('=SUM(A2:A3)');
});

test('rows and columns shift the cells; settings and sheets', () => {
  const ops: Op[][] = [
    [{ op: 'replace', id: 's1', path: ['data', 1, 1], value: { v: 'x' } }],
    [
      {
        op: 'insertRowCol',
        id: 's1',
        path: [],
        value: { type: 'row', index: 0, count: 1, direction: 'lefttop', id: 's1' },
      },
    ],
    [
      {
        op: 'insertRowCol',
        id: 's1',
        path: [],
        value: { type: 'column', index: 0, count: 2, direction: 'rightbottom', id: 's1' },
      },
    ],
    [{ op: 'replace', id: 's1', path: ['config', 'columnlen', '3'], value: 120 }],
    [{ op: 'replace', id: 's1', path: ['name'], value: 'Budget' }],
    [
      {
        op: 'addSheet',
        path: [],
        value: { id: 's2', name: 'Notes', celldata: [{ r: 0, c: 0, v: { v: 'n' } }] },
      },
    ],
  ];
  const sheets = applyEntries(base(), ops);
  expect(sheets.map((s) => s.name)).toEqual(['Budget', 'Notes']);
  // A1 moved down one row; columns inserted after column A shift column B right by two.
  expect(cells(sheets[0]!)).toEqual({ '1,0': 'Revenue', '2,3': 'x' });
  expect(sheets[0]!.config?.columnlen?.['3']).toBe(120);
  const deleted = applyEntries(sheets, [
    [
      {
        op: 'deleteRowCol',
        id: 's1',
        path: [],
        value: { type: 'row', start: 0, end: 0, id: 's1' },
      },
    ],
    [{ op: 'deleteSheet', id: 's2', path: [], value: { id: 's2' } }],
  ]);
  expect(deleted.map((s) => s.name)).toEqual(['Budget']);
  expect(cells(deleted[0]!)).toEqual({ '0,0': 'Revenue', '1,3': 'x' });
});

test('the input sheets are not changed', () => {
  const b = base();
  applyEntries(b, [[{ op: 'replace', id: 's1', path: ['data', 0, 0], value: { v: 'changed' } }]]);
  expect(b[0]!.celldata![0]!.v!.v).toBe('Revenue');
});

// ---------------------------------------------------------------------------
// Charts (sheetChartData.ts) and sharing a large sheet in parts (splitSheet).

/** A sheet from rows of values (numbers stay numbers; '=' marks a formula with its result). */
function sheetOf(rows: Array<Array<string | number | null>>): Sheet {
  return {
    id: 's1',
    name: 'Sheet1',
    data: rows.map((row) =>
      row.map((v) =>
        v === null
          ? null
          : typeof v === 'number'
            ? { v, m: String(v) }
            : v.startsWith('=')
              ? { f: v.split('|')[0], v: Number(v.split('|')[1]), m: v.split('|')[1] }
              : { v, m: v },
      ),
    ),
  } as Sheet;
}

const sales = sheetOf([
  ['Quarter', 'Revenue', 'Costs', 'Notes'],
  ['Q1', 120, 90, 'ok'],
  ['Q2', 150, '=B3*0.6|90', null],
  ['Q3', null, 70, 'late'],
]);

test('cell addresses', () => {
  expect([colName(0), colName(25), colName(26), colName(701), colName(702)]).toEqual([
    'A',
    'Z',
    'AA',
    'ZZ',
    'AAA',
  ]);
  expect(parseA1('B2:D9')).toEqual({ r0: 1, c0: 1, r1: 8, c1: 3 });
  expect(parseA1('d9:$B$2')).toEqual({ r0: 1, c0: 1, r1: 8, c1: 3 });
  expect(parseA1('Sheet1!A1')).toEqual({ r0: 0, c0: 0, r1: 0, c1: 0 });
  expect(parseA1('A0')).toBeNull();
  expect(parseA1('A1:B2:C3')).toBeNull();
  expect(parseA1('hello')).toBeNull();
  expect(rangeToA1({ r0: 0, c0: 0, r1: 3, c1: 2 })).toBe('A1:C4');
});

test('options are guessed from the range; used range ignores empty cells', () => {
  const range = parseA1('A1:D4')!;
  expect(guessOptions(sales, range)).toEqual({
    headerRow: true,
    labelCol: true,
    seriesIn: 'columns',
  });
  expect(guessOptions(sales, parseA1('B2:C4')!)).toEqual({
    headerRow: false,
    labelCol: false,
    seriesIn: 'columns',
  });
  expect(usedRange(sales)).toEqual(range);
  expect(
    usedRange(
      sheetOf([
        [null, null],
        [null, 5],
      ]),
    ),
  ).toEqual({ r0: 1, c0: 1, r1: 1, c1: 1 });
  expect(usedRange(sheetOf([[null]]))).toBeNull();
});

test('column chart: labels, series names, formula results, blanks; text columns left out', () => {
  const d = chartData(sales, {
    type: 'column',
    range: parseA1('A1:D4')!,
    headerRow: true,
    labelCol: true,
    seriesIn: 'columns',
  });
  expect(d.categories).toEqual(['Q1', 'Q2', 'Q3']);
  expect(d.series).toEqual([
    { name: 'Revenue', values: [120, 150, null] },
    { name: 'Costs', values: [90, 90, 70] },
  ]);
  expect(d.dropped).toBe(0);
});

test('series in rows, no header: generated names', () => {
  const d = chartData(sales, {
    type: 'line',
    range: parseA1('B2:C3')!,
    headerRow: false,
    labelCol: false,
    seriesIn: 'rows',
  });
  expect(d.categories).toEqual(['1', '2']);
  expect(d.series.map((s) => s.name)).toEqual(['Row 2', 'Row 3']);
  expect(d.series[1]!.values).toEqual([150, 90]);
});

test('scatter: first column is x, at most three series', () => {
  const s = sheetOf([
    ['x', 'a', 'b', 'c', 'd'],
    [1, 2, 3, 4, 5],
    [2, 4, 6, 8, 10],
  ]);
  const d = chartData(s, {
    type: 'scatter',
    range: parseA1('A1:E3')!,
    headerRow: true,
    labelCol: false,
    seriesIn: 'columns',
  });
  expect(d.xs).toEqual([1, 2]);
  expect(d.series.map((x) => x.name)).toEqual(['a', 'b', 'c']);
  expect(d.dropped).toBe(1);
});

test('pie: positive values of the first series, the smallest folded into Other past 8', () => {
  const rows: Array<Array<string | number>> = [['Item', 'Votes']];
  for (let i = 1; i <= 10; i++) rows.push([`I${i}`, i]);
  rows.push(['Zero', 0], ['Negative', -3]);
  const d = chartData(sheetOf(rows), {
    type: 'pie',
    range: { r0: 0, c0: 0, r1: rows.length - 1, c1: 1 },
    headerRow: true,
    labelCol: true,
    seriesIn: 'columns',
  });
  expect(d.categories).toEqual(['I4', 'I5', 'I6', 'I7', 'I8', 'I9', 'I10', 'Other']);
  expect(d.series[0]!.values).toEqual([4, 5, 6, 7, 8, 9, 10, 1 + 2 + 3]);
});

test('axis ticks are round and include zero', () => {
  expect(niceTicks(12, 87)).toEqual([0, 20, 40, 60, 80, 100]);
  expect(niceTicks(-30, 45)).toEqual([-40, -20, 0, 20, 40, 60]);
  expect(niceTicks(5, 5)).toEqual([0, 1, 2, 3, 4, 5]);
});

test('a large sheet is shared in parts under the size limit; rows past the budget are left out', () => {
  const celldata: NonNullable<Sheet['celldata']> = [];
  for (let c = 0; c < 10; c++) celldata.push({ r: 0, c, v: { v: `h${c}`, m: `h${c}` } });
  for (let r = 1; r <= 3000; r++)
    for (let c = 0; c < 10; c++) celldata.push({ r, c, v: { v: r * c, m: String(r * c) } });
  const big = { id: 's1', name: 'Data', row: 3020, column: 15, celldata } as Sheet;

  const { first, batches, rowsKept, rowsLeftOut } = splitSheet(big, 50_000, 10_000_000);
  expect(JSON.stringify(first).length).toBeLessThanOrEqual(50_000);
  for (const b of batches) expect(JSON.stringify(b).length).toBeLessThanOrEqual(50_000 + 2_000);
  expect(rowsKept).toBe(3000);
  expect(rowsLeftOut).toBe(0);
  // Applying the parts gives back every cell.
  const [rebuilt] = applyEntries([first], batches);
  expect(cells(rebuilt!)).toEqual(cells(big));

  const capped = splitSheet(big, 50_000, 200_000);
  expect(capped.rowsKept).toBeGreaterThan(100);
  expect(capped.rowsKept + capped.rowsLeftOut).toBe(3000);
  const [part] = applyEntries([capped.first], capped.batches);
  const rowsIn = new Set((part!.celldata ?? []).map((x) => x.r));
  expect(rowsIn.size).toBe(capped.rowsKept + 1); // plus the header row
});
