/**
 * Draws saved highlights on the PDF text layer (react-pdf customTextRenderer).
 *
 * Highlights are stored as text plus a page number, not as positions, so
 * they are found again by matching text. pdf.js splits a page into text
 * items (roughly one per line run); an item is marked when it lies inside a
 * highlight, when a highlight lies inside it, or where the highlight starts
 * or ends part-way through it.
 */

export interface PdfMarkHighlight {
  text: string;
  color: string;
  /** null: the highlight was saved without a page (several pages at once). */
  pageNumber: number | null;
}

const MARK_COLORS: Record<string, string> = {
  yellow: 'rgba(250, 204, 21, 0.4)',
  green: 'rgba(74, 222, 128, 0.4)',
  blue: 'rgba(96, 165, 250, 0.4)',
  pink: 'rgba(244, 114, 182, 0.4)',
  purple: 'rgba(167, 139, 250, 0.4)',
};

/** Shortest piece of text worth marking; shorter runs match too loosely. */
const MIN_MATCH = 4;

const squash = (s: string) => s.replace(/\s+/g, ' ').trim();

const escapeHtml = (s: string) =>
  s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

function mark(s: string, color: string): string {
  const bg = MARK_COLORS[color] ?? MARK_COLORS.yellow;
  return `<mark style="background:${bg};color:transparent;border-radius:2px">${escapeHtml(s)}</mark>`;
}

/** [start, end) of the part of `item` covered by `hl`, or null. */
function coveredRange(item: string, hl: string): [number, number] | null {
  const trimmed = item.trim();
  if (trimmed.length >= MIN_MATCH && hl.includes(squash(trimmed))) {
    const start = item.indexOf(trimmed);
    return [start, start + trimmed.length];
  }
  if (hl.length >= MIN_MATCH) {
    const at = item.indexOf(hl);
    if (at >= 0) return [at, at + hl.length];
  }
  // The highlight starts inside this item: a suffix of the item opens it.
  for (let i = 0; i <= item.length - MIN_MATCH; i++) {
    const tail = item.slice(i);
    if (tail.trim().length >= MIN_MATCH && hl.startsWith(squash(tail))) {
      return [i, item.length];
    }
  }
  // The highlight ends inside this item: a prefix of the item closes it.
  for (let j = item.length; j >= MIN_MATCH; j--) {
    const head = item.slice(0, j);
    if (head.trim().length >= MIN_MATCH && hl.endsWith(squash(head))) {
      return [0, j];
    }
  }
  return null;
}

/** HTML for one text item, with any highlighted part wrapped in <mark>. */
export function markTextItem(
  str: string,
  pageNumber: number,
  highlights: PdfMarkHighlight[],
): string {
  for (const h of highlights) {
    if (h.pageNumber != null && h.pageNumber !== pageNumber) continue;
    const hl = squash(h.text);
    if (hl.length < MIN_MATCH) continue;
    const range = coveredRange(str, hl);
    if (!range) continue;
    const [a, b] = range;
    return escapeHtml(str.slice(0, a)) + mark(str.slice(a, b), h.color) + escapeHtml(str.slice(b));
  }
  return escapeHtml(str);
}
