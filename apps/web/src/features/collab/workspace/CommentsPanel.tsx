import { useCallback, useEffect, useState } from 'react';
import { api, ApiError } from '../../../lib/api';
import { useActivityLog } from '../../../lib/activity-log';
import type { CommentAnchor, DocEditorApi } from './DocEditor';
import { useRealtimeEvent, type GroupRealtime } from './realtime';

interface Comment {
  id: string;
  userId: string;
  author: string;
  body: string;
  starter: string | null;
  createdAt: string;
}
interface Thread {
  id: string;
  documentId: string;
  anchorStart: string;
  anchorEnd: string;
  quote: string;
  author: string;
  createdAt: string;
  resolvedAt: string | null;
  resolvedBy: string | null;
  comments: Comment[];
}

/** Optional sentence starters (Prompt 6): they prefill the text and are stored with the comment. */
const STARTERS: Array<[string, string]> = [
  ['propose', 'I propose '],
  ['build', 'Building on this, '],
  ['disagree', 'I disagree because '],
  ['question', 'Question: '],
];
const STARTER_LABEL: Record<string, string> = {
  propose: 'I propose',
  build: 'Building on this',
  disagree: 'I disagree because',
  question: 'Question',
};

function Composer({
  onSubmit,
  submitLabel,
  autoFocus,
}: {
  onSubmit: (body: string, starter: string | undefined) => Promise<void>;
  submitLabel: string;
  autoFocus?: boolean;
}) {
  const [body, setBody] = useState('');
  const [starter, setStarter] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);
  const pick = (key: string, text: string) => {
    setStarter(key);
    setBody((b) => (b.trim() ? b : text));
  };
  return (
    <div className="space-y-1">
      <div className="flex flex-wrap gap-1">
        {STARTERS.map(([key, text]) => (
          <button
            key={key}
            type="button"
            onClick={() => pick(key, text)}
            className={`rounded-full border px-1.5 text-[10px] ${starter === key ? 'border-blue-400 bg-blue-50 text-blue-800' : 'border-gray-200 text-gray-600'}`}
          >
            {STARTER_LABEL[key]}
          </button>
        ))}
      </div>
      <textarea
        value={body}
        onChange={(e) => setBody(e.target.value)}
        rows={2}
        autoFocus={autoFocus}
        aria-label={submitLabel}
        className="w-full rounded border border-gray-300 p-1"
      />
      <button
        type="button"
        disabled={!body.trim() || busy}
        onClick={async () => {
          setBusy(true);
          try {
            await onSubmit(body.trim(), starter);
            setBody('');
            setStarter(undefined);
          } finally {
            setBusy(false);
          }
        }}
        className="rounded bg-blue-600 px-2 py-0.5 text-white disabled:opacity-40"
      >
        {submitLabel}
      </button>
    </div>
  );
}

/**
 * Comments on the open document (Prompt 6): select text and press Comment
 * in the editor bar; threads with replies, resolve and reopen; the commented
 * text stays highlighted as people edit around it.
 */
export default function CommentsPanel({
  documentId,
  groupId,
  courseId,
  projectId,
  access,
  editor,
  rt,
  draft,
  onDraftDone,
}: {
  documentId: string | null;
  groupId: string;
  courseId: string;
  projectId?: string;
  access: 'write' | 'read';
  editor: DocEditorApi | null;
  rt: GroupRealtime;
  draft: CommentAnchor | null;
  onDraftDone: () => void;
}) {
  const { track } = useActivityLog();
  const canWrite = access === 'write';
  const [threads, setThreads] = useState<Thread[]>([]);
  const [showResolved, setShowResolved] = useState(false);
  const [active, setActive] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [missing, setMissing] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!documentId) return setThreads([]);
    try {
      const r = await api.get<{ threads: Thread[] }>(`/collab/documents/${documentId}/comments`);
      setThreads(r.threads);
    } catch {
      setError('Could not load comments.');
    }
  }, [documentId]);

  useEffect(() => {
    void load();
  }, [load, rt.epoch]);
  useRealtimeEvent<{ data?: { documentId?: string } }>(rt.socket, 'comments:update', (e) => {
    if (!e.data?.documentId || e.data.documentId === documentId) void load();
  });

  // Highlights in the editor follow the open threads.
  useEffect(() => {
    if (!editor || editor.documentId !== documentId) return;
    editor.setThreads(
      threads.map((t) => ({
        id: t.id,
        anchorStart: t.anchorStart,
        anchorEnd: t.anchorEnd,
        resolved: !!t.resolvedAt,
      })),
      active,
    );
  }, [editor, threads, active, documentId]);

  const meta = { groupId, projectId };

  const create = async (body: string, starter: string | undefined) => {
    if (!draft || !documentId) return;
    try {
      const r = await api.post<{ id: string }>(`/collab/documents/${documentId}/comments`, {
        ...draft,
        body,
        starter,
      });
      track('COLLAB_COMMENT_CREATED', {
        courseId,
        metadata: {
          threadId: r.id,
          documentId,
          starter,
          length: body.length,
          quoteLength: draft.quote.length,
          ...meta,
        },
      });
      onDraftDone();
      setActive(r.id);
      await load();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'The comment was not saved.');
    }
  };

  const reply = async (t: Thread, body: string, starter: string | undefined) => {
    await api.post(`/collab/comment-threads/${t.id}/replies`, { body, starter });
    track('COLLAB_COMMENT_REPLIED', {
      courseId,
      metadata: { threadId: t.id, documentId: t.documentId, starter, length: body.length, ...meta },
    });
    await load();
  };

  const resolve = async (t: Thread, resolved: boolean) => {
    await api.post(`/collab/comment-threads/${t.id}/resolve`, { resolved });
    if (resolved) {
      track('COLLAB_COMMENT_RESOLVED', {
        courseId,
        metadata: { threadId: t.id, documentId: t.documentId, ...meta },
      });
    }
    await load();
  };

  const focus = (t: Thread) => {
    setActive(t.id);
    setMissing(editor && !editor.focusThread({ ...t, resolved: !!t.resolvedAt }) ? t.id : null);
  };

  if (!documentId)
    return <p className="p-3 text-xs text-gray-500">Open a document to see its comments.</p>;
  const shown = threads.filter((t) => showResolved || !t.resolvedAt);
  const resolvedCount = threads.filter((t) => t.resolvedAt).length;

  return (
    <div className="space-y-3 p-3 text-xs" data-testid="collab-comments">
      {error && <p className="rounded bg-amber-50 p-1 text-amber-800">{error}</p>}
      {canWrite && !draft && (
        <p className="text-[11px] text-gray-500">
          Select text in the document and press Comment to start a discussion about it.
        </p>
      )}
      {draft && (
        <div
          className="rounded border border-blue-200 bg-blue-50 p-2"
          data-testid="collab-comment-draft"
        >
          <p className="mb-1 text-[11px] text-blue-900">
            Commenting on:{' '}
            <q>{draft.quote.length > 120 ? `${draft.quote.slice(0, 120)}...` : draft.quote}</q>
          </p>
          <Composer onSubmit={create} submitLabel="Add comment" autoFocus />
          <button
            type="button"
            onClick={onDraftDone}
            className="mt-1 text-[11px] text-gray-600 hover:underline"
          >
            Cancel
          </button>
        </div>
      )}
      {!shown.length && !draft && (
        <p className="text-gray-500">No comments on this document yet.</p>
      )}
      {shown.map((t) => (
        <div
          key={t.id}
          className={`rounded border p-2 ${active === t.id ? 'border-amber-400' : 'border-gray-200'} ${t.resolvedAt ? 'opacity-70' : ''}`}
          data-testid="collab-comment-thread"
        >
          <button
            type="button"
            onClick={() => focus(t)}
            className="mb-1 block w-full text-left text-[11px] text-gray-600 hover:text-gray-900"
          >
            <q className="italic">
              {t.quote.length > 100 ? `${t.quote.slice(0, 100)}...` : t.quote}
            </q>
          </button>
          {missing === t.id && (
            <p className="mb-1 text-[11px] text-amber-700">
              The commented text has been deleted from the document.
            </p>
          )}
          <ul className="space-y-1">
            {t.comments.map((c) => (
              <li key={c.id}>
                <span className="font-semibold text-gray-900">{c.author}</span>{' '}
                {c.starter && (
                  <span className="rounded bg-gray-100 px-1 text-[10px] text-gray-600">
                    {STARTER_LABEL[c.starter] ?? c.starter}
                  </span>
                )}
                <p className="whitespace-pre-wrap text-gray-800">{c.body}</p>
              </li>
            ))}
          </ul>
          {t.resolvedAt && (
            <p className="mt-1 text-[11px] text-green-700">Resolved by {t.resolvedBy}</p>
          )}
          {canWrite && (
            <div className="mt-1 space-y-1">
              {!t.resolvedAt && active === t.id && (
                <Composer onSubmit={(b, s) => reply(t, b, s)} submitLabel="Reply" />
              )}
              <div className="flex gap-2 text-[11px]">
                {!t.resolvedAt && active !== t.id && (
                  <button
                    type="button"
                    onClick={() => setActive(t.id)}
                    className="text-blue-700 hover:underline"
                  >
                    Reply
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => void resolve(t, !t.resolvedAt)}
                  className="text-blue-700 hover:underline"
                >
                  {t.resolvedAt ? 'Reopen' : 'Resolve'}
                </button>
              </div>
            </div>
          )}
        </div>
      ))}
      {resolvedCount > 0 && (
        <button
          type="button"
          onClick={() => setShowResolved((v) => !v)}
          className="text-[11px] text-gray-600 hover:underline"
        >
          {showResolved ? 'Hide resolved comments' : `Show resolved comments (${resolvedCount})`}
        </button>
      )}
    </div>
  );
}
