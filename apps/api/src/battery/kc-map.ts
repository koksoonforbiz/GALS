/**
 * KC map workbook → validated KCs and edges (IMPLEMENTATION_PLAN.md §3.1).
 * Pure: the import script reads the sheets and writes the result.
 *
 * Refuses (errors): duplicate or malformed KC ids, unknown values, an edge
 * whose end is not a KC, a KC map edge list that disagrees with the Edges
 * sheet, a cycle, and a chain of necessary edges longer than `maxDepth`
 * edges (WP4 G-2, necessary edges only: Checkpoint 1).
 */
import { KC_CODE } from '@ats/shared';
import type { SheetRow } from './xlsx';

export type KcLevel = 'TARGET' | 'PREREQUISITE';
export type KcPriority = 'CORE' | 'STANDARD' | 'SUPPORTING';
export type Solo = 'UNISTRUCTURAL' | 'MULTISTRUCTURAL' | 'RELATIONAL' | 'EXTENDED_ABSTRACT';
export type Dependence = 'NO' | 'LOW' | 'HIGH';
export type Strength = 'NECESSARY' | 'HELPFUL';

export interface ParsedKc {
  kcCode: string;
  level: KcLevel;
  session: number;
  priority: KcPriority;
  statement: string;
  kcType: string;
  targetSolo: Solo;
  modelDependent: Dependence;
  assessNote: string | null;
  stemTerms: string | null;
  misconceptions: Array<{ text: string; source: string | null }>;
  exclusions: string | null;
  assessedIn: string | null;
  smeDecision: string | null;
  smeNotes: string | null;
}

export interface ParsedEdge {
  kc: string;
  prerequisite: string;
  strength: Strength;
  sme1Rating: string | null;
  sme2Rating: string | null;
  notes: string | null;
}

export interface ExclusionRow {
  session: string;
  slideType: string;
  item: string;
  text: string;
}

export interface KcMapReport {
  kcs: number;
  targets: number;
  prerequisites: number;
  byPriority: Record<KcPriority, number>;
  edges: number;
  necessary: number;
  helpful: number;
  smeRatingsFilled: number;
  longestNecessaryChain: { edges: number; chains: string[][] };
  maxDepth: number;
  acyclic: boolean;
  exclusions: number;
  warnings: string[];
}

export interface KcMapResult {
  kcs: ParsedKc[];
  edges: ParsedEdge[];
  exclusions: ExclusionRow[];
  report: KcMapReport;
  errors: string[];
}

/** Column names in the KC map sheet (header row 1). */
const COL = {
  id: 'KC ID',
  level: 'Level',
  session: 'Session',
  priority: 'Priority',
  statement: 'KC statement',
  type: 'Type',
  solo: 'Target SOLO depth',
  edges: 'Prerequisite edges (N = necessary, H = helpful)',
  misconceptions: 'Common misconceptions [source]',
  dependent: 'Model-dependent?',
  assess: 'How to assess the principle (model-dependent KCs)',
  terms: 'Course terms to define in the stem',
  avoid: 'Course practice material to avoid (no reuse)',
  smeDecision: 'SME decision',
  smeNotes: 'SME notes',
  assessedIn: 'Assessed in (Stage 2 draft)',
} as const;

const EDGE_COL = {
  kc: 'KC',
  prerequisite: 'Prerequisite KC',
  edge: 'Proposed edge',
  sme1: 'SME 1 rating',
  sme2: 'SME 2 rating',
  notes: 'Notes',
} as const;

const DASH = /^[—–-]?$/;
const opt = (s: string | undefined) => (s && !DASH.test(s.trim()) ? s.trim() : null);

function oneOf<T extends string>(
  value: string | undefined,
  map: Record<string, T>,
  what: string,
  where: string,
  errors: string[],
): T {
  const k = (value ?? '').trim().toLowerCase();
  const v = map[k];
  if (!v) errors.push(`${where}: unknown ${what} "${value ?? ''}"`);
  return v ?? (Object.values(map)[0] as T);
}

const LEVELS: Record<string, KcLevel> = { target: 'TARGET', prerequisite: 'PREREQUISITE' };
const PRIORITIES: Record<string, KcPriority> = {
  core: 'CORE',
  standard: 'STANDARD',
  supporting: 'SUPPORTING',
};
const SOLOS: Record<string, Solo> = {
  unistructural: 'UNISTRUCTURAL',
  multistructural: 'MULTISTRUCTURAL',
  relational: 'RELATIONAL',
  'extended abstract': 'EXTENDED_ABSTRACT',
};
const DEPENDENCE: Record<string, Dependence> = { no: 'NO', low: 'LOW', high: 'HIGH' };
const STRENGTHS: Record<string, Strength> = { necessary: 'NECESSARY', helpful: 'HELPFUL' };

/** "1. text [slide] / 2. text [theory]" or one per line → [{ text, source }]. */
export function parseMisconceptions(cell: string): Array<{ text: string; source: string | null }> {
  if (!cell || DASH.test(cell)) return [];
  return cell
    .split(/\s*(?:\n|\s\/\s)\s*(?=\d+\.\s)/)
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => {
      const body = s.replace(/^\d+\.\s*/, '');
      const m = /\s*\[([a-z]+)\]\s*$/i.exec(body);
      return {
        text: (m ? body.slice(0, m.index) : body).trim(),
        source: m ? m[1]!.toLowerCase() : null,
      };
    });
}

/** "S1.K1 (N) / P.K2 (H)" → [{ prerequisite, strength }]. */
export function parseEdgeCell(cell: string): Array<{ prerequisite: string; strength: Strength }> {
  const out: Array<{ prerequisite: string; strength: Strength }> = [];
  for (const m of cell.matchAll(/([PS]\d?\.K\d+)\s*\(([NH])\)/g))
    out.push({ prerequisite: m[1]!, strength: m[2] === 'N' ? 'NECESSARY' : 'HELPFUL' });
  return out;
}

function parseSession(v: string | undefined, level: KcLevel, where: string, errors: string[]) {
  const s = (v ?? '').trim();
  if (/^prerequisite$/i.test(s)) return 0;
  const m = /^S([1-8])$/.exec(s);
  if (m) return Number(m[1]);
  errors.push(`${where}: unknown session "${s}"`);
  return level === 'PREREQUISITE' ? 0 : 1;
}

/**
 * Longest chain of necessary edges, counted in edges, and every chain that
 * reaches it (each as [kc, its prerequisite, …]). Call only on an acyclic graph.
 */
export function longestNecessaryChain(edges: ParsedEdge[]): { edges: number; chains: string[][] } {
  const pre = new Map<string, string[]>();
  for (const e of edges)
    if (e.strength === 'NECESSARY') pre.set(e.kc, [...(pre.get(e.kc) ?? []), e.prerequisite]);
  const depth = new Map<string, number>();
  const d = (k: string): number => {
    const hit = depth.get(k);
    if (hit !== undefined) return hit;
    const v = Math.max(0, ...(pre.get(k) ?? []).map((p) => d(p) + 1));
    depth.set(k, v);
    return v;
  };
  const nodes = new Set(edges.flatMap((e) => [e.kc, e.prerequisite]));
  const max = Math.max(0, ...[...nodes].map(d));
  const walk = (k: string): string[][] =>
    d(k) === 0
      ? [[k]]
      : (pre.get(k) ?? [])
          .filter((p) => d(p) === d(k) - 1)
          .flatMap((p) => walk(p).map((c) => [k, ...c]));
  const chains = max ? [...nodes].filter((k) => d(k) === max).flatMap(walk) : [];
  return { edges: max, chains };
}

/** Any directed cycle over all edges (necessary and helpful). */
function hasCycle(edges: ParsedEdge[]): boolean {
  const pre = new Map<string, string[]>();
  for (const e of edges) pre.set(e.kc, [...(pre.get(e.kc) ?? []), e.prerequisite]);
  const state = new Map<string, 1 | 2>();
  const visit = (k: string): boolean => {
    const s = state.get(k);
    if (s === 1) return true;
    if (s === 2) return false;
    state.set(k, 1);
    for (const p of pre.get(k) ?? []) if (visit(p)) return true;
    state.set(k, 2);
    return false;
  };
  return [...pre.keys()].some(visit);
}

export function parseKcMap(input: {
  kcRows: SheetRow[];
  edgeRows: SheetRow[];
  exclusionRows?: SheetRow[];
  maxDepth?: number;
}): KcMapResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  const maxDepth = input.maxDepth ?? 4;

  const kcs: ParsedKc[] = [];
  const seen = new Set<string>();
  const mapEdges: ParsedEdge[] = [];
  for (const r of input.kcRows) {
    const where = `KC map row ${r.__row}`;
    const code = (r[COL.id] ?? '').trim();
    if (!KC_CODE.test(code)) {
      errors.push(`${where}: malformed KC id "${code}"`);
      continue;
    }
    if (seen.has(code)) errors.push(`${where}: duplicate KC id ${code}`);
    seen.add(code);
    const level = oneOf(r[COL.level], LEVELS, 'level', where, errors);
    if ((level === 'PREREQUISITE') !== code.startsWith('P.'))
      errors.push(`${where}: ${code} has level ${level}`);
    const session = parseSession(r[COL.session], level, where, errors);
    if (session && !code.startsWith(`S${session}.`))
      errors.push(`${where}: ${code} is listed under session ${session}`);
    if (!(r[COL.statement] ?? '').trim()) errors.push(`${where}: ${code} has no statement`);
    kcs.push({
      kcCode: code,
      level,
      session,
      priority: oneOf(r[COL.priority], PRIORITIES, 'priority', where, errors),
      statement: (r[COL.statement] ?? '').trim(),
      kcType: (r[COL.type] ?? '').trim(),
      targetSolo: oneOf(r[COL.solo], SOLOS, 'SOLO level', where, errors),
      modelDependent: oneOf(r[COL.dependent], DEPENDENCE, 'model-dependent flag', where, errors),
      assessNote: opt(r[COL.assess]),
      stemTerms: opt(r[COL.terms]),
      misconceptions: parseMisconceptions(r[COL.misconceptions] ?? ''),
      exclusions: opt(r[COL.avoid]),
      assessedIn: opt(r[COL.assessedIn]),
      smeDecision: opt(r[COL.smeDecision]),
      smeNotes: opt(r[COL.smeNotes]),
    });
    for (const e of parseEdgeCell(r[COL.edges] ?? ''))
      mapEdges.push({ kc: code, ...e, sme1Rating: null, sme2Rating: null, notes: null });
  }

  const edges: ParsedEdge[] = [];
  const edgeKeys = new Set<string>();
  for (const r of input.edgeRows) {
    const where = `Edges row ${r.__row}`;
    const kc = (r[EDGE_COL.kc] ?? '').trim();
    const prerequisite = (r[EDGE_COL.prerequisite] ?? '').trim();
    const strength = oneOf(r[EDGE_COL.edge], STRENGTHS, 'edge strength', where, errors);
    if (!seen.has(kc)) errors.push(`${where}: edge from unknown KC "${kc}"`);
    if (!seen.has(prerequisite))
      errors.push(`${where}: edge to unknown prerequisite "${prerequisite}"`);
    if (kc === prerequisite) errors.push(`${where}: ${kc} is its own prerequisite`);
    const key = `${kc}<${prerequisite}`;
    if (edgeKeys.has(key)) errors.push(`${where}: duplicate edge ${prerequisite} → ${kc}`);
    edgeKeys.add(key);
    edges.push({
      kc,
      prerequisite,
      strength,
      sme1Rating: opt(r[EDGE_COL.sme1]),
      sme2Rating: opt(r[EDGE_COL.sme2]),
      notes: opt(r[EDGE_COL.notes]),
    });
  }

  // The KC map's edge column and the Edges sheet must say the same thing.
  const sig = (e: ParsedEdge) => `${e.prerequisite} → ${e.kc} (${e.strength})`;
  const a = new Set(mapEdges.map(sig));
  const b = new Set(edges.map(sig));
  for (const s of a) if (!b.has(s)) errors.push(`edge in KC map but not in Edges sheet: ${s}`);
  for (const s of b) if (!a.has(s)) errors.push(`edge in Edges sheet but not in KC map: ${s}`);

  const acyclic = !hasCycle(edges);
  if (!acyclic) errors.push('the prerequisite graph has a cycle');
  const chain = acyclic ? longestNecessaryChain(edges) : null;
  if (chain && chain.edges > maxDepth)
    errors.push(
      `longest chain of necessary edges is ${chain.edges} edges (limit ${maxDepth}): ${chain.chains
        .map((c) => c.join(' ← '))
        .join('; ')}`,
    );

  // Edges point to earlier KCs (prerequisites → S1 → … → S8): warn otherwise.
  const sessionOf = new Map(kcs.map((k) => [k.kcCode, k.session]));
  for (const e of edges) {
    const s = sessionOf.get(e.kc);
    const p = sessionOf.get(e.prerequisite);
    if (s !== undefined && p !== undefined && p > s)
      warnings.push(`edge ${e.prerequisite} → ${e.kc} points to a later session`);
  }

  const exclusions: ExclusionRow[] = (input.exclusionRows ?? [])
    .map((r) => ({
      session: (r['Session'] ?? '').trim(),
      slideType: (r['Slide type'] ?? '').trim(),
      item: (r['Slide or item'] ?? '').trim(),
      text: (r['What it contains (do not reuse or paraphrase)'] ?? '').trim(),
    }))
    .filter((x) => x.text);

  const byPriority = { CORE: 0, STANDARD: 0, SUPPORTING: 0 } as Record<KcPriority, number>;
  for (const k of kcs) byPriority[k.priority]++;
  const report: KcMapReport = {
    kcs: kcs.length,
    targets: kcs.filter((k) => k.level === 'TARGET').length,
    prerequisites: kcs.filter((k) => k.level === 'PREREQUISITE').length,
    byPriority,
    edges: edges.length,
    necessary: edges.filter((e) => e.strength === 'NECESSARY').length,
    helpful: edges.filter((e) => e.strength === 'HELPFUL').length,
    smeRatingsFilled: edges.filter((e) => e.sme1Rating || e.sme2Rating).length,
    longestNecessaryChain: chain ?? { edges: -1, chains: [] },
    maxDepth,
    acyclic,
    exclusions: exclusions.length,
    warnings,
  };
  return { kcs, edges, exclusions, report, errors };
}
