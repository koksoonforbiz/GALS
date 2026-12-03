/** Paste matching for AI provenance (Prompt 7). */
import { bestPasteMatch, matchHash, normaliseForMatch, pasteSimilarity } from './ai-match';

const reply =
  'Net income fell in 2025 because operating expenses grew faster than revenue [Source 2: Resource: Figures]. A second store would add fixed costs before it adds sales.';

describe('paste matching', () => {
  it('normalises case, accents, punctuation, spacing and citation labels', () => {
    expect(normaliseForMatch('Café  REVENUE, grew! [Source 1: Brief]')).toBe('cafe revenue grew');
    expect(matchHash('Revenue grew.')).toBe(matchHash('  revenue   GREW '));
  });

  it('a full or partial copy scores 1; an edited copy scores by shared 5-word shingles', () => {
    expect(pasteSimilarity(reply, reply)).toBe(1);
    expect(
      pasteSimilarity('A second store would add fixed costs before it adds sales.', reply),
    ).toBe(1);
    const edited =
      'Net income fell in 2025 because operating expenses grew faster than revenue. So a second store would add fixed costs early.';
    const s = pasteSimilarity(edited, reply);
    expect(s).toBeGreaterThan(0.5);
    expect(s).toBeLessThan(1);
    expect(
      pasteSimilarity(
        'Our own idea is to open a pop-up stall at the weekend market instead.',
        reply,
      ),
    ).toBe(0);
  });

  it('picks the best reply above the threshold; short pastes are ignored', () => {
    const other = { id: 'b', content: 'Cloud buckets should never be public by default.' };
    const best = bestPasteMatch('a second store would add fixed costs before it adds sales', [
      other,
      { id: 'a', content: reply },
    ]);
    expect(best?.reply.id).toBe('a');
    expect(bestPasteMatch('fixed costs', [{ id: 'a', content: reply }])).toBeNull();
    expect(
      bestPasteMatch('Completely unrelated text that the student wrote on their own today.', [
        { id: 'a', content: reply },
      ]),
    ).toBeNull();
  });
});
