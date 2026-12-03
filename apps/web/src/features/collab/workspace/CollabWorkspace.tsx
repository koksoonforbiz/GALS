import { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api, ApiError } from '../../../lib/api';
import { useAuth } from '../../../contexts/AuthContext';
import DocEditor from './DocEditor';

/**
 * Group workspace (Prompt 4): the group's shared documents, edited live.
 * Prompt 5 adds the full three-panel layout (brief, milestones, resources;
 * chat, AI assistant and comments).
 */

interface DocSummary {
  id: string;
  title: string;
  kind: string;
  lastUpdateAt: string | null;
}

const KINDS: Array<[string, string]> = [
  ['proposal', 'Proposal'],
  ['analysis', 'Analysis'],
  ['report', 'Final report'],
  ['other', 'Other'],
];

export default function CollabWorkspace() {
  const { courseId = '', groupId = '' } = useParams<{ courseId: string; groupId: string }>();
  const { user } = useAuth();
  const [docs, setDocs] = useState<DocSummary[] | null>(null);
  const [access, setAccess] = useState<'write' | 'read'>('read');
  const [active, setActive] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [newTitle, setNewTitle] = useState('');
  const [newKind, setNewKind] = useState('proposal');
  const [projectId, setProjectId] = useState<string | undefined>();

  const load = useCallback(async () => {
    try {
      const r = await api.get<{ access: 'write' | 'read'; documents: DocSummary[] }>(
        `/collab/groups/${groupId}/documents`,
      );
      setDocs(r.documents);
      setAccess(r.access);
      setActive((a) => a ?? r.documents[0]?.id ?? null);
    } catch (e) {
      setError(
        e instanceof ApiError && e.status === 403
          ? 'This workspace belongs to another group.'
          : 'Could not open the workspace.',
      );
    }
  }, [groupId]);

  useEffect(() => {
    void load();
    api
      .get<{ project: { id: string } | null }>(`/collab/courses/${courseId}/home`)
      .then((h) => setProjectId(h.project?.id))
      .catch(() => {});
  }, [load, courseId]);

  const create = async () => {
    const doc = await api.post<DocSummary>(`/collab/groups/${groupId}/documents`, {
      title: newTitle.trim(),
      kind: newKind,
    });
    setNewTitle('');
    await load();
    setActive(doc.id);
  };

  if (error) return <div className="p-6 text-sm text-red-600">{error}</div>;
  if (!docs || !user)
    return <div className="p-6 text-sm text-gray-500">Opening your workspace...</div>;

  return (
    <div className="flex h-[calc(100vh-4rem)] min-h-0 flex-col" data-testid="collab-workspace">
      <div className="flex flex-wrap items-center gap-1 border-b border-gray-200 bg-white px-3 py-2">
        <Link
          to={`/student/courses/${courseId}`}
          className="mr-2 text-xs text-gray-500 hover:text-gray-800"
        >
          Back to the project
        </Link>
        {docs.map((d) => (
          <button
            key={d.id}
            type="button"
            onClick={() => setActive(d.id)}
            className={`rounded px-3 py-1 text-sm ${active === d.id ? 'bg-blue-600 text-white' : 'text-gray-700 hover:bg-gray-100'}`}
            data-testid="collab-doc-tab"
          >
            {d.title}
          </button>
        ))}
        {access === 'write' && (
          <div className="ml-auto flex items-center gap-1">
            <input
              value={newTitle}
              onChange={(e) => setNewTitle(e.target.value)}
              placeholder="New document title"
              aria-label="New document title"
              className="w-44 rounded border border-gray-300 px-2 py-0.5 text-xs"
            />
            <select
              value={newKind}
              onChange={(e) => setNewKind(e.target.value)}
              aria-label="Document type"
              className="rounded border border-gray-300 px-1 py-0.5 text-xs"
            >
              {KINDS.map(([k, label]) => (
                <option key={k} value={k}>
                  {label}
                </option>
              ))}
            </select>
            <button
              type="button"
              disabled={!newTitle.trim()}
              onClick={() => void create()}
              className="rounded bg-blue-600 px-2 py-0.5 text-xs text-white disabled:opacity-40"
            >
              New document
            </button>
          </div>
        )}
      </div>
      <div className="min-h-0 flex-1 bg-white">
        {active ? (
          <DocEditor
            key={active}
            documentId={active}
            groupId={groupId}
            courseId={courseId}
            projectId={projectId}
            access={access}
            me={{ id: user.id, name: user.name }}
          />
        ) : (
          <p className="p-6 text-sm text-gray-500">
            Your group has no documents yet. Create one above to start writing together.
          </p>
        )}
      </div>
    </div>
  );
}
