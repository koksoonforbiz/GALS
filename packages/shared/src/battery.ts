/**
 * KC-tagged pre/post battery: study configuration (docs/assessment/IMPLEMENTATION_PLAN.md §2).
 * Draft v0, pending SME review and pilot. The open design decisions (D1–D7)
 * are settings here; the defaults follow the design doc's recommendations
 * and the answers recorded on 2026-11-26.
 */
import { z } from 'zod';

export const BATTERY_ROLES = [
  'PRE',
  'POST_IMMEDIATE',
  'R_DELAYED',
  'T_NEAR',
  'MODULE_CHECK',
  'PRACTICE',
] as const;
export type BatteryRole = (typeof BATTERY_ROLES)[number];

export const BATTERY_FORMATS = ['SELECT', 'VERIFY', 'SEQUENCE', 'FIX', 'SCENARIO'] as const;
export type BatteryItemFormat = (typeof BATTERY_FORMATS)[number];

export const BATTERY_FORMS = ['A', 'B', 'C', 'T1', 'T2'] as const;
export type BatteryForm = (typeof BATTERY_FORMS)[number];

/** KC codes as used in the KC map workbook: P.K1 … P.K11, S1.K1 … S8.K11. */
export const KC_CODE = /^(P|S[1-8])\.K\d{1,2}$/;

const kcCode = z.string().regex(KC_CODE, 'KC code like P.K1 or S1.K4');

const windowSchema = z.object({
  /** the occasion whose submit starts the window */
  after: z.enum(['POST_IMMEDIATE']),
  fromDays: z.number().int().min(0).max(365),
  toDays: z.number().int().min(1).max(365),
});

export const batteryConfigSchema = z
  .object({
    /** D1: the target KCs in the battery */
    targetKcs: z.array(kcCode).min(2),
    /** D1: the Core prerequisite KCs in the battery */
    prerequisiteKcs: z.array(kcCode),
    /** D2: PREFERRED = all prerequisites + half of the targets; WP8_ORIGINAL = half of all */
    preDesign: z.enum(['PREFERRED', 'WP8_ORIGINAL']),
    /** D2 fallback: items per prerequisite KC on the pre-test (sets 1–2, or set 1 only) */
    prePrereqItems: z.union([z.literal(1), z.literal(2)]),
    /** half-split constraints on the targets */
    halfConstraints: z.object({
      /** KC groups that are always pre-tested together */
      together: z.array(z.array(kcCode).min(2)),
      /** how many pre-tested targets come from each session range */
      perSessionRange: z.array(
        z.object({
          fromSession: z.number().int().min(1).max(8),
          toSession: z.number().int().min(1).max(8),
          count: z.number().int().min(0),
        }),
      ),
    }),
    /** D3: target KCs that also get their set-2 item on the delayed form */
    delayedExtraSet2Kcs: z.array(kcCode),
    /** D4: the T-near block */
    tNear: z.object({
      enabled: z.boolean(),
      form: z.enum(['T1', 'T2']),
      scenarios: z.number().int().min(1),
      reserveFamilies: z.array(z.string()),
    }),
    /** delayed form and T-near window, relative to the POST_IMMEDIATE submit */
    delayedWindow: windowSchema,
    /** item order within a delivered form; logged either way */
    itemOrder: z.enum(['FIXED', 'SHUFFLED']),
    /** unscored practice item before the first item */
    practiceItem: z.boolean(),
    /** permuted-block allocation */
    allocation: z.object({
      blockSizes: z.array(z.union([z.literal(2), z.literal(4)])).min(1),
      /** age bands (years): upper bounds are exclusive; the last band is open */
      ageBands: z
        .array(z.object({ label: z.string().min(1), minAge: z.number().int().min(0) }))
        .min(1),
    }),
    /** the same instructions on every occasion */
    instructions: z.string().min(1),
    /** item statuses that may be delivered (RETIRED never is) */
    deliverStatuses: z
      .array(z.enum(['DRAFT', 'SME_REVIEWED', 'PILOTED']))
      .min(1)
      .default(['DRAFT', 'SME_REVIEWED', 'PILOTED']),
  })
  .superRefine((c, ctx) => {
    const targets = new Set(c.targetKcs);
    if (targets.size !== c.targetKcs.length)
      ctx.addIssue({ code: 'custom', message: 'targetKcs has duplicates' });
    if (new Set(c.prerequisiteKcs).size !== c.prerequisiteKcs.length)
      ctx.addIssue({ code: 'custom', message: 'prerequisiteKcs has duplicates' });
    for (const k of c.targetKcs)
      if (k.startsWith('P.'))
        ctx.addIssue({ code: 'custom', message: `${k} is a prerequisite code in targetKcs` });
    for (const k of c.prerequisiteKcs)
      if (!k.startsWith('P.'))
        ctx.addIssue({ code: 'custom', message: `${k} is not a prerequisite code` });
    for (const g of c.halfConstraints.together)
      for (const k of g)
        if (!targets.has(k))
          ctx.addIssue({ code: 'custom', message: `together group KC ${k} is not a target` });
    for (const k of c.delayedExtraSet2Kcs)
      if (!targets.has(k))
        ctx.addIssue({ code: 'custom', message: `delayedExtraSet2Kcs ${k} is not a target` });
    const half = c.targetKcs.length / 2;
    const sum = c.halfConstraints.perSessionRange.reduce((s, r) => s + r.count, 0);
    if (!Number.isInteger(half) || sum !== half)
      ctx.addIssue({
        code: 'custom',
        message: `perSessionRange counts (${sum}) must add up to half the targets (${half})`,
      });
    if (c.delayedWindow.toDays <= c.delayedWindow.fromDays)
      ctx.addIssue({ code: 'custom', message: 'delayedWindow.toDays must be after fromDays' });
    const bands = c.allocation.ageBands.map((b) => b.minAge);
    if (bands[0] !== 0 || bands.some((m, i) => i > 0 && m <= bands[i - 1]!))
      ctx.addIssue({
        code: 'custom',
        message: 'ageBands must start at 0 and increase',
      });
  });

export type BatteryConfig = z.infer<typeof batteryConfigSchema>;

/** Defaults: design doc v0 §2–§3 and the 2026-11-26 answers (IMPLEMENTATION_PLAN.md §8). */
export const DEFAULT_BATTERY_CONFIG: BatteryConfig = {
  targetKcs: [
    'S1.K4',
    'S2.K4',
    'S2.K9',
    'S3.K6',
    'S4.K4',
    'S4.K8',
    'S5.K7',
    'S6.K8',
    'S7.K2',
    'S8.K5',
  ],
  prerequisiteKcs: ['P.K1', 'P.K2', 'P.K3', 'P.K5', 'P.K6', 'P.K7', 'P.K9'],
  preDesign: 'PREFERRED',
  prePrereqItems: 2,
  halfConstraints: {
    together: [['S2.K4', 'S2.K9']],
    perSessionRange: [
      { fromSession: 1, toSession: 4, count: 3 },
      { fromSession: 5, toSession: 8, count: 2 },
    ],
  },
  delayedExtraSet2Kcs: ['S2.K4', 'S6.K8', 'S7.K2'],
  tNear: { enabled: true, form: 'T1', scenarios: 6, reserveFamilies: ['F14'] },
  delayedWindow: { after: 'POST_IMMEDIATE', fromDays: 7, toDays: 14 },
  itemOrder: 'FIXED',
  practiceItem: true,
  allocation: {
    blockSizes: [2, 4],
    ageBands: [
      { label: 'lt40', minAge: 0 },
      { label: '40to54', minAge: 40 },
      { label: '55plus', minAge: 55 },
    ],
  },
  instructions:
    'This check shows what you know right now. There is no time limit and no feedback. ' +
    'Answer on your own, without notes or AI tools. If you have not learned something yet, ' +
    'choose "I haven\'t learned this yet". For each answer, say how sure you are.',
  deliverStatuses: ['DRAFT', 'SME_REVIEWED', 'PILOTED'],
};

/** Session number of a KC code (0 for prerequisites). */
export function kcSession(code: string): number {
  const m = /^S([1-8])\./.exec(code);
  return m ? Number(m[1]) : 0;
}

/** The age band label for an age, from the configured bands. */
export function ageBandOf(age: number, bands: BatteryConfig['allocation']['ageBands']): string {
  let label = bands[0]!.label;
  for (const b of bands) if (age >= b.minAge) label = b.label;
  return label;
}

/** Age must be known: the battery refuses to start without one (decision 2026-11-26). */
export const BATTERY_AGE_MIN = 16;
export const BATTERY_AGE_MAX = 99;

/** Maximum score per format (design §2): SEQUENCE 2, FIX 3, others 1. */
export const BATTERY_MAX_SCORE: Record<BatteryItemFormat, number> = {
  SELECT: 1,
  VERIFY: 1,
  SCENARIO: 1,
  SEQUENCE: 2,
  FIX: 3,
};

/** Selected-response formats: they offer "I haven't learned this yet" and a 1–4 confidence rating. */
export const BATTERY_SELECTED_RESPONSE: ReadonlySet<BatteryItemFormat> = new Set([
  'SELECT',
  'VERIFY',
  'SEQUENCE',
  'SCENARIO',
]);

export interface BatteryChoice {
  id: string;
  text: string;
}

/** What a learner receives for one delivered item: no key, rationale, rubric, KC or estimates. */
export interface BatteryStudentItem {
  deliveryId: string;
  position: number;
  format: BatteryItemFormat;
  stem: string;
  /** SELECT */
  choices?: BatteryChoice[];
  /** VERIFY: verdicts then reasons */
  verdicts?: BatteryChoice[];
  reasons?: BatteryChoice[];
  /** SCENARIO: two tiers */
  tier1?: BatteryChoice[];
  tier2?: BatteryChoice[];
  /** SEQUENCE: steps in display order */
  steps?: BatteryChoice[];
  /** FIX */
  maxChars?: number;
  /** selected-response items: "I haven't learned this yet" and confidence 1–4 */
  selectedResponse: boolean;
}

export type BatteryOccasionState =
  | 'available'
  | 'in_progress'
  | 'submitted'
  | 'locked'
  | 'not_yet_open'
  | 'closed'
  | 'not_applicable';

export interface BatteryOccasionStatus {
  role: BatteryRole;
  state: BatteryOccasionState;
  reasonCode?: string;
  reason?: string;
  opensAt?: string;
  closesAt?: string;
}

export const BATTERY_GATE_OCCASIONS = ['PRE', 'POST_IMMEDIATE'] as const;

/** Neutral student-facing labels (blinding: no construct names). */
export function batteryLabel(role: BatteryRole): string {
  switch (role) {
    case 'PRE':
      return 'Knowledge check: start of the course';
    case 'POST_IMMEDIATE':
      return 'Knowledge check: end of the course';
    case 'R_DELAYED':
      return 'Follow-up knowledge check';
    case 'T_NEAR':
      return 'Follow-up scenarios';
    default:
      return 'Knowledge check';
  }
}

/** URL slug of an occasion in the student app. */
export const BATTERY_SLUG: Record<BatteryRole, string> = {
  PRE: 'pre',
  POST_IMMEDIATE: 'post',
  R_DELAYED: 'follow-up',
  T_NEAR: 'scenarios',
  MODULE_CHECK: 'module-check',
  PRACTICE: 'practice',
};

// ── player requests (student door) ──────────────────────────────────────

export const BATTERY_OCCASIONS = ['PRE', 'POST_IMMEDIATE', 'R_DELAYED', 'T_NEAR'] as const;

export const batteryStartSchema = z.object({
  role: z.enum(BATTERY_OCCASIONS),
  /** only when the status says needsAge */
  age: z.number().int().min(16).max(99).optional(),
});
export type BatteryStartRequest = z.infer<typeof batteryStartSchema>;

/** One answer: the fields that fit the item's format (checked against the item on the server). */
export const batteryAnswerSchema = z
  .object({
    option: z.string().max(8),
    verdict: z.enum(['CORRECT', 'NOT_CORRECT']),
    reason: z.string().max(8),
    tier1: z.string().max(8),
    tier2: z.string().max(8),
    order: z.array(z.string().max(8)).max(8),
    text: z.string().max(5000),
  })
  .partial()
  .strict();
export type BatteryAnswer = z.infer<typeof batteryAnswerSchema>;

const iso = z.string().datetime({ offset: true });

export const batteryResponseEntrySchema = z.object({
  deliveryId: z.string().uuid(),
  /** null clears the answer */
  response: batteryAnswerSchema.nullable().optional(),
  ihlty: z.boolean().optional(),
  confidence: z.number().int().min(1).max(4).nullable().optional(),
  firstShownAt: iso.optional(),
  firstInteractionAt: iso.optional(),
  answeredAt: iso.optional(),
  /** cumulative active time on this item (hidden-tab time excluded) */
  activeMs: z
    .number()
    .int()
    .min(0)
    .max(6 * 3600 * 1000)
    .optional(),
});
export type BatteryResponseEntry = z.infer<typeof batteryResponseEntrySchema>;

export const batterySaveSchema = z.object({
  responses: z.array(batteryResponseEntrySchema).max(40),
});
export type BatterySaveRequest = z.infer<typeof batterySaveSchema>;

export const BATTERY_DECLARATIONS = ['NO', 'NOTES', 'AI', 'BOTH'] as const;
export const batteryDeclarationSchema = z.object({ declaration: z.enum(BATTERY_DECLARATIONS) });
export type BatteryDeclarationRequest = z.infer<typeof batteryDeclarationSchema>;

export const batterySubmitSchema = z.object({
  /** the final, unsaved answers */
  responses: z.array(batteryResponseEntrySchema).max(40).optional(),
  /** active time on the whole occasion */
  activeMs: z
    .number()
    .int()
    .min(0)
    .max(12 * 3600 * 1000)
    .optional(),
});
export type BatterySubmitRequest = z.infer<typeof batterySubmitSchema>;

/** What was saved for one delivered item (for resuming). */
export interface BatterySavedResponse {
  deliveryId: string;
  response: BatteryAnswer | null;
  ihlty: boolean;
  confidence: number | null;
  activeMs: number;
  firstShownAt: string | null;
}

/** The global lock: an occasion is open, so AI help, prompts and course content are off. */
export interface BatteryLockState {
  locked: boolean;
  attemptId?: string;
  courseId?: string;
  role?: BatteryRole;
  slug?: string;
}

// ── scoring (Phase 4) ───────────────────────────────────────────────────

/** Bump when any rule below changes; stored on every scored response and attempt. */
export const BATTERY_SCORING_VERSION = 'battery-score-0.1.0';

export type BatteryKey =
  | { option: string }
  | { verdict: 'CORRECT' | 'NOT_CORRECT'; reason: string }
  | { tier1: string; tier2: string }
  | { order: string[] }
  | null;

export interface BatteryRuleScore {
  /** null for FIX: scored by two human raters, never by a rule or an LLM */
  score: number | null;
  max: number;
  /** which rule decided, e.g. "SELECT:key", "ihlty", "omitted", "SEQUENCE:adjacent-swap" */
  rule: string;
}

/** One adjacent swap away from the key (2 positions differ, next to each other, exchanged). */
export function isAdjacentSwap(order: readonly string[], key: readonly string[]): boolean {
  if (order.length !== key.length) return false;
  const diff = order.map((v, i) => (v === key[i] ? -1 : i)).filter((i) => i >= 0);
  return (
    diff.length === 2 &&
    diff[1] === diff[0]! + 1 &&
    order[diff[0]!] === key[diff[1]!] &&
    order[diff[1]!] === key[diff[0]!]
  );
}

/**
 * Deterministic scores (design §2): SELECT 1 for the key; VERIFY and SCENARIO
 * 1 only if both tiers are right; SEQUENCE 2 for the exact order, 1 for one
 * adjacent swap, else 0. "I haven't learned this yet" and a blank both score
 * 0 (kept apart by `rule`). FIX: null.
 */
export function scoreBatteryItem(
  format: BatteryItemFormat,
  key: BatteryKey,
  response: BatteryAnswer | null,
  ihlty: boolean,
): BatteryRuleScore {
  const max = BATTERY_MAX_SCORE[format];
  if (format === 'FIX') return { score: null, max, rule: 'FIX:human' };
  if (ihlty) return { score: 0, max, rule: 'ihlty' };
  if (!response || !key) return { score: 0, max, rule: 'omitted' };
  switch (format) {
    case 'SELECT': {
      const k = key as { option: string };
      if (!response.option) return { score: 0, max, rule: 'omitted' };
      return { score: response.option === k.option ? 1 : 0, max, rule: 'SELECT:key' };
    }
    case 'VERIFY': {
      const k = key as { verdict: string; reason: string };
      if (!response.verdict && !response.reason) return { score: 0, max, rule: 'omitted' };
      const ok = response.verdict === k.verdict && response.reason === k.reason;
      return { score: ok ? 1 : 0, max, rule: ok ? 'VERIFY:both' : 'VERIFY:not-both' };
    }
    case 'SCENARIO': {
      const k = key as { tier1: string; tier2: string };
      if (!response.tier1 && !response.tier2) return { score: 0, max, rule: 'omitted' };
      const ok = response.tier1 === k.tier1 && response.tier2 === k.tier2;
      return { score: ok ? 1 : 0, max, rule: ok ? 'SCENARIO:both' : 'SCENARIO:not-both' };
    }
    case 'SEQUENCE': {
      const k = (key as { order: string[] }).order;
      const o = response.order ?? [];
      if (!o.length) return { score: 0, max, rule: 'omitted' };
      if (o.length === k.length && o.every((v, i) => v === k[i]))
        return { score: 2, max, rule: 'SEQUENCE:exact' };
      if (isAdjacentSwap(o, k)) return { score: 1, max, rule: 'SEQUENCE:adjacent-swap' };
      return { score: 0, max, rule: 'SEQUENCE:other' };
    }
  }
}

export interface BatteryFixRow {
  raterId: string;
  role: 'RATER' | 'ADJUDICATOR';
  score: number;
  createdAt: Date | string;
}

export type BatteryFixState =
  | { state: 'NEEDS_RATERS'; raters: number[] }
  | { state: 'NEEDS_ADJUDICATION'; raters: [number, number] }
  | {
      state: 'RESOLVED';
      raters: [number, number];
      final: number;
      scorer: 'human:mean' | 'human:adjudicator';
    };

/** Raters whose scores count: the first two to score, each with their latest row. */
export function fixRaters(rows: BatteryFixRow[]): Array<{ raterId: string; score: number }> {
  const t = (r: BatteryFixRow) => new Date(r.createdAt).getTime();
  const first = new Map<string, number>();
  const latest = new Map<string, BatteryFixRow>();
  for (const r of rows.filter((x) => x.role === 'RATER').sort((a, b) => t(a) - t(b))) {
    if (!first.has(r.raterId)) first.set(r.raterId, t(r));
    latest.set(r.raterId, r);
  }
  return [...first.entries()]
    .sort((a, b) => a[1] - b[1])
    .slice(0, 2)
    .map(([raterId]) => ({ raterId, score: latest.get(raterId)!.score }));
}

/**
 * FIX resolution (decision 7, 2026-11-26): two raters; 0 or 1 point apart →
 * the mean; more than 1 point apart → the adjudicator's latest score.
 */
export function resolveFix(rows: BatteryFixRow[]): BatteryFixState {
  const raters = fixRaters(rows);
  if (raters.length < 2) return { state: 'NEEDS_RATERS', raters: raters.map((r) => r.score) };
  const pair: [number, number] = [raters[0]!.score, raters[1]!.score];
  if (Math.abs(pair[0] - pair[1]) <= 1)
    return {
      state: 'RESOLVED',
      raters: pair,
      final: (pair[0] + pair[1]) / 2,
      scorer: 'human:mean',
    };
  const adj = rows
    .filter((r) => r.role === 'ADJUDICATOR')
    .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())[0];
  if (!adj) return { state: 'NEEDS_ADJUDICATION', raters: pair };
  return { state: 'RESOLVED', raters: pair, final: adj.score, scorer: 'human:adjudicator' };
}

/** A rater's or adjudicator's 0–3 score for one FIX response (staff door). */
export const batteryFixScoreSchema = z.object({
  score: z.number().int().min(0).max(3),
  /** when the blinded response was shown */
  shownAt: z.string().datetime({ offset: true }).optional(),
  note: z.string().max(1000).optional(),
});
export type BatteryFixScoreRequest = z.infer<typeof batteryFixScoreSchema>;
