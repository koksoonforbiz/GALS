import { useCallback, useEffect, useRef, useState } from 'react';
import { api, ApiError } from '../../../lib/api';
import { useActivityLog } from '../../../lib/activity-log';
import { useRealtimeEvent, type GroupRealtime } from './realtime';

export const SOURCE_KIND_LABELS: Array<[string, string]> = [
  ['website', 'Website'],
  ['ai_outside', 'AI tool outside GALS'],
  ['notes', 'My notes'],
  ['textbook', 'Textbook'],
  ['other', 'Other'],
];
const KIND_LABEL = Object.fromEntries(SOURCE_KIND_LABELS);

interface SourceRow {
  id: string;
  kind: string;
  url: string | null;
  title: string | null;
  addedBy: string;
  addedVia: 'paste' | 'manual';
  usedBy: string[];
  usedIn: string[];
  pasteCount: number;
}
interface SourcesData {
  groups: Array<{ label: string; domain: string | null; sources: SourceRow[] }>;
  other: { ownAi: number; internal: number; unknown: number };
}

/** URL or a kind with a short description; shared by the panel and "Add source" on a chip. */
function SourceForm({
  submitLabel,
  onSubmit,
  onCancel,
}: {
  submitLabel: string;
  onSubmit: (v: { kind: string; url?: string; title?: string }) => Promise<void>;
  onCancel?: () => void;
}) {
  const [kind, setKind] = useState('website');
  const [url, setUrl] = useState('');
  const [title, setTitle] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      await onSubmit({ kind, url: url.trim() || undefined, title: title.trim() || undefined });
      setUrl('');
      setTitle('');
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not save the source.');
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="space-y-1 text-xs">
      <select
        value={kind}
        onChange={(e) => setKind(e.target.value)}
        aria-label="Kind of source"
        className="w-full rounded border border-gray-300 p-1"
      >
        {SOURCE_KIND_LABELS.map(([k, l]) => (
          <option key={k} value={k}>
            {l}
          </option>
        ))}
      </select>
      {kind === 'website' && (
        <input
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          placeholder="https://..."
          aria-label="Web address"
          className="w-full rounded border border-gray-300 p-1"
        />
      )}
      <input
        value={title}
        onChange={(e) => setTitle(e.target.value)}
        placeholder={
          kind === 'website' ? 'Title (optional)' : 'Short description, for example the book title'
        }
        aria-label="Source title"
        className="w-full rounded border border-gray-300 p-1"
      />
      {error && <p className="text-amber-700">{error}</p>}
      <div className="flex gap-1">
        <button
          type="button"
          disabled={busy || (kind === 'website' ? !url.trim() : !title.trim())}
          onClick={() => void submit()}
          className="rounded bg-blue-600 px-2 py-0.5 text-white disabled:opacity-40"
        >
          {submitLabel}
        </button>
        {onCancel && (
          <button
            type="button"
            onClick={onCancel}
            className="rounded border border-gray-300 px-2 py-0.5"
          >
            Cancel
          </button>
        )}
      </div>
    </div>
  );
}

/** "Add source" for a pasted block whose source is unknown. Optional; never blocks anything. */
export function AddSourceDialog({
  pasteId,
  courseId,
  groupId,
  projectId,
  onClose,
}: {
  pasteId: string;
  courseId: string;
  groupId: string;
  projectId?: string;
  onClose: () => void;
}) {
  const { track } = useActivityLog();
  return (
    <div
      className="fixed inset-0 z-40 flex items-center justify-center bg-black/30"
      role="dialog"
      aria-label="Add a source"
    >
      <div className="w-80 rounded-lg bg-white p-4 shadow-lg">
        <h3 className="mb-1 text-sm font-semibold text-gray-900">Where is this text from?</h3>
        <p className="mb-2 text-xs text-gray-500">
          Optional. It helps your group keep track of its sources.
        </p>
        <SourceForm
          submitLabel="Add source"
          onCancel={onClose}
          onSubmit={async (v) => {
            const r = await api.patch<{
              source: { id: string; kind: string; domain: string | null };
            }>(`/collab/pastes/${pasteId}/source`, v);
            track('COLLAB_SOURCE_ADDED', {
              courseId,
              metadata: {
                sourceId: r.source.id,
                kind: r.source.kind,
                via: 'paste',
                domain: r.source.domain ?? undefined,
                pasteId,
                groupId,
                projectId,
              },
            });
            onClose();
          }}
        />
      </div>
    </div>
  );
}

/** Left panel: every source the group used, grouped by website, with who used it and where. */
export default function SourcesPanel({
  groupId,
  courseId,
  projectId,
  canWrite,
  rt,
}: {
  groupId: string;
  courseId: string;
  projectId?: string;
  canWrite: boolean;
  rt: GroupRealtime;
}) {
  const { track } = useActivityLog();
  const [data, setData] = useState<SourcesData | null>(null);
  const [adding, setAdding] = useState(false);
  // The form opens at the bottom of the left panel, where the sensing widgets
  // float: bring it into the middle of the panel.
  const formRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (adding) formRef.current?.scrollIntoView({ block: 'center' });
  }, [adding]);
  const load = useCallback(async () => {
    try {
      setData(await api.get<SourcesData>(`/collab/groups/${groupId}/sources`));
    } catch {
      // the panel stays as it was
    }
  }, [groupId]);
  useEffect(() => {
    void load();
  }, [load, rt.epoch]);
  useRealtimeEvent(rt.socket, 'pastes:update', () => void load());

  const other = data?.other;
  return (
    <div className="text-xs" data-testid="collab-sources">
      {!data?.groups.length && (
        <p className="text-[11px] text-gray-500">
          Websites and other sources your group uses are listed here. Pasted text shows its source
          automatically when GALS can tell.
        </p>
      )}
      <ul className="space-y-2">
        {data?.groups.map((g) => (
          <li key={g.label} data-testid="collab-source-group">
            <p className="font-medium text-gray-800">
              {g.domain ?? KIND_LABEL[g.label] ?? g.label}
            </p>
            <ul className="space-y-1 pl-2">
              {g.sources.map((s) => (
                <li key={s.id} className="text-[11px] text-gray-600">
                  {s.url ? (
                    <a
                      href={s.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-blue-700 hover:underline"
                    >
                      {s.title ?? s.url}
                    </a>
                  ) : (
                    <span className="text-gray-800">
                      {s.title ?? (g.domain ? `Pages on ${g.domain}` : KIND_LABEL[s.kind])}
                    </span>
                  )}
                  <span className="block text-gray-500">
                    {s.pasteCount > 0
                      ? `Used by ${s.usedBy.join(', ')} in ${s.usedIn.join(', ')} (${s.pasteCount} ${s.pasteCount === 1 ? 'paste' : 'pastes'})`
                      : `Added by ${s.addedBy}`}
                  </span>
                </li>
              ))}
            </ul>
          </li>
        ))}
      </ul>
      {other && other.ownAi + other.internal + other.unknown > 0 && (
        <p className="mt-2 text-[11px] text-gray-500">
          Also pasted: {other.ownAi} from AI assistants in GALS, {other.internal} from your
          group&apos;s own documents and chat, {other.unknown} with no source yet.
        </p>
      )}
      {canWrite &&
        (adding ? (
          <div className="mt-2" ref={formRef}>
            <SourceForm
              submitLabel="Add"
              onCancel={() => setAdding(false)}
              onSubmit={async (v) => {
                const s = await api.post<{ id: string; kind: string; domain: string | null }>(
                  `/collab/groups/${groupId}/sources`,
                  v,
                );
                track('COLLAB_SOURCE_ADDED', {
                  courseId,
                  metadata: {
                    sourceId: s.id,
                    kind: s.kind,
                    via: 'manual',
                    domain: s.domain ?? undefined,
                    groupId,
                    projectId,
                  },
                });
                setAdding(false);
                await load();
              }}
            />
          </div>
        ) : (
          <button
            type="button"
            onClick={() => setAdding(true)}
            className="mt-2 text-[11px] text-blue-700 hover:underline"
          >
            Add a source
          </button>
        ))}
    </div>
  );
}
