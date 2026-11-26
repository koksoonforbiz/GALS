/**
 * Item bank spreadsheet → validated battery items (IMPLEMENTATION_PLAN.md §3.2).
 * Pure: the import script reads the sheet, this validates every row, and
 * nothing is written unless the whole file is valid.
 *
 * Columns (header row 1, exactly these names; `family` is optional):
 *   item_id, form, isomorph_set, kc_ids, kc_role, solo_level, format, stem,
 *   options, key, distractor_rationale, scenario_domain, t_near,
 *   model_dependent, est_difficulty, est_seconds, rubric, status, version
 *
 * Cell syntax (one entry per line; JSON is accepted when a cell starts with [ or {):
 *   kc_ids     "S2.K4; S2.K9"
 *   options    SELECT: "A. …" to "D. …" (4) · VERIFY: the 4 reasons "A. …" to "D. …"
 *              (the verdict is always Correct / Not correct) · SCENARIO: tier 1 "1A. …",
 *              tier 2 "2A. …" (2–4 each) · SEQUENCE: 4–5 steps "A. …" in display order ·
 *              FIX: empty or "maxChars: 1200"
 *   key        SELECT "C" · VERIFY "Not correct; B" · SCENARIO "1B; 2D" ·
 *              SEQUENCE "C, A, D, B" · FIX empty
 *   distractor_rationale  "B: misconception text [slide]"
 *   rubric     FIX only: "0: …", "1: …", "2: …", "3: …" (all four)
 *
 * Refuses: no KC, more than 3 KCs, a prerequisite KC with any other KC,
 * kc_role not matching the KCs, an unknown KC, a key that does not fit the
 * format, prerequisite items outside forms A/B, T-near items outside T1/T2
 * or not SCENARIO, and duplicate (item_id, version) rows.
 */
import { createHash } from 'crypto';
import type { SheetRow } from './xlsx';
import type { KcLevel, Solo, Dependence, ExclusionRow } from './kc-map';

export type ItemFormat = 'SELECT' | 'VERIFY' | 'SEQUENCE' | 'FIX' | 'SCENARIO';
export type ItemForm = 'A' | 'B' | 'C' | 'T1' | 'T2';
export type ItemStatus = 'DRAFT' | 'SME_REVIEWED' | 'PILOTED' | 'RETIRED';

export interface Choice {
  id: string;
  text: string;
}

export type ItemOptions =
  | { choices: Choice[] }
  | { verdicts: Choice[]; reasons: Choice[] }
  | { tier1: Choice[]; tier2: Choice[] }
  | { steps: Choice[] }
  | { maxChars: number };

export type ItemKey =
  | { option: string }
  | { verdict: 'CORRECT' | 'NOT_CORRECT'; reason: string }
  | { tier1: string; tier2: string }
  | { order: string[] }
  | null;

export interface ParsedItem {
  itemId: string;
  version: number;
  form: ItemForm;
  isomorphSet: number;
  kcCodes: string[];
  kcRole: KcLevel;
  soloLevel: Solo;
  format: ItemFormat;
  family: string | null;
  stem: string;
  options: ItemOptions;
  answerKey: ItemKey;
  distractorRationale: Record<string, { misconception: string; source: string | null }> | null;
  scenarioDomain: string | null;
  tNear: boolean;
  modelDependent: Dependence;
  estDifficulty: number | null;
  estSeconds: number | null;
  rubric: Record<'0' | '1' | '2' | '3', string> | null;
  status: ItemStatus;
  /** sha256 of everything but status: a changed item needs a new version */
  contentSha256: string;
}

export interface ItemsResult {
  items: ParsedItem[];
  errors: string[];
  warnings: string[];
}

export const ITEM_COLUMNS = [
  'item_id',
  'form',
  'isomorph_set',
  'kc_ids',
  'kc_role',
  'solo_level',
  'format',
  'stem',
  'options',
  'key',
  'distractor_rationale',
  'scenario_domain',
  't_near',
  'model_dependent',
  'est_difficulty',
  'est_seconds',
  'rubric',
  'status',
  'version',
] as const;

export const VERIFY_VERDICTS: Choice[] = [
  { id: 'CORRECT', text: 'Correct' },
  { id: 'NOT_CORRECT', text: 'Not correct' },
];

export const FIX_DEFAULT_MAX_CHARS = 2000;
export const PLACEHOLDER_PREFIX = 'PLACEHOLDER — not for use';

const lines = (s: string) =>
  s
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

const isJson = (s: string) => /^[[{]/.test(s.trim());

/** "A. text" / "A) text" / "1A. text" lines → choices, in order. */
function choiceLines(cell: string, idPattern: RegExp): Choice[] | null {
  const out: Choice[] = [];
  for (const l of lines(cell)) {
    const m = new RegExp(`^(${idPattern.source})[.)]\\s+(.+)$`).exec(l);
    if (!m) return null;
    out.push({ id: m[1]!, text: m[2]!.trim() });
  }
  return out;
}

function sameIds(choices: Choice[]) {
  return new Set(choices.map((c) => c.id)).size === choices.length;
}

const FORMATS: Record<string, ItemFormat> = {
  select: 'SELECT',
  verify: 'VERIFY',
  sequence: 'SEQUENCE',
  fix: 'FIX',
  scenario: 'SCENARIO',
};
const SOLOS: Record<string, Solo> = {
  unistructural: 'UNISTRUCTURAL',
  multistructural: 'MULTISTRUCTURAL',
  relational: 'RELATIONAL',
  'extended abstract': 'EXTENDED_ABSTRACT',
  extended_abstract: 'EXTENDED_ABSTRACT',
};
const ROLES: Record<string, KcLevel> = {
  target: 'TARGET',
  prerequisite: 'PREREQUISITE',
};
const DEPENDENCE: Record<string, Dependence> = { no: 'NO', low: 'LOW', high: 'HIGH', '': 'NO' };
const STATUSES: Record<string, ItemStatus> = {
  draft: 'DRAFT',
  sme_reviewed: 'SME_REVIEWED',
  'sme reviewed': 'SME_REVIEWED',
  piloted: 'PILOTED',
  retired: 'RETIRED',
  '': 'DRAFT',
};
const FORMS = new Set<ItemForm>(['A', 'B', 'C', 'T1', 'T2']);

function bool(v: string): boolean | null {
  const s = v.trim().toLowerCase();
  if (['yes', 'y', 'true', '1'].includes(s)) return true;
  if (['no', 'n', 'false', '0', ''].includes(s)) return false;
  return null;
}

function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (v && typeof v === 'object')
    return `{${Object.keys(v as object)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical((v as Record<string, unknown>)[k])}`)
      .join(',')}}`;
  return JSON.stringify(v ?? null);
}

/** Lower-cased words, for the overlap check. */
const words = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .split(/\s+/)
    .filter(Boolean);

function shingles(s: string, n: number): Set<string> {
  const w = words(s);
  const out = new Set<string>();
  for (let i = 0; i + n <= w.length; i++) out.add(w.slice(i, i + n).join(' '));
  return out;
}

/**
 * Leakage warnings: any run of `n` words shared with a course practice item,
 * and any named scenario from the exclusion list used as a whole word.
 */
export function leakageWarnings(text: string, exclusions: ExclusionRow[], n = 8): string[] {
  const out: string[] = [];
  const mine = shingles(text, n);
  for (const x of exclusions) {
    if (x.slideType === 'Named scenarios') {
      for (const name of x.text
        .split(';')
        .map((s) => s.trim())
        .filter(Boolean)) {
        // Only the leading name of entries like "bookshop problem (18 units, …)".
        const key = name
          .replace(/\s*\(.*$/, '')
          .replace(/[“”"]/g, '')
          .trim();
        if (key.length < 4) continue;
        const re = new RegExp(
          `(^|[^\\p{L}])${key.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}($|[^\\p{L}])`,
          'iu',
        );
        if (re.test(text)) out.push(`uses the course's named scenario "${key}"`);
      }
      continue;
    }
    if (x.slideType === 'Historical figures') continue;
    for (const s of shingles(x.text, n))
      if (mine.has(s)) {
        out.push(`shares "${s}" with ${x.session} ${x.item}`);
        break;
      }
  }
  return out;
}

export function parseItems(
  rows: SheetRow[],
  ctx: { kcLevels: Map<string, KcLevel>; exclusions?: ExclusionRow[] },
): ItemsResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  const items: ParsedItem[] = [];
  const keys = new Set<string>();

  if (rows.length) {
    const have = new Set(Object.keys(rows[0]!));
    for (const c of ITEM_COLUMNS) if (!have.has(c)) errors.push(`missing column "${c}"`);
    if (errors.length) return { items, errors, warnings };
  }

  for (const r of rows) {
    const id = (r.item_id ?? '').trim();
    const where = `row ${r.__row}${id ? ` (${id})` : ''}`;
    const err = (m: string) => errors.push(`${where}: ${m}`);
    if (!id) err('no item_id');

    const version = Number(r.version);
    if (!Number.isInteger(version) || version < 1)
      err(`version "${r.version}" is not a whole number ≥ 1`);
    const k = `${id}@${version}`;
    if (keys.has(k)) err(`duplicate item_id and version ${k}`);
    keys.add(k);

    const form = (r.form ?? '').trim().toUpperCase() as ItemForm;
    if (!FORMS.has(form)) err(`form "${r.form}" is not A, B, C, T1 or T2`);
    const isomorphSet = Number(r.isomorph_set);
    if (![1, 2, 3].includes(isomorphSet)) err(`isomorph_set "${r.isomorph_set}" is not 1, 2 or 3`);

    const format = FORMATS[(r.format ?? '').trim().toLowerCase()];
    if (!format) err(`format "${r.format}" is not SELECT, VERIFY, SEQUENCE, FIX or SCENARIO`);
    const soloLevel = SOLOS[(r.solo_level ?? '').trim().toLowerCase()];
    if (!soloLevel) err(`solo_level "${r.solo_level}" is unknown`);
    const kcRole = ROLES[(r.kc_role ?? '').trim().toLowerCase()];
    if (!kcRole) err(`kc_role "${r.kc_role}" is not target or prerequisite`);
    const modelDependent = DEPENDENCE[(r.model_dependent ?? '').trim().toLowerCase()];
    if (!modelDependent) err(`model_dependent "${r.model_dependent}" is not No, Low or High`);
    const status = STATUSES[(r.status ?? '').trim().toLowerCase()];
    if (!status) err(`status "${r.status}" is not DRAFT, SME_REVIEWED, PILOTED or RETIRED`);
    const tNear = bool(r.t_near ?? '');
    if (tNear === null) err(`t_near "${r.t_near}" is not yes or no`);

    // Q-matrix rules.
    const kcCodes = [
      ...new Set(
        (isJson(r.kc_ids ?? '')
          ? (JSON.parse(r.kc_ids!) as string[])
          : (r.kc_ids ?? '').split(/[;,\n]/)
        )
          .map((s) => String(s).trim())
          .filter(Boolean),
      ),
    ];
    if (!kcCodes.length) err('no KC');
    if (kcCodes.length > 3) err(`${kcCodes.length} KCs (at most 3)`);
    const levels = kcCodes.map((c) => ctx.kcLevels.get(c));
    kcCodes.forEach((c, i) => {
      if (!levels[i]) err(`unknown KC ${c} (not in this KC map version)`);
    });
    const hasPre = levels.includes('PREREQUISITE');
    if (hasPre && kcCodes.length > 1)
      err(
        'a prerequisite KC must be the only KC on its item (no prerequisite with target, no two prerequisites)',
      );
    if (kcRole && levels.every(Boolean)) {
      const expected: KcLevel = hasPre ? 'PREREQUISITE' : 'TARGET';
      if (kcRole !== expected) err(`kc_role ${kcRole} but the KC is a ${expected.toLowerCase()}`);
    }
    if (kcRole === 'PREREQUISITE' && form && !['A', 'B'].includes(form))
      err('prerequisite items exist in forms A and B only');
    if (tNear) {
      if (!['T1', 'T2'].includes(form)) err('T-near items are in forms T1 or T2');
      if (format && format !== 'SCENARIO') err('T-near items use the SCENARIO format');
    } else {
      if (['T1', 'T2'].includes(form)) err(`form ${form} is for T-near items (t_near = yes)`);
      if (format === 'SCENARIO') err('SCENARIO is the T-near format (t_near = yes)');
      if (kcCodes.length > 1)
        warnings.push(
          `${where}: loads ${kcCodes.length} KCs; battery items outside T-near load on one KC`,
        );
    }

    const stem = (r.stem ?? '').trim();
    if (!stem) err('no stem');

    // Options and key by format.
    let options: ItemOptions = { choices: [] };
    let answerKey: ItemKey = null;
    const optCell = r.options ?? '';
    const keyCell = (r.key ?? '').trim();
    const json = <T>(cell: string): T | null => {
      try {
        return JSON.parse(cell) as T;
      } catch {
        err('cell is not valid JSON');
        return null;
      }
    };
    if (format === 'SELECT') {
      const choices = isJson(optCell) ? json<Choice[]>(optCell) : choiceLines(optCell, /[A-D]/);
      if (!choices || choices.length !== 4 || !sameIds(choices))
        err('SELECT needs 4 options "A. …" to "D. …"');
      else options = { choices };
      const key = isJson(keyCell)
        ? json<{ option: string }>(keyCell)?.option
        : keyCell.toUpperCase();
      if (!choices?.some((c) => c.id === key))
        err(`SELECT key "${keyCell}" is not one of the options`);
      else answerKey = { option: key! };
    } else if (format === 'VERIFY') {
      const reasons = isJson(optCell) ? json<Choice[]>(optCell) : choiceLines(optCell, /[A-D]/);
      if (!reasons || reasons.length !== 4 || !sameIds(reasons))
        err('VERIFY needs 4 reasons "A. …" to "D. …"');
      else options = { verdicts: VERIFY_VERDICTS, reasons };
      const m = /^(correct|not correct)\s*;\s*([A-D])$/i.exec(keyCell);
      if (!m || !reasons?.some((c) => c.id === m[2]!.toUpperCase()))
        err(`VERIFY key "${keyCell}" must be "Correct; X" or "Not correct; X" with X a reason`);
      else
        answerKey = {
          verdict: m[1]!.toLowerCase() === 'correct' ? 'CORRECT' : 'NOT_CORRECT',
          reason: m[2]!.toUpperCase(),
        };
    } else if (format === 'SCENARIO') {
      let tier1: Choice[] | null = null;
      let tier2: Choice[] | null = null;
      if (isJson(optCell)) {
        const o = json<{ tier1: Choice[]; tier2: Choice[] }>(optCell);
        tier1 = o?.tier1 ?? null;
        tier2 = o?.tier2 ?? null;
      } else {
        const all = choiceLines(optCell, /[12][A-D]/);
        tier1 =
          all
            ?.filter((c) => c.id.startsWith('1'))
            .map((c) => ({ id: c.id.slice(1), text: c.text })) ?? null;
        tier2 =
          all
            ?.filter((c) => c.id.startsWith('2'))
            .map((c) => ({ id: c.id.slice(1), text: c.text })) ?? null;
      }
      const ok = (t: Choice[] | null) => !!t && t.length >= 2 && t.length <= 4 && sameIds(t);
      if (!ok(tier1) || !ok(tier2))
        err('SCENARIO needs 2–4 tier-1 options "1A. …" and 2–4 tier-2 options "2A. …"');
      else options = { tier1: tier1!, tier2: tier2! };
      const m = /^1([A-D])\s*;\s*2([A-D])$/i.exec(keyCell);
      if (
        !m ||
        !tier1?.some((c) => c.id === m[1]!.toUpperCase()) ||
        !tier2?.some((c) => c.id === m[2]!.toUpperCase())
      )
        err(`SCENARIO key "${keyCell}" must be like "1B; 2D" with both options present`);
      else answerKey = { tier1: m[1]!.toUpperCase(), tier2: m[2]!.toUpperCase() };
    } else if (format === 'SEQUENCE') {
      const steps = isJson(optCell) ? json<Choice[]>(optCell) : choiceLines(optCell, /[A-E]/);
      if (!steps || steps.length < 4 || steps.length > 5 || !sameIds(steps))
        err('SEQUENCE needs 4–5 steps "A. …" in display order');
      else options = { steps };
      const order = isJson(keyCell)
        ? (json<{ order: string[] }>(keyCell)?.order ?? [])
        : keyCell
            .toUpperCase()
            .replace(/[^A-E]/g, '')
            .split('');
      const ids = steps?.map((s) => s.id) ?? [];
      if (
        order.length !== ids.length ||
        new Set(order).size !== ids.length ||
        !order.every((o) => ids.includes(o))
      )
        err(`SEQUENCE key "${keyCell}" must order every step once`);
      else answerKey = { order };
      if (steps && order.length === ids.length && order.every((o, i) => o === ids[i]))
        err('SEQUENCE steps are shown in the correct order already');
    } else if (format === 'FIX') {
      const m = /^maxChars:\s*(\d+)$/i.exec(optCell.trim());
      const maxChars = optCell.trim() ? (m ? Number(m[1]) : NaN) : FIX_DEFAULT_MAX_CHARS;
      if (!Number.isInteger(maxChars) || maxChars < 50 || maxChars > 5000)
        err('FIX options must be empty or "maxChars: N" (50–5000)');
      else options = { maxChars };
      if (keyCell) err('FIX items have no key (human-scored)');
    }

    let rubric: ParsedItem['rubric'] = null;
    if (format === 'FIX') {
      const levelsText: Record<string, string> = {};
      for (const l of lines(r.rubric ?? '')) {
        const m = /^([0-3])\s*[:.)-]\s*(.+)$/.exec(l);
        if (m) levelsText[m[1]!] = m[2]!.trim();
      }
      if (['0', '1', '2', '3'].some((s) => !levelsText[s]))
        err('FIX needs an anchored rubric "0: …" to "3: …"');
      else rubric = levelsText as ParsedItem['rubric'];
    } else if ((r.rubric ?? '').trim()) err('only FIX items have a rubric');

    let distractorRationale: ParsedItem['distractorRationale'] = null;
    const dr = (r.distractor_rationale ?? '').trim();
    if (dr) {
      distractorRationale = {};
      for (const l of lines(dr)) {
        const m = /^([12]?[A-E])\s*:\s*(.+?)(?:\s*\[([a-z]+)\])?$/i.exec(l);
        if (!m) {
          err(`distractor_rationale line "${l}" must be "X: misconception [source]"`);
          continue;
        }
        distractorRationale[m[1]!.toUpperCase()] = {
          misconception: m[2]!.trim(),
          source: m[3]?.toLowerCase() ?? null,
        };
      }
    }

    const estDifficulty = (r.est_difficulty ?? '').trim() ? Number(r.est_difficulty) : null;
    if (estDifficulty !== null && !(estDifficulty >= 0 && estDifficulty <= 1))
      err(`est_difficulty "${r.est_difficulty}" must be a proportion correct, 0–1`);
    const estSeconds = (r.est_seconds ?? '').trim() ? Number(r.est_seconds) : null;
    if (
      estSeconds !== null &&
      !(Number.isInteger(estSeconds) && estSeconds > 0 && estSeconds <= 1800)
    )
      err(`est_seconds "${r.est_seconds}" must be whole seconds, 1–1800`);

    const family = (r.family ?? '').trim() || null;

    if (ctx.exclusions?.length && stem) {
      const text = [stem, JSON.stringify(options)].join(' ');
      for (const w of leakageWarnings(text, ctx.exclusions)) warnings.push(`${where}: ${w}`);
    }

    const content = {
      itemId: id,
      version,
      form,
      isomorphSet,
      kcCodes: [...kcCodes].sort(),
      kcRole,
      soloLevel,
      format,
      family,
      stem,
      options,
      answerKey,
      distractorRationale,
      scenarioDomain: (r.scenario_domain ?? '').trim() || null,
      tNear: !!tNear,
      modelDependent,
      estDifficulty,
      estSeconds,
      rubric,
    };
    items.push({
      ...(content as Omit<ParsedItem, 'status' | 'contentSha256'>),
      status: status ?? 'DRAFT',
      contentSha256: createHash('sha256').update(canonical(content)).digest('hex'),
    });
  }
  return { items, errors, warnings };
}
