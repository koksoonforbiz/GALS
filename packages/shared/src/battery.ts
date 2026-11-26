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
