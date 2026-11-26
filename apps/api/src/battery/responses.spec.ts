import { validateAnswer, mergeEntry } from './responses';
import { contaminationFlags } from './contamination';

const SELECT = { choices: ['A', 'B', 'C', 'D'].map((id) => ({ id, text: id })) };
const VERIFY = {
  verdicts: [{ id: 'CORRECT' }, { id: 'NOT_CORRECT' }],
  reasons: ['A', 'B', 'C', 'D'].map((id) => ({ id, text: id })),
};
const SCENARIO = {
  tier1: [{ id: 'A' }, { id: 'B' }],
  tier2: [{ id: 'A' }, { id: 'B' }, { id: 'C' }],
};
const SEQUENCE = { steps: ['A', 'B', 'C', 'D'].map((id) => ({ id, text: id })) };

describe('answers fit their item', () => {
  it('SELECT', () => {
    expect(validateAnswer('SELECT', SELECT, { option: 'C' })).toEqual({ answer: { option: 'C' } });
    expect(validateAnswer('SELECT', SELECT, { option: 'E' })).toEqual({ error: 'unknown option' });
    expect(validateAnswer('SELECT', SELECT, { option: 'A', text: 'x' })).toMatchObject({
      error: /text not used/,
    });
  });
  it('VERIFY and SCENARIO accept one part at a time', () => {
    expect(validateAnswer('VERIFY', VERIFY, { verdict: 'NOT_CORRECT' })).toEqual({
      answer: { verdict: 'NOT_CORRECT' },
    });
    expect(validateAnswer('VERIFY', VERIFY, { reason: 'Z' })).toEqual({ error: 'unknown reason' });
    expect(validateAnswer('SCENARIO', SCENARIO, { tier1: 'B', tier2: 'C' })).toEqual({
      answer: { tier1: 'B', tier2: 'C' },
    });
    expect(validateAnswer('SCENARIO', SCENARIO, { tier2: 'D' })).toMatchObject({
      error: /second-part/,
    });
  });
  it('SEQUENCE needs every step once', () => {
    expect(validateAnswer('SEQUENCE', SEQUENCE, { order: ['C', 'A', 'D', 'B'] })).toMatchObject({
      answer: {},
    });
    expect(validateAnswer('SEQUENCE', SEQUENCE, { order: ['C', 'A', 'D'] })).toMatchObject({
      error: /every step once/,
    });
    expect(validateAnswer('SEQUENCE', SEQUENCE, { order: ['C', 'A', 'D', 'D'] })).toMatchObject({
      error: /every step once/,
    });
  });
  it('FIX keeps to the limit', () => {
    expect(validateAnswer('FIX', { maxChars: 10 }, { text: 'short' })).toEqual({
      answer: { text: 'short' },
    });
    expect(validateAnswer('FIX', { maxChars: 10 }, { text: 'much too long' })).toMatchObject({
      error: /longer than 10/,
    });
  });
});

describe('merging entries', () => {
  const t = (s: number) => new Date(Date.UTC(2026, 11, 1, 10, 0, s)).toISOString();

  it('keeps the earliest first times, the latest answer time and the largest active time', () => {
    let r = mergeEntry('SELECT', SELECT, null, {
      deliveryId: 'd',
      firstShownAt: t(5),
      activeMs: 900,
    });
    r = mergeEntry('SELECT', SELECT, r, {
      deliveryId: 'd',
      firstShownAt: t(9),
      firstInteractionAt: t(7),
      answeredAt: t(8),
      response: { option: 'A' },
      activeMs: 500,
    });
    r = mergeEntry('SELECT', SELECT, r, {
      deliveryId: 'd',
      firstInteractionAt: t(6),
      answeredAt: t(12),
      response: { option: 'B' },
      confidence: 3,
      activeMs: 4000,
    });
    expect(r).toMatchObject({
      response: { option: 'B' },
      confidence: 3,
      activeMs: 4000,
      firstShownAt: new Date(t(5)),
      firstInteractionAt: new Date(t(6)),
      answeredAt: new Date(t(12)),
    });
  });

  it('"I haven\'t learned this yet" clears the answer, and a new answer clears it', () => {
    let r = mergeEntry('VERIFY', VERIFY, null, {
      deliveryId: 'd',
      response: { verdict: 'CORRECT' },
    });
    r = mergeEntry('VERIFY', VERIFY, r, { deliveryId: 'd', ihlty: true, confidence: 1 });
    expect(r).toMatchObject({ ihlty: true, response: null, confidence: 1 });
    r = mergeEntry('VERIFY', VERIFY, r, { deliveryId: 'd', response: { reason: 'B' } });
    expect(r).toMatchObject({ ihlty: false, response: { reason: 'B' } });
  });

  it('refuses "haven\'t learned" and confidence on FIX, and bad answers', () => {
    expect(() =>
      mergeEntry('FIX', { maxChars: 100 }, null, { deliveryId: 'd', ihlty: true }),
    ).toThrow(/not offered/);
    expect(() =>
      mergeEntry('FIX', { maxChars: 100 }, null, { deliveryId: 'd', confidence: 2 }),
    ).toThrow(/not asked/);
    expect(() =>
      mergeEntry('SELECT', SELECT, null, { deliveryId: 'd', response: { option: 'Q' } }),
    ).toThrow(/unknown option/);
  });

  it('null clears an answer', () => {
    const r = mergeEntry('SELECT', SELECT, null, { deliveryId: 'd', response: { option: 'A' } });
    expect(
      mergeEntry('SELECT', SELECT, r, { deliveryId: 'd', response: null }).response,
    ).toBeNull();
  });
});

describe('contamination flags', () => {
  const span = { fromMs: 1_000_000, toMs: 2_000_000 };
  const P = '/student/courses/c/battery/pre';

  it('counts hidden tabs and other windows over 10 s on the battery page only', () => {
    const f = contaminationFlags(
      [
        { visibleState: 'hidden', pageUrl: P, timestamp: 1_100_000, hiddenDurationMs: null },
        { visibleState: 'visible', pageUrl: P, timestamp: 1_125_000, hiddenDurationMs: 25_000 },
        { visibleState: 'blurred', pageUrl: P, timestamp: 1_200_000, hiddenDurationMs: null },
        { visibleState: 'visible', pageUrl: P, timestamp: 1_215_000, hiddenDurationMs: 15_000 },
        { visibleState: 'hidden', pageUrl: P, timestamp: 1_300_000, hiddenDurationMs: null },
        { visibleState: 'visible', pageUrl: P, timestamp: 1_305_000, hiddenDurationMs: 5_000 },
        {
          visibleState: 'hidden',
          pageUrl: '/student/courses/c',
          timestamp: 1_400_000,
          hiddenDurationMs: null,
        },
        {
          visibleState: 'visible',
          pageUrl: '/student/courses/c',
          timestamp: 1_460_000,
          hiddenDurationMs: 60_000,
        },
        { visibleState: 'hidden', pageUrl: P, timestamp: 2_100_000, hiddenDurationMs: null },
        { visibleState: 'visible', pageUrl: P, timestamp: 2_200_000, hiddenDurationMs: 100_000 },
      ],
      [
        { action: 'paste', pageUrl: P, timestamp: 1_500_000, textLength: 51 },
        { action: 'paste', pageUrl: P, timestamp: 1_510_000, textLength: 50 },
        { action: 'paste', pageUrl: P, timestamp: 1_520_000, textLength: 300 },
        { action: 'copy', pageUrl: P, timestamp: 1_530_000, textLength: 40 },
        { action: 'paste', pageUrl: '/student', timestamp: 1_540_000, textLength: 900 },
      ],
      span,
    );
    expect(f).toEqual({
      hiddenOver10s: 1,
      longestHiddenMs: 25_000,
      awayOver10s: 1,
      longestAwayMs: 15_000,
      pastesOver50: 2,
      longestPaste: 300,
      copies: 1,
    });
  });
});
