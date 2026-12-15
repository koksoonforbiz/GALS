import { useEffect, useState } from 'react';
import { api, ApiError } from '../../lib/api';
import { useToast } from '../Toast';

interface DailyCapStatus {
  teacherCapUsd: number | null;
  serverCapUsd: number | null;
  effectiveCapUsd: number | null;
  spentTodayUsd: number;
}

const usd = (n: number) => `$${n.toFixed(2)}`;

/**
 * The teacher's own daily AI spending limit (AI Settings page). Covers every
 * AI call billed to this teacher, their students' use of the AI assistant
 * included. The server-wide limit, if the administrator set one, still applies.
 * Own lazy chunk (the staff entry bundle has little headroom).
 */
export default function DailyAiLimitPanel() {
  const { toast } = useToast();
  const [status, setStatus] = useState<DailyCapStatus | null>(null);
  const [value, setValue] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    api
      .get<DailyCapStatus>('/llm-settings/daily-cap')
      .then((s) => {
        setStatus(s);
        setValue(s.teacherCapUsd === null ? '' : String(s.teacherCapUsd));
      })
      .catch(() => setStatus(null));
  }, []);

  const save = async (cap: number | null) => {
    setSaving(true);
    try {
      const s = await api.put<DailyCapStatus>('/llm-settings/daily-cap', { dailyCapUsd: cap });
      setStatus(s);
      setValue(s.teacherCapUsd === null ? '' : String(s.teacherCapUsd));
      toast('success', cap === null ? 'Daily limit removed' : 'Daily limit saved');
    } catch (err) {
      toast('error', err instanceof ApiError ? err.message : 'Could not save the limit');
    } finally {
      setSaving(false);
    }
  };

  const onSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = value.trim();
    if (trimmed === '') return void save(null);
    const n = Number(trimmed);
    if (!Number.isFinite(n)) {
      toast('error', 'Enter an amount in US dollars, for example 5');
      return;
    }
    void save(n);
  };

  const cap = status?.effectiveCapUsd ?? null;
  const spent = status?.spentTodayUsd ?? 0;
  const pct = cap ? Math.min(100, Math.round((spent / cap) * 100)) : 0;

  return (
    <div className="mt-10 pt-8 border-t border-gray-200" data-testid="daily-ai-limit">
      <h3 className="text-lg font-semibold text-gray-900 mb-1">Daily AI spending limit</h3>
      <p className="text-sm text-gray-500 mb-4">
        The most AI calls billed to you can cost in one day, including your students&apos; use of
        the AI assistant in your courses. When the limit is reached, AI features answer &quot;Daily
        AI usage limit reached&quot; until midnight UTC (8 am Singapore time).
      </p>

      {status && (
        <div className="mb-4 text-sm text-gray-700">
          <p>
            Spent today: <strong>{usd(spent)}</strong>
            {cap !== null ? (
              <>
                {' '}
                of <strong>{usd(cap)}</strong>
              </>
            ) : (
              ' (no limit set)'
            )}
          </p>
          {cap !== null && (
            <div className="mt-2 h-2 w-full rounded bg-gray-100" aria-hidden="true">
              <div
                className={`h-2 rounded ${pct >= 90 ? 'bg-red-500' : 'bg-blue-500'}`}
                style={{ width: `${pct}%` }}
              />
            </div>
          )}
          {status.serverCapUsd !== null && (
            <p className="mt-2 text-xs text-gray-500">
              The administrator&apos;s limit for every teacher is {usd(status.serverCapUsd)} a day.
              Your own limit can be lower, not higher.
            </p>
          )}
        </div>
      )}

      <form onSubmit={onSubmit} className="flex items-end gap-3">
        <label className="block">
          <span className="block text-sm font-medium text-gray-700 mb-1">
            Your limit (US$ a day)
          </span>
          <input
            type="number"
            min={0.5}
            max={10000}
            step={0.5}
            inputMode="decimal"
            value={value}
            onChange={(e) => setValue(e.target.value)}
            placeholder="No limit"
            className="w-40 rounded-lg border border-gray-300 px-3 py-2 text-sm"
          />
        </label>
        <button
          type="submit"
          disabled={saving}
          className="px-4 py-2 text-sm bg-blue-600 text-white rounded-lg hover:bg-blue-700 disabled:opacity-50"
        >
          {saving ? 'Saving...' : 'Save limit'}
        </button>
        {status?.teacherCapUsd !== null && status?.teacherCapUsd !== undefined && (
          <button
            type="button"
            disabled={saving}
            onClick={() => void save(null)}
            className="px-4 py-2 text-sm text-gray-700 border border-gray-300 rounded-lg hover:bg-gray-50 disabled:opacity-50"
          >
            Remove limit
          </button>
        )}
      </form>
    </div>
  );
}
