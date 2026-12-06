import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api } from '../../../lib/api';

/**
 * The teacher's dashboard for one group of the collaborative project course
 * (PI request, 6 December 2026; staff door, own lazy chunk). Four views:
 *  - Contribution: each member's share of the work on several measures, the
 *    group's balance, who wrote the text now in each document, and a table
 *    of every measure;
 *  - Thinking process: what members asked the AI, their goals, reflections,
 *    meeting decisions, comments and chat, in time order;
 *  - Action metrics: every workspace action counted per member;
 *  - Sequence map: each member's actions over time as runs of one category,
 *    the transitions between categories and the most common paths.
 * Data from GET /api/collab/admin/groups/:groupId/dashboard.
 */

// ---------------------------------------------------------------------------
// Types (as the API sends them)

type Counts = Record<string, number>;
interface Member {
  userId: string;
  name: string;
  loginId: string | null;
  current: boolean;
}
interface Contribution {
  userId: string;
  writing: {
    charsSurviving: number;
    charsAuthored: number;
    editBatches: number;
    charsInserted: number;
    charsDeleted: number;
    othersCharsDeleted: number;
    documentsCreated: number;
  };
  sheets: { batches: number; cellChanges: number; cellsShown: number; chartChanges: number };
  discussion: {
    chatMessages: number;
    chatWords: number;
    replies: number;
    mentions: number;
    attachments: number;
    comments: number;
    threadsStarted: number;
    threadsResolved: number;
  };
  ai: { questions: number; inserted: number; shared: number; pasteMatches: number };
  sources: { pastes: number; withSource: number; byMethod: Counts };
  regulation: { goals: number; reflections: number; meetingLogs: number; peerRatingsGiven: number };
  submissions: number;
  time: { activeMinutes: number; sessions: number; first: string | null; last: string | null };
  typing: { keystrokes: number; bursts: number };
  clipboard: Counts;
  peerRated: {
    n: number;
    contribution: number;
    quality: number;
    communication: number;
    reliability: number;
  } | null;
  selfRated: {
    contribution: number;
    quality: number;
    communication: number;
    reliability: number;
  } | null;
}
interface ThinkingItem {
  at: string;
  userId: string;
  kind:
    | 'ai_question'
    | 'ai_reply'
    | 'goal'
    | 'reflection'
    | 'meeting'
    | 'comment'
    | 'chat'
    | 'submission';
  text: string;
  context?: string;
}
interface Run {
  s: number;
  e: number;
  c: number;
  n: number;
  start?: true;
}
interface Dashboard {
  group: { id: string; name: string; project: { id: string; title: string }; courseId: string };
  members: Member[];
  documents: Array<{ id: string; title: string; kind: string; byUser: Counts; charts?: number }>;
  contribution: Contribution[];
  balance: Record<string, { gini: number; topShare: number }>;
  thinking: ThinkingItem[];
  actions: { counts: Record<string, Counts>; truncated: boolean };
  sequences: {
    categories: string[];
    runs: Record<string, Run[]>;
    transitions: Record<string, number[][]>;
    top: Record<string, Array<{ steps: string[]; count: number }>>;
  };
  generatedAt: string;
}

// ---------------------------------------------------------------------------
// Colours: categorical in fixed order (members by position, categories by
// their fixed order), one blue ramp for counts. Text stays in text colours.

const SERIES = [
  '#257de0',
  '#f47230',
  '#00b894',
  '#f2a600',
  '#ee7fac',
  '#008a17',
  '#6a4ce2',
  '#ec4647',
];
const RAMP = [
  '#e8f1fd',
  '#cce3fd',
  '#9dc8f7',
  '#6aabf1',
  '#338ced',
  '#2370cd',
  '#1757ac',
  '#0e3d7e',
];
const memberColor = (i: number) => SERIES[i % SERIES.length]!;
const nf = new Intl.NumberFormat('en');
const fmt = (n: number) => nf.format(n);

function Swatch({ color }: { color: string }) {
  return (
    <span
      className="inline-block h-2.5 w-2.5 shrink-0 rounded-sm"
      style={{ background: color }}
      aria-hidden
    />
  );
}

/** Width of an element, following resizes. */
function useWidth<T extends HTMLElement>(): [React.RefObject<T>, number] {
  const ref = useRef<T>(null);
  const [w, setW] = useState(800);
  useEffect(() => {
    if (!ref.current) return;
    const ro = new ResizeObserver(([e]) => e && setW(Math.floor(e.contentRect.width)));
    ro.observe(ref.current);
    return () => ro.disconnect();
  }, []);
  return [ref, w];
}

/** A small hover card that follows the pointer inside a relative container. */
function useTip() {
  const [tip, setTip] = useState<{ x: number; y: number; w: number; body: ReactNode } | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const show = (e: React.MouseEvent, body: ReactNode) => {
    const r = box.current?.getBoundingClientRect();
    if (r) setTip({ x: e.clientX - r.left, y: e.clientY - r.top, w: r.width, body });
  };
  const node = tip && (
    <div
      className="pointer-events-none absolute z-20 w-max max-w-xs rounded border border-gray-200 bg-white px-2 py-1 text-xs text-gray-800 shadow"
      // Right half: open to the left of the pointer so the card is not squeezed.
      style={
        tip.x > tip.w / 2
          ? { right: tip.w - tip.x + 12, top: tip.y + 12 }
          : { left: tip.x + 12, top: tip.y + 12 }
      }
      data-testid="collab-dash-tip"
    >
      {tip.body}
    </div>
  );
  return { box, show, hide: () => setTip(null), node };
}

// ---------------------------------------------------------------------------
// Contribution

const MEASURES: Array<{ key: string; unit: string; get: (c: Contribution) => number }> = [
  { key: 'Text in documents', unit: 'characters', get: (c) => c.writing.charsSurviving },
  { key: 'Sheet cells', unit: 'cells', get: (c) => c.sheets.cellsShown },
  { key: 'Chat messages', unit: 'messages', get: (c) => c.discussion.chatMessages },
  { key: 'Comments', unit: 'comments', get: (c) => c.discussion.comments },
  { key: 'AI questions', unit: 'questions', get: (c) => c.ai.questions },
  { key: 'Active minutes', unit: 'minutes', get: (c) => c.time.activeMinutes },
];

function MeterList({ d, measure }: { d: Dashboard; measure: (typeof MEASURES)[number] }) {
  const values = d.contribution.map(measure.get);
  const max = Math.max(1, ...values);
  const total = values.reduce((a, b) => a + b, 0);
  const bal = d.balance[measure.key];
  return (
    <section
      className="rounded-lg border border-gray-200 bg-white p-3"
      data-testid="collab-dash-measure"
    >
      <h4 className="text-sm font-semibold text-gray-900">{measure.key}</h4>
      <p className="mb-2 text-xs text-gray-500">
        {total === 0
          ? 'None yet.'
          : `Largest share ${Math.round((bal?.topShare ?? 0) * 100)}% · balance (Gini) ${bal?.gini ?? 0}, 0 is even`}
      </p>
      <ul className="space-y-1.5">
        {d.members.map((m, i) => {
          const v = values[i] ?? 0;
          return (
            <li
              key={m.userId}
              className="grid grid-cols-[7.5rem_1fr_4.5rem] items-center gap-2 text-xs"
            >
              <span className="truncate text-gray-800" title={m.name}>
                {m.name}
                {!m.current && <span className="text-gray-400"> (left)</span>}
              </span>
              <span className="h-2.5 rounded-full bg-gray-100">
                <span
                  className="block h-2.5 rounded-full"
                  style={{
                    width: `${(v / max) * 100}%`,
                    background: SERIES[0],
                    minWidth: v ? 4 : 0,
                  }}
                />
              </span>
              <span className="text-right tabular-nums text-gray-900">
                {fmt(v)}
                {total > 0 && (
                  <span className="text-gray-500"> {Math.round((v / total) * 100)}%</span>
                )}
              </span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function MemberLegend({ members }: { members: Member[] }) {
  return (
    <div className="flex flex-wrap gap-3 text-xs text-gray-700">
      {members.map((m, i) => (
        <span key={m.userId} className="flex items-center gap-1.5">
          <Swatch color={memberColor(i)} />
          {m.name}
        </span>
      ))}
      <span className="flex items-center gap-1.5">
        <Swatch color="#d1d5db" />
        Unattributed or imported
      </span>
    </div>
  );
}

function Authorship({ d }: { d: Dashboard }) {
  const tip = useTip();
  const idx = new Map(d.members.map((m, i) => [m.userId, i]));
  if (!d.documents.length) return <p className="text-sm text-gray-500">No documents yet.</p>;
  return (
    <div ref={tip.box} className="relative space-y-3" onMouseLeave={tip.hide}>
      <MemberLegend members={d.members} />
      {d.documents.map((doc) => {
        const parts = Object.entries(doc.byUser)
          .filter(([, n]) => n > 0)
          .sort((a, b) => (idx.get(a[0]) ?? 99) - (idx.get(b[0]) ?? 99));
        const total = parts.reduce((t, [, n]) => t + n, 0);
        const unit = doc.kind === 'sheet' ? 'cells' : 'characters';
        return (
          <div key={doc.id} data-testid="collab-dash-doc">
            <div className="mb-1 flex items-baseline gap-2 text-xs">
              <span className="font-medium text-gray-900">{doc.title}</span>
              <span className="text-gray-500">
                {doc.kind === 'sheet' ? 'Spreadsheet' : 'Document'} · {fmt(total)} {unit} now
                {doc.charts ? ` · ${doc.charts} chart${doc.charts > 1 ? 's' : ''}` : ''}
              </span>
            </div>
            {total === 0 ? (
              <div className="h-4 rounded bg-gray-100" />
            ) : (
              <div className="flex h-4 gap-[2px]">
                {parts.map(([u, n]) => {
                  const i = idx.get(u);
                  const name =
                    i !== undefined
                      ? d.members[i]!.name
                      : u === 'imported'
                        ? 'Imported data'
                        : 'Unattributed';
                  return (
                    <span
                      key={u}
                      className="h-4 first:rounded-l last:rounded-r"
                      style={{
                        flexGrow: n,
                        flexBasis: 0,
                        background: i !== undefined ? memberColor(i) : '#d1d5db',
                      }}
                      onMouseMove={(e) =>
                        tip.show(
                          e,
                          <>
                            <div className="font-medium">{name}</div>
                            {fmt(n)} {unit} ({Math.round((n / total) * 100)}%)
                          </>,
                        )
                      }
                    />
                  );
                })}
              </div>
            )}
          </div>
        );
      })}
      {tip.node}
      <p className="text-xs text-gray-500">
        Text is credited to whoever typed or pasted it; spreadsheet cells to whoever last wrote
        them. Rows or columns inserted later are not followed.
      </p>
    </div>
  );
}

const avg = (r: Contribution['peerRated']) =>
  r ? ((r.contribution + r.quality + r.communication + r.reliability) / 4).toFixed(1) : '';

/** Every measure, one column per member. */
function DetailTable({ d }: { d: Dashboard }) {
  const rows: Array<[string, (c: Contribution) => string | number] | string> = [
    'Writing',
    ['Characters now in documents', (c) => c.writing.charsSurviving],
    ['Characters written (including later deleted)', (c) => c.writing.charsAuthored],
    ['Characters inserted (edit summaries)', (c) => c.writing.charsInserted],
    ['Characters deleted', (c) => c.writing.charsDeleted],
    ['... of them in teammates text', (c) => c.writing.othersCharsDeleted],
    ['Editing periods (10 s)', (c) => c.writing.editBatches],
    ['Documents created', (c) => c.writing.documentsCreated],
    'Spreadsheets',
    ['Cells now showing their input', (c) => c.sheets.cellsShown],
    ['Cell changes', (c) => c.sheets.cellChanges],
    ['Change batches', (c) => c.sheets.batches],
    ['Chart changes', (c) => c.sheets.chartChanges],
    'Discussion',
    ['Chat messages', (c) => c.discussion.chatMessages],
    ['Chat words', (c) => c.discussion.chatWords],
    ['Replies', (c) => c.discussion.replies],
    ['Mentions', (c) => c.discussion.mentions],
    ['Files shared', (c) => c.discussion.attachments],
    ['Comments', (c) => c.discussion.comments],
    ['Comment threads started', (c) => c.discussion.threadsStarted],
    ['Threads resolved', (c) => c.discussion.threadsResolved],
    'AI assistant',
    ['Questions asked', (c) => c.ai.questions],
    ['Replies inserted into documents', (c) => c.ai.inserted],
    ['Replies shared to chat', (c) => c.ai.shared],
    ['Pastes matching an AI reply', (c) => c.ai.pasteMatches],
    'Sources',
    ['Pastes', (c) => c.sources.pastes],
    ['... with a known source', (c) => c.sources.withSource],
    'Planning and reflection',
    ['Group goals set', (c) => c.regulation.goals],
    ['Reflections', (c) => c.regulation.reflections],
    ['Meeting logs', (c) => c.regulation.meetingLogs],
    ['Peer ratings given', (c) => c.regulation.peerRatingsGiven],
    ['Submissions', (c) => c.submissions],
    'Time and input',
    ['Active minutes', (c) => c.time.activeMinutes],
    ['Work sessions', (c) => c.time.sessions],
    ['Keystrokes', (c) => c.typing.keystrokes],
    ['Copies', (c) => c.clipboard.copy ?? 0],
    ['Cuts', (c) => c.clipboard.cut ?? 0],
    ['Pastes (clipboard)', (c) => c.clipboard.paste ?? 0],
    ['Last active', (c) => (c.time.last ? new Date(c.time.last).toLocaleString() : '')],
    'Peer ratings received (1 to 5)',
    [
      'Average from teammates',
      (c) => (c.peerRated ? `${avg(c.peerRated)} (${c.peerRated.n})` : ''),
    ],
    ['Contribution', (c) => c.peerRated?.contribution ?? ''],
    ['Quality', (c) => c.peerRated?.quality ?? ''],
    ['Communication', (c) => c.peerRated?.communication ?? ''],
    ['Reliability', (c) => c.peerRated?.reliability ?? ''],
    ['Self rating (average)', (c) => (c.selfRated ? avg({ ...c.selfRated, n: 1 }) : '')],
  ];
  return (
    <div className="overflow-x-auto rounded-lg border border-gray-200 bg-white">
      <table className="w-full text-xs" data-testid="collab-dash-table">
        <thead className="bg-gray-50 text-gray-600">
          <tr>
            <th className="px-3 py-2 text-left font-medium">Measure</th>
            {d.members.map((m) => (
              <th key={m.userId} className="px-3 py-2 text-right font-medium">
                {m.name}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) =>
            typeof r === 'string' ? (
              <tr key={i} className="bg-gray-50">
                <td
                  colSpan={d.members.length + 1}
                  className="px-3 pb-1 pt-3 font-semibold text-gray-700"
                >
                  {r}
                </td>
              </tr>
            ) : (
              <tr key={i} className="border-t border-gray-100">
                <td className="px-3 py-1 text-gray-700">{r[0]}</td>
                {d.contribution.map((c) => {
                  const v = r[1](c);
                  return (
                    <td key={c.userId} className="px-3 py-1 text-right tabular-nums text-gray-900">
                      {typeof v === 'number' ? fmt(v) : v}
                    </td>
                  );
                })}
              </tr>
            ),
          )}
        </tbody>
      </table>
    </div>
  );
}

function ContributionView({ d }: { d: Dashboard }) {
  return (
    <div className="space-y-6">
      <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
        {MEASURES.map((m) => (
          <MeterList key={m.key} d={d} measure={m} />
        ))}
      </div>
      <section>
        <h3 className="mb-2 text-sm font-semibold text-gray-900">
          Who wrote what is in each document now
        </h3>
        <Authorship d={d} />
      </section>
      <section>
        <h3 className="mb-2 text-sm font-semibold text-gray-900">All measures</h3>
        <DetailTable d={d} />
      </section>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Thinking process

const KINDS: Array<{ id: ThinkingItem['kind']; label: string }> = [
  { id: 'ai_question', label: 'AI questions' },
  { id: 'ai_reply', label: 'AI replies' },
  { id: 'goal', label: 'Goals' },
  { id: 'reflection', label: 'Reflections' },
  { id: 'meeting', label: 'Meetings' },
  { id: 'comment', label: 'Comments' },
  { id: 'chat', label: 'Chat' },
  { id: 'submission', label: 'Submissions' },
];
const KIND_LABEL: Record<string, string> = {
  ai_question: 'Asked the AI',
  ai_reply: 'AI replied',
  goal: 'Set a group goal',
  reflection: 'Reflected',
  meeting: 'Meeting log',
  comment: 'Commented',
  chat: 'Chat',
  submission: 'Submitted',
};

function ThinkingView({ d }: { d: Dashboard }) {
  const [who, setWho] = useState('all');
  const [kinds, setKinds] = useState<Set<string>>(
    () => new Set(KINDS.map((k) => k.id).filter((k) => k !== 'ai_reply')),
  );
  const [q, setQ] = useState('');
  const idx = new Map(d.members.map((m, i) => [m.userId, i]));
  const items = d.thinking.filter(
    (t) =>
      (who === 'all' || t.userId === who) &&
      kinds.has(t.kind) &&
      (!q || t.text.toLowerCase().includes(q.toLowerCase())),
  );
  const days = new Map<string, ThinkingItem[]>();
  for (const t of [...items].reverse()) {
    const day = new Date(t.at).toLocaleDateString(undefined, {
      weekday: 'short',
      day: 'numeric',
      month: 'short',
      year: 'numeric',
    });
    days.set(day, [...(days.get(day) ?? []), t]);
  }
  const toggle = (k: string) =>
    setKinds((s) => {
      const n = new Set(s);
      if (n.has(k)) n.delete(k);
      else n.add(k);
      return n;
    });
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <label className="flex items-center gap-1">
          <span className="text-gray-600">Member</span>
          <select
            value={who}
            onChange={(e) => setWho(e.target.value)}
            className="rounded border border-gray-300 px-1 py-0.5"
          >
            <option value="all">Everyone</option>
            {d.members.map((m) => (
              <option key={m.userId} value={m.userId}>
                {m.name}
              </option>
            ))}
          </select>
        </label>
        {KINDS.map((k) => (
          <label
            key={k.id}
            className={`cursor-pointer rounded-full border px-2 py-0.5 ${kinds.has(k.id) ? 'border-blue-600 bg-blue-50 text-blue-800' : 'border-gray-300 text-gray-600'}`}
          >
            <input
              type="checkbox"
              className="sr-only"
              checked={kinds.has(k.id)}
              onChange={() => toggle(k.id)}
            />
            {k.label} (
            {
              d.thinking.filter((t) => t.kind === k.id && (who === 'all' || t.userId === who))
                .length
            }
            )
          </label>
        ))}
        <input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Search the text"
          aria-label="Search the text"
          className="ml-auto rounded border border-gray-300 px-2 py-0.5"
        />
      </div>
      {items.length === 0 ? (
        <p className="text-sm text-gray-500">Nothing to show for these filters.</p>
      ) : (
        <div className="space-y-4" data-testid="collab-dash-thinking">
          {[...days.entries()].map(([day, list]) => (
            <section key={day}>
              <h4 className="sticky top-0 bg-gray-50 py-1 text-xs font-semibold text-gray-600">
                {day}
              </h4>
              <ol className="space-y-2">
                {list.map((t, i) => {
                  const mi = idx.get(t.userId) ?? 0;
                  return (
                    <li
                      key={`${t.at}-${i}`}
                      className={`rounded border bg-white p-2 text-sm ${t.kind === 'ai_reply' ? 'ml-6 border-dashed border-gray-300' : 'border-gray-200'}`}
                      data-testid="collab-dash-thought"
                      data-kind={t.kind}
                    >
                      <div className="mb-0.5 flex flex-wrap items-center gap-2 text-xs text-gray-500">
                        <Swatch color={memberColor(mi)} />
                        <span className="font-medium text-gray-800">{d.members[mi]?.name}</span>
                        <span className="rounded bg-gray-100 px-1.5 text-gray-700">
                          {KIND_LABEL[t.kind]}
                        </span>
                        <span>
                          {new Date(t.at).toLocaleTimeString(undefined, {
                            hour: '2-digit',
                            minute: '2-digit',
                          })}
                        </span>
                        {t.context && <span className="truncate">{t.context}</span>}
                      </div>
                      <p className="whitespace-pre-wrap text-gray-900">{t.text}</p>
                    </li>
                  );
                })}
              </ol>
            </section>
          ))}
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Action metrics

const ACTION_ORDER: Array<[string, string, string]> = [
  ['Write', 'COLLAB_DOC_EDIT_BATCH', 'Editing periods (10 s)'],
  ['Write', 'COLLAB_SHEET_CHART_CHANGED', 'Chart changes'],
  ['Write', 'COLLAB_DOC_CHART_CHANGED', 'Linked charts in documents'],
  ['Write', 'COLLAB_ATTACHMENT_INSERTED', 'Files inserted into a document'],
  ['Write', 'COLLAB_DOC_RESTORED', 'Versions restored'],
  ['Read', 'COLLAB_DOC_OPENED', 'Documents opened'],
  ['Read', 'COLLAB_DOC_VIEWPORT', 'Reading (5 s periods)'],
  ['Read', 'COLLAB_DOC_VERSION_VIEWED', 'Earlier versions viewed'],
  ['Read', 'COLLAB_RESOURCE_OPENED', 'Resources opened'],
  ['Read', 'COLLAB_RESOURCE_DOWNLOADED', 'Resources downloaded'],
  ['Read', 'COLLAB_ATTACHMENT_DOWNLOADED', 'Files downloaded'],
  ['Discuss', 'COLLAB_CHAT_MESSAGE_SENT', 'Chat messages'],
  ['Discuss', 'COLLAB_CHAT_EDITED', 'Chat edits'],
  ['Discuss', 'COLLAB_CHAT_DELETED', 'Chat deletions'],
  ['Discuss', 'COLLAB_COMMENT_CREATED', 'Comments started'],
  ['Discuss', 'COLLAB_COMMENT_REPLIED', 'Comment replies'],
  ['Discuss', 'COLLAB_COMMENT_RESOLVED', 'Comments resolved'],
  ['Discuss', 'COLLAB_ATTACHMENT_UPLOADED', 'Files shared'],
  ['Discuss', 'COLLAB_ATTACHMENT_PINNED', 'Files pinned'],
  ['AI', 'COLLAB_AI_MESSAGE_SENT', 'AI questions'],
  ['AI', 'COLLAB_AI_REPLY_RECEIVED', 'AI replies received'],
  ['AI', 'COLLAB_AI_INSERTED', 'AI replies inserted'],
  ['AI', 'COLLAB_AI_SHARED', 'AI replies shared to chat'],
  ['AI', 'COLLAB_AI_PASTE_MATCHED', 'Pastes matching AI'],
  ['Sources', 'COLLAB_PASTE_WITH_SOURCE', 'Pastes with a source'],
  ['Sources', 'COLLAB_SOURCE_ADDED', 'Sources added'],
  ['Plan and reflect', 'COLLAB_GROUP_GOAL_SET', 'Group goals'],
  ['Plan and reflect', 'COLLAB_MEETING_LOG_ANSWERED', 'Meeting logs'],
  ['Plan and reflect', 'COLLAB_REFLECTION_SUBMITTED', 'Reflections'],
  ['Plan and reflect', 'COLLAB_PEER_RATING_SUBMITTED', 'Peer ratings'],
  ['Submit', 'COLLAB_SUBMISSION_CREATED', 'Submissions'],
  ['Navigate', 'COLLAB_WORKSPACE_OPENED', 'Workspace visits'],
];
const KNOWN = new Set(ACTION_ORDER.map((a) => a[1]));
const label = (action: string) =>
  action
    .replace(/^COLLAB_/, '')
    .toLowerCase()
    .replace(/_/g, ' ')
    .replace(/^./, (c) => c.toUpperCase());

/** Shade for a count: log scale over the table's largest count. */
const shade = (v: number, max: number) =>
  v <= 0
    ? null
    : RAMP[
        Math.min(RAMP.length - 1, Math.floor((Math.log1p(v) / Math.log1p(max)) * (RAMP.length - 1)))
      ]!;

function ActionsView({ d }: { d: Dashboard }) {
  const counts = d.actions.counts;
  const others = [...new Set(Object.values(counts).flatMap((c) => Object.keys(c)))]
    .filter((a) => !KNOWN.has(a))
    .sort();
  const rows: Array<{ group: string; key: string; label: string; get: (u: string) => number }> = [
    ...ACTION_ORDER.map(([group, key, l]) => ({
      group,
      key,
      label: l,
      get: (u: string) => counts[u]?.[key] ?? 0,
    })),
    ...others.map((key) => ({
      group: 'Other platform events',
      key,
      label: label(key),
      get: (u: string) => counts[u]?.[key] ?? 0,
    })),
    ...(
      [
        ['Keystrokes', (c: Contribution) => c.typing.keystrokes],
        ['Copies', (c: Contribution) => c.clipboard.copy ?? 0],
        ['Cuts', (c: Contribution) => c.clipboard.cut ?? 0],
        ['Pastes', (c: Contribution) => c.clipboard.paste ?? 0],
      ] as const
    ).map(([l, f]) => ({
      group: 'Typing and clipboard',
      key: l,
      label: l,
      get: (u: string) => {
        const c = d.contribution.find((x) => x.userId === u);
        return c ? f(c) : 0;
      },
    })),
  ];
  const max = Math.max(1, ...rows.flatMap((r) => d.members.map((m) => r.get(m.userId))));
  let lastGroup = '';
  return (
    <div className="space-y-2">
      <p className="text-xs text-gray-500">
        Every recorded action in this group&apos;s workspace, per member, over the chosen period.
        Darker cells are larger counts.
        {d.actions.truncated
          ? ' The sequence data was limited to the most recent 60,000 actions.'
          : ''}
      </p>
      <div className="overflow-x-auto rounded-lg border border-gray-200 bg-white">
        <table className="w-full text-xs" data-testid="collab-dash-actions">
          <thead className="bg-gray-50 text-gray-600">
            <tr>
              <th className="px-3 py-2 text-left font-medium">Action</th>
              {d.members.map((m) => (
                <th key={m.userId} className="px-3 py-2 text-right font-medium">
                  {m.name}
                </th>
              ))}
              <th className="px-3 py-2 text-right font-medium">Group</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              const head = r.group !== lastGroup;
              lastGroup = r.group;
              const total = d.members.reduce((t, m) => t + r.get(m.userId), 0);
              return [
                head && (
                  <tr key={`h-${r.group}`} className="bg-gray-50">
                    <td
                      colSpan={d.members.length + 2}
                      className="px-3 pb-1 pt-3 font-semibold text-gray-700"
                    >
                      {r.group}
                    </td>
                  </tr>
                ),
                <tr key={r.key} className="border-t border-gray-100" data-action={r.key}>
                  <td className="px-3 py-1 text-gray-700">{r.label}</td>
                  {d.members.map((m) => {
                    const v = r.get(m.userId);
                    const bg = shade(v, max);
                    const dark = bg && RAMP.indexOf(bg) >= 4;
                    return (
                      <td
                        key={m.userId}
                        className={`px-3 py-1 text-right tabular-nums ${dark ? 'text-white' : 'text-gray-900'}`}
                        style={bg ? { background: bg } : undefined}
                      >
                        {v ? fmt(v) : <span className="text-gray-300">0</span>}
                      </td>
                    );
                  })}
                  <td className="px-3 py-1 text-right font-medium tabular-nums text-gray-900">
                    {fmt(total)}
                  </td>
                </tr>,
              ];
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Sequence map

const dayKey = (t: number) => new Date(t).toLocaleDateString('en-CA');

function Swimlanes({
  d,
  runs,
  start,
  end,
}: {
  d: Dashboard;
  runs: Record<string, Run[]>;
  start: number;
  end: number;
}) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const tip = useTip();
  const left = 130;
  const lane = 22;
  const gapY = 10;
  const top = 8;
  const plotW = Math.max(100, width - left - 16);
  const h = top + d.members.length * (lane + gapY) + 28;
  const span = Math.max(60_000, end - start);
  const x = (t: number) => left + ((t - start) / span) * plotW;
  // Axis: about six round time steps.
  const steps = [
    60_000,
    5 * 60_000,
    15 * 60_000,
    3_600_000,
    3 * 3_600_000,
    6 * 3_600_000,
    86_400_000,
    7 * 86_400_000,
  ];
  const step = steps.find((s) => span / s <= 7) ?? 7 * 86_400_000;
  const ticks: number[] = [];
  for (let t = Math.ceil(start / step) * step; t <= end; t += step) ticks.push(t);
  const tickLabel = (t: number) =>
    step >= 86_400_000
      ? new Date(t).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })
      : new Date(t).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
  const cats = d.sequences.categories;
  return (
    <div ref={ref} className="w-full">
      <div ref={tip.box} className="relative" onMouseLeave={tip.hide}>
        <svg
          width={width}
          height={h}
          role="img"
          aria-label="Actions over time per member"
          data-testid="collab-dash-lanes"
        >
          {ticks.map((t) => (
            <g key={t}>
              <line x1={x(t)} x2={x(t)} y1={top} y2={h - 22} stroke="#e5e7eb" />
              <text x={x(t)} y={h - 8} textAnchor="middle" fontSize={11} fill="#666666">
                {tickLabel(t)}
              </text>
            </g>
          ))}
          {d.members.map((m, i) => {
            const y = top + i * (lane + gapY);
            const bars = (runs[m.userId] ?? []).map((r, j) => ({
              r,
              j,
              x0: x(r.s),
              w: Math.max(3, x(r.e) - x(r.s)),
            }));
            return (
              <g
                key={m.userId}
                data-member={m.userId}
                onMouseMove={(e) => {
                  // Every run within a few pixels of the pointer: short runs
                  // close together overlap at this scale, so list them all.
                  const box = tip.box.current?.getBoundingClientRect();
                  if (!box) return;
                  const px = e.clientX - box.left;
                  const near = bars.filter((b) => px >= b.x0 - 3 && px <= b.x0 + b.w + 3);
                  if (!near.length) return tip.hide();
                  near.sort((p, q) => p.r.s - q.r.s);
                  tip.show(
                    e,
                    <>
                      <div className="font-medium">{m.name}</div>
                      {near.slice(0, 6).map(({ r, j }) => (
                        <div key={j}>
                          <span className="font-medium">{cats[r.c]}</span>{' '}
                          {new Date(r.s).toLocaleTimeString()}
                          {r.e > r.s ? ` to ${new Date(r.e).toLocaleTimeString()}` : ''} · {r.n}{' '}
                          action{r.n > 1 ? 's' : ''}
                        </div>
                      ))}
                      {near.length > 6 && <div>and {near.length - 6} more</div>}
                    </>,
                  );
                }}
                onMouseLeave={tip.hide}
              >
                <text x={0} y={y + lane / 2 + 4} fontSize={12} fill="#191919">
                  {m.name.length > 18 ? `${m.name.slice(0, 17)}…` : m.name}
                </text>
                <rect x={left} y={y} width={plotW} height={lane} fill="#f9fafb" />
                {/* Widest runs first, so short runs stay visible on top. */}
                {[...bars]
                  .sort((p, q) => q.w - p.w || p.j - q.j)
                  .map(({ r, j, x0, w }) => (
                    <rect
                      key={j}
                      x={x0}
                      y={y + 2}
                      width={w}
                      height={lane - 4}
                      rx={2}
                      fill={SERIES[r.c]}
                      stroke="#ffffff"
                      strokeWidth={1}
                      data-category={cats[r.c]}
                    />
                  ))}
              </g>
            );
          })}
        </svg>
        {tip.node}
      </div>
    </div>
  );
}

function CategoryLegend({ cats }: { cats: string[] }) {
  return (
    <div className="flex flex-wrap gap-3 text-xs text-gray-700">
      {cats.map((c, i) => (
        <span key={c} className="flex items-center gap-1.5">
          <Swatch color={SERIES[i]!} />
          {c}
        </span>
      ))}
    </div>
  );
}

function TransitionMatrix({ cats, m }: { cats: string[]; m: number[][] }) {
  const tip = useTip();
  const rowTotals = m.map((r) => r.reduce((a, b) => a + b, 0));
  return (
    <div ref={tip.box} className="relative overflow-x-auto" onMouseLeave={tip.hide}>
      <table className="text-xs" data-testid="collab-dash-transitions">
        <thead>
          <tr>
            <th className="px-1 py-1 text-left font-medium text-gray-500">From \ to</th>
            {cats.map((c) => (
              <th key={c} className="px-1 py-1 text-center font-medium text-gray-600">
                {c}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {cats.map((from, i) => (
            <tr key={from}>
              <th className="whitespace-nowrap px-1 py-0.5 text-left font-medium text-gray-700">
                <span className="flex items-center gap-1.5">
                  <Swatch color={SERIES[i]!} />
                  {from}
                </span>
              </th>
              {cats.map((to, j) => {
                const v = m[i]?.[j] ?? 0;
                const p = rowTotals[i] ? v / rowTotals[i]! : 0;
                const bg = v
                  ? RAMP[Math.min(RAMP.length - 1, Math.round(p * (RAMP.length - 1)))]!
                  : '#ffffff';
                const dark = v && RAMP.indexOf(bg) >= 4;
                return (
                  <td
                    key={to}
                    className={`h-8 w-16 border border-white text-center tabular-nums ${dark ? 'text-white' : 'text-gray-800'}`}
                    style={{ background: bg }}
                    onMouseMove={(e) =>
                      tip.show(
                        e,
                        <>
                          <div className="font-medium">
                            {from} then {to}
                          </div>
                          {v} time{v === 1 ? '' : 's'}
                          {rowTotals[i] ? ` (${Math.round(p * 100)}% of moves after ${from})` : ''}
                        </>,
                      )
                    }
                  >
                    {v || <span className="text-gray-300">·</span>}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
      {tip.node}
    </div>
  );
}

function SequenceView({ d }: { d: Dashboard }) {
  const cats = d.sequences.categories;
  const allRuns = Object.values(d.sequences.runs).flat();
  const days = [...new Set(allRuns.map((r) => dayKey(r.s)))].sort();
  const [day, setDay] = useState<string>(() => days[days.length - 1] ?? 'all');
  const [who, setWho] = useState('all');
  const runs = useMemo(() => {
    if (day === 'all') return d.sequences.runs;
    return Object.fromEntries(
      Object.entries(d.sequences.runs).map(([u, rs]) => [u, rs.filter((r) => dayKey(r.s) === day)]),
    );
  }, [d, day]);
  const shown = Object.values(runs).flat();
  const start = shown.length ? Math.min(...shown.map((r) => r.s)) : Date.now() - 3_600_000;
  const end = shown.length ? Math.max(...shown.map((r) => r.e)) : Date.now();
  const top = d.sequences.top[who] ?? [];
  if (!allRuns.length)
    return <p className="text-sm text-gray-500">No workspace actions in this period.</p>;
  return (
    <div className="space-y-6">
      <section className="space-y-2">
        <div className="flex flex-wrap items-center gap-3">
          <h3 className="text-sm font-semibold text-gray-900">Actions over time</h3>
          <label className="flex items-center gap-1 text-xs">
            <span className="text-gray-600">Day</span>
            <select
              value={day}
              onChange={(e) => setDay(e.target.value)}
              className="rounded border border-gray-300 px-1 py-0.5"
              data-testid="collab-dash-day"
            >
              {days.map((x) => (
                <option key={x} value={x}>
                  {new Date(`${x}T00:00:00`).toLocaleDateString(undefined, {
                    weekday: 'short',
                    day: 'numeric',
                    month: 'short',
                  })}
                </option>
              ))}
              <option value="all">Whole period</option>
            </select>
          </label>
          <CategoryLegend cats={cats} />
        </div>
        <p className="text-xs text-gray-500">
          Each bar is a run of actions of one kind (same-kind actions less than 5 minutes apart).
          Hover a bar for its time and size.
        </p>
        <Swimlanes d={d} runs={runs} start={start} end={end} />
      </section>
      <section className="grid gap-6 xl:grid-cols-[auto_1fr]">
        <div className="space-y-2">
          <div className="flex items-center gap-2">
            <h3 className="text-sm font-semibold text-gray-900">What follows what</h3>
            <select
              value={who}
              onChange={(e) => setWho(e.target.value)}
              className="rounded border border-gray-300 px-1 py-0.5 text-xs"
              aria-label="Member for transitions"
            >
              <option value="all">Whole group</option>
              {d.members.map((m) => (
                <option key={m.userId} value={m.userId}>
                  {m.name}
                </option>
              ))}
            </select>
          </div>
          <p className="text-xs text-gray-500">
            How often one kind of action was directly followed by another, within a work session
            (pauses over 30 minutes end a session). Shading is the share of moves from each row.
          </p>
          <TransitionMatrix
            cats={cats}
            m={d.sequences.transitions[who] ?? cats.map(() => cats.map(() => 0))}
          />
        </div>
        <div>
          <h3 className="mb-2 text-sm font-semibold text-gray-900">Most common three-step paths</h3>
          {top.length === 0 ? (
            <p className="text-sm text-gray-500">Not enough actions yet.</p>
          ) : (
            <ol className="space-y-1.5" data-testid="collab-dash-paths">
              {top.map((p, i) => (
                <li key={i} className="flex items-center gap-1.5 text-xs">
                  {p.steps.map((s, j) => (
                    <span key={j} className="flex items-center gap-1.5">
                      {j > 0 && <span className="text-gray-400">then</span>}
                      <span className="flex items-center gap-1 rounded border border-gray-200 bg-white px-1.5 py-0.5 text-gray-800">
                        <Swatch color={SERIES[cats.indexOf(s)]!} />
                        {s}
                      </span>
                    </span>
                  ))}
                  <span className="ml-1 tabular-nums text-gray-600">{p.count} times</span>
                </li>
              ))}
            </ol>
          )}
        </div>
      </section>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Page

const RANGES = [
  { id: 'all', label: 'Whole course', ms: 0 },
  { id: '7d', label: 'Last 7 days', ms: 7 * 86_400_000 },
  { id: '24h', label: 'Last 24 hours', ms: 86_400_000 },
] as const;
const TABS = [
  { id: 'contribution', label: 'Contribution' },
  { id: 'thinking', label: 'Thinking process' },
  { id: 'actions', label: 'Action metrics' },
  { id: 'sequences', label: 'Sequence map' },
] as const;

function downloadCsv(d: Dashboard) {
  const cols: Array<[string, (c: Contribution) => string | number]> = [
    ['chars_in_documents', (c) => c.writing.charsSurviving],
    ['chars_written', (c) => c.writing.charsAuthored],
    ['chars_inserted', (c) => c.writing.charsInserted],
    ['chars_deleted', (c) => c.writing.charsDeleted],
    ['others_chars_deleted', (c) => c.writing.othersCharsDeleted],
    ['sheet_cells', (c) => c.sheets.cellsShown],
    ['sheet_cell_changes', (c) => c.sheets.cellChanges],
    ['chat_messages', (c) => c.discussion.chatMessages],
    ['chat_words', (c) => c.discussion.chatWords],
    ['comments', (c) => c.discussion.comments],
    ['ai_questions', (c) => c.ai.questions],
    ['ai_inserted', (c) => c.ai.inserted],
    ['ai_shared', (c) => c.ai.shared],
    ['pastes', (c) => c.sources.pastes],
    ['pastes_with_source', (c) => c.sources.withSource],
    ['goals', (c) => c.regulation.goals],
    ['reflections', (c) => c.regulation.reflections],
    ['meeting_logs', (c) => c.regulation.meetingLogs],
    ['submissions', (c) => c.submissions],
    ['active_minutes', (c) => c.time.activeMinutes],
    ['sessions', (c) => c.time.sessions],
    ['keystrokes', (c) => c.typing.keystrokes],
    ['copies', (c) => c.clipboard.copy ?? 0],
    ['pastes_clipboard', (c) => c.clipboard.paste ?? 0],
    ['peer_rating_avg', (c) => (c.peerRated ? avg(c.peerRated) : '')],
  ];
  const esc = (s: string | number) =>
    /[",\n]/.test(String(s)) ? `"${String(s).replace(/"/g, '""')}"` : String(s);
  const lines = [
    ['member', 'login', ...cols.map((c) => c[0])].join(','),
    ...d.contribution.map((c) => {
      const m = d.members.find((x) => x.userId === c.userId)!;
      return [m.name, m.loginId ?? '', ...cols.map(([, f]) => f(c))].map(esc).join(',');
    }),
  ];
  const a = document.createElement('a');
  a.href = URL.createObjectURL(
    new Blob(['﻿', lines.join('\r\n')], { type: 'text/csv;charset=utf-8' }),
  );
  a.download = `${d.group.name} - dashboard.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
}

export default function GroupDashboard() {
  const { courseId, groupId } = useParams<{ courseId: string; groupId: string }>();
  const [range, setRange] = useState<(typeof RANGES)[number]['id']>('all');
  const [tab, setTab] = useState<(typeof TABS)[number]['id']>('contribution');
  const [data, setData] = useState<Dashboard | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [epoch, setEpoch] = useState(0);

  useEffect(() => {
    if (!groupId) return;
    const ms = RANGES.find((r) => r.id === range)!.ms;
    const qs = ms ? `?from=${encodeURIComponent(new Date(Date.now() - ms).toISOString())}` : '';
    setLoading(true);
    setError(null);
    let live = true;
    api
      .get<Dashboard>(`/collab/admin/groups/${groupId}/dashboard${qs}`)
      .then((d) => live && setData(d))
      .catch(() => live && setError('The dashboard could not be loaded. Try again in a moment.'))
      .finally(() => live && setLoading(false));
    return () => {
      live = false;
    };
  }, [groupId, range, epoch]);

  return (
    <div className="min-h-screen bg-gray-50 p-6" data-testid="collab-dashboard">
      <div className="mx-auto max-w-7xl space-y-4">
        <div className="flex flex-wrap items-center gap-3">
          <Link
            to={`/teacher/courses/${courseId}`}
            className="text-sm text-blue-600 hover:underline"
          >
            Back to the course
          </Link>
          <h1 className="text-lg font-semibold text-gray-900">
            {data ? `${data.group.name}: group dashboard` : 'Group dashboard'}
          </h1>
          {data && <span className="text-sm text-gray-500">{data.group.project.title}</span>}
          <span className="ml-auto flex items-center gap-2 text-sm">
            <select
              value={range}
              onChange={(e) => setRange(e.target.value as typeof range)}
              className="rounded border border-gray-300 px-2 py-1"
              aria-label="Period"
            >
              {RANGES.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.label}
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={() => setEpoch((e) => e + 1)}
              className="rounded border border-gray-300 bg-white px-2 py-1 hover:bg-gray-50"
              disabled={loading}
            >
              {loading ? 'Loading...' : 'Refresh'}
            </button>
            {data && (
              <button
                type="button"
                onClick={() => downloadCsv(data)}
                className="rounded border border-gray-300 bg-white px-2 py-1 hover:bg-gray-50"
              >
                Download CSV
              </button>
            )}
            {groupId && courseId && (
              <Link
                to={`/teacher/collab/${courseId}/groups/${groupId}`}
                className="rounded border border-gray-300 bg-white px-2 py-1 hover:bg-gray-50"
              >
                Open the workspace
              </Link>
            )}
          </span>
        </div>
        {data && (
          <div className="flex flex-wrap items-center gap-3 text-xs text-gray-600">
            <span>Members:</span>
            {data.members.map((m, i) => (
              <span key={m.userId} className="flex items-center gap-1.5">
                <Swatch color={memberColor(i)} />
                {m.name}
                {!m.current && ' (left the group)'}
              </span>
            ))}
            <span className="ml-auto">
              Updated {new Date(data.generatedAt).toLocaleTimeString()}
            </span>
          </div>
        )}
        <div role="tablist" className="flex gap-1 border-b border-gray-200">
          {TABS.map((t) => (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={tab === t.id}
              onClick={() => setTab(t.id)}
              className={`-mb-px border-b-2 px-3 py-2 text-sm ${tab === t.id ? 'border-blue-600 font-medium text-blue-700' : 'border-transparent text-gray-600 hover:text-gray-900'}`}
            >
              {t.label}
            </button>
          ))}
        </div>
        {error && (
          <p
            className="rounded border border-red-200 bg-red-50 p-3 text-sm text-red-800"
            role="alert"
          >
            {error}
          </p>
        )}
        {!data && !error && <p className="text-sm text-gray-500">Loading the dashboard...</p>}
        {data && (
          <div role="tabpanel">
            {tab === 'contribution' && <ContributionView d={data} />}
            {tab === 'thinking' && <ThinkingView d={data} />}
            {tab === 'actions' && <ActionsView d={data} />}
            {tab === 'sequences' && <SequenceView d={data} />}
          </div>
        )}
      </div>
    </div>
  );
}
