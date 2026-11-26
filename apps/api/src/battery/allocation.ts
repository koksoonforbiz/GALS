/**
 * Allocation: form order (AB / BA) and the pre-tested KCs, in permuted
 * blocks of 2 or 4 within each stratum (IMPLEMENTATION_PLAN.md §3.4).
 * Pure and seeded: the same (study seed, stratum, block number) always
 * gives the same block.
 *
 * In every block AB and BA are equally frequent, and each pre-test half is
 * paired with its complement, so within a complete block every target KC
 * (and, in WP8_ORIGINAL, every prerequisite KC) is pre-tested by exactly
 * half of the learners.
 */
import { createHash } from 'crypto';
import { ageBandOf, kcSession, type BatteryConfig } from '@ats/shared';

export const ALLOCATION_VERSION = 'battery-alloc-1';

export type FormOrder = 'AB' | 'BA';

export interface BlockEntry {
  formOrder: FormOrder;
  /** target KCs pre-tested */
  preHalf: string[];
  /** prerequisite KCs pre-tested */
  prePrereqs: string[];
}

export interface Block {
  size: number;
  entries: BlockEntry[];
}

/** A deterministic stream of floats in [0, 1) from a seed string. */
export function prng(seed: string): () => number {
  let counter = 0;
  return () => {
    const h = createHash('sha256').update(`${seed}:${counter++}`).digest();
    // 48 bits → [0, 1)
    return h.readUIntBE(0, 6) / 2 ** 48;
  };
}

function pick<T>(rnd: () => number, xs: readonly T[]): T {
  return xs[Math.floor(rnd() * xs.length)]!;
}

function shuffle<T>(rnd: () => number, xs: readonly T[]): T[] {
  const a = [...xs];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [a[i], a[j]] = [a[j]!, a[i]!];
  }
  return a;
}

function combinations<T>(xs: readonly T[], k: number): T[][] {
  if (k === 0) return [[]];
  if (xs.length < k) return [];
  const [head, ...rest] = xs;
  return [...combinations(rest, k - 1).map((c) => [head!, ...c]), ...combinations(rest, k)];
}

/** Does a set of pre-tested targets meet the half-split constraints? */
export function isValidHalf(half: readonly string[], cfg: BatteryConfig): boolean {
  const s = new Set(half);
  if (s.size !== cfg.targetKcs.length / 2) return false;
  if (half.some((k) => !cfg.targetKcs.includes(k))) return false;
  for (const g of cfg.halfConstraints.together) {
    const n = g.filter((k) => s.has(k)).length;
    if (n !== 0 && n !== g.length) return false;
  }
  for (const r of cfg.halfConstraints.perSessionRange) {
    const n = half.filter((k) => {
      const ses = kcSession(k);
      return ses >= r.fromSession && ses <= r.toSession;
    }).length;
    if (n !== r.count) return false;
  }
  return true;
}

/** Every valid half of the targets, in a stable order. */
export function validHalves(cfg: BatteryConfig): string[][] {
  return combinations(cfg.targetKcs, cfg.targetKcs.length / 2)
    .filter((h) => isValidHalf(h, cfg))
    .map((h) => [...h].sort());
}

export function complement(all: readonly string[], part: readonly string[]): string[] {
  const s = new Set(part);
  return all.filter((k) => !s.has(k)).sort();
}

/**
 * One block. Each pair of entries holds a half and its complement on
 * opposite form orders; half the pairs put the half on AB, half on BA.
 */
export function buildBlock(cfg: BatteryConfig, seed: string): Block {
  const rnd = prng(seed);
  const size = pick(rnd, cfg.allocation.blockSizes);
  const halves = validHalves(cfg);
  if (!halves.length) throw new Error('no half of the targets meets the constraints');
  const preSize = Math.floor(cfg.prerequisiteKcs.length / 2);
  const entries: BlockEntry[] = [];
  for (let p = 0; p < size / 2; p++) {
    const half = pick(rnd, halves);
    const other = complement(cfg.targetKcs, half);
    let pre: string[] = [...cfg.prerequisiteKcs].sort();
    let preOther = pre;
    if (cfg.preDesign === 'WP8_ORIGINAL') {
      pre = shuffle(rnd, cfg.prerequisiteKcs).slice(0, preSize).sort();
      preOther = complement(cfg.prerequisiteKcs, pre);
    }
    // Alternate which form order gets the half, so AB and BA stay level.
    const first: FormOrder = p % 2 === 0 ? 'AB' : 'BA';
    const second: FormOrder = first === 'AB' ? 'BA' : 'AB';
    entries.push({ formOrder: first, preHalf: half, prePrereqs: pre });
    entries.push({ formOrder: second, preHalf: other, prePrereqs: preOther });
  }
  return { size, entries: shuffle(rnd, entries) };
}

/** The seed of one block. */
export const blockSeed = (studySeed: string, stratum: string, blockNo: number) =>
  `${studySeed}:${stratum}:${blockNo}`;

/** Stratum: the age band; learners who kept the old pre-test are allocated apart. */
export function stratumOf(
  age: number,
  cfg: BatteryConfig,
  source: 'NEW' | 'LEGACY_PRE',
): { ageBand: string; stratum: string } {
  const ageBand = ageBandOf(age, cfg.allocation.ageBands);
  return { ageBand, stratum: source === 'LEGACY_PRE' ? `legacy:${ageBand}` : ageBand };
}
