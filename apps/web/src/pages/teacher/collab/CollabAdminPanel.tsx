import { useCallback, useEffect, useState } from 'react';
import { api, ApiError } from '../../../lib/api';
import { useToast } from '../../../components/Toast';
import { Link } from 'react-router-dom';
import RichTextEditor from '../../../components/editor/RichTextEditor';
import { downloadSubmission } from '../../../features/collab/workspace/submissionDownload';
import GroupSelfReports from './GroupSelfReports';

/**
 * "Collaborative project" tab of the course builder (staff door, Prompt 3).
 * Lazy chunk; rendered only for collab courses. Projects with brief,
 * milestones, resources and datasets; groups and membership (moves keep the
 * history); the course's collab switches.
 */

interface Person {
  id: string;
  name: string;
  loginId: string | null;
  demo: boolean;
}
interface Member {
  id: string;
  userId: string;
  joinedAt: string;
  leftAt: string | null;
  person: Person;
}
interface Group {
  id: string;
  name: string;
  members: Member[];
}
interface Milestone {
  id: string;
  title: string;
  description: string | null;
  dueAt: string | null;
}
interface Resource {
  id: string;
  kind: 'file' | 'dataset' | 'link';
  title: string;
  mime: string | null;
  sizeBytes: number | null;
  url: string | null;
}
interface Project {
  id: string;
  title: string;
  topic: string | null;
  briefHtml: string | null;
  milestones: Milestone[];
  resources: Resource[];
  groups: Group[];
}
interface Overview {
  course: { id: string; title: string };
  flags: Record<string, boolean>;
  config?: {
    aiDailyCap: number | null;
    webcamKbps?: number | null;
    snapshotMode?: string | null;
  } | null;
  students: Person[];
  projects: Project[];
}

const FLAG_LABELS: Record<string, string> = {
  collab_meeting_log: 'Ask groups whether they met outside GALS',
  collab_group_probes: 'Group pop-ups (weekly goal, progress check, reflection)',
  collab_peer_rating: 'Peer ratings at milestones',
  collab_show_contribution: 'Show students their group contribution panel',
  collab_voice: 'Voice notes and calls (needs network approval)',
};

const input =
  'w-full rounded border border-gray-300 px-2 py-1 text-sm focus:border-blue-500 focus:outline-none';
const smallBtn =
  'rounded border border-gray-300 px-2 py-0.5 text-xs text-gray-700 hover:bg-gray-50 disabled:opacity-40';

function toLocalInput(iso: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export default function CollabAdminPanel({ courseId }: { courseId: string }) {
  const { toast } = useToast();
  const [data, setData] = useState<Overview | null>(null);
  const [newProject, setNewProject] = useState('');

  const load = useCallback(async () => {
    try {
      setData(await api.get<Overview>(`/collab/admin/courses/${courseId}`));
    } catch (e) {
      toast(
        'error',
        e instanceof ApiError ? e.message : 'Could not load the collaborative project settings',
      );
    }
  }, [courseId, toast]);

  useEffect(() => {
    void load();
  }, [load]);

  const run = async (fn: () => Promise<unknown>, ok?: string) => {
    try {
      await fn();
      if (ok) toast('success', ok);
      await load();
    } catch (e) {
      toast('error', e instanceof Error ? e.message : 'Something went wrong');
    }
  };

  if (!data) return <div className="p-4 text-sm text-gray-500">Loading...</div>;

  const inGroup = new Map<string, string>();
  for (const p of data.projects)
    for (const g of p.groups)
      for (const m of g.members) if (!m.leftAt) inGroup.set(`${p.id}:${m.userId}`, g.id);

  return (
    <div className="max-w-5xl space-y-8 py-4" data-testid="collab-admin">
      <section>
        <h2 className="text-lg font-semibold text-gray-900">Collaborative project</h2>
        <p className="text-sm text-gray-500">
          Students work in groups of 3 to 5 on a case project. Set up the projects, milestones and
          material here, then put enrolled students into groups.
        </p>
      </section>

      <section className="rounded-lg border border-gray-200 p-4">
        <h3 className="mb-2 text-sm font-semibold text-gray-900">Course switches</h3>
        <div className="space-y-1">
          {Object.entries(FLAG_LABELS).map(([flag, label]) => (
            <label key={flag} className="flex items-center gap-2 text-sm text-gray-700">
              <input
                type="checkbox"
                checked={data.flags[flag] ?? false}
                onChange={(e) =>
                  void run(() =>
                    api.patch(`/collab/admin/courses/${courseId}/flags`, {
                      flag,
                      enabled: e.target.checked,
                    }),
                  )
                }
              />
              {label}
            </label>
          ))}
        </div>
      </section>

      <AiCapSetting courseId={courseId} current={data.config?.aiDailyCap ?? null} run={run} />

      <SensingSetting
        courseId={courseId}
        webcamKbps={data.config?.webcamKbps ?? null}
        snapshotMode={data.config?.snapshotMode === 'lean' ? 'lean' : 'default'}
        run={run}
      />

      <GroupsOverview courseId={courseId} />

      {data.projects.map((p) => (
        <ProjectCard key={p.id} project={p} students={data.students} inGroup={inGroup} run={run} />
      ))}

      <section className="flex items-end gap-2">
        <div className="flex-1">
          <label className="mb-1 block text-xs font-medium text-gray-600">New project title</label>
          <input
            className={input}
            value={newProject}
            onChange={(e) => setNewProject(e.target.value)}
          />
        </div>
        <button
          type="button"
          disabled={!newProject.trim()}
          className="rounded-lg bg-blue-600 px-3 py-1.5 text-sm text-white hover:bg-blue-700 disabled:opacity-40"
          onClick={() =>
            void run(async () => {
              await api.post(`/collab/admin/courses/${courseId}/projects`, {
                title: newProject.trim(),
              });
              setNewProject('');
            }, 'Project added')
          }
        >
          Add project
        </button>
      </section>
    </div>
  );
}

function ProjectCard({
  project,
  students,
  inGroup,
  run,
}: {
  project: Project;
  students: Person[];
  inGroup: Map<string, string>;
  run: (fn: () => Promise<unknown>, ok?: string) => Promise<void>;
}) {
  const [title, setTitle] = useState(project.title);
  const [topic, setTopic] = useState(project.topic ?? '');
  const [ms, setMs] = useState({ title: '', dueAt: '' });
  const [link, setLink] = useState({ title: '', url: '' });
  const [groupName, setGroupName] = useState('');
  const [uploading, setUploading] = useState(false);
  const unassigned = students.filter((s) => !inGroup.has(`${project.id}:${s.id}`));

  const upload = async (file: File) => {
    setUploading(true);
    try {
      const form = new FormData();
      form.append('file', file);
      form.append('title', file.name);
      const res = await fetch(`/api/collab/admin/projects/${project.id}/resources`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${localStorage.getItem('token') ?? ''}` },
        body: form,
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { message?: string };
        throw new Error(body.message ?? `Upload failed (${res.status})`);
      }
    } finally {
      setUploading(false);
    }
  };

  return (
    <section
      className="space-y-4 rounded-lg border border-gray-200 p-4"
      data-testid="collab-project"
    >
      <div className="grid gap-2 sm:grid-cols-2">
        <div>
          <label className="mb-1 block text-xs font-medium text-gray-600">Project title</label>
          <input className={input} value={title} onChange={(e) => setTitle(e.target.value)} />
        </div>
        <div>
          <label className="mb-1 block text-xs font-medium text-gray-600">Topic</label>
          <input className={input} value={topic} onChange={(e) => setTopic(e.target.value)} />
        </div>
      </div>
      <button
        type="button"
        className={smallBtn}
        disabled={title.trim() === project.title && topic === (project.topic ?? '')}
        onClick={() =>
          void run(
            () =>
              api.patch(`/collab/admin/projects/${project.id}`, {
                title: title.trim(),
                topic: topic || null,
              }),
            'Saved',
          )
        }
      >
        Save title and topic
      </button>

      <div>
        <h4 className="mb-1 text-xs font-semibold text-gray-700">Project brief</h4>
        <div className="rounded border border-gray-200">
          <RichTextEditor
            content={project.briefHtml ?? ''}
            placeholder="Describe the case, the task and what a good result looks like."
            onSave={(html) =>
              void api.patch(`/collab/admin/projects/${project.id}`, { briefHtml: html })
            }
          />
        </div>
        <p className="mt-1 text-[11px] text-gray-500">Saved automatically.</p>
      </div>

      <div>
        <h4 className="mb-1 text-xs font-semibold text-gray-700">Milestones</h4>
        <ul className="mb-2 space-y-1">
          {project.milestones.map((m) => (
            <li key={m.id} className="flex items-center gap-2 text-sm">
              <span className="flex-1 text-gray-800">{m.title}</span>
              <input
                type="date"
                className="rounded border border-gray-300 px-1 text-xs"
                defaultValue={toLocalInput(m.dueAt)}
                onBlur={(e) => {
                  const v = e.target.value;
                  if (v === toLocalInput(m.dueAt)) return;
                  void run(() =>
                    api.patch(`/collab/admin/milestones/${m.id}`, {
                      dueAt: v ? new Date(`${v}T23:59:00`).toISOString() : null,
                    }),
                  );
                }}
              />
              <button
                type="button"
                className={smallBtn}
                onClick={() =>
                  void run(() => api.patch(`/collab/admin/milestones/${m.id}`, { archived: true }))
                }
              >
                Remove
              </button>
            </li>
          ))}
        </ul>
        <div className="flex gap-2">
          <input
            className={input}
            placeholder="Milestone title"
            value={ms.title}
            onChange={(e) => setMs({ ...ms, title: e.target.value })}
          />
          <input
            type="date"
            className="rounded border border-gray-300 px-1 text-sm"
            value={ms.dueAt}
            onChange={(e) => setMs({ ...ms, dueAt: e.target.value })}
          />
          <button
            type="button"
            className={smallBtn}
            disabled={!ms.title.trim()}
            onClick={() =>
              void run(async () => {
                await api.post(`/collab/admin/projects/${project.id}/milestones`, {
                  title: ms.title.trim(),
                  dueAt: ms.dueAt ? new Date(`${ms.dueAt}T23:59:00`).toISOString() : null,
                });
                setMs({ title: '', dueAt: '' });
              })
            }
          >
            Add
          </button>
        </div>
      </div>

      <div>
        <h4 className="mb-1 text-xs font-semibold text-gray-700">Resources and datasets</h4>
        <ul className="mb-2 space-y-1">
          {project.resources.map((r) => (
            <li key={r.id} className="flex items-center gap-2 text-sm">
              <span className="flex-1 truncate text-gray-800">
                {r.title}
                <span className="ml-1 text-[10px] text-gray-500">{r.kind}</span>
              </span>
              <button
                type="button"
                className={smallBtn}
                onClick={async () => {
                  const res = await api.get<{ url: string }>(
                    `/collab/admin/resources/${r.id}/download`,
                  );
                  window.open(res.url, '_blank', 'noopener,noreferrer');
                }}
              >
                Open
              </button>
              <button
                type="button"
                className={smallBtn}
                onClick={() => void run(() => api.delete(`/collab/admin/resources/${r.id}`))}
              >
                Remove
              </button>
            </li>
          ))}
        </ul>
        <div className="flex flex-wrap items-center gap-2">
          <label className={`${smallBtn} cursor-pointer`}>
            {uploading ? 'Uploading...' : 'Upload a file'}
            <input
              type="file"
              className="hidden"
              accept=".pdf,.docx,.xlsx,.pptx,.doc,.xls,.ppt,.csv,.txt,.md,.png,.jpg,.jpeg,.gif,.webp"
              disabled={uploading}
              onChange={(e) => {
                const f = e.target.files?.[0];
                e.target.value = '';
                if (f) void run(() => upload(f), 'File uploaded and scanned');
              }}
            />
          </label>
          <input
            className="w-40 rounded border border-gray-300 px-2 py-0.5 text-xs"
            placeholder="Link title"
            value={link.title}
            onChange={(e) => setLink({ ...link, title: e.target.value })}
          />
          <input
            className="w-56 rounded border border-gray-300 px-2 py-0.5 text-xs"
            placeholder="https://"
            value={link.url}
            onChange={(e) => setLink({ ...link, url: e.target.value })}
          />
          <button
            type="button"
            className={smallBtn}
            disabled={!link.title.trim() || !/^https?:\/\//.test(link.url)}
            onClick={() =>
              void run(async () => {
                await api.post(`/collab/admin/projects/${project.id}/links`, link);
                setLink({ title: '', url: '' });
              })
            }
          >
            Add link
          </button>
        </div>
      </div>

      <div>
        <h4 className="mb-1 text-xs font-semibold text-gray-700">Groups</h4>
        <div className="grid gap-3 sm:grid-cols-2">
          {project.groups.map((g) => {
            const current = g.members.filter((m) => !m.leftAt);
            return (
              <div
                key={g.id}
                className="rounded border border-gray-200 p-3"
                data-testid="collab-group-card"
              >
                <div className="mb-2 flex items-center justify-between">
                  <span className="text-sm font-medium text-gray-900">{g.name}</span>
                  <span
                    className={`text-xs ${current.length < 3 || current.length > 5 ? 'text-amber-700' : 'text-gray-500'}`}
                  >
                    {current.length} member{current.length === 1 ? '' : 's'}
                  </span>
                </div>
                <ul className="space-y-1">
                  {current.map((m) => (
                    <li key={m.id} className="flex items-center justify-between text-sm">
                      <span>
                        {m.person.name}
                        {m.person.demo && (
                          <span className="ml-1 text-[10px] text-purple-600">demo</span>
                        )}
                      </span>
                      <button
                        type="button"
                        className={smallBtn}
                        onClick={() =>
                          void run(() =>
                            api.delete(`/collab/admin/groups/${g.id}/members/${m.userId}`),
                          )
                        }
                      >
                        Remove
                      </button>
                    </li>
                  ))}
                </ul>
                <select
                  className="mt-2 w-full rounded border border-gray-300 px-1 py-0.5 text-xs"
                  value=""
                  onChange={(e) => {
                    const userId = e.target.value;
                    if (userId)
                      void run(() => api.post(`/collab/admin/groups/${g.id}/members`, { userId }));
                  }}
                >
                  <option value="">Add or move a student here…</option>
                  {students
                    .filter((s) => inGroup.get(`${project.id}:${s.id}`) !== g.id)
                    .map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name}
                        {inGroup.has(`${project.id}:${s.id}`) ? ' (move from another group)' : ''}
                      </option>
                    ))}
                </select>
              </div>
            );
          })}
        </div>
        <div className="mt-2 flex gap-2">
          <input
            className={input}
            placeholder="New group name"
            value={groupName}
            onChange={(e) => setGroupName(e.target.value)}
          />
          <button
            type="button"
            className={smallBtn}
            disabled={!groupName.trim()}
            onClick={() =>
              void run(async () => {
                await api.post(`/collab/admin/projects/${project.id}/groups`, {
                  name: groupName.trim(),
                });
                setGroupName('');
              })
            }
          >
            Add group
          </button>
        </div>
        {unassigned.length > 0 && (
          <p className="mt-2 text-xs text-gray-500">
            Not in a group for this project: {unassigned.map((s) => s.name).join(', ')}
          </p>
        )}
      </div>
    </section>
  );
}

interface GroupOverview {
  id: string;
  name: string;
  project: { id: string; title: string };
  members: Array<{ id: string; name: string }>;
  documents: Array<{ id: string; title: string; lastUpdateAt: string | null }>;
  lastActivityAt: string | null;
  submissions: Array<{
    id: string;
    submittedAt: string;
    submittedBy: string;
    milestoneTitle: string;
    documentTitle: string;
  }>;
}

/** Teacher view of every group: members, documents, last activity, submissions; open read only. */
function GroupsOverview({ courseId }: { courseId: string }) {
  const [groups, setGroups] = useState<GroupOverview[] | null>(null);
  const [reports, setReports] = useState<{ id: string; name: string } | null>(null);
  useEffect(() => {
    api
      .get<GroupOverview[]>(`/collab/admin/courses/${courseId}/groups-overview`)
      .then(setGroups)
      .catch(() => setGroups([]));
  }, [courseId]);
  if (!groups) return null;
  return (
    <section className="rounded-lg border border-gray-200 p-4" data-testid="collab-groups-overview">
      <h3 className="mb-2 text-sm font-semibold text-gray-900">Groups at a glance</h3>
      {groups.length === 0 ? (
        <p className="text-sm text-gray-500">No groups yet.</p>
      ) : (
        <table className="w-full text-left text-xs">
          <thead className="text-gray-500">
            <tr>
              <th className="py-1">Group</th>
              <th>Members</th>
              <th>Documents</th>
              <th>Last activity</th>
              <th>Submissions</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {groups.map((g) => (
              <tr key={g.id} className="border-t border-gray-100 align-top">
                <td className="py-2 pr-2">
                  <div className="font-medium text-gray-900">{g.name}</div>
                  <div className="text-gray-500">{g.project.title}</div>
                </td>
                <td className="pr-2">{g.members.map((m) => m.name).join(', ') || 'None'}</td>
                <td className="pr-2">{g.documents.map((d) => d.title).join(', ') || 'None'}</td>
                <td className="pr-2">
                  {g.lastActivityAt ? new Date(g.lastActivityAt).toLocaleString() : 'No edits yet'}
                </td>
                <td className="pr-2">
                  {g.submissions.length === 0
                    ? 'None'
                    : g.submissions.map((s) => (
                        <div key={s.id}>
                          {s.milestoneTitle}: {s.documentTitle} ({s.submittedBy},{' '}
                          {new Date(s.submittedAt).toLocaleDateString()}){' '}
                          <button
                            type="button"
                            className="text-blue-600 hover:underline"
                            onClick={() =>
                              void downloadSubmission(s.id, `${g.name} - ${s.milestoneTitle}.html`)
                            }
                          >
                            HTML
                          </button>
                        </div>
                      ))}
                </td>
                <td>
                  <Link
                    to={`/teacher/collab/${courseId}/groups/${g.id}`}
                    className="whitespace-nowrap text-blue-600 hover:underline"
                    data-testid="collab-open-group"
                  >
                    Open (read only)
                  </Link>
                  <Link
                    to={`/teacher/collab/${courseId}/groups/${g.id}/dashboard`}
                    className="mt-1 block whitespace-nowrap text-blue-600 hover:underline"
                    data-testid="collab-open-dashboard"
                  >
                    Dashboard
                  </Link>
                  <button
                    type="button"
                    onClick={() => setReports({ id: g.id, name: g.name })}
                    className="mt-1 block whitespace-nowrap text-blue-600 hover:underline"
                    data-testid="collab-open-self-reports"
                  >
                    Self-reports
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {reports && (
        <GroupSelfReports
          key={reports.id}
          groupId={reports.id}
          groupName={reports.name}
          onClose={() => setReports(null)}
        />
      )}
    </section>
  );
}

/**
 * Workspace recording (Prompt 9): webcam bitrate and replay snapshots. The
 * defaults are the values every other course uses; lessons never read these.
 */
function SensingSetting({
  courseId,
  webcamKbps,
  snapshotMode,
  run,
}: {
  courseId: string;
  webcamKbps: number | null;
  snapshotMode: 'default' | 'lean';
  run: (fn: () => Promise<unknown>) => Promise<void>;
}) {
  const [kbps, setKbps] = useState(String(webcamKbps ?? 800));
  const [mode, setMode] = useState(snapshotMode);
  useEffect(() => setKbps(String(webcamKbps ?? 800)), [webcamKbps]);
  useEffect(() => setMode(snapshotMode), [snapshotMode]);
  const changed = kbps !== String(webcamKbps ?? 800) || mode !== snapshotMode;
  return (
    <section className="rounded-lg border border-gray-200 p-4" data-testid="collab-sensing-setting">
      <h3 className="mb-1 text-sm font-semibold text-gray-900">Workspace recording</h3>
      <p className="mb-2 text-xs text-gray-500">
        The workspace uses the same permission check, webcam, eye tracking and screen snapshots as
        lessons. These settings apply to this course&apos;s workspace only.
      </p>
      <div className="flex flex-wrap items-center gap-3 text-sm">
        <label className="flex items-center gap-1">
          Webcam quality
          <select
            value={kbps}
            onChange={(e) => setKbps(e.target.value)}
            aria-label="Webcam quality"
            className="rounded border border-gray-300 px-1 py-0.5"
          >
            <option value="800">Standard (800 kbit/s)</option>
            <option value="400">Lean (400 kbit/s)</option>
          </select>
        </label>
        <label className="flex items-center gap-1">
          Screen snapshots
          <select
            value={mode}
            onChange={(e) => setMode(e.target.value === 'lean' ? 'lean' : 'default')}
            aria-label="Screen snapshots"
            className="rounded border border-gray-300 px-1 py-0.5"
          >
            <option value="default">Standard (as in lessons)</option>
            <option value="lean">Lean (every 10 s and on each switch, document masked)</option>
          </select>
        </label>
        <button
          type="button"
          disabled={!changed}
          onClick={() =>
            void run(() =>
              api.patch(`/collab/admin/courses/${courseId}/settings`, {
                webcamKbps: Number(kbps),
                snapshotMode: mode,
              }),
            )
          }
          className="rounded bg-blue-600 px-3 py-1 text-sm text-white disabled:opacity-40"
        >
          Save
        </button>
      </div>
    </section>
  );
}

/** Per-student daily cap for the private AI assistant (Prompt 7). Empty = no extra cap. */
function AiCapSetting({
  courseId,
  current,
  run,
}: {
  courseId: string;
  current: number | null;
  run: (fn: () => Promise<unknown>) => Promise<void>;
}) {
  const [value, setValue] = useState(current === null ? '' : String(current));
  useEffect(() => setValue(current === null ? '' : String(current)), [current]);
  const parsed = value.trim() === '' ? null : Number(value);
  const valid = parsed === null || (Number.isInteger(parsed) && parsed >= 1 && parsed <= 1000);
  return (
    <section className="rounded-lg border border-gray-200 p-4" data-testid="collab-ai-cap-setting">
      <h3 className="mb-1 text-sm font-semibold text-gray-900">AI assistant</h3>
      <p className="mb-2 text-xs text-gray-500">
        Questions each student may ask their private AI assistant per day (Singapore time). Leave
        empty for no limit beyond your API key&apos;s own limits.
      </p>
      <div className="flex items-center gap-2">
        <input
          type="number"
          min={1}
          max={1000}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          aria-label="AI questions per student per day"
          className="w-28 rounded border border-gray-300 px-2 py-1 text-sm"
        />
        <button
          type="button"
          disabled={!valid || parsed === current}
          onClick={() =>
            void run(() =>
              api.patch(`/collab/admin/courses/${courseId}/settings`, { aiDailyCap: parsed }),
            )
          }
          className="rounded bg-blue-600 px-3 py-1 text-sm text-white disabled:opacity-40"
        >
          Save
        </button>
      </div>
    </section>
  );
}
