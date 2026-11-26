/**
 * Study versions and their occasions (IMPLEMENTATION_PLAN.md §2, §3.3).
 * Pure checks used by setup-battery-study.ts and the tests.
 */
import { createHash } from 'crypto';
import { batteryConfigSchema, type BatteryConfig, type BatteryRole } from '@ats/shared';
import type { KcLevel } from './kc-map';
import { validHalves } from './allocation';

export const SCORING_VERSION = 'battery-score-0.1.0';

export interface AssessmentDef {
  role: BatteryRole;
  formRule: 'FIRST_AB' | 'OTHER_AB' | 'C' | 'T1' | 'T2';
  window: { after: 'POST_IMMEDIATE'; fromDays: number; toDays: number } | null;
}

/** Parse a config (defaults filled by the caller) and check it against the KC map. */
export function checkConfig(
  raw: unknown,
  kcLevels: Map<string, KcLevel>,
): { config: BatteryConfig | null; errors: string[] } {
  const parsed = batteryConfigSchema.safeParse(raw);
  if (!parsed.success)
    return {
      config: null,
      errors: parsed.error.issues.map((i) => `${i.path.join('.') || 'config'}: ${i.message}`),
    };
  const c = parsed.data;
  const errors: string[] = [];
  for (const k of c.targetKcs)
    if (kcLevels.get(k) !== 'TARGET') errors.push(`target ${k} is not a target KC in this KC map`);
  for (const k of c.prerequisiteKcs)
    if (kcLevels.get(k) !== 'PREREQUISITE')
      errors.push(`prerequisite ${k} is not a prerequisite KC in this KC map`);
  if (!errors.length && !validHalves(c).length)
    errors.push('no half of the targets meets halfConstraints');
  return { config: errors.length ? null : c, errors };
}

/** The occasions of a study, from its config. */
export function assessmentDefs(c: BatteryConfig): AssessmentDef[] {
  const defs: AssessmentDef[] = [
    { role: 'PRE', formRule: 'FIRST_AB', window: null },
    { role: 'POST_IMMEDIATE', formRule: 'OTHER_AB', window: null },
    { role: 'R_DELAYED', formRule: 'C', window: c.delayedWindow },
  ];
  if (c.tNear.enabled)
    defs.push({ role: 'T_NEAR', formRule: c.tNear.form, window: c.delayedWindow });
  return defs;
}

export function configSha256(c: BatteryConfig): string {
  const canon = (v: unknown): string =>
    Array.isArray(v)
      ? `[${v.map(canon).join(',')}]`
      : v && typeof v === 'object'
        ? `{${Object.keys(v)
            .sort()
            .map((k) => `${JSON.stringify(k)}:${canon((v as Record<string, unknown>)[k])}`)
            .join(',')}}`
        : JSON.stringify(v);
  return createHash('sha256').update(canon(c)).digest('hex');
}
