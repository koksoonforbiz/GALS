import * as fs from 'fs';
import * as path from 'path';
import { isAdjacentSwap, resolveFix, scoreBatteryItem, type BatteryFixRow } from '@ats/shared';

describe('rule scores', () => {
  it('SELECT', () => {
    expect(scoreBatteryItem('SELECT', { option: 'B' }, { option: 'B' }, false)).toEqual({
      score: 1,
      max: 1,
      rule: 'SELECT:key',
    });
    expect(scoreBatteryItem('SELECT', { option: 'B' }, { option: 'C' }, false).score).toBe(0);
  });

  it('VERIFY and SCENARIO need both tiers', () => {
    const v = { verdict: 'NOT_CORRECT' as const, reason: 'C' };
    expect(
      scoreBatteryItem('VERIFY', v, { verdict: 'NOT_CORRECT', reason: 'C' }, false),
    ).toMatchObject({ score: 1, rule: 'VERIFY:both' });
    expect(
      scoreBatteryItem('VERIFY', v, { verdict: 'NOT_CORRECT', reason: 'A' }, false),
    ).toMatchObject({ score: 0, rule: 'VERIFY:not-both' });
    expect(scoreBatteryItem('VERIFY', v, { verdict: 'NOT_CORRECT' }, false).score).toBe(0);
    const t = { tier1: 'A', tier2: 'D' };
    expect(scoreBatteryItem('SCENARIO', t, { tier1: 'A', tier2: 'D' }, false).score).toBe(1);
    expect(scoreBatteryItem('SCENARIO', t, { tier1: 'A', tier2: 'C' }, false).score).toBe(0);
  });

  it('SEQUENCE: 2 exact, 1 for one adjacent swap, else 0', () => {
    const k = { order: ['C', 'A', 'D', 'B'] };
    expect(scoreBatteryItem('SEQUENCE', k, { order: ['C', 'A', 'D', 'B'] }, false)).toMatchObject({
      score: 2,
      max: 2,
      rule: 'SEQUENCE:exact',
    });
    expect(scoreBatteryItem('SEQUENCE', k, { order: ['A', 'C', 'D', 'B'] }, false)).toMatchObject({
      score: 1,
      rule: 'SEQUENCE:adjacent-swap',
    });
    expect(scoreBatteryItem('SEQUENCE', k, { order: ['C', 'A', 'B', 'D'] }, false).score).toBe(1);
    expect(scoreBatteryItem('SEQUENCE', k, { order: ['D', 'A', 'C', 'B'] }, false).score).toBe(0); // non-adjacent swap
    expect(scoreBatteryItem('SEQUENCE', k, { order: ['A', 'D', 'C', 'B'] }, false).score).toBe(0); // two moves
    expect(isAdjacentSwap(['B', 'A'], ['A', 'B'])).toBe(true);
    expect(isAdjacentSwap(['A', 'B'], ['A', 'B'])).toBe(false);
  });

  it('"I haven\'t learned this yet" and blanks score 0 under their own rule; FIX is human', () => {
    expect(scoreBatteryItem('SELECT', { option: 'B' }, { option: 'B' }, true)).toMatchObject({
      score: 0,
      rule: 'ihlty',
    });
    expect(scoreBatteryItem('SELECT', { option: 'B' }, null, false)).toMatchObject({
      score: 0,
      rule: 'omitted',
    });
    expect(scoreBatteryItem('SEQUENCE', { order: ['A', 'B'] }, null, false)).toMatchObject({
      score: 0,
      max: 2,
    });
    expect(scoreBatteryItem('FIX', null, { text: 'a rewrite' }, false)).toEqual({
      score: null,
      max: 3,
      rule: 'FIX:human',
    });
  });
});

describe('FIX resolution', () => {
  const at = (s: number) => new Date(Date.UTC(2026, 11, 1, 9, 0, s));
  const r = (
    raterId: string,
    score: number,
    s: number,
    role: 'RATER' | 'ADJUDICATOR' = 'RATER',
  ): BatteryFixRow => ({
    raterId,
    role,
    score,
    createdAt: at(s),
  });

  it('waits for two raters', () => {
    expect(resolveFix([])).toEqual({ state: 'NEEDS_RATERS', raters: [] });
    expect(resolveFix([r('a', 2, 1)])).toEqual({ state: 'NEEDS_RATERS', raters: [2] });
  });

  it('takes the mean when 0 or 1 point apart', () => {
    expect(resolveFix([r('a', 2, 1), r('b', 2, 2)])).toMatchObject({
      state: 'RESOLVED',
      final: 2,
      scorer: 'human:mean',
    });
    expect(resolveFix([r('a', 2, 1), r('b', 3, 2)])).toMatchObject({
      state: 'RESOLVED',
      final: 2.5,
    });
  });

  it('needs an adjudicator when more than 1 apart; the latest adjudication counts', () => {
    const two = [r('a', 3, 1), r('b', 1, 2)];
    expect(resolveFix(two)).toEqual({ state: 'NEEDS_ADJUDICATION', raters: [3, 1] });
    expect(
      resolveFix([...two, r('c', 2, 3, 'ADJUDICATOR'), r('c', 1, 4, 'ADJUDICATOR')]),
    ).toMatchObject({
      state: 'RESOLVED',
      final: 1,
      scorer: 'human:adjudicator',
    });
  });

  it("uses each rater's latest correction, and only the first two raters", () => {
    const rows = [r('a', 3, 1), r('b', 0, 2), r('b', 2, 5), r('c', 0, 3)];
    expect(resolveFix(rows)).toMatchObject({ state: 'RESOLVED', raters: [3, 2], final: 2.5 });
  });
});

it('the battery module never imports an LLM or grading service', () => {
  const dir = __dirname;
  const forbidden =
    /(llm|bedrock|openai|anthropic|learning-interventions|question-generation|grading|worker|ai-)/i;
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.ts') && !x.endsWith('.spec.ts'))) {
    const imports = [...fs.readFileSync(path.join(dir, f), 'utf8').matchAll(/from '([^']+)'/g)].map(
      (m) => m[1]!,
    );
    expect([f, imports.filter((i) => forbidden.test(i))]).toEqual([f, []]);
  }
});
