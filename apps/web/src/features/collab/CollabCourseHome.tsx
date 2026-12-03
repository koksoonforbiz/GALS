import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { EditorContent, useEditor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import { api, ApiError } from '../../lib/api';

/**
 * Collaborative project course home for students (Prompt 3). Loaded lazily
 * from the course page, only for collab courses. Shows the project brief,
 * milestones, the student's group and the project resources; a student not
 * yet in a group sees a short waiting page.
 */

interface HomeData {
  course: { id: string; title: string; description: string | null };
  flags: Record<string, boolean>;
  group: {
    id: string;
    name: string;
    members: Array<{ id: string; name: string; you: boolean }>;
  } | null;
  project: {
    id: string;
    title: string;
    topic: string | null;
    briefHtml: string | null;
    milestones: Array<{
      id: string;
      title: string;
      description: string | null;
      dueAt: string | null;
    }>;
    resources: Array<{
      id: string;
      kind: 'file' | 'dataset' | 'link';
      title: string;
      mime: string | null;
      sizeBytes: number | null;
      url: string | null;
    }>;
  } | null;
}

function BriefView({ html }: { html: string }) {
  // Read-only Tiptap: the HTML is parsed through the editor schema, so only
  // known nodes and safe links survive (no scripts, no unknown attributes).
  const editor = useEditor({ editable: false, extensions: [StarterKit], content: html });
  return <EditorContent editor={editor} className="prose prose-sm max-w-none" />;
}

function formatDate(iso: string | null): string {
  if (!iso) return 'No due date';
  return new Date(iso).toLocaleDateString(undefined, {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
}

function formatSize(bytes: number | null): string {
  if (!bytes) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

export default function CollabCourseHome({ courseId }: { courseId: string }) {
  const [data, setData] = useState<HomeData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [opening, setOpening] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    api
      .get<HomeData>(`/collab/courses/${courseId}/home`)
      .then((d) => live && setData(d))
      .catch(
        (e) => live && setError(e instanceof ApiError ? e.message : 'Could not load the course.'),
      );
    return () => {
      live = false;
    };
  }, [courseId]);

  const openResource = async (id: string) => {
    setOpening(id);
    try {
      const r = await api.get<{ url: string; external: boolean }>(
        `/collab/resources/${id}/download`,
      );
      window.open(r.url, '_blank', 'noopener,noreferrer');
    } catch {
      setError('That file could not be opened. Please try again.');
    } finally {
      setOpening(null);
    }
  };

  if (error) return <div className="p-6 text-sm text-red-600">{error}</div>;
  if (!data) return <div className="p-6 text-sm text-gray-500">Loading course...</div>;

  if (!data.group || !data.project) {
    return (
      <div className="mx-auto max-w-xl p-8 text-center" data-testid="collab-waiting">
        <h1 className="text-xl font-semibold text-gray-900">{data.course.title}</h1>
        <p className="mt-4 text-sm text-gray-600">
          You are not in a group yet. Your teacher will add you to a group soon. When that happens,
          your project and your group will appear here.
        </p>
        <Link
          to="/student/courses"
          className="mt-6 inline-block text-sm text-blue-600 hover:underline"
        >
          Back to my courses
        </Link>
      </div>
    );
  }

  const { group, project } = data;
  const now = Date.now();
  return (
    <div className="mx-auto max-w-5xl p-6" data-testid="collab-home">
      <div className="mb-6">
        <p className="text-xs font-medium uppercase tracking-wide text-gray-500">
          {data.course.title}
        </p>
        <h1 className="text-2xl font-semibold text-gray-900">{project.title}</h1>
        {project.topic && <p className="mt-1 text-sm text-gray-600">{project.topic}</p>}
      </div>

      <div className="grid gap-6 lg:grid-cols-3">
        <section
          className="rounded-lg border border-gray-200 bg-white p-5 lg:col-span-2"
          data-replay-region="collab-brief"
        >
          <h2 className="mb-3 text-sm font-semibold text-gray-900">Project brief</h2>
          {project.briefHtml ? (
            <BriefView html={project.briefHtml} />
          ) : (
            <p className="text-sm text-gray-500">Your teacher has not added the brief yet.</p>
          )}
        </section>

        <div className="space-y-6">
          <section
            className="rounded-lg border border-gray-200 bg-white p-5"
            data-testid="collab-group"
          >
            <h2 className="mb-3 text-sm font-semibold text-gray-900">{group.name}</h2>
            <ul className="space-y-1 text-sm text-gray-700">
              {group.members.map((m) => (
                <li key={m.id}>
                  {m.name}
                  {m.you && <span className="ml-1 text-xs text-gray-500">(you)</span>}
                </li>
              ))}
            </ul>
            <Link
              to={`/student/collab/${courseId}/groups/${group.id}`}
              className="mt-4 block rounded-lg bg-blue-600 px-3 py-2 text-center text-sm font-medium text-white hover:bg-blue-700"
              data-testid="collab-open-workspace"
            >
              Open group workspace
            </Link>
          </section>

          <section
            className="rounded-lg border border-gray-200 bg-white p-5"
            data-replay-region="collab-milestones"
          >
            <h2 className="mb-3 text-sm font-semibold text-gray-900">Milestones</h2>
            {project.milestones.length === 0 ? (
              <p className="text-sm text-gray-500">No milestones yet.</p>
            ) : (
              <ol className="space-y-3">
                {project.milestones.map((m) => {
                  const overdue = m.dueAt !== null && new Date(m.dueAt).getTime() < now;
                  return (
                    <li key={m.id} className="text-sm">
                      <div className="flex items-baseline justify-between gap-2">
                        <span className="font-medium text-gray-900">{m.title}</span>
                        <span className={`text-xs ${overdue ? 'text-amber-700' : 'text-gray-500'}`}>
                          {formatDate(m.dueAt)}
                        </span>
                      </div>
                      {m.description && (
                        <p className="mt-0.5 text-xs text-gray-600">{m.description}</p>
                      )}
                    </li>
                  );
                })}
              </ol>
            )}
          </section>

          <section
            className="rounded-lg border border-gray-200 bg-white p-5"
            data-replay-region="collab-resources"
          >
            <h2 className="mb-3 text-sm font-semibold text-gray-900">Resources and datasets</h2>
            {project.resources.length === 0 ? (
              <p className="text-sm text-gray-500">No resources yet.</p>
            ) : (
              <ul className="space-y-2">
                {project.resources.map((r) => (
                  <li key={r.id} className="flex items-center justify-between gap-2 text-sm">
                    <span className="min-w-0 truncate text-gray-800" title={r.title}>
                      {r.title}
                      {r.kind === 'dataset' && (
                        <span className="ml-1 rounded bg-gray-100 px-1 text-[10px] text-gray-600">
                          dataset
                        </span>
                      )}
                    </span>
                    <button
                      type="button"
                      onClick={() => void openResource(r.id)}
                      disabled={opening === r.id}
                      className="shrink-0 text-xs text-blue-600 hover:underline disabled:text-gray-400"
                    >
                      {r.kind === 'link' ? 'Open' : `Download ${formatSize(r.sizeBytes)}`.trim()}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
