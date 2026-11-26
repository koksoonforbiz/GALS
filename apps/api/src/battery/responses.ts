/**
 * Answers and timing for delivered items (pure; unit-tested).
 * An answer must fit its item: an option that exists, a full order of the
 * steps, text within the limit. "I haven't learned this yet" clears the
 * answer. Timing merges so that resends never lose information: the first
 * shown / first interaction times keep the earliest value, the active time
 * keeps the largest cumulative value.
 */
import type { BatteryAnswer, BatteryItemFormat, BatteryResponseEntry } from '@ats/shared';
import { BATTERY_SELECTED_RESPONSE } from '@ats/shared';

type Choice = { id: string };

/** The normalised answer, or an error message. */
export function validateAnswer(
  format: BatteryItemFormat,
  options: Record<string, unknown>,
  a: BatteryAnswer,
): { answer: BatteryAnswer } | { error: string } {
  const ids = (k: string) => ((options[k] as Choice[] | undefined) ?? []).map((c) => c.id);
  const only = (allowed: string[]) => {
    const extra = Object.keys(a).filter((k) => !allowed.includes(k));
    return extra.length ? `${extra.join(', ')} not used by ${format}` : null;
  };
  switch (format) {
    case 'SELECT': {
      const e = only(['option']);
      if (e) return { error: e };
      if (!a.option || !ids('choices').includes(a.option)) return { error: 'unknown option' };
      return { answer: { option: a.option } };
    }
    case 'VERIFY': {
      const e = only(['verdict', 'reason']);
      if (e) return { error: e };
      if (!a.verdict && !a.reason) return { error: 'give a verdict or a reason' };
      if (a.reason && !ids('reasons').includes(a.reason)) return { error: 'unknown reason' };
      return {
        answer: {
          ...(a.verdict ? { verdict: a.verdict } : {}),
          ...(a.reason ? { reason: a.reason } : {}),
        },
      };
    }
    case 'SCENARIO': {
      const e = only(['tier1', 'tier2']);
      if (e) return { error: e };
      if (!a.tier1 && !a.tier2) return { error: 'give an answer to either part' };
      if (a.tier1 && !ids('tier1').includes(a.tier1)) return { error: 'unknown first-part option' };
      if (a.tier2 && !ids('tier2').includes(a.tier2))
        return { error: 'unknown second-part option' };
      return {
        answer: { ...(a.tier1 ? { tier1: a.tier1 } : {}), ...(a.tier2 ? { tier2: a.tier2 } : {}) },
      };
    }
    case 'SEQUENCE': {
      const e = only(['order']);
      if (e) return { error: e };
      const steps = ids('steps');
      const o = a.order ?? [];
      if (
        o.length !== steps.length ||
        new Set(o).size !== o.length ||
        !o.every((x) => steps.includes(x))
      )
        return { error: 'the order must list every step once' };
      return { answer: { order: o } };
    }
    case 'FIX': {
      const e = only(['text']);
      if (e) return { error: e };
      const max = (options.maxChars as number | undefined) ?? 2000;
      if (typeof a.text !== 'string') return { error: 'text missing' };
      if (a.text.length > max) return { error: `text longer than ${max} characters` };
      return { answer: { text: a.text } };
    }
  }
}

export interface StoredResponse {
  response: BatteryAnswer | null;
  ihlty: boolean;
  confidence: number | null;
  firstShownAt: Date | null;
  firstInteractionAt: Date | null;
  answeredAt: Date | null;
  activeMs: number;
}

const earliest = (a: Date | null, b: string | undefined) =>
  b === undefined ? a : !a || new Date(b) < a ? new Date(b) : a;
const latest = (a: Date | null, b: string | undefined) =>
  b === undefined ? a : !a || new Date(b) > a ? new Date(b) : a;

/** Apply one entry to the stored response (or a blank one). Throws a message on a bad entry. */
export function mergeEntry(
  format: BatteryItemFormat,
  options: Record<string, unknown>,
  stored: StoredResponse | null,
  e: BatteryResponseEntry,
): StoredResponse {
  const cur: StoredResponse = stored ?? {
    response: null,
    ihlty: false,
    confidence: null,
    firstShownAt: null,
    firstInteractionAt: null,
    answeredAt: null,
    activeMs: 0,
  };
  const selected = BATTERY_SELECTED_RESPONSE.has(format);
  if (e.ihlty !== undefined && !selected)
    throw new Error(`"I haven't learned this yet" is not offered on ${format}`);
  if (e.confidence !== undefined && e.confidence !== null && !selected)
    throw new Error(`confidence is not asked on ${format}`);
  const next: StoredResponse = {
    ...cur,
    firstShownAt: earliest(cur.firstShownAt, e.firstShownAt),
    firstInteractionAt: earliest(cur.firstInteractionAt, e.firstInteractionAt),
    answeredAt: latest(cur.answeredAt, e.answeredAt),
    activeMs: Math.max(cur.activeMs, e.activeMs ?? 0),
  };
  if (e.confidence !== undefined) next.confidence = e.confidence;
  if (e.ihlty !== undefined) next.ihlty = e.ihlty;
  if (e.response !== undefined) {
    if (e.response === null) next.response = null;
    else {
      const v = validateAnswer(format, options, e.response);
      if ('error' in v) throw new Error(v.error);
      next.response = v.answer;
    }
  }
  // "I haven't learned this yet" and an answer exclude each other: the newer one wins.
  if (e.ihlty === true) next.response = null;
  else if (e.response && next.ihlty && e.ihlty === undefined) next.ihlty = false;
  return next;
}
