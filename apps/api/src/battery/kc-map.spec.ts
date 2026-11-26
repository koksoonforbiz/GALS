import * as path from 'path';
import { readWorkbook, sheetRows, type SheetRow } from './xlsx';
import { parseKcMap, parseMisconceptions, longestNecessaryChain } from './kc-map';

const WORKBOOK = path.resolve(__dirname, '../../../../docs/assessment/KC_map_v0.xlsx');

const kc = (row: number, id: string, edges = '—', extra: Record<string, string> = {}): SheetRow =>
  ({
    'KC ID': id,
    Level: id.startsWith('P.') ? 'Prerequisite' : 'Target',
    Session: id.startsWith('P.') ? 'Prerequisite' : id.slice(0, 2),
    Priority: 'Core',
    'KC statement': `statement ${id}`,
    Type: 'Conceptual',
    'Target SOLO depth': 'Relational',
    'Prerequisite edges (N = necessary, H = helpful)': edges,
    'Common misconceptions [source]': '1. one [slide]\n2. two [drafted]',
    'Model-dependent?': 'No',
    __row: String(row),
    ...extra,
  }) as SheetRow;

const edge = (row: number, k: string, p: string, s = 'Necessary'): SheetRow =>
  ({ KC: k, 'Prerequisite KC': p, 'Proposed edge': s, __row: String(row) }) as SheetRow;

describe('KC map import (real workbook)', () => {
  it('loads 84 KCs and 131 edges, acyclic, necessary chain 4 edges', async () => {
    const wb = await readWorkbook(WORKBOOK);
    const r = parseKcMap({
      kcRows: sheetRows(wb, 'KC map'),
      edgeRows: sheetRows(wb, 'Edges'),
      exclusionRows: sheetRows(wb, 'Exclusion list'),
    });
    expect(r.errors).toEqual([]);
    expect(r.report).toMatchObject({
      kcs: 84,
      targets: 73,
      prerequisites: 11,
      byPriority: { CORE: 47, STANDARD: 34, SUPPORTING: 3 },
      edges: 131,
      necessary: 68,
      helpful: 63,
      acyclic: true,
      smeRatingsFilled: 0,
    });
    expect(r.report.longestNecessaryChain.edges).toBe(4);
    expect(r.report.longestNecessaryChain.chains).toContainEqual([
      'S8.K7',
      'S8.K5',
      'S5.K5',
      'S5.K4',
      'P.K5',
    ]);
    expect(r.exclusions.length).toBe(96);
    const s1k4 = r.kcs.find((k) => k.kcCode === 'S1.K4')!;
    expect(s1k4).toMatchObject({
      level: 'TARGET',
      session: 1,
      priority: 'CORE',
      modelDependent: 'LOW',
    });
    expect(s1k4.misconceptions).toHaveLength(3);
    expect(s1k4.misconceptions[0]!.source).toBe('drafted');
    // Stable ids are kept as in the workbook.
    expect(r.kcs.map((k) => k.kcCode)).toContain('P.K11');
  });
});

describe('KC map import (rejections)', () => {
  it('accepts a small valid map', () => {
    const r = parseKcMap({
      kcRows: [kc(2, 'P.K1'), kc(3, 'S1.K1', 'P.K1 (N)')],
      edgeRows: [edge(2, 'S1.K1', 'P.K1')],
    });
    expect(r.errors).toEqual([]);
  });

  it('refuses a duplicate id and a malformed id', () => {
    const r = parseKcMap({ kcRows: [kc(2, 'P.K1'), kc(3, 'P.K1'), kc(4, 'X.1')], edgeRows: [] });
    expect(r.errors.join('\n')).toMatch(/duplicate KC id P\.K1/);
    expect(r.errors.join('\n')).toMatch(/malformed KC id "X\.1"/);
  });

  it('refuses an edge to an unknown KC', () => {
    const r = parseKcMap({
      kcRows: [kc(2, 'S1.K1', 'P.K9 (N)')],
      edgeRows: [edge(2, 'S1.K1', 'P.K9')],
    });
    expect(r.errors.join('\n')).toMatch(/unknown prerequisite "P\.K9"/);
  });

  it('refuses a KC map edge list that disagrees with the Edges sheet', () => {
    const r = parseKcMap({
      kcRows: [kc(2, 'P.K1'), kc(3, 'S1.K1', 'P.K1 (H)')],
      edgeRows: [edge(2, 'S1.K1', 'P.K1', 'Necessary')],
    });
    expect(r.errors.join('\n')).toMatch(/in KC map but not in Edges sheet/);
  });

  it('refuses a cycle', () => {
    const r = parseKcMap({
      kcRows: [kc(2, 'S1.K1', 'S1.K2 (H)'), kc(3, 'S1.K2', 'S1.K1 (H)')],
      edgeRows: [edge(2, 'S1.K1', 'S1.K2', 'Helpful'), edge(3, 'S1.K2', 'S1.K1', 'Helpful')],
    });
    expect(r.errors).toContain('the prerequisite graph has a cycle');
  });

  it('refuses a necessary chain longer than the limit, not a helpful one', () => {
    const ids = ['P.K1', 'S1.K1', 'S1.K2', 'S1.K3', 'S1.K4', 'S1.K5'];
    const rows = ids.map((id, i) => kc(i + 2, id, i ? `${ids[i - 1]} (N)` : '—'));
    const edges = ids.slice(1).map((id, i) => edge(i + 2, id, ids[i]!));
    const r = parseKcMap({ kcRows: rows, edgeRows: edges, maxDepth: 4 });
    expect(r.errors.join('\n')).toMatch(/longest chain of necessary edges is 5 edges \(limit 4\)/);

    const helpful = ids.map((id, i) => kc(i + 2, id, i ? `${ids[i - 1]} (H)` : '—'));
    const hEdges = ids.slice(1).map((id, i) => edge(i + 2, id, ids[i]!, 'Helpful'));
    expect(parseKcMap({ kcRows: helpful, edgeRows: hEdges, maxDepth: 4 }).errors).toEqual([]);
  });

  it('refuses unknown attribute values', () => {
    const r = parseKcMap({
      kcRows: [kc(2, 'S1.K1', '—', { Priority: 'Important', 'Model-dependent?': 'Maybe' })],
      edgeRows: [],
    });
    expect(r.errors.join('\n')).toMatch(/unknown priority "Important"/);
    expect(r.errors.join('\n')).toMatch(/unknown model-dependent flag "Maybe"/);
  });
});

describe('helpers', () => {
  it('splits misconceptions with sources', () => {
    expect(parseMisconceptions('1. A thing. [slide] / 2. Another, with / slash. [theory]')).toEqual(
      [
        { text: 'A thing.', source: 'slide' },
        { text: 'Another, with / slash.', source: 'theory' },
      ],
    );
    expect(parseMisconceptions('—')).toEqual([]);
  });

  it('finds every longest chain', () => {
    const e = (k: string, p: string) => ({
      kc: k,
      prerequisite: p,
      strength: 'NECESSARY' as const,
      sme1Rating: null,
      sme2Rating: null,
      notes: null,
    });
    const r = longestNecessaryChain([e('C', 'B'), e('B', 'A'), e('C', 'D'), e('D', 'A')]);
    expect(r.edges).toBe(2);
    expect(r.chains).toEqual(
      expect.arrayContaining([
        ['C', 'B', 'A'],
        ['C', 'D', 'A'],
      ]),
    );
  });
});
