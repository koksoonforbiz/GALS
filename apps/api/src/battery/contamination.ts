/**
 * Contamination flags for one attempt (pure; unit-tested), from the visibility
 * and clipboard streams on the battery page between start and submit
 * (IMPLEMENTATION_PLAN.md §4). Only counts and lengths are stored on the
 * attempt; the streams themselves keep their own data as everywhere else.
 *
 *   hiddenOver10s  tab hidden for more than 10 s, then back
 *   awayOver10s    another window focused for more than 10 s (tab still visible)
 *   pastesOver50   pastes of more than 50 characters
 *   copies         copy or cut events (any length)
 */
export interface VisibilityRow {
  visibleState: string;
  pageUrl: string;
  timestamp: bigint | number;
  hiddenDurationMs: number | null;
}

export interface ClipboardRow {
  action: string;
  pageUrl: string;
  timestamp: bigint | number;
  textLength: number;
}

export interface BatteryFlags {
  hiddenOver10s: number;
  longestHiddenMs: number;
  awayOver10s: number;
  longestAwayMs: number;
  pastesOver50: number;
  longestPaste: number;
  copies: number;
}

export const HIDDEN_LIMIT_MS = 10_000;
export const PASTE_LIMIT_CHARS = 50;

export const onBatteryPage = (pageUrl: string) => /\/battery\//.test(pageUrl);

export function contaminationFlags(
  visibility: VisibilityRow[],
  clipboard: ClipboardRow[],
  span: { fromMs: number; toMs: number },
): BatteryFlags {
  const inSpan = (t: bigint | number) => Number(t) >= span.fromMs && Number(t) <= span.toMs;
  const f: BatteryFlags = {
    hiddenOver10s: 0,
    longestHiddenMs: 0,
    awayOver10s: 0,
    longestAwayMs: 0,
    pastesOver50: 0,
    longestPaste: 0,
    copies: 0,
  };
  // A 'visible' row carries the length of the span that just ended; the row
  // before it says whether that span was a hidden tab or another window.
  const rows = [...visibility].sort((a, b) => Number(a.timestamp) - Number(b.timestamp));
  let lastAway: string | null = null;
  for (const r of rows) {
    if (r.visibleState === 'hidden' || r.visibleState === 'blurred') {
      lastAway = r.visibleState;
      continue;
    }
    if (r.visibleState !== 'visible' || !inSpan(r.timestamp) || !onBatteryPage(r.pageUrl)) {
      lastAway = null;
      continue;
    }
    const ms = r.hiddenDurationMs ?? 0;
    if (ms > HIDDEN_LIMIT_MS) {
      if (lastAway === 'blurred') {
        f.awayOver10s++;
        f.longestAwayMs = Math.max(f.longestAwayMs, ms);
      } else {
        f.hiddenOver10s++;
        f.longestHiddenMs = Math.max(f.longestHiddenMs, ms);
      }
    }
    lastAway = null;
  }
  for (const c of clipboard) {
    if (!inSpan(c.timestamp) || !onBatteryPage(c.pageUrl)) continue;
    if (c.action === 'paste' && c.textLength > PASTE_LIMIT_CHARS) {
      f.pastesOver50++;
      f.longestPaste = Math.max(f.longestPaste, c.textLength);
    }
    if (c.action === 'copy' || c.action === 'cut') f.copies++;
  }
  return f;
}
