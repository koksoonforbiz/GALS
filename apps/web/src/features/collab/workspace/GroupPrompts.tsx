import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../../../lib/api';
import { markShown, shownThisSession } from '../../../lib/capture/learnerPrompts';
import type { ActivityAction } from '../../../lib/activity-log/types';
import { useRealtimeEvent, type GroupRealtime } from './realtime';

/**
 * Group pop-ups (Prompt 10), student workspace only:
 *   - weekly group goal: the first member to open the workspace in a week is
 *     asked; everyone sees the answer in the bar at the top;
 *   - meeting log: once per session after an earlier visit, one tap is
 *     enough, details optional;
 *   - milestone reflection after a submission (individual);
 *   - peer and self ratings at milestones: a reminder in the bar until done,
 *     never blocking.
 * Every pop-up is logged when shown (AFFORDANCE_SHOWN) and when closed without
 * an answer (AFFORDANCE_DISMISSED), like the learner prompts. The individual
 * progress check is the existing learner prompt (LearnerPrompts.tsx).
 */

type Track = (
  action: ActivityAction,
  opts?: { courseId?: string; metadata?: Record<string, unknown> },
) => void;

interface Member {
  id: string;
  name: string;
  self: boolean;
}
interface PendingRating {
  milestoneId: string;
  title: string;
  members: Member[];
}
interface PromptState {
  flags: { groupGoal: boolean; reflection: boolean; meetingLog: boolean; peerRating: boolean };
  goal: { id: string; goal: string; setBy: string; setAt: string } | null;
  askMeeting: boolean;
  peerRatings: PendingRating[];
}
type Popup = 'collab_group_goal' | 'collab_meeting_log' | 'collab_milestone_reflection';

const HOW: Array<[string, string]> = [
  ['in_person', 'In person'],
  ['video_call', 'Video call'],
  ['messaging', 'Messaging app'],
  ['other', 'Other'],
];
const MINUTES: Array<[number, string]> = [
  [10, 'About 10 min'],
  [30, 'About 30 min'],
  [60, 'About 1 hour'],
  [120, 'Longer'],
];
const CRITERIA: Array<[keyof Omit<Rating, 'comment'>, string]> = [
  ['contribution', 'Contribution to the work'],
  ['quality', 'Quality of ideas'],
  ['communication', 'Communication'],
  ['reliability', 'Reliability'],
];
interface Rating {
  contribution: number;
  quality: number;
  communication: number;
  reliability: number;
  comment: string;
}

export default function GroupPrompts({
  groupId,
  courseId,
  projectId,
  sessionId,
  staffView,
  track,
  rt,
  reflectFor,
  onReflectHandled,
}: {
  groupId: string;
  courseId: string;
  projectId: string;
  sessionId: string | null;
  staffView: boolean;
  track: Track;
  rt: GroupRealtime;
  /** Set by the workspace right after the group submits for a milestone. */
  reflectFor: { milestoneId: string; title: string } | null;
  onReflectHandled: () => void;
}) {
  const [state, setState] = useState<PromptState | null>(null);
  const [popup, setPopup] = useState<Popup | null>(null);
  // The member opened the goal to change it (not a system prompt: no AFFORDANCE_ events).
  const [editing, setEditing] = useState(false);
  const [rating, setRating] = useState<PendingRating | null>(null);
  const shownAt = useRef(0);
  const asked = useRef(false);
  const meta = useCallback(
    (extra: Record<string, unknown> = {}) => ({
      courseId,
      metadata: { groupId, projectId, ...extra },
    }),
    [courseId, groupId, projectId],
  );

  const load = useCallback(async () => {
    try {
      const q = sessionId ? `?sessionId=${sessionId}` : '';
      setState(await api.get<PromptState>(`/collab/groups/${groupId}/prompts${q}`));
    } catch {
      // pop-ups never block the workspace
    }
  }, [groupId, sessionId]);
  useEffect(() => {
    void load();
  }, [load]);
  useRealtimeEvent(rt.socket, 'probes:update', () => void load());

  const open = useCallback(
    (p: Popup) => {
      shownAt.current = Date.now();
      setPopup(p);
      track('AFFORDANCE_SHOWN', meta({ affordance: p }));
    },
    [track, meta],
  );
  const close = () => {
    setPopup(null);
    setEditing(false);
  };
  const dismiss = () => {
    if (popup && !editing) {
      track(
        'AFFORDANCE_DISMISSED',
        meta({ affordance: popup, msShown: Date.now() - shownAt.current }),
      );
      if (popup === 'collab_milestone_reflection') onReflectHandled();
    }
    close();
  };

  // Which pop-up is due, one at a time: weekly goal first, then the meeting log.
  useEffect(() => {
    if (staffView || !state || !sessionId || popup || asked.current) return;
    asked.current = true;
    void (async () => {
      if (
        state.flags.groupGoal &&
        !state.goal &&
        !shownThisSession(sessionId, 'collab_group_goal')
      ) {
        const r = await api
          .post<{ ask: boolean }>(`/collab/groups/${groupId}/goal/ask`, { sessionId })
          .catch(() => ({ ask: false }));
        if (r.ask) {
          markShown(sessionId, 'collab_group_goal');
          open('collab_group_goal');
          return;
        }
      }
      if (state.askMeeting && !shownThisSession(sessionId, 'collab_meeting_log')) {
        markShown(sessionId, 'collab_meeting_log');
        open('collab_meeting_log');
      }
    })();
  }, [state, sessionId, staffView, popup, groupId, open]);

  // After the meeting log was closed, ask for the goal or nothing; a reflection waits for a free slot.
  useEffect(() => {
    if (!reflectFor || popup || staffView) return;
    if (!state?.flags.reflection) {
      onReflectHandled();
      return;
    }
    open('collab_milestone_reflection');
  }, [reflectFor, popup, staffView, state?.flags.reflection]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!state) return null;
  const pending = state.peerRatings;
  const showBar = (state.flags.groupGoal && (state.goal || !staffView)) || pending.length > 0;

  return (
    <>
      {showBar && (
        <div
          className="flex flex-wrap items-center gap-2 border-b border-gray-200 bg-blue-50 px-3 py-1.5 text-xs"
          data-testid="collab-group-bar"
        >
          {state.flags.groupGoal && (
            <span className="min-w-0 flex-1 truncate text-gray-800" data-testid="collab-group-goal">
              <span className="font-semibold">This week&apos;s group goal: </span>
              {state.goal ? (
                <>
                  {state.goal.goal}
                  <span className="text-gray-500"> (set by {state.goal.setBy})</span>
                  {!staffView && popup !== 'collab_group_goal' && (
                    <button
                      type="button"
                      className="ml-2 text-blue-700 underline"
                      onClick={() => {
                        shownAt.current = Date.now();
                        setEditing(true);
                        setPopup('collab_group_goal');
                      }}
                      data-testid="collab-group-goal-edit"
                    >
                      Edit
                    </button>
                  )}
                </>
              ) : (
                <span className="text-gray-500">not set yet.</span>
              )}
              {!staffView && !state.goal && popup !== 'collab_group_goal' && (
                <button
                  type="button"
                  className="ml-2 text-blue-700 underline"
                  onClick={() => open('collab_group_goal')}
                >
                  Set it
                </button>
              )}
            </span>
          )}
          {!staffView &&
            pending.map((p) => (
              <button
                key={p.milestoneId}
                type="button"
                onClick={() => {
                  setRating(p);
                  track(
                    'AFFORDANCE_SHOWN',
                    meta({ affordance: 'collab_peer_rating', milestoneId: p.milestoneId }),
                  );
                  shownAt.current = Date.now();
                }}
                className="rounded bg-amber-100 px-2 py-0.5 text-amber-900 hover:bg-amber-200"
                data-testid="collab-peer-rating-reminder"
              >
                Rate your group for {p.title}
              </button>
            ))}
        </div>
      )}

      {popup && (
        <div
          className="fixed bottom-4 left-1/2 z-[110] w-[26rem] max-w-[90vw] -translate-x-1/2 rounded-lg border border-blue-200 bg-white p-4 text-sm shadow-xl"
          role="dialog"
          aria-label="Group question"
          data-testid={`collab-popup-${popup}`}
        >
          <button
            type="button"
            className="float-right text-gray-400 hover:text-gray-600"
            aria-label="Close the question"
            onClick={dismiss}
          >
            ×
          </button>
          {popup === 'collab_group_goal' && (
            <GoalForm
              initial={editing ? (state.goal?.goal ?? '') : ''}
              onSave={async (goal) => {
                await api.post(`/collab/groups/${groupId}/goal`, {
                  goal,
                  sessionId: sessionId ?? undefined,
                });
                track(
                  'COLLAB_GROUP_GOAL_SET',
                  meta({
                    goalLength: goal.length,
                    msShown: Date.now() - shownAt.current,
                    edited: editing,
                  }),
                );
                close();
                await load();
              }}
            />
          )}
          {popup === 'collab_meeting_log' && sessionId && (
            <MeetingForm
              onAnswer={async (body, withDetails) => {
                await api.post(`/collab/groups/${groupId}/meeting-log`, { sessionId, ...body });
                track(
                  'COLLAB_MEETING_LOG_ANSWERED',
                  meta({
                    met: body.met,
                    ...(body.how ? { how: body.how } : {}),
                    ...(body.minutes != null ? { minutes: body.minutes } : {}),
                    hasDecided: !!body.decided,
                    withDetails,
                  }),
                );
              }}
              onDone={close}
            />
          )}
          {popup === 'collab_milestone_reflection' && reflectFor && (
            <ReflectionForm
              title={reflectFor.title}
              onSave={async (wentWell, change) => {
                await api.post(`/collab/groups/${groupId}/reflection`, {
                  milestoneId: reflectFor.milestoneId,
                  wentWell,
                  change,
                  sessionId: sessionId ?? undefined,
                });
                track(
                  'COLLAB_REFLECTION_SUBMITTED',
                  meta({
                    milestoneId: reflectFor.milestoneId,
                    wentWellLength: wentWell.length,
                    changeLength: change.length,
                  }),
                );
                close();
                onReflectHandled();
                await load(); // peer ratings open with the submission
              }}
            />
          )}
        </div>
      )}

      {rating && (
        <PeerRatingDialog
          pending={rating}
          onClose={() => {
            track(
              'AFFORDANCE_DISMISSED',
              meta({ affordance: 'collab_peer_rating', msShown: Date.now() - shownAt.current }),
            );
            setRating(null);
          }}
          onSave={async (ratings) => {
            await api.post(`/collab/groups/${groupId}/peer-ratings`, {
              milestoneId: rating.milestoneId,
              ratings,
            });
            track(
              'COLLAB_PEER_RATING_SUBMITTED',
              meta({
                milestoneId: rating.milestoneId,
                rateeCount: ratings.length,
                withComments: ratings.filter((r) => r.comment).length,
              }),
            );
            setRating(null);
            await load();
          }}
        />
      )}
    </>
  );
}

function GoalForm({
  initial,
  onSave,
}: {
  initial: string;
  onSave: (goal: string) => Promise<void>;
}) {
  const [goal, setGoal] = useState(initial);
  const [busy, setBusy] = useState(false);
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        const g = goal.trim();
        if (!g || busy) return;
        setBusy(true);
        void onSave(g).finally(() => setBusy(false));
      }}
    >
      <p className="mb-1 font-medium text-gray-800">
        {initial
          ? "Change this week's group goal"
          : 'What does your group want to get done this week?'}
      </p>
      <p className="mb-2 text-xs text-gray-500">
        Everyone in your group will see it at the top of the workspace.
      </p>
      <textarea
        value={goal}
        onChange={(e) => setGoal(e.target.value)}
        maxLength={300}
        rows={2}
        className="w-full rounded border border-gray-300 px-2 py-1"
        placeholder="For example: finish the data section and agree on our recommendation"
        aria-label="This week's group goal"
      />
      <div className="mt-2 text-right">
        <button
          type="submit"
          disabled={!goal.trim() || goal.trim() === initial || busy}
          className="rounded bg-blue-600 px-3 py-1 text-white disabled:opacity-40"
        >
          Save goal
        </button>
      </div>
    </form>
  );
}

function MeetingForm({
  onAnswer,
  onDone,
}: {
  onAnswer: (
    body: { met: boolean; how?: string | null; minutes?: number | null; decided?: string | null },
    withDetails: boolean,
  ) => Promise<void>;
  onDone: () => void;
}) {
  const [step, setStep] = useState<'ask' | 'details' | 'thanks'>('ask');
  const [how, setHow] = useState<string | null>(null);
  const [minutes, setMinutes] = useState<number | null>(null);
  const [decided, setDecided] = useState('');
  if (step === 'ask')
    return (
      <>
        <p className="mb-2 font-medium text-gray-800">
          Has your group talked outside GALS since your last visit?
        </p>
        <div className="flex gap-2">
          <button
            type="button"
            className="flex-1 rounded border border-gray-300 px-2 py-1 hover:bg-blue-50"
            onClick={() => void onAnswer({ met: true }, false).then(() => setStep('details'))}
          >
            Yes
          </button>
          <button
            type="button"
            className="flex-1 rounded border border-gray-300 px-2 py-1 hover:bg-blue-50"
            onClick={() => void onAnswer({ met: false }, false).then(onDone)}
          >
            No
          </button>
        </div>
      </>
    );
  if (step === 'thanks') return <p className="text-gray-700">Thanks, noted.</p>;
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void onAnswer({ met: true, how, minutes, decided: decided.trim() || null }, true).then(
          onDone,
        );
      }}
    >
      <p className="mb-1 font-medium text-gray-800">Thanks. Want to add a few details?</p>
      <p className="mb-2 text-xs text-gray-500">All optional. Close this if you prefer.</p>
      <p className="mb-1 text-xs font-medium text-gray-700">How did you talk?</p>
      <div className="mb-2 flex flex-wrap gap-1">
        {HOW.map(([k, label]) => (
          <button
            key={k}
            type="button"
            aria-pressed={how === k}
            onClick={() => setHow(how === k ? null : k)}
            className={`rounded border px-2 py-0.5 text-xs ${how === k ? 'border-blue-600 bg-blue-50 text-blue-800' : 'border-gray-300'}`}
          >
            {label}
          </button>
        ))}
      </div>
      <p className="mb-1 text-xs font-medium text-gray-700">Roughly how long?</p>
      <div className="mb-2 flex flex-wrap gap-1">
        {MINUTES.map(([m, label]) => (
          <button
            key={m}
            type="button"
            aria-pressed={minutes === m}
            onClick={() => setMinutes(minutes === m ? null : m)}
            className={`rounded border px-2 py-0.5 text-xs ${minutes === m ? 'border-blue-600 bg-blue-50 text-blue-800' : 'border-gray-300'}`}
          >
            {label}
          </button>
        ))}
      </div>
      <label
        className="mb-1 block text-xs font-medium text-gray-700"
        htmlFor="collab-meeting-decided"
      >
        What did you decide?
      </label>
      <textarea
        id="collab-meeting-decided"
        value={decided}
        onChange={(e) => setDecided(e.target.value)}
        maxLength={1000}
        rows={2}
        className="w-full rounded border border-gray-300 px-2 py-1"
      />
      <div className="mt-2 text-right">
        <button type="submit" className="rounded bg-blue-600 px-3 py-1 text-white">
          Save details
        </button>
      </div>
    </form>
  );
}

function ReflectionForm({
  title,
  onSave,
}: {
  title: string;
  onSave: (wentWell: string, change: string) => Promise<void>;
}) {
  const [wentWell, setWentWell] = useState('');
  const [change, setChange] = useState('');
  const [busy, setBusy] = useState(false);
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (busy || (!wentWell.trim() && !change.trim())) return;
        setBusy(true);
        void onSave(wentWell.trim(), change.trim()).finally(() => setBusy(false));
      }}
    >
      <p className="mb-1 font-medium text-gray-800">
        Your group submitted {title}. A quick reflection?
      </p>
      <p className="mb-2 text-xs text-gray-500">Only you and your teacher see your answers.</p>
      <label className="mb-1 block text-xs font-medium text-gray-700" htmlFor="collab-reflect-well">
        What went well in your group?
      </label>
      <textarea
        id="collab-reflect-well"
        value={wentWell}
        onChange={(e) => setWentWell(e.target.value)}
        maxLength={2000}
        rows={2}
        className="mb-2 w-full rounded border border-gray-300 px-2 py-1"
      />
      <label
        className="mb-1 block text-xs font-medium text-gray-700"
        htmlFor="collab-reflect-change"
      >
        What would you change?
      </label>
      <textarea
        id="collab-reflect-change"
        value={change}
        onChange={(e) => setChange(e.target.value)}
        maxLength={2000}
        rows={2}
        className="w-full rounded border border-gray-300 px-2 py-1"
      />
      <div className="mt-2 text-right">
        <button
          type="submit"
          disabled={busy || (!wentWell.trim() && !change.trim())}
          className="rounded bg-blue-600 px-3 py-1 text-white disabled:opacity-40"
        >
          Save reflection
        </button>
      </div>
    </form>
  );
}

function PeerRatingDialog({
  pending,
  onClose,
  onSave,
}: {
  pending: PendingRating;
  onClose: () => void;
  onSave: (
    ratings: Array<Omit<Rating, 'comment'> & { rateeId: string; comment: string | null }>,
  ) => Promise<void>;
}) {
  const [values, setValues] = useState<Record<string, Partial<Rating>>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const complete = pending.members.every((m) => CRITERIA.every(([k]) => values[m.id]?.[k]));
  const set = (id: string, patch: Partial<Rating>) =>
    setValues((v) => ({ ...v, [id]: { ...v[id], ...patch } }));
  return (
    <div
      className="fixed inset-0 z-[115] flex items-start justify-center overflow-y-auto bg-black/20 p-6"
      data-testid="collab-peer-rating-dialog"
    >
      <div
        role="dialog"
        aria-label="Peer ratings"
        className="w-[44rem] max-w-full rounded-lg bg-white p-4 text-sm shadow-xl"
      >
        <div className="mb-2 flex items-start">
          <div className="flex-1">
            <p className="font-medium text-gray-900">Rate your group for {pending.title}</p>
            <p className="text-xs text-gray-500">
              Rate each member, yourself included, from 1 (low) to 5 (high). Only your teacher sees
              these ratings. You can come back to this later.
            </p>
          </div>
          <button
            type="button"
            className="text-gray-400 hover:text-gray-600"
            aria-label="Close the ratings"
            onClick={onClose}
          >
            ×
          </button>
        </div>
        {pending.members.map((m) => (
          <fieldset
            key={m.id}
            className="mb-3 rounded border border-gray-200 p-2"
            data-testid="collab-peer-rating-member"
          >
            <legend className="px-1 text-xs font-semibold text-gray-800">
              {m.name}
              {m.self ? ' (you)' : ''}
            </legend>
            {CRITERIA.map(([k, label]) => (
              <div key={k} className="mb-1 flex items-center gap-2">
                <span className="w-44 text-xs text-gray-700">{label}</span>
                {[1, 2, 3, 4, 5].map((n) => (
                  <button
                    key={n}
                    type="button"
                    aria-label={`${label}: ${n} for ${m.name}`}
                    aria-pressed={values[m.id]?.[k] === n}
                    onClick={() => set(m.id, { [k]: n })}
                    className={`h-6 w-6 rounded border text-xs ${values[m.id]?.[k] === n ? 'border-blue-600 bg-blue-600 text-white' : 'border-gray-300 hover:bg-blue-50'}`}
                  >
                    {n}
                  </button>
                ))}
              </div>
            ))}
            <input
              value={values[m.id]?.comment ?? ''}
              onChange={(e) => set(m.id, { comment: e.target.value })}
              maxLength={1000}
              placeholder="Comment (optional)"
              aria-label={`Comment for ${m.name}`}
              className="mt-1 w-full rounded border border-gray-300 px-2 py-0.5 text-xs"
            />
          </fieldset>
        ))}
        {error && <p className="mb-2 text-xs text-red-600">{error}</p>}
        <div className="flex items-center justify-end gap-2">
          {!complete && <span className="text-xs text-gray-500">Give every score to save.</span>}
          <button
            type="button"
            disabled={!complete || busy}
            onClick={() => {
              setBusy(true);
              setError(null);
              void onSave(
                pending.members.map((m) => ({
                  rateeId: m.id,
                  contribution: values[m.id]!.contribution!,
                  quality: values[m.id]!.quality!,
                  communication: values[m.id]!.communication!,
                  reliability: values[m.id]!.reliability!,
                  comment: values[m.id]?.comment?.trim() || null,
                })),
              )
                .catch(() => setError('The ratings could not be saved. Please try again.'))
                .finally(() => setBusy(false));
            }}
            className="rounded bg-blue-600 px-3 py-1 text-white disabled:opacity-40"
            data-testid="collab-peer-rating-save"
          >
            Save ratings
          </button>
        </div>
      </div>
    </div>
  );
}
