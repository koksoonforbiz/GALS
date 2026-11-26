import { DEFAULT_BATTERY_CONFIG, kcSession, type BatteryConfig } from '@ats/shared';
import { placeholderBank } from './blueprint';
import { parseItems } from './items';
import type { KcLevel } from './kc-map';
import { buildBlock } from './allocation';
import {
  buildItemList,
  deliverable,
  SamplerError,
  type BankItem,
  type AssignmentLike,
} from './sampler';

const cfg = DEFAULT_BATTERY_CONFIG;
const levels = new Map<string, KcLevel>();
for (const r of placeholderBank())
  for (const k of r.kc_ids!.split(';').map((s) => s.trim()))
    levels.set(k, k.startsWith('P.') ? 'PREREQUISITE' : 'TARGET');

const BANK: BankItem[] = parseItems(placeholderBank(), { kcLevels: levels }).items.map((i, n) => ({
  id: `pk-${n}`,
  itemId: i.itemId,
  version: i.version,
  form: i.form,
  isomorphSet: i.isomorphSet,
  kcCodes: [...i.kcCodes].sort(),
  format: i.format,
  family: i.family,
  tNear: i.tNear,
  status: i.status,
  stem: i.stem,
}));

const assignment = (over: Partial<AssignmentLike> = {}): AssignmentLike => ({
  studentId: 'stu',
  formOrder: 'AB',
  preHalf: ['S1.K4', 'S2.K4', 'S2.K9', 'S5.K7', 'S8.K5'],
  prePrereqs: cfg.prerequisiteKcs,
  seed: 'seed',
  source: 'NEW',
  ...over,
});

describe('item lists', () => {
  it('PRE: 7 prerequisites × sets 1–2 and 5 targets × set 1, all in the first form', () => {
    const l = buildItemList('PRE', assignment(), cfg, BANK);
    expect(l.form).toBe('A');
    expect(l.items).toHaveLength(19);
    expect(l.items.every((p) => p.item.form === 'A')).toBe(true);
    const targets = l.items.filter((p) => !p.item.kcCodes[0]!.startsWith('P.'));
    expect(targets.map((p) => p.item.kcCodes[0]).sort()).toEqual([
      'S1.K4',
      'S2.K4',
      'S2.K9',
      'S5.K7',
      'S8.K5',
    ]);
    expect(targets.every((p) => p.item.isomorphSet === 1)).toBe(true);
    const pre = l.items.filter((p) => p.item.kcCodes[0]!.startsWith('P.'));
    expect(pre).toHaveLength(14);
    expect(new Set(pre.map((p) => p.item.isomorphSet))).toEqual(new Set([1, 2]));
    // FIXED order: prerequisites (config order, then set), then targets.
    expect(l.items[0]!.cell).toBe('P.K1 A set 1');
    expect(l.items[1]!.cell).toBe('P.K1 A set 2');
    expect(l.items[14]!.cell).toBe('S1.K4 A set 1');
    expect(l.orderMode).toBe('FIXED');
  });

  it('PRE with one item per prerequisite (D2 fallback): 12 items', () => {
    expect(
      buildItemList('PRE', assignment(), { ...cfg, prePrereqItems: 1 }, BANK).items,
    ).toHaveLength(12);
  });

  it('POST_IMMEDIATE: every target × sets 1–2 of the other form, one FIX', () => {
    const l = buildItemList('POST_IMMEDIATE', assignment({ formOrder: 'BA' }), cfg, BANK);
    expect(l.form).toBe('A');
    expect(l.items).toHaveLength(20);
    expect(l.items.every((p) => p.item.form === 'A' && p.item.isomorphSet <= 2)).toBe(true);
    expect(l.items.filter((p) => p.item.format === 'FIX')).toHaveLength(1);
    expect(l.maxScore).toBe(18 * 1 + 2 + 3); // 18 one-point items, a SEQUENCE (2), a FIX (3)
  });

  it('R_DELAYED: form C, every target × set 3 plus set 2 for the three extra KCs', () => {
    const l = buildItemList('R_DELAYED', assignment(), cfg, BANK);
    expect(l.form).toBe('C');
    expect(l.items).toHaveLength(13);
    expect(
      l.items
        .filter((p) => p.item.isomorphSet === 2)
        .map((p) => p.item.kcCodes[0])
        .sort(),
    ).toEqual(['S2.K4', 'S6.K8', 'S7.K2']);
    expect(l.items.some((p) => p.item.format === 'FIX')).toBe(false);
  });

  it('T_NEAR: 6 scenarios from T1, reserve family F14 left out', () => {
    const l = buildItemList('T_NEAR', assignment(), cfg, BANK);
    expect(l.form).toBe('T1');
    expect(l.items.map((p) => p.item.family)).toEqual(['F01', 'F03', 'F05', 'F07', 'F10', 'F13']);
  });

  it('learners who kept the old pre-test get no PRE', () => {
    expect(() => buildItemList('PRE', assignment({ source: 'LEGACY_PRE' }), cfg, BANK)).toThrow(
      SamplerError,
    );
  });

  it('no item on both PRE and POST_IMMEDIATE, over 1,000 allocated learners', () => {
    let n = 0;
    for (let s = 0; n < 1000; s++)
      for (const e of buildBlock(cfg, `b-${s}`).entries) {
        const a = assignment({ studentId: `s${n++}`, ...e });
        const pre = new Set(buildItemList('PRE', a, cfg, BANK).items.map((p) => p.item.id));
        const post = buildItemList('POST_IMMEDIATE', a, cfg, BANK).items.map((p) => p.item.id);
        expect(post.some((id) => pre.has(id))).toBe(false);
        // The half meets the constraints for every allocated learner.
        expect(a.preHalf.filter((k) => kcSession(k) <= 4)).toHaveLength(3);
      }
  });
});

describe('order', () => {
  it('SHUFFLED is a seeded permutation, the same for the same learner and occasion', () => {
    const c: BatteryConfig = { ...cfg, itemOrder: 'SHUFFLED' };
    const a = buildItemList('POST_IMMEDIATE', assignment(), c, BANK);
    const b = buildItemList('POST_IMMEDIATE', assignment(), c, BANK);
    const fixed = buildItemList('POST_IMMEDIATE', assignment(), cfg, BANK);
    expect(a.items.map((p) => p.item.id)).toEqual(b.items.map((p) => p.item.id));
    expect([...a.items.map((p) => p.item.id)].sort()).toEqual(
      [...fixed.items.map((p) => p.item.id)].sort(),
    );
    expect(a.items.map((p) => p.item.id)).not.toEqual(fixed.items.map((p) => p.item.id));
    expect(a.orderSeed).toBe('seed:stu:POST_IMMEDIATE');
    const other = buildItemList('POST_IMMEDIATE', assignment({ studentId: 'other' }), c, BANK);
    expect(other.items.map((p) => p.item.id)).not.toEqual(a.items.map((p) => p.item.id));
  });
});

describe('bank problems', () => {
  it('names every missing cell', () => {
    const bank = BANK.filter((b) => !(b.kcCodes[0] === 'S6.K8' && b.form === 'B'));
    try {
      buildItemList('POST_IMMEDIATE', assignment(), cfg, bank);
      fail('expected ITEMS_MISSING');
    } catch (e) {
      expect(e).toMatchObject({
        code: 'ITEMS_MISSING',
        detail: ['S6.K8 B set 1', 'S6.K8 B set 2'],
      });
    }
  });

  it('refuses two different items for one cell', () => {
    const dup = { ...BANK.find((b) => b.itemId === 'PH-S1.K4-B-1')!, id: 'x', itemId: 'OTHER' };
    expect(() => buildItemList('POST_IMMEDIATE', assignment(), cfg, [...BANK, dup])).toThrow(
      /ITEMS_AMBIGUOUS/,
    );
  });

  it('delivers the newest deliverable version, never RETIRED', () => {
    const v1 = BANK.find((b) => b.itemId === 'PH-S1.K4-B-1')!;
    const v2 = { ...v1, id: 'v2', version: 2 };
    const v3 = { ...v1, id: 'v3', version: 3, status: 'RETIRED' };
    const pool = deliverable([...BANK, v2, v3], cfg);
    expect(pool.find((b) => b.itemId === v1.itemId)!.id).toBe('v2');
    const onlyReviewed = deliverable(BANK, { ...cfg, deliverStatuses: ['SME_REVIEWED'] });
    expect(onlyReviewed).toHaveLength(0);
  });
});
