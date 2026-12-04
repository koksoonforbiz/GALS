import { useEffect, useState } from 'react';
import { api } from '../../../lib/api';

/**
 * Staff view of a group's self-reports (Prompt 10, staff door only): weekly
 * goals, meeting logs, milestone reflections and peer ratings. Students never
 * see peer ratings.
 */
interface SelfReports {
  goals: Array<{ id: string; weekStart: string; goal: string; by: string; at: string }>;
  reflections: Array<{
    id: string;
    milestone: string;
    by: string;
    at: string;
    wentWell: string | null;
    change: string | null;
  }>;
  meetingLogs: Array<{
    id: string;
    by: string;
    at: string;
    met: boolean;
    how: string | null;
    minutes: number | null;
    decided: string | null;
  }>;
  peerRatings: Array<{
    id: string;
    milestone: string;
    rater: string;
    ratee: string;
    self: boolean;
    contribution: number;
    quality: number;
    communication: number;
    reliability: number;
    comment: string | null;
    at: string;
  }>;
}

const HOW: Record<string, string> = {
  in_person: 'in person',
  video_call: 'video call',
  messaging: 'messaging app',
  other: 'other',
};
const day = (s: string) => new Date(s).toLocaleDateString();

export default function GroupSelfReports({
  groupId,
  groupName,
  onClose,
}: {
  groupId: string;
  groupName: string;
  onClose: () => void;
}) {
  const [data, setData] = useState<SelfReports | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api
      .get<SelfReports>(`/collab/admin/groups/${groupId}/self-reports`)
      .then(setData)
      .catch(() => setError('Could not load the self-reports.'));
  }, [groupId]);

  return (
    <div
      className="mt-3 rounded border border-gray-200 bg-gray-50 p-3 text-xs"
      data-testid="collab-self-reports"
    >
      <div className="mb-2 flex items-center">
        <h4 className="flex-1 text-sm font-semibold text-gray-900">Self-reports: {groupName}</h4>
        <button type="button" onClick={onClose} className="text-gray-500 hover:text-gray-800">
          Close
        </button>
      </div>
      {error && <p className="text-red-600">{error}</p>}
      {data && (
        <div className="grid gap-3 md:grid-cols-2">
          <div>
            <h5 className="mb-1 font-semibold text-gray-800">Weekly goals</h5>
            {data.goals.length === 0 && <p className="text-gray-500">None yet.</p>}
            {data.goals.map((g) => (
              <p key={g.id} className="mb-1">
                <span className="text-gray-500">
                  Week of {day(g.weekStart)}, {g.by}:
                </span>{' '}
                {g.goal}
              </p>
            ))}
            <h5 className="mb-1 mt-3 font-semibold text-gray-800">Meetings outside GALS</h5>
            {data.meetingLogs.length === 0 && <p className="text-gray-500">None yet.</p>}
            {data.meetingLogs.map((m) => (
              <p key={m.id} className="mb-1">
                <span className="text-gray-500">
                  {day(m.at)}, {m.by}:
                </span>{' '}
                {m.met ? 'Yes' : 'No'}
                {m.how ? `, ${HOW[m.how] ?? m.how}` : ''}
                {m.minutes != null ? `, about ${m.minutes} min` : ''}
                {m.decided ? `. Decided: ${m.decided}` : ''}
              </p>
            ))}
            <h5 className="mb-1 mt-3 font-semibold text-gray-800">Milestone reflections</h5>
            {data.reflections.length === 0 && <p className="text-gray-500">None yet.</p>}
            {data.reflections.map((r) => (
              <div key={r.id} className="mb-1">
                <span className="text-gray-500">
                  {r.milestone}, {r.by} ({day(r.at)}):
                </span>
                {r.wentWell && <p>Went well: {r.wentWell}</p>}
                {r.change && <p>Would change: {r.change}</p>}
              </div>
            ))}
          </div>
          <div>
            <h5 className="mb-1 font-semibold text-gray-800">Peer ratings (1 to 5)</h5>
            {data.peerRatings.length === 0 ? (
              <p className="text-gray-500">None yet.</p>
            ) : (
              <table className="w-full text-left" data-testid="collab-peer-ratings-table">
                <thead className="text-gray-500">
                  <tr>
                    <th>Milestone</th>
                    <th>Rater</th>
                    <th>Rated</th>
                    <th title="Contribution to the work">Contr.</th>
                    <th title="Quality of ideas">Ideas</th>
                    <th title="Communication">Comm.</th>
                    <th title="Reliability">Rel.</th>
                  </tr>
                </thead>
                <tbody>
                  {data.peerRatings.map((r) => (
                    <tr key={r.id} className="border-t border-gray-200 align-top">
                      <td className="pr-1">{r.milestone}</td>
                      <td className="pr-1">{r.rater}</td>
                      <td className="pr-1">
                        {r.self ? 'self' : r.ratee}
                        {r.comment && (
                          <div className="text-gray-500">&ldquo;{r.comment}&rdquo;</div>
                        )}
                      </td>
                      <td>{r.contribution}</td>
                      <td>{r.quality}</td>
                      <td>{r.communication}</td>
                      <td>{r.reliability}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
