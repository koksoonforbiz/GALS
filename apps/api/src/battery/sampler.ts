/**
 * Which items a learner gets on an occasion (IMPLEMENTATION_PLAN.md §3, design §3).
 * Pure and deterministic: (assignment, config, bank, role) → the ordered item list.
 *
 *   PRE             form X = first of the form order (A or B): every pre-tested
 *                   prerequisite × sets 1..prePrereqItems, then every pre-tested
 *                   target × set 1.
 *   POST_IMMEDIATE  form Y = the other of A/B: every target × sets 1–2.
 *   R_DELAYED       form C: every target × set 3, plus set 2 for delayedExtraSet2Kcs.
 *   T_NEAR          the configured T-near form: one scenario per family, reserve
 *                   families left out, exactly `scenarios` of them.
 *
 * PRE and POST_IMMEDIATE never share an item: they use different forms.
 * FIXED order = the order above (KCs in config order, then set); SHUFFLED =
 * seeded per learner and occasion. Either way the order is stored.
 */
import {
  BATTERY_MAX_SCORE,
  type BatteryConfig,
  type BatteryItemFormat,
  type BatteryRole,
} from '@ats/shared';
import { prng } from './allocation';

export interface BankItem {
  id: string;
  itemId: string;
  version: number;
  form: string;
  isomorphSet: number;
  kcCodes: string[];
  format: BatteryItemFormat;
  family: string | null;
  tNear: boolean;
  status: string;
  stem: string;
}

export interface PickedItem {
  item: BankItem;
  /** the cell this item fills, e.g. "S2.K9 B set 1" or "F01 T1" */
  cell: string;
  maxScore: number;
}

export interface ItemList {
  form: string;
  orderMode: 'FIXED' | 'SHUFFLED';
  orderSeed: string;
  items: PickedItem[];
  maxScore: number;
}

export class SamplerError extends Error {
  constructor(
    readonly code: 'NOT_APPLICABLE' | 'ITEMS_MISSING' | 'ITEMS_AMBIGUOUS' | 'NOT_SUPPORTED',
    readonly detail: string[],
  ) {
    super(`${code}: ${detail.join('; ')}`);
  }
}

export interface AssignmentLike {
  studentId: string;
  formOrder: string;
  preHalf: string[];
  prePrereqs: string[];
  seed: string;
  source: 'NEW' | 'LEGACY_PRE';
}

/** The newest deliverable version of each item_id. */
export function deliverable(bank: BankItem[], cfg: BatteryConfig): BankItem[] {
  const ok = new Set<string>(cfg.deliverStatuses);
  const newest = new Map<string, BankItem>();
  for (const it of bank) {
    if (!ok.has(it.status)) continue;
    const cur = newest.get(it.itemId);
    if (!cur || it.version > cur.version) newest.set(it.itemId, it);
  }
  return [...newest.values()];
}

/** The form an occasion uses for this learner. */
export function formFor(role: BatteryRole, formOrder: string, cfg: BatteryConfig): string {
  switch (role) {
    case 'PRE':
      return formOrder[0]!;
    case 'POST_IMMEDIATE':
      return formOrder[1]!;
    case 'R_DELAYED':
      return 'C';
    case 'T_NEAR':
      return cfg.tNear.form;
    default:
      throw new SamplerError('NOT_SUPPORTED', [`${role} is not a battery occasion`]);
  }
}

function shuffle<T>(seed: string, xs: readonly T[]): T[] {
  const rnd = prng(seed);
  const a = [...xs];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [a[i], a[j]] = [a[j]!, a[i]!];
  }
  return a;
}

export function buildItemList(
  role: BatteryRole,
  a: AssignmentLike,
  cfg: BatteryConfig,
  bank: BankItem[],
): ItemList {
  if (role === 'PRE' && a.source === 'LEGACY_PRE')
    throw new SamplerError('NOT_APPLICABLE', ['kept the old pre-study knowledge check']);
  const form = formFor(role, a.formOrder, cfg);
  const items = deliverable(bank, cfg);
  const missing: string[] = [];
  const ambiguous: string[] = [];
  const picked: PickedItem[] = [];

  const kcCell = (kc: string, set: number) => {
    const cell = `${kc} ${form} set ${set}`;
    const hits = items.filter(
      (i) =>
        !i.tNear &&
        i.form === form &&
        i.isomorphSet === set &&
        i.kcCodes.length === 1 &&
        i.kcCodes[0] === kc,
    );
    if (!hits.length) missing.push(cell);
    else if (hits.length > 1) ambiguous.push(`${cell}: ${hits.map((h) => h.itemId).join(', ')}`);
    else picked.push({ item: hits[0]!, cell, maxScore: BATTERY_MAX_SCORE[hits[0]!.format] });
  };

  if (role === 'PRE') {
    const pre = cfg.prerequisiteKcs.filter((k) => a.prePrereqs.includes(k));
    for (const k of pre) for (let s = 1; s <= cfg.prePrereqItems; s++) kcCell(k, s);
    for (const k of cfg.targetKcs.filter((t) => a.preHalf.includes(t))) kcCell(k, 1);
  } else if (role === 'POST_IMMEDIATE') {
    for (const k of cfg.targetKcs) for (const s of [1, 2]) kcCell(k, s);
  } else if (role === 'R_DELAYED') {
    for (const k of cfg.targetKcs) {
      kcCell(k, 3);
      if (cfg.delayedExtraSet2Kcs.includes(k)) kcCell(k, 2);
    }
  } else if (role === 'T_NEAR') {
    const scen = items.filter((i) => i.tNear && i.form === form && i.format === 'SCENARIO');
    const families = [...new Set(scen.map((i) => i.family ?? ''))]
      .filter((f) => f && !cfg.tNear.reserveFamilies.includes(f))
      .sort();
    if (families.length < cfg.tNear.scenarios)
      missing.push(
        `${cfg.tNear.scenarios} T-near families in ${form} (found ${families.length}: ${families.join(', ') || 'none'})`,
      );
    for (const f of families.slice(0, cfg.tNear.scenarios)) {
      const hits = scen.filter((i) => i.family === f);
      if (hits.length > 1) ambiguous.push(`${f} ${form}: ${hits.map((h) => h.itemId).join(', ')}`);
      else
        picked.push({ item: hits[0]!, cell: `${f} ${form}`, maxScore: BATTERY_MAX_SCORE.SCENARIO });
    }
  } else {
    throw new SamplerError('NOT_SUPPORTED', [`${role} is not a battery occasion`]);
  }

  if (missing.length) throw new SamplerError('ITEMS_MISSING', missing);
  if (ambiguous.length) throw new SamplerError('ITEMS_AMBIGUOUS', ambiguous);

  const orderSeed = `${a.seed}:${a.studentId}:${role}`;
  const ordered = cfg.itemOrder === 'SHUFFLED' ? shuffle(orderSeed, picked) : picked;
  return {
    form,
    orderMode: cfg.itemOrder,
    orderSeed,
    items: ordered,
    maxScore: ordered.reduce((s, p) => s + p.maxScore, 0),
  };
}
