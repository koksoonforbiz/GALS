import { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api, ApiError } from '../../../lib/api';

/**
 * KC-tagged battery for one course (staff, admin bundle;
 * docs/assessment/IMPLEMENTATION_PLAN.md, Phase 4): blinded scoring of the
 * FIX rewrites (two raters, anchored 0–3 rubric), adjudication of
 * disagreements over 1 point, rater agreement, and the research exports
 * (Phase 5, pseudonymised CSVs for R).
 */

interface Blinded {
  responseId: string;
  stem: string;
  rubric: Record<'0' | '1' | '2' | '3', string>;
  maxChars: number;
  text: string;
  shownAt: string;
  myScore: number | null;
  raterScores?: [number, number];
}
interface Agreement {
  responses: number;
  waitingRaters: number;
  waitingAdjudication: number;
  adjudicated: number;
  overall: Summary;
  items: Array<Summary & { itemId: string }>;
}
interface Summary {
  n: number;
  exact: number | null;
  withinOne: number | null;
  kappaQuadratic: number | null;
}

type Tab = 'rate' | 'adjudicate' | 'agreement' | 'exports';
const pct = (v: number | null) => (v === null ? '–' : `${Math.round(v * 100)}%`);

export function BatteryAdminPage() {
  const { courseId = '' } = useParams<{ courseId: string }>();
  const [tab, setTab] = useState<Tab>('rate');
  return (
    <div className="mx-auto max-w-4xl space-y-4 p-6">
      <Link to={`/teacher/courses/${courseId}`} className="text-sm text-blue-700 hover:underline">
        ← Back to the course
      </Link>
      <h1 className="text-xl font-semibold text-gray-900">Pre/post battery: scoring</h1>
      <p className="text-sm text-gray-600">
        Draft v0, pending SME review and pilot. Written rewrites (FIX) are scored by two people,
        never by AI. You see no learner, occasion or form.
      </p>
      <div className="flex gap-2 border-b border-gray-200" role="tablist">
        {(
          [
            ['rate', 'Rate'],
            ['adjudicate', 'Adjudicate'],
            ['agreement', 'Agreement'],
            ['exports', 'Exports'],
          ] as Array<[Tab, string]>
        ).map(([t, label]) => (
          <button
            key={t}
            role="tab"
            aria-selected={tab === t}
            onClick={() => setTab(t)}
            className={`-mb-px border-b-2 px-3 py-2 text-sm ${tab === t ? 'border-blue-600 font-medium text-blue-700' : 'border-transparent text-gray-600'}`}
          >
            {label}
          </button>
        ))}
      </div>
      {tab === 'rate' && <RateTab courseId={courseId} />}
      {tab === 'adjudicate' && <AdjudicateTab courseId={courseId} />}
      {tab === 'agreement' && <AgreementTab courseId={courseId} />}
      {tab === 'exports' && <ExportsTab courseId={courseId} />}
    </div>
  );
}

function ScoreCard({
  item,
  onScore,
  busy,
  label,
}: {
  item: Blinded;
  onScore: (score: number, note: string) => void;
  busy: boolean;
  label: string;
}) {
  const [note, setNote] = useState('');
  return (
    <div
      className="space-y-4 rounded-lg border border-gray-200 bg-white p-5"
      data-testid="battery-score-card"
    >
      <div>
        <p className="text-xs font-medium uppercase text-gray-500">Task</p>
        <p className="whitespace-pre-wrap text-sm text-gray-900">{item.stem}</p>
      </div>
      <div>
        <p className="text-xs font-medium uppercase text-gray-500">Learner&apos;s rewrite</p>
        <p className="whitespace-pre-wrap rounded border border-gray-100 bg-gray-50 p-3 text-sm text-gray-900">
          {item.text || <em className="text-gray-500">(no answer)</em>}
        </p>
      </div>
      {item.raterScores && (
        <p className="text-sm text-amber-800">
          Raters gave {item.raterScores[0]} and {item.raterScores[1]}.
        </p>
      )}
      <div className="space-y-2">
        <p className="text-xs font-medium uppercase text-gray-500">Anchored rubric</p>
        {(['0', '1', '2', '3'] as const).map((k) => (
          <button
            key={k}
            type="button"
            disabled={busy}
            onClick={() => onScore(Number(k), note)}
            className={`flex w-full items-start gap-3 rounded-md border p-3 text-left text-sm hover:bg-blue-50 ${item.myScore === Number(k) ? 'border-blue-600' : 'border-gray-200'}`}
          >
            <span className="w-6 font-semibold text-gray-900">{k}</span>
            <span className="text-gray-800">{item.rubric[k]}</span>
          </button>
        ))}
      </div>
      <label className="block text-sm text-gray-700">
        Note (optional)
        <input
          value={note}
          onChange={(e) => setNote(e.target.value)}
          maxLength={1000}
          className="mt-1 w-full rounded border border-gray-300 p-2 text-sm"
        />
      </label>
      <p className="text-xs text-gray-500">{label}</p>
    </div>
  );
}

function RateTab({ courseId }: { courseId: string }) {
  const [state, setState] = useState<{ remaining: number; next: Blinded | null } | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => {
    setError('');
    api
      .get<{ remaining: number; next: Blinded | null }>(
        `/battery-admin/courses/${courseId}/rating/next`,
      )
      .then(setState)
      .catch((e: unknown) =>
        setError(e instanceof ApiError ? e.message : 'Could not load the queue.'),
      );
  }, [courseId]);
  useEffect(load, [load]);
  if (error) return <p className="text-sm text-red-600">{error}</p>;
  if (!state) return <p className="text-sm text-gray-600">Loading…</p>;
  if (!state.next) return <p className="text-sm text-gray-700">Nothing to rate. Thank you!</p>;
  const item = state.next;
  return (
    <>
      <p className="text-sm text-gray-600">{state.remaining} answer(s) waiting for you.</p>
      <ScoreCard
        item={item}
        busy={busy}
        label="Choose the anchor that fits best. You can correct a score later; every score is kept."
        onScore={(score, note) => {
          setBusy(true);
          api
            .post(`/battery-admin/rating/${item.responseId}`, {
              score,
              shownAt: item.shownAt,
              ...(note ? { note } : {}),
            })
            .then(load)
            .catch((e: unknown) => setError(e instanceof ApiError ? e.message : 'Saving failed.'))
            .finally(() => setBusy(false));
        }}
      />
    </>
  );
}

function AdjudicateTab({ courseId }: { courseId: string }) {
  const [items, setItems] = useState<Blinded[] | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => {
    api
      .get<{ items: Blinded[] }>(`/battery-admin/courses/${courseId}/adjudication`)
      .then((r) => setItems(r.items))
      .catch((e: unknown) => setError(e instanceof ApiError ? e.message : 'Could not load.'));
  }, [courseId]);
  useEffect(load, [load]);
  if (error) return <p className="text-sm text-red-600">{error}</p>;
  if (!items) return <p className="text-sm text-gray-600">Loading…</p>;
  if (!items.length) return <p className="text-sm text-gray-700">No disagreements waiting.</p>;
  const item = items[0]!;
  return (
    <>
      <p className="text-sm text-gray-600">
        {items.length} disagreement(s) over 1 point. Your score is final.
      </p>
      <ScoreCard
        item={item}
        busy={busy}
        label="Only the course owner or an admin who did not rate this answer can adjudicate."
        onScore={(score, note) => {
          setBusy(true);
          api
            .post(`/battery-admin/adjudication/${item.responseId}`, {
              score,
              shownAt: item.shownAt,
              ...(note ? { note } : {}),
            })
            .then(load)
            .catch((e: unknown) => setError(e instanceof ApiError ? e.message : 'Saving failed.'))
            .finally(() => setBusy(false));
        }}
      />
    </>
  );
}

function AgreementTab({ courseId }: { courseId: string }) {
  const [g, setG] = useState<Agreement | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    api
      .get<Agreement>(`/battery-admin/courses/${courseId}/agreement`)
      .then(setG)
      .catch((e: unknown) => setError(e instanceof ApiError ? e.message : 'Could not load.'));
  }, [courseId]);
  if (error) return <p className="text-sm text-red-600">{error}</p>;
  if (!g) return <p className="text-sm text-gray-600">Loading…</p>;
  const row = (label: string, s: Summary) => (
    <tr key={label} className="border-t border-gray-100">
      <td className="py-2 pr-4 text-gray-900">{label}</td>
      <td className="py-2 pr-4">{s.n}</td>
      <td className="py-2 pr-4">{pct(s.exact)}</td>
      <td className="py-2 pr-4">{pct(s.withinOne)}</td>
      <td className="py-2">{s.kappaQuadratic ?? '–'}</td>
    </tr>
  );
  return (
    <div className="space-y-3 rounded-lg border border-gray-200 bg-white p-5 text-sm">
      <p className="text-gray-700">
        {g.responses} written answer(s): {g.waitingRaters} waiting for raters,{' '}
        {g.waitingAdjudication} waiting for adjudication, {g.adjudicated} adjudicated.
      </p>
      <table className="w-full text-left">
        <thead className="text-xs uppercase text-gray-500">
          <tr>
            <th className="pr-4">Item</th>
            <th className="pr-4">Pairs</th>
            <th className="pr-4">Exact</th>
            <th className="pr-4">Within 1</th>
            <th>κ (quadratic)</th>
          </tr>
        </thead>
        <tbody>
          {row('All items', g.overall)}
          {g.items.map((i) => row(i.itemId, i))}
        </tbody>
      </table>
    </div>
  );
}

const EXPORTS: Array<[string, string]> = [
  [
    'responses',
    'One row per delivered item of every submitted attempt, with scores, timing and flags.',
  ],
  ['assignments', 'The randomisation record: form order, pre-tested KCs, stratum and block.'],
  ['evidence', 'Pre-test answers as KC evidence (one row per answer and KC).'],
  ['qmatrix', 'Item × KC (long format).'],
  ['kcmap', 'The KC map the study uses.'],
  ['edges', 'Prerequisite edges of the KC map.'],
];

function ExportsTab({ courseId }: { courseId: string }) {
  const [note, setNote] = useState('');
  const download = async (kind: string) => {
    setNote('');
    const res = await fetch(`/api/battery-admin/courses/${courseId}/export/${kind}.csv`, {
      headers: { Authorization: `Bearer ${localStorage.getItem('token') ?? ''}` },
    });
    if (!res.ok) {
      const body = (await res.json().catch(() => ({}))) as { message?: string };
      setNote(body.message ?? `Export failed (${res.status})`);
      return;
    }
    const a = document.createElement('a');
    a.href = URL.createObjectURL(await res.blob());
    a.download = `battery_${kind}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  };
  return (
    <div className="space-y-3 rounded-lg border border-gray-200 bg-white p-5 text-sm">
      <p className="text-gray-700">
        Pseudonymised with the research salt, so the ids match the other research exports. Only
        learners whose research consent allows it, and only submitted attempts. Flags are recomputed
        from the tab and clipboard streams when you download.
      </p>
      {note && <p className="rounded bg-blue-50 px-3 py-2 text-blue-800">{note}</p>}
      <ul className="space-y-2">
        {EXPORTS.map(([kind, what]) => (
          <li key={kind} className="flex items-start gap-3">
            <button
              type="button"
              onClick={() => void download(kind)}
              className="w-36 shrink-0 rounded border border-gray-300 px-3 py-1.5 text-left hover:bg-gray-50"
            >
              {kind}.csv
            </button>
            <span className="pt-1.5 text-gray-600">{what}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
