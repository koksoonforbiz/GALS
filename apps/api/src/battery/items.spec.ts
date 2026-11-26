import type { SheetRow } from './xlsx';
import { parseItems, leakageWarnings, ITEM_COLUMNS } from './items';
import { placeholderBank, blueprintCoverage, blueprintCells } from './blueprint';
import type { KcLevel } from './kc-map';

const kcLevels = new Map<string, KcLevel>([
  ...[
    'S1.K4',
    'S1.K5',
    'S2.K4',
    'S2.K9',
    'S3.K2',
    'S3.K3',
    'S3.K6',
    'S4.K4',
    'S4.K6',
    'S4.K7',
    'S4.K8',
    'S5.K7',
    'S5.K9',
    'S6.K8',
    'S7.K2',
    'S7.K3',
    'S7.K6',
    'S8.K1',
    'S8.K5',
    'S8.K6',
  ].map((k) => [k, 'TARGET'] as [string, KcLevel]),
  ...['P.K1', 'P.K2', 'P.K3', 'P.K5', 'P.K6', 'P.K7', 'P.K9'].map(
    (k) => [k, 'PREREQUISITE'] as [string, KcLevel],
  ),
]);

const base = (over: Record<string, string> = {}): SheetRow =>
  ({
    ...Object.fromEntries(ITEM_COLUMNS.map((c) => [c, ''])),
    item_id: 'X-1',
    form: 'A',
    isomorph_set: '1',
    kc_ids: 'S2.K9',
    kc_role: 'target',
    solo_level: 'Multistructural',
    format: 'SELECT',
    stem: 'Which revision is shortest and adequate?',
    options: 'A. one\nB. two\nC. three\nD. four',
    key: 'C',
    t_near: 'no',
    model_dependent: 'No',
    status: 'DRAFT',
    version: '1',
    __row: '2',
    ...over,
  }) as SheetRow;

const parse = (rows: SheetRow[]) => parseItems(rows, { kcLevels });

describe('item bank import', () => {
  it('parses every format', () => {
    const r = parse([
      base(),
      base({
        item_id: 'V',
        format: 'VERIFY',
        options: 'A. r1\nB. r2\nC. r3\nD. r4',
        key: 'Not correct; B',
      }),
      base({
        item_id: 'Q',
        format: 'SEQUENCE',
        options: 'A. s1\nB. s2\nC. s3\nD. s4\nE. s5',
        key: 'C, A, E, D, B',
      }),
      base({
        item_id: 'F',
        format: 'FIX',
        options: 'maxChars: 1200',
        key: '',
        rubric: '0: none\n1: some\n2: most\n3: all',
        solo_level: 'Relational',
      }),
      base({
        item_id: 'T',
        form: 'T1',
        format: 'SCENARIO',
        t_near: 'yes',
        kc_ids: 'S2.K4; S2.K9',
        family: 'F01',
        options: '1A. a\n1B. b\n1C. c\n2A. x\n2B. y\n2C. z\n2D. w',
        key: '1B; 2D',
      }),
    ]);
    expect(r.errors).toEqual([]);
    const [s, v, q, f, t] = r.items;
    expect(s!.answerKey).toEqual({ option: 'C' });
    expect(v!.answerKey).toEqual({ verdict: 'NOT_CORRECT', reason: 'B' });
    expect(v!.options).toMatchObject({ verdicts: [{ id: 'CORRECT' }, { id: 'NOT_CORRECT' }] });
    expect(q!.answerKey).toEqual({ order: ['C', 'A', 'E', 'D', 'B'] });
    expect(f!).toMatchObject({
      answerKey: null,
      options: { maxChars: 1200 },
      rubric: { '3': 'all' },
    });
    expect(t!).toMatchObject({ tNear: true, family: 'F01', answerKey: { tier1: 'B', tier2: 'D' } });
    expect(t!.kcCodes).toEqual(['S2.K4', 'S2.K9']);
  });

  it('refuses no KC, more than 3 KCs and an unknown KC', () => {
    const r = parse([
      base({ item_id: 'a', kc_ids: '' }),
      base({ item_id: 'b', kc_ids: 'S2.K4; S2.K9; S1.K4; S3.K6' }),
      base({ item_id: 'c', kc_ids: 'S9.K1' }),
    ]);
    expect(r.errors.join('\n')).toMatch(/\(a\): no KC/);
    expect(r.errors.join('\n')).toMatch(/\(b\): 4 KCs \(at most 3\)/);
    expect(r.errors.join('\n')).toMatch(/\(c\): unknown KC S9\.K1/);
  });

  it('refuses a prerequisite KC combined with a target KC', () => {
    const r = parse([base({ kc_ids: 'P.K1; S6.K8', kc_role: 'prerequisite' })]);
    expect(r.errors.join('\n')).toMatch(/prerequisite KC must be the only KC/);
  });

  it('refuses kc_role that does not match the KC, and prerequisites outside A/B', () => {
    const r = parse([
      base({ item_id: 'a', kc_ids: 'P.K1', kc_role: 'target' }),
      base({ item_id: 'b', kc_ids: 'P.K1', kc_role: 'prerequisite', form: 'C' }),
    ]);
    expect(r.errors.join('\n')).toMatch(/\(a\): kc_role TARGET but the KC is a prerequisite/);
    expect(r.errors.join('\n')).toMatch(/\(b\): prerequisite items exist in forms A and B only/);
  });

  it('refuses keys that do not fit the format', () => {
    const r = parse([
      base({ item_id: 'a', key: 'E' }),
      base({ item_id: 'b', options: 'A. one\nB. two\nC. three' }),
      base({ item_id: 'c', format: 'VERIFY', options: 'A. r\nB. r\nC. r\nD. r', key: 'B' }),
      base({ item_id: 'd', format: 'SEQUENCE', options: 'A. s\nB. s\nC. s\nD. s', key: 'C, A, B' }),
      base({
        item_id: 'e',
        format: 'SEQUENCE',
        options: 'A. s\nB. s\nC. s\nD. s',
        key: 'A, B, C, D',
      }),
      base({ item_id: 'f', format: 'FIX', options: '', key: 'B', rubric: '0: x\n1: y\n2: z' }),
    ]);
    const all = r.errors.join('\n');
    expect(all).toMatch(/\(a\): SELECT key "E" is not one of the options/);
    expect(all).toMatch(/\(b\): SELECT needs 4 options/);
    expect(all).toMatch(/\(c\): VERIFY key "B" must be/);
    expect(all).toMatch(/\(d\): SEQUENCE key "C, A, B" must order every step once/);
    expect(all).toMatch(/\(e\): SEQUENCE steps are shown in the correct order already/);
    expect(all).toMatch(/\(f\): FIX items have no key/);
    expect(all).toMatch(/\(f\): FIX needs an anchored rubric/);
  });

  it('keeps SCENARIO for T-near and T-near in T1/T2', () => {
    const r = parse([
      base({
        item_id: 'a',
        format: 'SCENARIO',
        options: '1A. a\n1B. b\n2A. x\n2B. y',
        key: '1A; 2B',
      }),
      base({ item_id: 'b', t_near: 'yes', form: 'A' }),
    ]);
    expect(r.errors.join('\n')).toMatch(/\(a\): SCENARIO is the T-near format/);
    expect(r.errors.join('\n')).toMatch(/\(b\): T-near items are in forms T1 or T2/);
  });

  it('refuses duplicate (item_id, version) and bad numbers', () => {
    const r = parse([
      base(),
      base({ __row: '3' } as Record<string, string>),
      base({ item_id: 'z', version: '0', est_difficulty: '2' }),
    ]);
    expect(r.errors.join('\n')).toMatch(/duplicate item_id and version X-1@1/);
    expect(r.errors.join('\n')).toMatch(/\(z\): version "0"/);
    expect(r.errors.join('\n')).toMatch(/\(z\): est_difficulty "2"/);
  });

  it('refuses a sheet without the required columns', () => {
    const row = base();
    delete (row as Record<string, string>).rubric;
    expect(parse([row]).errors).toEqual(['missing column "rubric"']);
  });

  it('hashes content but not status', () => {
    const [a] = parse([base()]).items;
    const [b] = parse([base({ status: 'SME_REVIEWED' })]).items;
    const [c] = parse([base({ stem: 'Changed stem' })]).items;
    expect(a!.contentSha256).toBe(b!.contentSha256);
    expect(a!.contentSha256).not.toBe(c!.contentSha256);
  });
});

describe('leakage warnings', () => {
  const exclusions = [
    {
      session: 'S2',
      slideType: 'MCQ',
      item: 'MCQ',
      text: 'A product-description prompt carries a 400-word voice guide, twelve banned words, three tone adjectives',
    },
    {
      session: 'All',
      slideType: 'Named scenarios',
      item: 'x',
      text: 'LexBot; Northgate Public Library; Priya; bookshop problem (18 units, 14 copies)',
    },
  ];
  it('flags an 8-word overlap and a named scenario', () => {
    const w = leakageWarnings(
      'Your product-description prompt carries a 400-word voice guide, twelve banned words. Priya asks…',
      exclusions,
    );
    expect(w.some((x) => x.startsWith('shares "'))).toBe(true);
    expect(w).toContain('uses the course\'s named scenario "Priya"');
    expect(w.join()).not.toMatch(/LexBot/);
  });
  it('stays quiet on fresh text', () => {
    expect(leakageWarnings('A team lead asks an assistant to draft a rota.', exclusions)).toEqual(
      [],
    );
  });
});

describe('blueprint and placeholder bank', () => {
  it('has 146 cells (90 target, 42 prerequisite, 14 T-near) and a placeholder bank that imports cleanly', () => {
    const cells = blueprintCells();
    expect(cells).toHaveLength(146);
    const r = parse(placeholderBank());
    expect(r.errors).toEqual([]);
    expect(r.items).toHaveLength(146);
    expect(r.items.filter((i) => i.format === 'FIX')).toHaveLength(3);
    expect(r.items.every((i) => i.stem.startsWith('PLACEHOLDER — not for use'))).toBe(true);
    expect(blueprintCoverage(r.items)).toMatchObject({
      cells: 146,
      filled: 146,
      missing: [],
      formatMismatch: [],
    });
  });
});
