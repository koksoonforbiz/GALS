import { useCallback, useEffect, useRef, useState } from 'react';
import { api, ApiError } from '../../../lib/api';
import { useActivityLog } from '../../../lib/activity-log';
import { renderChatText, type StaffCollabActions } from './chatModel';
import type { DocEditorApi } from './DocEditor';
import { copyText } from '../../../lib/interaction-log/copyText';

export interface AiMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  citations: Array<{ label: string; kind: string }>;
  llmTurnId: string | null;
  documentId: string | null;
  resourceIds: string[];
  createdAt: string;
}
interface Cap {
  limit: number | null;
  usedToday: number;
}

const citationCount = (text: string) => (text.match(/\[(Source|Figure)[^\]]*\]/g) ?? []).length;

function Bubble({ m, children }: { m: AiMessage; children?: React.ReactNode }) {
  return (
    <div
      className={
        m.role === 'user'
          ? 'ml-6 rounded bg-blue-50 p-2'
          : 'mr-2 rounded border border-gray-200 bg-white p-2'
      }
      data-testid={`collab-ai-${m.role}`}
    >
      <p className="whitespace-pre-wrap break-words text-gray-800">
        {renderChatText(m.content, [])}
      </p>
      {children}
    </div>
  );
}

/**
 * The student's private AI assistant (Prompt 7). Grounded in the project
 * brief, the open document and the resources the student has opened. Each
 * reply can be copied, inserted into the document (marked as AI text) or
 * shared to the group chat; insert and share are recorded as provenance
 * links, and a later paste of the reply is matched on the server.
 */
export default function AiPanel({
  groupId,
  courseId,
  projectId,
  me,
  documentId,
  documentTitle,
  openedResources,
  editor,
}: {
  groupId: string;
  courseId: string;
  projectId?: string;
  me: { id: string; name: string };
  documentId: string | null;
  documentTitle: string | null;
  openedResources: Array<{ id: string; title: string }>;
  editor: DocEditorApi | null;
}) {
  const { track } = useActivityLog();
  const [messages, setMessages] = useState<AiMessage[]>([]);
  const [cap, setCap] = useState<Cap>({ limit: null, usedToday: 0 });
  const [question, setQuestion] = useState('');
  const [useDoc, setUseDoc] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const meta = { groupId, projectId };

  const load = useCallback(async () => {
    try {
      const r = await api.get<{ messages: AiMessage[]; cap: Cap }>(`/collab/groups/${groupId}/ai`);
      setMessages(r.messages);
      setCap(r.cap);
    } catch {
      setError('Could not load your assistant.');
    }
  }, [groupId]);
  useEffect(() => {
    void load();
  }, [load]);
  useEffect(() => {
    const box = listRef.current;
    if (box) box.scrollTop = box.scrollHeight;
  }, [messages, busy]);

  const left = cap.limit === null ? null : Math.max(0, cap.limit - cap.usedToday);
  const resources = openedResources.slice(-5);

  const ask = async () => {
    const q = question.trim();
    if (!q || busy || left === 0) return;
    setBusy(true);
    setError(null);
    const started = Date.now();
    const docId = useDoc ? documentId : null;
    try {
      const r = await api.post<{ question: AiMessage; reply: AiMessage; cap: Cap }>(
        `/collab/groups/${groupId}/ai/messages`,
        { question: q, documentId: docId ?? undefined, resourceIds: resources.map((x) => x.id) },
        { timeoutMs: 120_000 },
      );
      setMessages((cur) => [...cur, r.question, r.reply]);
      setCap(r.cap);
      setQuestion('');
      track('COLLAB_AI_MESSAGE_SENT', {
        courseId,
        metadata: {
          aiMessageId: r.question.id,
          length: q.length,
          documentId: docId ?? undefined,
          resourceCount: r.question.resourceIds.length,
          ...meta,
        },
      });
      track('COLLAB_AI_REPLY_RECEIVED', {
        courseId,
        metadata: {
          aiMessageId: r.reply.id,
          llmTurnId: r.reply.llmTurnId ?? undefined,
          length: r.reply.content.length,
          latencyMs: Date.now() - started,
          citationCount: citationCount(r.reply.content),
          ...meta,
        },
      });
    } catch (e) {
      setError(
        e instanceof ApiError
          ? e.message
          : 'The assistant could not answer just now. Please try again.',
      );
      void load();
    } finally {
      setBusy(false);
    }
  };

  const flash = (text: string) => {
    setNote(text);
    window.setTimeout(() => setNote(null), 3500);
  };

  const copy = async (m: AiMessage) => {
    try {
      await copyText(m.content, {
        source: 'collab-ai-reply',
        matchedTurnId: m.llmTurnId ?? undefined,
        sourceChannel: 'collab_assistant',
      });
      flash('Copied.');
    } catch {
      flash('Could not copy. Select the text and copy it instead.');
    }
  };

  const insert = async (m: AiMessage) => {
    if (!editor || !m.llmTurnId)
      return flash('Open a document first, then click where the text should go.');
    const done = editor.insertAiText(m.content, { turnId: m.llmTurnId, by: me.name });
    if (!done) return flash('Click where the text should go in the document, then try again.');
    await api.post('/collab/ai/links', {
      aiMessageId: m.id,
      method: 'insert',
      documentId: editor.documentId,
      positionRel: done.positionRel ?? undefined,
    });
    track('COLLAB_AI_INSERTED', {
      courseId,
      metadata: {
        aiMessageId: m.id,
        documentId: editor.documentId,
        llmTurnId: m.llmTurnId,
        length: m.content.length,
        ...meta,
      },
    });
    flash('Inserted into the document.');
  };

  const share = async (m: AiMessage) => {
    const body = `From my AI assistant:\n${m.content}`.slice(0, 4000);
    const chat = await api.post<{ id: string }>(`/collab/groups/${groupId}/messages`, {
      clientId: crypto.randomUUID(),
      body,
    });
    await api.post('/collab/ai/links', {
      aiMessageId: m.id,
      method: 'share',
      chatMessageId: chat.id,
    });
    track('COLLAB_AI_SHARED', {
      courseId,
      metadata: {
        aiMessageId: m.id,
        chatMessageId: chat.id,
        llmTurnId: m.llmTurnId ?? undefined,
        length: m.content.length,
        ...meta,
      },
    });
    flash('Shared to the group chat.');
  };

  return (
    <div className="flex h-full min-h-0 flex-col text-xs" data-testid="collab-ai">
      <p className="border-b border-gray-100 px-2 py-1 text-[11px] text-gray-500">
        Private: your teammates cannot see this conversation. Your teachers can.
      </p>
      <div ref={listRef} className="min-h-0 flex-1 space-y-2 overflow-y-auto p-2">
        {!messages.length && (
          <p className="text-gray-500">
            Ask about the project brief, the resources you have opened or your group&apos;s
            document. Answers point to their sources.
          </p>
        )}
        {messages.map((m) =>
          m.role === 'user' ? (
            <Bubble key={m.id} m={m} />
          ) : (
            <Bubble key={m.id} m={m}>
              {m.citations.length > 0 && (
                <p className="mt-1 text-[10px] text-gray-400">
                  Sources given:{' '}
                  {m.citations.map((c) => c.label.replace(/^Source \d+: /, '')).join('; ')}
                </p>
              )}
              <div className="mt-1 flex gap-2 text-[11px]">
                <button
                  type="button"
                  className="text-blue-700 hover:underline"
                  onClick={() => void copy(m)}
                >
                  Copy
                </button>
                <button
                  type="button"
                  className="text-blue-700 hover:underline"
                  onClick={() => void insert(m)}
                >
                  Insert into document
                </button>
                <button
                  type="button"
                  className="text-blue-700 hover:underline"
                  onClick={() => void share(m)}
                >
                  Share to chat
                </button>
              </div>
            </Bubble>
          ),
        )}
        {busy && (
          <p className="text-gray-500" data-testid="collab-ai-thinking">
            Thinking...
          </p>
        )}
      </div>
      {note && (
        <p className="mx-2 mb-1 rounded bg-green-50 p-1 text-[11px] text-green-800">{note}</p>
      )}
      {error && (
        <p className="mx-2 mb-1 rounded bg-amber-50 p-1 text-[11px] text-amber-800">{error}</p>
      )}
      <div className="border-t border-gray-200 p-2">
        <div className="mb-1 flex flex-wrap items-center gap-1 text-[10px] text-gray-600">
          <span>Uses: project brief</span>
          {documentId && documentTitle && (
            <label className="flex items-center gap-1">
              <input
                type="checkbox"
                checked={useDoc}
                onChange={(e) => setUseDoc(e.target.checked)}
              />
              document &ldquo;{documentTitle}&rdquo;
            </label>
          )}
          {resources.map((r) => (
            <span key={r.id} className="rounded bg-gray-100 px-1">
              {r.title}
            </span>
          ))}
        </div>
        <textarea
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              void ask();
            }
          }}
          rows={2}
          placeholder="Ask your assistant. Enter to send."
          aria-label="Ask your AI assistant"
          className="w-full resize-none rounded border border-gray-300 p-1.5"
        />
        <div className="mt-1 flex items-center gap-2">
          {left !== null && (
            <span className="text-[10px] text-gray-500" data-testid="collab-ai-cap">
              {left} of {cap.limit} questions left today
            </span>
          )}
          <button
            type="button"
            onClick={() => void ask()}
            disabled={!question.trim() || busy || left === 0}
            className="ml-auto rounded bg-blue-600 px-3 py-0.5 text-white disabled:opacity-40"
          >
            Ask
          </button>
        </div>
      </div>
    </div>
  );
}

/** Staff door: read each member's private conversation (read only). */
export function AiStaffView({
  groupId,
  staffActions,
}: {
  groupId: string;
  staffActions: StaffCollabActions;
}) {
  const [convs, setConvs] = useState<Array<{
    userId: string;
    name: string;
    messages: AiMessage[];
  }> | null>(null);
  const [who, setWho] = useState('');
  useEffect(() => {
    void staffActions.listAiConversations(groupId).then((r) => {
      setConvs(r);
      setWho(r[0]?.userId ?? '');
    });
  }, [groupId, staffActions]);
  if (!convs) return <p className="p-3 text-xs text-gray-500">Loading...</p>;
  if (!convs.length)
    return (
      <p className="p-3 text-xs text-gray-500">
        No one in this group has used the AI assistant yet.
      </p>
    );
  const c = convs.find((x) => x.userId === who);
  return (
    <div className="space-y-2 p-2 text-xs" data-testid="collab-ai-staff">
      <select
        value={who}
        onChange={(e) => setWho(e.target.value)}
        aria-label="Member"
        className="w-full rounded border border-gray-300 p-1"
      >
        {convs.map((x) => (
          <option key={x.userId} value={x.userId}>
            {x.name} ({x.messages.filter((m) => m.role === 'user').length} questions)
          </option>
        ))}
      </select>
      {c?.messages.map((m) => (
        <Bubble key={m.id} m={m} />
      ))}
    </div>
  );
}
