/**
 * Group spreadsheets: applying FortuneSheet change batches without a grid
 * (sheetReplay.ts), used when a spreadsheet opens or is rebuilt.
 *
 *   pnpm exec playwright test e2e/collab-sheet.unit.spec.ts
 */
import { test, expect } from '@playwright/test';
import type { Op, Sheet } from '@fortune-sheet/core';
import { applyEntries } from '../apps/web/src/features/collab/workspace/sheetReplay';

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
