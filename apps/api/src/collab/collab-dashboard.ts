import * as Y from 'yjs';

/**
 * Pure calculations behind the teacher's group dashboard (PI request,
 * 6 December 2026; the staff part of Prompt 12, computed on request rather
 * than by a worker). Everything here takes plain data and is unit tested
 * (collab-dashboard.spec.ts); collab-dashboard.service.ts loads the data.
 */

// ---------------------------------------------------------------------------
// Authorship in shared documents

/**
 * Characters each member wrote in a text document, from the Yjs structure:
 * every inserted run of text carries the id of the Yjs client that typed it,
 * and each client id belongs to one user (collab_doc_client). `surviving` is
 * text still in the document; `authored` adds text later deleted (by anyone).
 * Deleted text the collab service has already compacted counts by its length.
 */
export function textAuthorship(
  ydoc: Y.Doc,
  userOfClient: Map<number, string>,
): { surviving: Record<string, number>; authored: Record<string, number> } {
  const surviving: Record<string, number> = {};
  const authored: Record<string, number> = {};
  for (const [client, structs] of ydoc.store.clients) {
    const user = userOfClient.get(client) ?? 'unknown';
    for (const s of structs) {
      if (!(s instanceof Y.Item)) continue;
      const isText = s.content instanceof Y.ContentString;
      if (!isText && !(s.deleted && s.content instanceof Y.ContentDeleted)) continue;
      authored[user] = (authored[user] ?? 0) + s.length;
      if (isText && !s.deleted) surviving[user] = (surviving[user] ?? 0) + s.length;
    }
  }
  return { surviving, authored };
}

export interface SheetEntryLike {
  u: string;
  kind: 'init' | 'ops';
  /** Set on the parts of an imported dataset (not typed by the member). */
  imp?: boolean;
  ops?: Array<{ op: string; id?: string; path: Array<string | number>; value?: unknown }>;
  sheets?: Array<{ id?: string; celldata?: Array<{ r: number; c: number; v: unknown }> }>;
}

const filled = (v: unknown) =>
  v !== null &&
  v !== undefined &&
  !(typeof v === 'object' && Object.keys(v as object).length === 0);

/**
 * Group spreadsheet contributions from the shared change list: change
 * batches and cell changes per member, and the cells now showing each
 * member's input (the last member to write a cell). Cells from an imported
 * dataset count as 'imported'. Rows or columns inserted later are not
 * followed (an approximation, noted on the dashboard).
 */
export function sheetAuthorship(entries: SheetEntryLike[]): {
  batches: Record<string, number>;
  cellOps: Record<string, number>;
  cellsShown: Record<string, number>;
} {
  const batches: Record<string, number> = {};
  const cellOps: Record<string, number> = {};
  const last = new Map<string, string>();
  for (const e of entries) {
    const who = e.imp || e.kind === 'init' ? 'imported' : e.u;
    if (e.kind === 'init') {
      for (const s of e.sheets ?? [])
        for (const c of s.celldata ?? []) if (filled(c.v)) last.set(`${s.id}:${c.r}:${c.c}`, who);
      continue;
    }
    if (!e.imp) batches[e.u] = (batches[e.u] ?? 0) + 1;
    for (const o of e.ops ?? []) {
      if (o.path[0] !== 'data' || typeof o.path[1] !== 'number' || typeof o.path[2] !== 'number')
        continue;
      if (!e.imp) cellOps[e.u] = (cellOps[e.u] ?? 0) + 1;
      const key = `${o.id ?? ''}:${o.path[1]}:${o.path[2]}`;
      if (o.op === 'remove' || (o.path.length === 3 && !filled(o.value))) last.delete(key);
      else last.set(key, who);
    }
  }
  const cellsShown: Record<string, number> = {};
  for (const who of last.values()) cellsShown[who] = (cellsShown[who] ?? 0) + 1;
  return { batches, cellOps, cellsShown };
}

// ---------------------------------------------------------------------------
// Balance of contribution

/** Gini coefficient of non-negative values (0 = equal shares, towards 1 = one member does all). */
export function gini(values: number[]): number {
  const v = values.filter((x) => x >= 0).sort((a, b) => a - b);
  const n = v.length;
  const total = v.reduce((a, b) => a + b, 0);
  if (n < 2 || total === 0) return 0;
  let weighted = 0;
  v.forEach((x, i) => (weighted += (i + 1) * x));
  return Number(((2 * weighted) / (n * total) - (n + 1) / n).toFixed(3));
}

/** Share of the largest contributor (0 to 1). */
export function topShare(values: number[]): number {
  const total = values.reduce((a, b) => a + b, 0);
  return total ? Number((Math.max(...values) / total).toFixed(3)) : 0;
}

// ---------------------------------------------------------------------------
// Action categories and sequences

/** Categories in fixed order (the dashboard colours them in this order). */
export const CATEGORIES = [
  'Write',
  'Read',
  'Discuss',
  'AI',
  'Sources',
  'Plan and reflect',
  'Submit',
  'Navigate',
] as const;
export type Category = (typeof CATEGORIES)[number];

const BY_ACTION: Record<string, Category> = {
  COLLAB_DOC_EDIT_BATCH: 'Write',
  COLLAB_DOC_RESTORED: 'Write',
  COLLAB_SHEET_CHART_CHANGED: 'Write',
  COLLAB_DOC_CHART_CHANGED: 'Write',
  COLLAB_ATTACHMENT_INSERTED: 'Write',
  COLLAB_DOC_OPENED: 'Read',
  COLLAB_DOC_VIEWPORT: 'Read',
  COLLAB_DOC_VERSION_VIEWED: 'Read',
  COLLAB_RESOURCE_OPENED: 'Read',
  COLLAB_RESOURCE_DOWNLOADED: 'Read',
  COLLAB_ATTACHMENT_DOWNLOADED: 'Read',
  COLLAB_CHAT_MESSAGE_SENT: 'Discuss',
  COLLAB_CHAT_EDITED: 'Discuss',
  COLLAB_CHAT_DELETED: 'Discuss',
  COLLAB_COMMENT_CREATED: 'Discuss',
  COLLAB_COMMENT_REPLIED: 'Discuss',
  COLLAB_COMMENT_RESOLVED: 'Discuss',
  COLLAB_ATTACHMENT_UPLOADED: 'Discuss',
  COLLAB_ATTACHMENT_PINNED: 'Discuss',
  COLLAB_AI_MESSAGE_SENT: 'AI',
  COLLAB_AI_REPLY_RECEIVED: 'AI',
  COLLAB_AI_INSERTED: 'AI',
  COLLAB_AI_SHARED: 'AI',
  COLLAB_AI_PASTE_MATCHED: 'AI',
  COLLAB_PASTE_WITH_SOURCE: 'Sources',
  COLLAB_SOURCE_ADDED: 'Sources',
  COLLAB_GROUP_GOAL_SET: 'Plan and reflect',
  COLLAB_MEETING_LOG_ANSWERED: 'Plan and reflect',
  COLLAB_REFLECTION_SUBMITTED: 'Plan and reflect',
  COLLAB_PEER_RATING_SUBMITTED: 'Plan and reflect',
  COLLAB_SUBMISSION_CREATED: 'Submit',
  COLLAB_WORKSPACE_OPENED: 'Navigate',
};

/** The category of a workspace action; null for actions outside the collab workspace. */
export const categoryOf = (action: string): Category | null => BY_ACTION[action] ?? null;

/** Consecutive actions of one category merged into a run (a step of the sequence). */
export interface Run {
  /** Start and end (ms since epoch), category index in CATEGORIES, number of actions. */
  s: number;
  e: number;
  c: number;
  n: number;
  /** First run of a work session (the gap before it was longer than SESSION_GAP_MS). */
  start?: true;
}

/** Same-category actions closer than this are one run. */
export const RUN_GAP_MS = 5 * 60_000;
/** A longer pause starts a new work session (no transition is counted across it). */
export const SESSION_GAP_MS = 30 * 60_000;

/** One member's actions (in time order) as runs. */
export function toRuns(events: Array<{ t: number; action: string }>): Run[] {
  const runs: Run[] = [];
  for (const ev of events) {
    const cat = categoryOf(ev.action);
    if (!cat) continue;
    const c = CATEGORIES.indexOf(cat);
    const prev = runs[runs.length - 1];
    if (prev && prev.c === c && ev.t - prev.e <= RUN_GAP_MS) {
      prev.e = ev.t;
      prev.n += 1;
      continue;
    }
    const run: Run = { s: ev.t, e: ev.t, c, n: 1 };
    if (!prev || ev.t - prev.e > SESSION_GAP_MS) run.start = true;
    runs.push(run);
  }
  return runs;
}

/** Directly-follows counts between categories (matrix[from][to]), within work sessions. */
export function transitions(runs: Run[]): number[][] {
  const m = CATEGORIES.map(() => CATEGORIES.map(() => 0));
  for (let i = 1; i < runs.length; i++) {
    if (runs[i]!.start) continue;
    m[runs[i - 1]!.c]![runs[i]!.c]! += 1;
  }
  return m;
}

/** The most frequent sequences of `size` consecutive runs within work sessions. */
export function topSequences(
  runs: Run[],
  size = 3,
  limit = 8,
): Array<{ steps: Category[]; count: number }> {
  const counts = new Map<string, number>();
  for (let i = 0; i + size <= runs.length; i++) {
    const win = runs.slice(i, i + size);
    if (win.slice(1).some((r) => r.start)) continue;
    const key = win.map((r) => r.c).join(',');
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, limit)
    .map(([key, count]) => ({
      steps: key.split(',').map((c) => CATEGORIES[Number(c)]!),
      count,
    }));
}

/** Words in a message (for chat measures). */
export const wordCount = (s: string) => (s.trim() ? s.trim().split(/\s+/).length : 0);
