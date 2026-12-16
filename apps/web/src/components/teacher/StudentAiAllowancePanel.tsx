import { useCallback, useEffect, useState } from 'react';
import { api, ApiError } from '../../lib/api';
import { useToast } from '../Toast';

interface StudentSpending {
  id: string;
  name: string;
  loginId: string;
  spentSgd: number;
  limitSgd: number | null;
  ownLimit: boolean;
  percent: number | null;
}

interface Overview {
  defaultLimitSgd: number | null;
  sgdPerUsd: number;
  students: StudentSpending[];
}

const sgd = (n: number) => `S$${n.toFixed(2)}`;

/**
 * Every student's total AI spending against their allowance, highest first
 * (AI Settings page). Staff can change one student's limit here at any time.
 * Own lazy chunk (the staff entry bundle has little headroom).
 */
export default function StudentAiAllowancePanel() {
  const [data, setData] = useState<Overview | null>(null);
  const [search, setSearch] = useState('');

  const load = useCallback(() => {
    api
      .get<Overview>('/ai-spending/students')
      .then(setData)
      .catch(() => setData(null));
  }, []);
  useEffect(load, [load]);

  if (!data) return null;
  const q = search.trim().toLowerCase();
  const rows = data.students.filter((s) => `${s.name} ${s.loginId}`.toLowerCase().includes(q));

  return (
    <div className="mt-10 pt-8 border-t border-gray-200" data-testid="student-ai-allowance">
      <h3 className="text-lg font-semibold text-gray-900 mb-1">AI allowance per student</h3>
      <p className="text-sm text-gray-500 mb-4">
        {data.defaultLimitSgd === null
          ? 'No allowance is set for this server. You can still give one student a limit below.'
          : `Each student has ${sgd(data.defaultLimitSgd)} in total, across all courses and sessions.`}{' '}
        Staff are alerted at 50%, 75%, 90% and 95%. At 100%, AI features stop for that student until
        you raise the limit. Amounts are estimates from AI usage, at US$1 = S$
        {data.sgdPerUsd.toFixed(2)}.
      </p>

      {data.students.length > 8 && (
        <input
          type="search"
          aria-label="Find a student"
          placeholder="Find a student"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          className="mb-3 w-64 rounded-lg border border-gray-300 px-3 py-2 text-sm"
        />
      )}

      <div className="max-h-96 overflow-auto rounded-lg border border-gray-200">
        <table className="w-full text-sm">
          <thead className="sticky top-0 bg-gray-50 text-left text-gray-600">
            <tr>
              <th className="px-3 py-2 font-medium">Student</th>
              <th className="px-3 py-2 font-medium">Spent</th>
              <th className="px-3 py-2 font-medium">Used</th>
              <th className="px-3 py-2 font-medium">Limit (S$)</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-100">
            {rows.map((s) => (
              <StudentRow key={`${s.id}:${s.limitSgd}`} student={s} onSaved={load} />
            ))}
            {!rows.length && (
              <tr>
                <td colSpan={4} className="px-3 py-4 text-gray-500">
                  No students found.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function StudentRow({ student: s, onSaved }: { student: StudentSpending; onSaved: () => void }) {
  const { toast } = useToast();
  const current = s.limitSgd === null ? '' : String(s.limitSgd);
  const [value, setValue] = useState(current);
  const [saving, setSaving] = useState(false);

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await api.put(`/ai-spending/students/${s.id}/limit`, { limitSgd: Number(value) });
      toast('success', `${s.name}'s AI limit is now ${sgd(Number(value))}`);
      onSaved();
    } catch (err) {
      toast('error', err instanceof ApiError ? err.message : 'Could not save the limit');
    } finally {
      setSaving(false);
    }
  };

  const pct = s.percent;
  return (
    <tr>
      <td className="px-3 py-2">
        <div className="text-gray-900">{s.name}</div>
        {s.loginId !== s.name && <div className="text-xs text-gray-500">{s.loginId}</div>}
      </td>
      <td className="px-3 py-2 tabular-nums">{sgd(s.spentSgd)}</td>
      <td
        className={`px-3 py-2 tabular-nums ${pct !== null && pct >= 90 ? 'font-semibold text-red-700' : ''}`}
      >
        {pct === null ? 'No limit' : `${pct}%${pct >= 100 ? ' (stopped)' : ''}`}
      </td>
      <td className="px-3 py-2">
        <form onSubmit={save} className="flex items-center gap-2">
          <input
            type="number"
            min={1}
            max={1000}
            step="any"
            required
            inputMode="decimal"
            aria-label={`AI limit for ${s.name} in Singapore dollars`}
            value={value}
            onChange={(e) => setValue(e.target.value)}
            className="w-24 rounded border border-gray-300 px-2 py-1"
          />
          {value !== current && (
            <button
              type="submit"
              disabled={saving}
              className="rounded bg-blue-600 px-3 py-1 text-white hover:bg-blue-700 disabled:opacity-50"
            >
              Save
            </button>
          )}
        </form>
      </td>
    </tr>
  );
}
