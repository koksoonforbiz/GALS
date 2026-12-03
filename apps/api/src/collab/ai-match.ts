import { createHash } from 'node:crypto';

/**
 * Paste matching (Prompt 7): does text pasted into a document come from one
 * of the student's own AI replies? Text is normalised (case, accents,
 * punctuation, spacing); an exact or contained match scores 1, otherwise the
 * score is the share of the pasted text's 5-word shingles found in the reply
 * (containment, so pasting part of a long reply still matches).
 */
export const PASTE_MIN_CHARS = 40;
export const PASTE_MATCH_THRESHOLD = 0.6;
const K = 5;

export function normaliseForMatch(text: string): string {
  return text
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/\[(source|figure)[^\]]*\]/g, ' ') // citation labels are often dropped when pasting
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

export function matchHash(text: string): string {
  return createHash('sha256').update(normaliseForMatch(text)).digest('hex');
}

export function shingles(normalised: string, k = K): Set<string> {
  const words = normalised.split(' ').filter(Boolean);
  const out = new Set<string>();
  if (words.length < k) {
    if (words.length) out.add(words.join(' '));
    return out;
  }
  for (let i = 0; i + k <= words.length; i++) out.add(words.slice(i, i + k).join(' '));
  return out;
}

/** 0..1: how much of the pasted text appears in the reply. */
export function pasteSimilarity(pasted: string, reply: string): number {
  const p = normaliseForMatch(pasted);
  const r = normaliseForMatch(reply);
  if (!p || !r) return 0;
  if (p === r || r.includes(p)) return 1;
  const ps = shingles(p);
  const rs = shingles(r);
  if (!ps.size) return 0;
  let hit = 0;
  for (const s of ps) if (rs.has(s)) hit++;
  return hit / ps.size;
}

export function bestPasteMatch<T extends { content: string }>(
  pasted: string,
  replies: T[],
): { reply: T; similarity: number } | null {
  if (normaliseForMatch(pasted).length < PASTE_MIN_CHARS) return null;
  let best: { reply: T; similarity: number } | null = null;
  for (const reply of replies) {
    const similarity = pasteSimilarity(pasted, reply.content);
    if (!best || similarity > best.similarity) best = { reply, similarity };
  }
  return best && best.similarity >= PASTE_MATCH_THRESHOLD ? best : null;
}
