/**
 * Battery player (docs/assessment/IMPLEMENTATION_PLAN.md §4, Phase 3).
 *
 * Instructions (the same on every occasion), an unscored practice question,
 * one item per screen, the closing self-declaration, a review and a
 * confirmed submit. No timer and no correctness feedback, during or after.
 * Every selected-response item offers "I haven't learned this yet" and a
 * 1 to 4 confidence rating. Answers and per-item timing (first shown, first
 * interaction, answered, active time without hidden-tab time) autosave.
 * The server decides availability, stores what was delivered before it is
 * shown, and never sends keys or scores.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import type {
  BatteryAnswer,
  BatteryOccasionStatus,
  BatteryResponseEntry,
  BatteryRole,
  BatterySavedResponse,
  BatteryStudentItem,
} from '@ats/shared';
import { api, ApiError } from '../../../lib/api';
import { useActivityLog } from '../../../lib/activity-log';
import { useGentleReplay } from '../../../components/replayPause';
import { useHoldSurvey } from '../../../components/surveyHold';
import { activeMs } from '../../../lib/capture/activeTime';
import { flushStreams } from '../../../lib/capture/streamQueues';
import { BATTERY_LOCK_CHANGED } from '../../../lib/battery/useBatteryLock';

const ROLE: Record<string, BatteryRole> = {
  pre: 'PRE',
  post: 'POST_IMMEDIATE',
  'follow-up': 'R_DELAYED',
  scenarios: 'T_NEAR',
};
const TITLE: Record<string, string> = {
  PRE: 'Knowledge check: start of the course',
  POST_IMMEDIATE: 'Knowledge check: end of the course',
  R_DELAYED: 'Follow-up knowledge check',
  T_NEAR: 'Follow-up scenarios',
};

interface Status {
  enabled: boolean;
  needsAge: boolean;
  occasions: BatteryOccasionStatus[];
}
interface Started {
  attemptId: string;
  role: BatteryRole;
  form: string;
  resumed: boolean;
  instructions: string;
  practiceItem: boolean;
  items: BatteryStudentItem[];
  saved: BatterySavedResponse[];
  declaration: string | null;
}
interface Answer {
  response: BatteryAnswer | null;
  ihlty: boolean;
  confidence: number | null;
}

type View =
  | { at: 'loading' }
  | { at: 'blocked'; message: string }
  | { at: 'age' }
  | { at: 'intro' }
  | { at: 'practice' }
  | { at: 'item'; i: number }
  | { at: 'declaration' }
  | { at: 'review' }
  | { at: 'submitted' };

const CONFIDENCE = [
  { v: 1, label: 'Guessing' },
  { v: 2, label: 'Not sure' },
  { v: 3, label: 'Fairly sure' },
  { v: 4, label: 'Sure' },
];
const DECLARATIONS = [
  { v: 'NO', label: 'No' },
  { v: 'NOTES', label: 'Yes, notes' },
  { v: 'AI', label: 'Yes, an AI tool' },
  { v: 'BOTH', label: 'Yes, both notes and an AI tool' },
];
/** A neutral practice question, not part of the battery and never saved. */
const PRACTICE: BatteryStudentItem = {
  deliveryId: 'practice',
  position: 0,
  format: 'SELECT',
  stem: 'Practice question (not saved): which of these is a day of the week?',
  choices: [
    { id: 'A', text: 'Blue' },
    { id: 'B', text: 'Tuesday' },
    { id: 'C', text: 'Seven' },
    { id: 'D', text: 'River' },
  ],
  selectedResponse: true,
};

const blank: Answer = { response: null, ihlty: false, confidence: null };

function isAnswered(it: BatteryStudentItem, a: Answer | undefined): boolean {
  if (!a) return false;
  if (a.ihlty) return true;
  const r = a.response;
  if (!r) return false;
  switch (it.format) {
    case 'SELECT':
      return !!r.option;
    case 'VERIFY':
      return !!r.verdict && !!r.reason;
    case 'SCENARIO':
      return !!r.tier1 && !!r.tier2;
    case 'SEQUENCE':
      return !!r.order?.length;
    case 'FIX':
      return !!r.text?.trim();
  }
}

function blockedMessage(o: BatteryOccasionStatus | undefined): string {
  if (!o) return 'This knowledge check is not set up for this course.';
  const day = (iso?: string) =>
    iso ? new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : '';
  switch (o.state) {
    case 'not_yet_open':
      return `This opens on ${day(o.opensAt)}. Please come back then.`;
    case 'closed':
      return `This was open until ${day(o.closesAt)}. Please tell your teacher if you missed it.`;
    case 'not_applicable':
      return o.reason ?? 'You do not need to do this one.';
    default:
      return o.reason ?? 'This knowledge check is not available yet.';
  }
}

export function BatteryPage() {
  const { courseId = '', slug = '' } = useParams<{ courseId: string; slug: string }>();
  const role = ROLE[slug];
  const { track, flush } = useActivityLog();
  // Recorded like the knowledge checks (screen + DOM gently, webcam via studentWebcam()).
  useGentleReplay(true);
  useHoldSurvey(true);

  const [view, setView] = useState<View>({ at: 'loading' });
  const [attempt, setAttempt] = useState<Started | null>(null);
  const [answers, setAnswers] = useState<Record<string, Answer>>({});
  const [practice, setPractice] = useState<Answer>(blank);
  const [declaration, setDeclaration] = useState<string | null>(null);
  const [age, setAge] = useState('');
  const [error, setError] = useState('');
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);

  // Timing, per delivery: first shown / first interaction / answered (ISO,
  // the server keeps the earliest / latest), and active time (cumulative).
  const shownAt = useRef<Record<string, string>>({});
  const touchedAt = useRef<Record<string, string>>({});
  const answeredAt = useRef<Record<string, string>>({});
  const activeAcc = useRef<Record<string, number>>({});
  const enter = useRef<{ id: string; active: number; wall: number } | null>(null);
  const occasionStart = useRef(0);
  const pending = useRef<Set<string>>(new Set());
  const answersRef = useRef(answers);
  answersRef.current = answers;
  const saveTimer = useRef<number | null>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);

  // ── status, start / resume ────────────────────────────────────────────
  useEffect(() => {
    if (!role) {
      setView({ at: 'blocked', message: 'This page does not exist.' });
      return;
    }
    api
      .get<Status>(`/battery/courses/${courseId}/status`)
      .then((st) => {
        const o = st.occasions.find((x) => x.role === role);
        if (o?.state === 'submitted') setView({ at: 'submitted' });
        else if (o?.state === 'in_progress') void start();
        else if (o?.state !== 'available') setView({ at: 'blocked', message: blockedMessage(o) });
        else setView(st.needsAge ? { at: 'age' } : { at: 'intro' });
      })
      .catch((e: unknown) =>
        setView({
          at: 'blocked',
          message: e instanceof ApiError ? e.message : 'Could not load this page.',
        }),
      );
  }, [courseId, role]); // eslint-disable-line react-hooks/exhaustive-deps

  const start = async (withAge?: number) => {
    setBusy(true);
    setError('');
    try {
      const a = await api.post<Started>(`/battery/courses/${courseId}/attempts`, {
        role,
        ...(withAge !== undefined ? { age: withAge } : {}),
      });
      const restored: Record<string, Answer> = {};
      for (const s of a.saved) {
        restored[s.deliveryId] = { response: s.response, ihlty: s.ihlty, confidence: s.confidence };
        activeAcc.current[s.deliveryId] = s.activeMs;
        if (s.firstShownAt) shownAt.current[s.deliveryId] = s.firstShownAt;
      }
      setAnswers(restored);
      setDeclaration(a.declaration);
      setAttempt(a);
      occasionStart.current = activeMs();
      track('BATTERY_OPENED', {
        courseId,
        metadata: {
          attemptId: a.attemptId,
          role: a.role,
          form: a.form,
          resumed: a.resumed,
          items: a.items.length,
        },
      });
      if (a.resumed && a.saved.length) {
        // Back where they left off: the first question without an answer.
        const first = a.items.findIndex((it) => !isAnswered(it, restored[it.deliveryId]));
        setView(first >= 0 ? { at: 'item', i: first } : { at: 'declaration' });
      } else if (a.resumed) setView({ at: 'intro' });
      else setView(a.practiceItem ? { at: 'practice' } : { at: 'item', i: 0 });
    } catch (e) {
      if (e instanceof ApiError && e.code === 'AGE_REQUIRED') setView({ at: 'age' });
      else
        setView({ at: 'blocked', message: e instanceof ApiError ? e.message : 'Could not start.' });
    } finally {
      setBusy(false);
    }
  };

  // ── saving ────────────────────────────────────────────────────────────
  const entryFor = useCallback((id: string): BatteryResponseEntry => {
    const a = answersRef.current[id] ?? blank;
    const live = enter.current?.id === id ? activeMs() - enter.current.active : 0;
    return {
      deliveryId: id,
      response: a.ihlty ? null : a.response,
      ...(a.ihlty || a.confidence !== null ? { ihlty: a.ihlty } : {}),
      ...(a.confidence !== null ? { confidence: a.confidence } : {}),
      ...(shownAt.current[id] ? { firstShownAt: shownAt.current[id] } : {}),
      ...(touchedAt.current[id] ? { firstInteractionAt: touchedAt.current[id] } : {}),
      ...(answeredAt.current[id] ? { answeredAt: answeredAt.current[id] } : {}),
      activeMs: Math.round((activeAcc.current[id] ?? 0) + live),
    };
  }, []);

  const saveNow = useCallback(async () => {
    if (!attempt || !pending.current.size) return;
    const ids = [...pending.current];
    pending.current.clear();
    try {
      await api.patch(`/battery/attempts/${attempt.attemptId}/responses`, {
        responses: ids.map(entryFor),
      });
      setError('');
    } catch (e) {
      ids.forEach((id) => pending.current.add(id));
      setError(
        e instanceof ApiError && e.status < 500
          ? e.message
          : 'Saving failed. Your answers are kept on this page; we will try again.',
      );
    }
  }, [attempt, entryFor]);

  const scheduleSave = useCallback(
    (id: string) => {
      pending.current.add(id);
      if (saveTimer.current) window.clearTimeout(saveTimer.current);
      saveTimer.current = window.setTimeout(() => void saveNow(), 800);
    },
    [saveNow],
  );

  useEffect(() => {
    const t = window.setInterval(() => void saveNow(), 10_000);
    return () => window.clearInterval(t);
  }, [saveNow]);

  // ── item enter / leave ────────────────────────────────────────────────
  const leaveItem = useCallback(() => {
    const e = enter.current;
    if (!e || !attempt) return;
    const spent = activeMs() - e.active;
    activeAcc.current[e.id] = (activeAcc.current[e.id] ?? 0) + spent;
    enter.current = null;
    const it = attempt.items.find((x) => x.deliveryId === e.id);
    track('BATTERY_ITEM_EXITED', {
      courseId,
      metadata: {
        attemptId: attempt.attemptId,
        position: it?.position ?? 0,
        activeMs: Math.round(spent),
        dwellMs: Date.now() - e.wall,
      },
    });
    pending.current.add(e.id);
    void saveNow();
  }, [attempt, courseId, saveNow, track]);

  const current = view.at === 'item' && attempt ? attempt.items[view.i] : undefined;
  useEffect(() => {
    if (!current || !attempt) return;
    const id = current.deliveryId;
    if (!shownAt.current[id]) {
      shownAt.current[id] = new Date().toISOString();
      pending.current.add(id);
    }
    enter.current = { id, active: activeMs(), wall: Date.now() };
    track('BATTERY_ITEM_SHOWN', {
      courseId,
      metadata: {
        attemptId: attempt.attemptId,
        position: current.position,
        format: current.format,
      },
    });
    headingRef.current?.focus();
    return () => leaveItem();
  }, [current?.deliveryId]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const onHide = () => {
      if (document.visibilityState === 'hidden') void saveNow();
    };
    document.addEventListener('visibilitychange', onHide);
    return () => document.removeEventListener('visibilitychange', onHide);
  }, [saveNow]);

  // ── answering ─────────────────────────────────────────────────────────
  const update = (it: BatteryStudentItem, patch: Partial<Answer>, log = true) => {
    if (!attempt) return;
    const id = it.deliveryId;
    const before = answersRef.current[id] ?? blank;
    const next: Answer = { ...before, ...patch };
    if (patch.ihlty === true) next.response = null;
    if (patch.response) next.ihlty = false;
    const now = new Date().toISOString();
    touchedAt.current[id] ??= now;
    if (patch.response !== undefined || patch.ihlty !== undefined) answeredAt.current[id] = now;
    setAnswers((s) => ({ ...s, [id]: next }));
    answersRef.current = { ...answersRef.current, [id]: next };
    scheduleSave(id);
    if (!log) return;
    const r = next.response;
    track('BATTERY_ITEM_ANSWERED', {
      courseId,
      metadata: {
        attemptId: attempt.attemptId,
        position: it.position,
        format: it.format,
        changed: !!before.response || before.ihlty,
        ihlty: next.ihlty,
        ...(next.confidence !== null ? { confidence: next.confidence } : {}),
        ...(r?.option ? { option: r.option } : {}),
        ...(r?.verdict ? { verdict: r.verdict } : {}),
        ...(r?.reason ? { reason: r.reason } : {}),
        ...(r?.tier1 ? { tier1: r.tier1 } : {}),
        ...(r?.tier2 ? { tier2: r.tier2 } : {}),
        ...(r?.order ? { order: r.order } : {}),
        // Never the text of a written answer in the event log: its length only.
        ...(it.format === 'FIX' ? { chars: r?.text?.length ?? 0 } : {}),
      },
    });
  };

  // ── declaration, submit ───────────────────────────────────────────────
  const declare = async (v: string) => {
    if (!attempt) return;
    setDeclaration(v);
    try {
      await api.post(`/battery/attempts/${attempt.attemptId}/declaration`, { declaration: v });
      track('BATTERY_DECLARATION', {
        courseId,
        metadata: { attemptId: attempt.attemptId, declaration: v },
      });
      setError('');
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Saving failed. Please try again.');
    }
  };

  const submit = async () => {
    if (!attempt) return;
    setBusy(true);
    leaveItem();
    try {
      // The server computes the contamination flags from the visibility and
      // clipboard streams at submit: send what is still queued first.
      await flushStreams({ force: true }).catch(() => undefined);
      const ids = [...new Set([...pending.current])];
      pending.current.clear();
      await api.post(`/battery/attempts/${attempt.attemptId}/submit`, {
        responses: ids.map(entryFor),
        activeMs: Math.round(activeMs() - occasionStart.current),
      });
      await flush();
      window.dispatchEvent(new Event(BATTERY_LOCK_CHANGED));
      setConfirming(false);
      setView({ at: 'submitted' });
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Submitting failed. Please try again.');
    } finally {
      setBusy(false);
    }
  };

  // ── rendering ─────────────────────────────────────────────────────────
  const title = TITLE[role ?? ''] ?? 'Knowledge check';
  const shell = (body: React.ReactNode) => (
    <div className="mx-auto flex min-h-full max-w-3xl flex-col gap-4 p-6" data-testid="battery">
      <h1 className="text-lg font-semibold text-gray-900">{title}</h1>
      {body}
      {error && (
        <p role="alert" className="text-sm text-red-600">
          {error}
        </p>
      )}
    </div>
  );

  if (view.at === 'loading') return shell(<p className="text-gray-600">Loading…</p>);
  if (view.at === 'blocked')
    return shell(
      <>
        <p className="rounded-lg border border-amber-200 bg-amber-50 p-4 text-amber-900">
          {view.message}
        </p>
        <Link to={`/student/courses/${courseId}`} className="text-sm text-blue-700 underline">
          Back to the course
        </Link>
      </>,
    );
  if (view.at === 'submitted')
    return shell(
      <div
        className="rounded-lg border border-green-200 bg-green-50 p-6 text-center"
        data-testid="battery-submitted"
      >
        <p className="text-lg font-medium text-green-800">Submitted. Thank you!</p>
        <Link
          to={`/student/courses/${courseId}`}
          className="mt-4 inline-block rounded-md bg-green-700 px-4 py-2 text-sm font-medium text-white hover:bg-green-800"
        >
          Continue
        </Link>
      </div>,
    );
  if (view.at === 'age') {
    const n = Number(age);
    const ok = Number.isInteger(n) && n >= 16 && n <= 99;
    return shell(
      <form
        className="space-y-3 rounded-lg border border-gray-200 bg-white p-6"
        onSubmit={(e) => {
          e.preventDefault();
          if (ok) void start(n);
        }}
      >
        <label htmlFor="battery-age" className="block font-medium text-gray-900">
          Before you start: how old are you?
        </label>
        <input
          id="battery-age"
          type="number"
          inputMode="numeric"
          min={16}
          max={99}
          required
          value={age}
          onChange={(e) => setAge(e.target.value)}
          className="w-32 rounded-md border border-gray-300 p-2"
        />
        <p className="text-xs text-gray-500">
          Your age in years (16 to 99). It is kept with your study data only.
        </p>
        <button
          type="submit"
          disabled={!ok || busy}
          className="rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
        >
          Continue
        </button>
      </form>,
    );
  }
  if (view.at === 'intro')
    return shell(
      <div className="space-y-4 rounded-lg border border-gray-200 bg-white p-6">
        <p className="whitespace-pre-wrap text-gray-800" data-testid="battery-instructions">
          {attempt?.instructions ??
            'There is no time limit and no feedback. Answer on your own, without notes or AI tools.'}
        </p>
        <p className="text-sm text-gray-600">
          Help, the course pages and prompts are paused until you submit. Your answers save as you
          go.
        </p>
        <button
          type="button"
          disabled={busy}
          onClick={() =>
            attempt
              ? setView(
                  attempt.practiceItem && !attempt.resumed
                    ? { at: 'practice' }
                    : { at: 'item', i: 0 },
                )
              : void start()
          }
          className="rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
        >
          {attempt ? 'Continue' : 'Start'}
        </button>
      </div>,
    );

  if (!attempt) return null;
  const total = attempt.items.length;
  const unanswered = attempt.items.filter((it) => !isAnswered(it, answers[it.deliveryId]));

  if (view.at === 'practice')
    return shell(
      <>
        <ItemCard
          it={PRACTICE}
          a={practice}
          headingRef={headingRef}
          label="Practice"
          onChange={(p) =>
            setPractice((s) => ({
              ...s,
              ...p,
              ...(p.ihlty ? { response: null } : {}),
              ...(p.response ? { ihlty: false } : {}),
            }))
          }
        />
        <p className="text-sm text-gray-600">
          This practice question shows how the questions work. It is not saved.
        </p>
        <div className="flex gap-3">
          <button
            type="button"
            onClick={() => setView({ at: 'item', i: 0 })}
            className="rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700"
          >
            Start the questions
          </button>
        </div>
      </>,
    );

  if (view.at === 'item' && current)
    return shell(
      <>
        <div className="flex items-center justify-between text-sm text-gray-500">
          <span>
            Question {view.i + 1} of {total}
          </span>
        </div>
        <div className="h-1 overflow-hidden rounded bg-gray-100" aria-hidden>
          <div
            className="h-full bg-blue-500"
            style={{ width: `${((view.i + 1) / total) * 100}%` }}
          />
        </div>
        <ItemCard
          it={current}
          a={answers[current.deliveryId] ?? blank}
          headingRef={headingRef}
          label={`Question ${view.i + 1}`}
          onChange={(p, log) => update(current, p, log)}
        />
        <div className="flex gap-3">
          {view.i > 0 && (
            <button
              type="button"
              onClick={() => setView({ at: 'item', i: view.i - 1 })}
              className="rounded-md border px-4 py-2 text-sm hover:bg-gray-50"
            >
              Back
            </button>
          )}
          <button
            type="button"
            onClick={() =>
              setView(view.i + 1 < total ? { at: 'item', i: view.i + 1 } : { at: 'declaration' })
            }
            className="rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700"
          >
            Next
          </button>
        </div>
      </>,
    );

  if (view.at === 'declaration')
    return shell(
      <>
        <fieldset
          className="space-y-2 rounded-lg border border-gray-200 bg-white p-6"
          data-testid="battery-declaration"
        >
          <legend className="px-1 font-medium text-gray-900">
            Did you use notes or any AI tool while answering?
          </legend>
          <p className="text-sm text-gray-600">
            Please answer honestly. It does not change anything for you.
          </p>
          {DECLARATIONS.map((d) => (
            <label
              key={d.v}
              className="flex cursor-pointer items-center gap-3 rounded-md border border-gray-200 p-3 hover:bg-gray-50"
            >
              <input
                type="radio"
                name="declaration"
                checked={declaration === d.v}
                onChange={() => void declare(d.v)}
              />
              <span className="text-sm text-gray-800">{d.label}</span>
            </label>
          ))}
        </fieldset>
        <div className="flex gap-3">
          <button
            type="button"
            onClick={() => setView({ at: 'item', i: total - 1 })}
            className="rounded-md border px-4 py-2 text-sm hover:bg-gray-50"
          >
            Back
          </button>
          <button
            type="button"
            disabled={!declaration}
            onClick={() => setView({ at: 'review' })}
            className="rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
          >
            Continue
          </button>
        </div>
      </>,
    );

  // review
  return shell(
    <>
      <div className="rounded-lg border border-gray-200 bg-white p-6" data-testid="battery-review">
        <h2 className="font-semibold text-gray-900">Before you submit</h2>
        {unanswered.length ? (
          <>
            <p className="mt-2 text-sm text-gray-700">
              {unanswered.length} question{unanswered.length > 1 ? 's have' : ' has'} no answer yet.
              You can go back, or choose &quot;I haven&apos;t learned this yet&quot;.
            </p>
            <div className="mt-3 flex flex-wrap gap-2">
              {unanswered.map((it) => (
                <button
                  key={it.deliveryId}
                  type="button"
                  onClick={() => setView({ at: 'item', i: attempt.items.indexOf(it) })}
                  className="rounded border px-2 py-1 text-sm hover:bg-gray-50"
                >
                  Question {attempt.items.indexOf(it) + 1}
                </button>
              ))}
            </div>
          </>
        ) : (
          <p className="mt-2 text-sm text-gray-700">Every question has an answer.</p>
        )}
      </div>
      <div className="flex gap-3">
        <button
          type="button"
          onClick={() => setView({ at: 'declaration' })}
          className="rounded-md border px-4 py-2 text-sm hover:bg-gray-50"
        >
          Back
        </button>
        <button
          type="button"
          onClick={() => setConfirming(true)}
          className="rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700"
        >
          Submit
        </button>
      </div>
      {confirming && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/30"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-sm rounded-lg bg-white p-5 shadow-lg">
            <p className="font-medium text-gray-900">Submit your answers?</p>
            <p className="mt-1 text-sm text-gray-600">You cannot change them afterwards.</p>
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirming(false)}
                className="rounded border px-3 py-1.5 text-sm"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void submit()}
                className="rounded bg-blue-600 px-3 py-1.5 text-sm text-white disabled:opacity-50"
              >
                Yes, submit
              </button>
            </div>
          </div>
        </div>
      )}
    </>,
  );
}

// ── one item ─────────────────────────────────────────────────────────────

function Radio({
  name,
  checked,
  disabled,
  onChange,
  children,
}: {
  name: string;
  checked: boolean;
  disabled?: boolean;
  onChange: () => void;
  children: React.ReactNode;
}) {
  return (
    <label
      className={`flex items-start gap-3 rounded-md border border-gray-200 p-3 ${disabled ? 'opacity-50' : 'cursor-pointer hover:bg-gray-50'}`}
    >
      <input
        type="radio"
        name={name}
        checked={checked}
        disabled={disabled}
        onChange={onChange}
        className="mt-1"
      />
      <span className="text-sm text-gray-800">{children}</span>
    </label>
  );
}

function ItemCard({
  it,
  a,
  label,
  headingRef,
  onChange,
}: {
  it: BatteryStudentItem;
  a: Answer;
  label: string;
  headingRef: React.RefObject<HTMLHeadingElement>;
  onChange: (p: Partial<Answer>, log?: boolean) => void;
}) {
  const r = a.response ?? {};
  const off = a.ihlty;
  const name = `q-${it.deliveryId}`;
  const set = (patch: BatteryAnswer) => onChange({ response: { ...r, ...patch } });
  const [order, setOrder] = useState<string[]>(r.order ?? it.steps?.map((s) => s.id) ?? []);
  useEffect(() => setOrder(r.order ?? it.steps?.map((s) => s.id) ?? []), [it.deliveryId]); // eslint-disable-line react-hooks/exhaustive-deps
  const move = (i: number, d: -1 | 1) => {
    const o = [...order];
    const j = i + d;
    if (j < 0 || j >= o.length) return;
    [o[i], o[j]] = [o[j]!, o[i]!];
    setOrder(o);
    onChange({ response: { order: o } });
  };

  return (
    <div
      className="rounded-lg border border-gray-200 bg-white p-6"
      data-position={it.position}
      data-format={it.format}
    >
      <h2 ref={headingRef} tabIndex={-1} className="sr-only">
        {label}
      </h2>
      <p className="whitespace-pre-wrap text-base text-gray-900">{it.stem}</p>

      <div className="mt-4 space-y-4">
        {it.format === 'SELECT' && (
          <fieldset className="space-y-2" disabled={off}>
            <legend className="sr-only">Choose one answer</legend>
            {it.choices!.map((c) => (
              <Radio
                key={c.id}
                name={name}
                checked={r.option === c.id}
                disabled={off}
                onChange={() => set({ option: c.id })}
              >
                <span className="mr-2 font-medium">{c.id}.</span>
                {c.text}
              </Radio>
            ))}
          </fieldset>
        )}

        {it.format === 'VERIFY' && (
          <>
            <fieldset className="space-y-2" disabled={off}>
              <legend className="text-sm font-medium text-gray-700">Is this correct?</legend>
              {it.verdicts!.map((v) => (
                <Radio
                  key={v.id}
                  name={`${name}-v`}
                  checked={r.verdict === v.id}
                  disabled={off}
                  onChange={() => set({ verdict: v.id as 'CORRECT' | 'NOT_CORRECT' })}
                >
                  {v.text}
                </Radio>
              ))}
            </fieldset>
            <fieldset className="space-y-2" disabled={off}>
              <legend className="text-sm font-medium text-gray-700">Which reason fits best?</legend>
              {it.reasons!.map((c) => (
                <Radio
                  key={c.id}
                  name={`${name}-r`}
                  checked={r.reason === c.id}
                  disabled={off}
                  onChange={() => set({ reason: c.id })}
                >
                  <span className="mr-2 font-medium">{c.id}.</span>
                  {c.text}
                </Radio>
              ))}
            </fieldset>
          </>
        )}

        {it.format === 'SCENARIO' && (
          <>
            <fieldset className="space-y-2" disabled={off}>
              <legend className="text-sm font-medium text-gray-700">Part 1</legend>
              {it.tier1!.map((c) => (
                <Radio
                  key={c.id}
                  name={`${name}-1`}
                  checked={r.tier1 === c.id}
                  disabled={off}
                  onChange={() => set({ tier1: c.id })}
                >
                  <span className="mr-2 font-medium">{c.id}.</span>
                  {c.text}
                </Radio>
              ))}
            </fieldset>
            <fieldset className="space-y-2" disabled={off}>
              <legend className="text-sm font-medium text-gray-700">Part 2: why?</legend>
              {it.tier2!.map((c) => (
                <Radio
                  key={c.id}
                  name={`${name}-2`}
                  checked={r.tier2 === c.id}
                  disabled={off}
                  onChange={() => set({ tier2: c.id })}
                >
                  <span className="mr-2 font-medium">{c.id}.</span>
                  {c.text}
                </Radio>
              ))}
            </fieldset>
          </>
        )}

        {it.format === 'SEQUENCE' && (
          <div>
            <p className="text-sm font-medium text-gray-700">
              Put the steps in order. Use the buttons to move a step.
            </p>
            <ol className="mt-2 space-y-2" aria-label="Steps, in your order">
              {order.map((id, i) => {
                const step = it.steps!.find((s) => s.id === id)!;
                return (
                  <li
                    key={id}
                    className={`flex items-center gap-3 rounded-md border border-gray-200 p-3 ${off ? 'opacity-50' : ''}`}
                  >
                    <span className="w-6 text-sm font-medium text-gray-500">{i + 1}.</span>
                    <span className="flex-1 text-sm text-gray-800">{step.text}</span>
                    <button
                      type="button"
                      disabled={off || i === 0}
                      onClick={() => move(i, -1)}
                      aria-label={`Move "${step.text}" up`}
                      className="rounded border px-2 py-1 text-xs disabled:opacity-40"
                    >
                      Up
                    </button>
                    <button
                      type="button"
                      disabled={off || i === order.length - 1}
                      onClick={() => move(i, 1)}
                      aria-label={`Move "${step.text}" down`}
                      className="rounded border px-2 py-1 text-xs disabled:opacity-40"
                    >
                      Down
                    </button>
                  </li>
                );
              })}
            </ol>
            {!off && !r.order && (
              <button
                type="button"
                onClick={() => onChange({ response: { order } })}
                className="mt-2 rounded border px-3 py-1.5 text-sm hover:bg-gray-50"
              >
                Keep this order
              </button>
            )}
          </div>
        )}

        {it.format === 'FIX' && (
          <div>
            <textarea
              aria-label="Your rewrite"
              value={r.text ?? ''}
              maxLength={it.maxChars ?? 2000}
              onChange={(e) => onChange({ response: { text: e.target.value } }, false)}
              onBlur={() => onChange({ response: { text: r.text ?? '' } })}
              className="h-48 w-full rounded-md border border-gray-300 p-3 text-sm"
            />
            <p className="mt-1 text-right text-xs text-gray-500">
              {(r.text ?? '').length} / {it.maxChars ?? 2000}
            </p>
          </div>
        )}

        {it.selectedResponse && (
          <>
            <label className="flex cursor-pointer items-center gap-3 text-sm text-gray-800">
              <input
                type="checkbox"
                checked={a.ihlty}
                onChange={(e) => onChange({ ihlty: e.target.checked })}
              />
              I haven&apos;t learned this yet
            </label>
            <fieldset className="space-y-1">
              <legend className="text-sm font-medium text-gray-700">How sure are you?</legend>
              <div className="flex flex-wrap gap-2">
                {CONFIDENCE.map((c) => (
                  <label
                    key={c.v}
                    className={`flex cursor-pointer items-center gap-2 rounded-md border px-3 py-1.5 text-sm ${a.confidence === c.v ? 'border-blue-600 bg-blue-50' : 'border-gray-200'}`}
                  >
                    <input
                      type="radio"
                      name={`${name}-c`}
                      checked={a.confidence === c.v}
                      onChange={() => onChange({ confidence: c.v })}
                    />
                    {c.v} {c.label}
                  </label>
                ))}
              </div>
            </fieldset>
          </>
        )}
      </div>
    </div>
  );
}
