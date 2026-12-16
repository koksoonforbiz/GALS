import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, ApiError } from '../../lib/api';
import { useToast } from '../Toast';

interface AllowanceAlert {
  id: string;
  studentId: string;
  name: string;
  loginId: string;
  thresholdPct: number;
  spentSgd: number;
  limitSgd: number;
}

const POLL_MS = 60_000;
const SHOWN = 4;
const sgd = (n: number) => `S$${n.toFixed(2)}`;

// Kept between staff pages so the banner does not flicker on navigation.
let last: AllowanceAlert[] = [];

/**
 * Staff portal banner: a student passed 50, 75, 90 or 95% of their total AI
 * allowance, or used all of it. Staff raise that one student's limit or keep
 * it; either answer closes the alert for everyone. Own lazy chunk.
 */
export default function AiAllowanceAlerts() {
  const { toast } = useToast();
  const [alerts, setAlerts] = useState(last);

  const load = useCallback(() => {
    if (document.hidden) return;
    api
      .get<AllowanceAlert[]>('/ai-spending/alerts')
      .then((a) => setAlerts((last = a)))
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    load();
    const timer = window.setInterval(load, POLL_MS);
    document.addEventListener('visibilitychange', load);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', load);
    };
  }, [load]);

  const answer = async (call: () => Promise<unknown>, done: string) => {
    try {
      await call();
      toast('success', done);
    } catch (err) {
      toast('error', err instanceof ApiError ? err.message : 'Could not save your answer');
    }
    load();
  };

  if (!alerts.length) return null;

  return (
    <section
      role="status"
      aria-label="AI allowance alerts"
      data-testid="ai-allowance-alerts"
      className="mb-4 divide-y divide-amber-200 rounded-lg border border-amber-200 bg-amber-50 px-4 text-sm text-amber-900"
    >
      {alerts.slice(0, SHOWN).map((a) => (
        <AlertRow key={a.id} alert={a} answer={answer} />
      ))}
      {alerts.length > SHOWN && (
        <p className="py-2">
          {alerts.length - SHOWN} more.{' '}
          <Link to="/teacher/ai-settings" className="underline">
            See every student&apos;s AI spending
          </Link>
        </p>
      )}
    </section>
  );
}

function AlertRow({
  alert: a,
  answer,
}: {
  alert: AllowanceAlert;
  answer: (call: () => Promise<unknown>, done: string) => Promise<void>;
}) {
  const [value, setValue] = useState(String(Math.ceil(a.limitSgd * 1.5)));
  const [busy, setBusy] = useState(false);
  const stopped = a.thresholdPct >= 100;
  const amount = Number(value);
  const valid = Number.isFinite(amount) && amount > a.limitSgd && amount <= 1000;

  const run = async (call: () => Promise<unknown>, done: string) => {
    setBusy(true);
    await answer(call, done);
    setBusy(false);
  };

  return (
    <form
      className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 py-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (!valid) return;
        void run(
          () => api.put(`/ai-spending/students/${a.studentId}/limit`, { limitSgd: amount }),
          `${a.name}'s AI limit is now ${sgd(amount)}`,
        );
      }}
    >
      <p>
        <strong className={stopped ? 'text-red-700' : undefined}>
          {a.name} has used {stopped ? 'all' : `over ${a.thresholdPct}%`} of their AI allowance.
        </strong>{' '}
        {a.name !== a.loginId && `(${a.loginId}) `}
        {sgd(a.spentSgd)} of {sgd(a.limitSgd)}.
        {stopped && ' AI features have stopped for this student until you raise the limit.'}
      </p>
      <div className="flex items-center gap-2">
        <label className="flex items-center gap-1">
          New limit S$
          <input
            type="number"
            min={a.limitSgd}
            max={1000}
            step="any"
            inputMode="decimal"
            value={value}
            onChange={(e) => setValue(e.target.value)}
            className="w-20 rounded border border-amber-300 bg-white px-2 py-1 text-gray-900"
          />
        </label>
        <button
          type="submit"
          disabled={busy || !valid}
          className="rounded bg-blue-600 px-3 py-1 text-white hover:bg-blue-700 disabled:opacity-50"
        >
          Raise limit
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() =>
            void run(
              () => api.post(`/ai-spending/alerts/${a.id}/keep`),
              `${a.name}'s AI limit stays at ${sgd(a.limitSgd)}`,
            )
          }
          className="rounded border border-amber-400 px-3 py-1 hover:bg-amber-100 disabled:opacity-50"
        >
          Keep {sgd(a.limitSgd)}
        </button>
      </div>
    </form>
  );
}
