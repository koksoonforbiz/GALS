import { DEFAULT_BATTERY_CONFIG, kcSession, type BatteryConfig } from '@ats/shared';
import { buildBlock, isValidHalf, prng, stratumOf, validHalves, complement } from './allocation';
import { checkConfig, assessmentDefs } from './study';
import type { KcLevel } from './kc-map';

const cfg = DEFAULT_BATTERY_CONFIG;
const SEEDS = 1200;

describe('half split', () => {
  it('has 48 valid halves, each with a valid complement, each KC in exactly half', () => {
    const halves = validHalves(cfg);
    expect(halves).toHaveLength(48);
    for (const h of halves) expect(isValidHalf(complement(cfg.targetKcs, h), cfg)).toBe(true);
    for (const k of cfg.targetKcs) expect(halves.filter((h) => h.includes(k)).length).toBe(24);
  });

  it('keeps S2.K4 with S2.K9 and takes 3 from sessions 1–4 and 2 from 5–8', () => {
    for (const h of validHalves(cfg)) {
      expect(h.includes('S2.K4')).toBe(h.includes('S2.K9'));
      expect(h.filter((k) => kcSession(k) <= 4)).toHaveLength(3);
      expect(h.filter((k) => kcSession(k) >= 5)).toHaveLength(2);
    }
  });
});

describe(`blocks (property test over ${SEEDS} seeds)`, () => {
  const check = (c: BatteryConfig) => {
    const sizes = new Set<number>();
    for (let s = 0; s < SEEDS; s++) {
      const b = buildBlock(c, `seed-${s}`);
      sizes.add(b.size);
      expect(c.allocation.blockSizes).toContain(b.size);
      expect(b.entries).toHaveLength(b.size);
      // AB and BA equally frequent.
      expect(b.entries.filter((e) => e.formOrder === 'AB')).toHaveLength(b.size / 2);
      for (const e of b.entries) {
        expect(isValidHalf(e.preHalf, c)).toBe(true);
        // No PRE/POST overlap is structural: PRE uses the first form of the order, POST the other.
        expect(e.formOrder[0]).not.toBe(e.formOrder[1]);
      }
      // Every target KC pre-tested by exactly half of the block.
      for (const k of c.targetKcs)
        expect(b.entries.filter((e) => e.preHalf.includes(k))).toHaveLength(b.size / 2);
      // Prerequisites: all in PREFERRED; half (paired with the complement) in WP8_ORIGINAL.
      for (const k of c.prerequisiteKcs) {
        const n = b.entries.filter((e) => e.prePrereqs.includes(k)).length;
        expect(n).toBe(c.preDesign === 'PREFERRED' ? b.size : b.size / 2);
      }
      // Same seed, same block.
      expect(buildBlock(c, `seed-${s}`)).toEqual(b);
    }
    expect([...sizes].sort()).toEqual([...c.allocation.blockSizes].sort());
  };

  it('PREFERRED', () => check(cfg));

  it('WP8_ORIGINAL: prerequisites split 3 / 4 with the complement', () => {
    const wp8: BatteryConfig = { ...cfg, preDesign: 'WP8_ORIGINAL' };
    check(wp8);
    const b = buildBlock(wp8, 'x');
    for (const e of b.entries) expect([3, 4]).toContain(e.prePrereqs.length);
  });

  it('uses every valid half over many blocks', () => {
    const seen = new Set<string>();
    for (let s = 0; s < SEEDS; s++)
      for (const e of buildBlock(cfg, `u-${s}`).entries) seen.add(e.preHalf.join(','));
    expect(seen.size).toBe(48);
  });
});

describe('helpers', () => {
  it('prng is deterministic and in [0, 1)', () => {
    const a = prng('k');
    const b = prng('k');
    for (let i = 0; i < 100; i++) {
      const x = a();
      expect(x).toBe(b());
      expect(x).toBeGreaterThanOrEqual(0);
      expect(x).toBeLessThan(1);
    }
  });

  it('age bands and strata', () => {
    expect(stratumOf(39, cfg, 'NEW')).toEqual({ ageBand: 'lt40', stratum: 'lt40' });
    expect(stratumOf(40, cfg, 'NEW').ageBand).toBe('40to54');
    expect(stratumOf(54, cfg, 'NEW').ageBand).toBe('40to54');
    expect(stratumOf(55, cfg, 'LEGACY_PRE')).toEqual({
      ageBand: '55plus',
      stratum: 'legacy:55plus',
    });
  });
});

describe('study configuration', () => {
  const levels = new Map<string, KcLevel>([
    ...cfg.targetKcs.map((k) => [k, 'TARGET'] as [string, KcLevel]),
    ...cfg.prerequisiteKcs.map((k) => [k, 'PREREQUISITE'] as [string, KcLevel]),
  ]);

  it('accepts the defaults and lists the occasions', () => {
    const r = checkConfig(cfg, levels);
    expect(r.errors).toEqual([]);
    expect(assessmentDefs(r.config!).map((d) => `${d.role}:${d.formRule}`)).toEqual([
      'PRE:FIRST_AB',
      'POST_IMMEDIATE:OTHER_AB',
      'R_DELAYED:C',
      'T_NEAR:T1',
    ]);
  });

  it('refuses KCs that are not in the KC map or have the wrong level', () => {
    const r = checkConfig({ ...cfg, targetKcs: [...cfg.targetKcs.slice(0, 9), 'S1.K9'] }, levels);
    expect(r.errors).toContain('target S1.K9 is not a target KC in this KC map');
  });

  it('refuses constraints no half can meet, and bad shapes', () => {
    const impossible = {
      ...cfg,
      halfConstraints: {
        together: [['S2.K4', 'S2.K9', 'S1.K4', 'S3.K6']],
        perSessionRange: cfg.halfConstraints.perSessionRange,
      },
    };
    expect(checkConfig(impossible, levels).errors).toContain(
      'no half of the targets meets halfConstraints',
    );
    expect(checkConfig({ ...cfg, delayedExtraSet2Kcs: ['P.K1'] }, levels).errors.join()).toMatch(
      /not a target/,
    );
    expect(checkConfig({ ...cfg, prePrereqItems: 3 }, levels).config).toBeNull();
  });
});
