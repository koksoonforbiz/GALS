/**
 * The battery blueprint (assessment design draft v0 §2): each battery KC's
 * three isomorph sets (format and SOLO level) and the T-near families.
 * Used to report how much of the blueprint an item bank fills, and to build
 * PLACEHOLDER banks for development and tests. Never real items.
 */
import type { ItemForm, ItemFormat } from './items';
import type { Solo } from './kc-map';
import { PLACEHOLDER_PREFIX } from './items';
import type { SheetRow } from './xlsx';

export interface KcBlueprint {
  kc: string;
  role: 'target' | 'prerequisite';
  sets: Array<{ format: ItemFormat; solo: Solo }>;
  forms: ItemForm[];
}

const M = 'MULTISTRUCTURAL' as const;
const R = 'RELATIONAL' as const;
const U = 'UNISTRUCTURAL' as const;
const t = (kc: string, f: [ItemFormat, ItemFormat, ItemFormat]): KcBlueprint => ({
  kc,
  role: 'target',
  sets: [
    { format: f[0], solo: M },
    { format: f[1], solo: R },
    { format: f[2], solo: R },
  ],
  forms: ['A', 'B', 'C'],
});
const p = (kc: string): KcBlueprint => ({
  kc,
  role: 'prerequisite',
  sets: [
    { format: 'SELECT', solo: U },
    { format: 'SELECT', solo: M },
    { format: 'VERIFY', solo: M },
  ],
  forms: ['A', 'B'],
});

export const BLUEPRINT_V0: KcBlueprint[] = [
  t('S1.K4', ['SELECT', 'VERIFY', 'SELECT']),
  t('S2.K4', ['SELECT', 'VERIFY', 'SELECT']),
  t('S2.K9', ['SELECT', 'FIX', 'SELECT']),
  t('S3.K6', ['SELECT', 'VERIFY', 'SELECT']),
  t('S4.K4', ['VERIFY', 'VERIFY', 'VERIFY']),
  t('S4.K8', ['SELECT', 'SELECT', 'VERIFY']),
  t('S5.K7', ['SELECT', 'SELECT', 'VERIFY']),
  t('S6.K8', ['SELECT', 'VERIFY', 'SELECT']),
  t('S7.K2', ['SELECT', 'SEQUENCE', 'SELECT']),
  t('S8.K5', ['SELECT', 'SELECT', 'SELECT']),
  p('P.K1'),
  p('P.K2'),
  p('P.K3'),
  p('P.K5'),
  p('P.K6'),
  p('P.K7'),
  p('P.K9'),
];

/** T-near families (design §2): forms T1 and T2, one scenario each. */
export const TNEAR_FAMILIES_V0: Array<{ family: string; kcs: string[] }> = [
  { family: 'F01', kcs: ['S2.K4', 'S2.K9'] },
  { family: 'F03', kcs: ['S3.K6', 'S3.K2', 'S3.K3'] },
  { family: 'F05', kcs: ['S4.K8', 'S4.K6', 'S4.K7'] },
  { family: 'F07', kcs: ['S5.K7', 'S5.K9'] },
  { family: 'F10', kcs: ['S7.K2', 'S7.K3', 'S7.K6'] },
  { family: 'F13', kcs: ['S8.K5', 'S8.K6', 'S8.K1'] },
  { family: 'F14', kcs: ['S1.K4', 'S1.K5'] },
];

export interface BlueprintCell {
  kc: string;
  form: ItemForm;
  set: number;
  format: ItemFormat;
}

export function blueprintCells(): BlueprintCell[] {
  const out: BlueprintCell[] = [];
  for (const b of BLUEPRINT_V0)
    for (const form of b.forms)
      b.sets.forEach((s, i) => out.push({ kc: b.kc, form, set: i + 1, format: s.format }));
  for (const f of TNEAR_FAMILIES_V0)
    for (const form of ['T1', 'T2'] as ItemForm[])
      out.push({ kc: f.family, form, set: 1, format: 'SCENARIO' });
  return out;
}

/**
 * Which blueprint cells a bank fills: a KC cell is filled by a single-KC
 * item on that KC, form and set with the planned format; a T-near cell by a
 * SCENARIO item of that family and form.
 */
export function blueprintCoverage(
  items: Array<{
    kcCodes: string[];
    form: string;
    isomorphSet: number;
    format: string;
    family: string | null;
    tNear: boolean;
    status: string;
  }>,
): { cells: number; filled: number; missing: string[]; formatMismatch: string[] } {
  const cells = blueprintCells();
  const missing: string[] = [];
  const formatMismatch: string[] = [];
  let filled = 0;
  for (const c of cells) {
    const isT = c.format === 'SCENARIO';
    const hits = items.filter(
      (i) =>
        i.status !== 'RETIRED' &&
        i.form === c.form &&
        (isT
          ? i.tNear && i.family === c.kc
          : !i.tNear && i.kcCodes.length === 1 && i.kcCodes[0] === c.kc && i.isomorphSet === c.set),
    );
    if (!hits.length) missing.push(`${c.kc} form ${c.form}${isT ? '' : ` set ${c.set}`}`);
    else {
      filled++;
      if (!hits.some((h) => h.format === c.format))
        formatMismatch.push(
          `${c.kc} form ${c.form} set ${c.set}: planned ${c.format}, bank has ${hits.map((h) => h.format).join('/')}`,
        );
    }
  }
  return { cells: cells.length, filled, missing, formatMismatch };
}

const letters = ['A', 'B', 'C', 'D'];

/** One PLACEHOLDER spreadsheet row for a cell (development and tests only). */
export function placeholderRow(c: BlueprintCell, row: number): SheetRow {
  const isT = c.format === 'SCENARIO';
  const fam = isT ? TNEAR_FAMILIES_V0.find((f) => f.family === c.kc)! : null;
  const bp = isT ? null : BLUEPRINT_V0.find((b) => b.kc === c.kc)!;
  const id = isT ? `PH-${c.kc}-${c.form}` : `PH-${c.kc}-${c.form}-${c.set}`;
  const label = isT ? `${c.kc} ${c.form}` : `${c.kc} form ${c.form} set ${c.set}`;
  const base = {
    item_id: id,
    form: c.form,
    isomorph_set: String(isT ? 1 : c.set),
    kc_ids: isT ? fam!.kcs.join('; ') : c.kc,
    kc_role: bp?.role ?? 'target',
    solo_level: isT ? 'Relational' : bp!.sets[c.set - 1]!.solo.toLowerCase(),
    format: c.format,
    stem: `${PLACEHOLDER_PREFIX}. ${label} (${c.format}).`,
    options: '',
    key: '',
    distractor_rationale: '',
    scenario_domain: isT ? 'placeholder workplace' : '',
    t_near: isT ? 'yes' : 'no',
    model_dependent: 'No',
    est_difficulty: '0.5',
    est_seconds: String(
      { SELECT: 55, VERIFY: 70, SEQUENCE: 70, FIX: 150, SCENARIO: 100 }[c.format],
    ),
    rubric: '',
    status: 'DRAFT',
    version: '1',
    family: isT ? c.kc : '',
    __row: String(row),
  };
  switch (c.format) {
    case 'SELECT':
      return {
        ...base,
        options: letters.map((l) => `${l}. Placeholder option ${l}`).join('\n'),
        key: 'B',
      };
    case 'VERIFY':
      return {
        ...base,
        options: letters.map((l) => `${l}. Placeholder reason ${l}`).join('\n'),
        key: 'Not correct; C',
      };
    case 'SEQUENCE':
      return {
        ...base,
        options: letters.map((l) => `${l}. Placeholder step ${l}`).join('\n'),
        key: 'C, A, D, B',
      };
    case 'FIX':
      return {
        ...base,
        options: 'maxChars: 1200',
        rubric: [
          '0: Placeholder anchor 0',
          '1: Placeholder anchor 1',
          '2: Placeholder anchor 2',
          '3: Placeholder anchor 3',
        ].join('\n'),
      };
    case 'SCENARIO':
      return {
        ...base,
        options: [
          ...letters.map((l) => `1${l}. Placeholder choice ${l}`),
          ...letters.map((l) => `2${l}. Placeholder reason ${l}`),
        ].join('\n'),
        key: '1A; 2D',
      };
  }
}

/** A complete PLACEHOLDER bank: every blueprint cell, 146 rows. */
export function placeholderBank(): SheetRow[] {
  return blueprintCells().map((c, i) => placeholderRow(c, i + 2));
}
