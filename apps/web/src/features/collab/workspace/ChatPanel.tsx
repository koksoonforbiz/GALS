import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent,
  type DragEvent,
} from 'react';
import { api, ApiError } from '../../../lib/api';
import { useActivityLog } from '../../../lib/activity-log';
import AttachmentView from './AttachmentView';
import {
  EMOJIS,
  renderChatText,
  uploadAttachment,
  type Attachment,
  type ChatMessage,
  type Member,
  type StaffCollabActions,
} from './chatModel';
import { useRealtimeEvent, type GroupRealtime } from './realtime';

interface Page {
  messages: ChatMessage[];
  hasMore: boolean;
  lastReadSeq: string;
  unread: number;
}
interface RtEvent {
  id?: string;
  data?: ChatMessage;
  fetch?: boolean;
}

/**
 * Group chat (Prompt 6): history by paging, live messages through
 * /collab/rt, simple formatting and links, @mentions, reactions, replies,
 * edit and delete (soft), typing indicator, unread count, online presence,
 * and attachments (button, paste or drag a file). Staff read the chat on
 * the staff door and can remove a message or file on request.
 */
export default function ChatPanel({
  groupId,
  courseId,
  projectId,
  access,
  me,
  members,
  rt,
  visible,
  onUnread,
  onInsertImage,
  onPinnedChange,
  staffActions,
}: {
  groupId: string;
  courseId: string;
  projectId?: string;
  access: 'write' | 'read';
  me: { id: string; name: string };
  members: Member[];
  rt: GroupRealtime;
  visible: boolean;
  onUnread: (n: number) => void;
  onInsertImage?: (a: Attachment) => void;
  onPinnedChange?: () => void;
  staffActions?: StaffCollabActions;
}) {
  const { track } = useActivityLog();
  const canWrite = access === 'write';
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [unread, setUnread] = useState(0);
  const [lastRead, setLastRead] = useState('0');
  const [text, setText] = useState('');
  const [mentionIds, setMentionIds] = useState<string[]>([]);
  const [mentionQuery, setMentionQuery] = useState<string | null>(null);
  const [replyTo, setReplyTo] = useState<ChatMessage | null>(null);
  const [editing, setEditing] = useState<{ id: string; text: string } | null>(null);
  const [pending, setPending] = useState<Attachment[]>([]);
  const [uploading, setUploading] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [picker, setPicker] = useState<string | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const pendingCaret = useRef<number | null>(null);
  const atBottom = useRef(true);
  const meta = useMemo(() => ({ groupId, projectId }), [groupId, projectId]);
  const memberNames = useMemo(() => members.map((m) => m.name), [members]);

  const loadLatest = useCallback(async () => {
    try {
      const p = await api.get<Page>(`/collab/groups/${groupId}/messages`);
      setMessages(p.messages);
      setHasMore(p.hasMore);
      setUnread(p.unread);
      setLastRead(p.lastReadSeq);
      atBottom.current = true;
    } catch {
      setError('Could not load the chat. It will try again when the connection comes back.');
    }
  }, [groupId]);

  // First load, and again after every reconnect (catch up on anything missed).
  useEffect(() => {
    void loadLatest();
  }, [loadLatest, rt.epoch]);

  const loadEarlier = async () => {
    const first = messages[0];
    if (!first) return;
    const box = listRef.current;
    const prevHeight = box?.scrollHeight ?? 0;
    const p = await api.get<Page>(`/collab/groups/${groupId}/messages?before=${first.seq}`);
    setMessages((cur) => [...p.messages, ...cur]);
    setHasMore(p.hasMore);
    requestAnimationFrame(() => {
      if (box) box.scrollTop = box.scrollHeight - prevHeight;
    });
  };

  const upsert = useCallback((m: ChatMessage) => {
    setMessages((cur) => {
      const i = cur.findIndex((x) => x.id === m.id);
      if (i >= 0) return cur.map((x) => (x.id === m.id ? m : x));
      return [...cur, m].sort((a, b) => (BigInt(a.seq) < BigInt(b.seq) ? -1 : 1));
    });
  }, []);

  const resolveEvent = async (e: RtEvent): Promise<ChatMessage | null> => {
    if (e.data && !e.fetch) return e.data;
    if (!e.id) return null;
    return api.get<ChatMessage>(`/collab/messages/${e.id}`).catch(() => null);
  };

  useRealtimeEvent<RtEvent>(rt.socket, 'chat:new', (e) => {
    void resolveEvent(e).then((m) => {
      if (!m) return;
      upsert(m);
      if (m.userId !== me.id && (!visible || !atBottom.current)) setUnread((n) => n + 1);
    });
  });
  useRealtimeEvent<RtEvent>(rt.socket, 'chat:update', (e) => {
    void resolveEvent(e).then((m) => m && upsert(m));
  });
  useRealtimeEvent(rt.socket, 'attachments:update', () => {
    void loadLatest();
    onPinnedChange?.();
  });

  useEffect(() => onUnread(unread), [unread, onUnread]);

  // Seen: when the chat is visible and scrolled to the newest message.
  const markRead = useCallback(() => {
    const last = messages[messages.length - 1];
    if (!last || !visible || !atBottom.current) return;
    setUnread(0);
    if (BigInt(last.seq) <= BigInt(lastRead)) return;
    setLastRead(last.seq);
    void api.post(`/collab/groups/${groupId}/read`, { seq: last.seq }).catch(() => undefined);
  }, [messages, visible, lastRead, groupId]);
  useEffect(() => {
    markRead();
  }, [markRead]);

  // Keep the newest message in view when the reader is already at the bottom.
  useEffect(() => {
    const box = listRef.current;
    if (box && atBottom.current) box.scrollTop = box.scrollHeight;
  }, [messages, visible]);

  const onScroll = () => {
    const box = listRef.current;
    if (!box) return;
    atBottom.current = box.scrollHeight - box.scrollTop - box.clientHeight < 40;
    if (atBottom.current) markRead();
  };

  // Copies from the chat carry a GALS marker (paste sources, Prompt 8).
  const markChatCopy = (e: ClipboardEvent<HTMLDivElement>) => {
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || !sel.rangeCount) return;
    try {
      const marker = JSON.stringify({ kind: 'chat', groupId });
      const box = document.createElement('div');
      box.appendChild(sel.getRangeAt(0).cloneContents());
      e.clipboardData.setData('text/plain', sel.toString());
      e.clipboardData.setData('text/html', `<!--gals-source:${marker}-->${box.innerHTML}`);
      e.clipboardData.setData('application/x-gals-source', marker);
      e.preventDefault();
    } catch {
      // fall back to the normal copy
    }
  };

  // ─── Composing ───────────────────────────────────────

  const onTextChange = (v: string, caret: number) => {
    setText(v);
    rt.sendTyping();
    const before = v.slice(0, caret);
    const m = /(^|\s)@([^\s@]{0,30})$/.exec(before);
    setMentionQuery(m ? m[2]! : null);
  };

  const others = members.filter((m) => m.id !== me.id);
  const mentionChoices =
    mentionQuery === null
      ? []
      : others.filter((m) => m.name.toLowerCase().includes(mentionQuery.toLowerCase()));

  const pickMention = (m: Member) => {
    const ta = inputRef.current;
    const caret = ta?.selectionStart ?? text.length;
    const before = text.slice(0, caret).replace(/@([^\s@]{0,30})$/, `@${m.name} `);
    const next = before + text.slice(caret);
    setText(next);
    setMentionIds((ids) => (ids.includes(m.id) ? ids : [...ids, m.id]));
    setMentionQuery(null);
    pendingCaret.current = before.length;
  };

  // After a mention is inserted: focus stays in the box, caret right after the name.
  useLayoutEffect(() => {
    const ta = inputRef.current;
    if (pendingCaret.current === null || !ta) return;
    ta.focus();
    ta.setSelectionRange(pendingCaret.current, pendingCaret.current);
    pendingCaret.current = null;
  }, [text]);

  const addFiles = async (files: File[]) => {
    if (!canWrite || !files.length) return;
    setError(null);
    for (const f of files.slice(0, 10)) {
      setUploading((n) => n + 1);
      try {
        const a = await uploadAttachment(groupId, f);
        setPending((p) => [...p, a]);
        track('COLLAB_ATTACHMENT_UPLOADED', {
          courseId,
          metadata: { attachmentId: a.id, mime: a.mime, sizeBytes: a.sizeBytes, ...meta },
        });
      } catch (e) {
        setError(e instanceof ApiError ? e.message : 'The file could not be shared.');
      } finally {
        setUploading((n) => n - 1);
      }
    }
  };

  const onPaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    const files = [...e.clipboardData.files];
    if (files.length) {
      e.preventDefault();
      void addFiles(files);
    }
  };
  const onDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    void addFiles([...e.dataTransfer.files]);
  };

  const send = async () => {
    const body = text.trim();
    if ((!body && !pending.length) || uploading) return;
    const clientId = crypto.randomUUID();
    const mentions = others
      .filter((m) => mentionIds.includes(m.id) && body.includes(`@${m.name}`))
      .map((m) => m.id);
    try {
      const m = await api.post<ChatMessage>(`/collab/groups/${groupId}/messages`, {
        clientId,
        body,
        replyToId: replyTo?.id,
        mentions,
        attachmentIds: pending.map((a) => a.id),
      });
      upsert(m);
      atBottom.current = true;
      track('COLLAB_CHAT_MESSAGE_SENT', {
        courseId,
        metadata: {
          messageId: m.id,
          length: body.length,
          hasMention: mentions.length > 0,
          replyTo: replyTo?.id,
          attachmentCount: pending.length,
          ...meta,
        },
      });
      setText('');
      setMentionIds([]);
      setReplyTo(null);
      setPending([]);
      setError(null);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Your message was not sent. Please try again.');
    }
  };

  const saveEdit = async () => {
    if (!editing) return;
    const body = editing.text.trim();
    if (!body) return;
    const m = await api.patch<ChatMessage>(`/collab/messages/${editing.id}`, { body });
    upsert(m);
    setEditing(null);
    track('COLLAB_CHAT_EDITED', {
      courseId,
      metadata: { messageId: m.id, length: body.length, ...meta },
    });
  };

  const del = async (m: ChatMessage) => {
    if (!window.confirm('Delete this message? Your group will see "message deleted".')) return;
    upsert(await api.delete<ChatMessage>(`/collab/messages/${m.id}`));
    track('COLLAB_CHAT_DELETED', { courseId, metadata: { messageId: m.id, ...meta } });
  };

  const react = async (m: ChatMessage, emoji: string) => {
    setPicker(null);
    upsert(await api.post<ChatMessage>(`/collab/messages/${m.id}/reactions`, { emoji }));
  };

  const onDownload = (a: Attachment) =>
    track('COLLAB_ATTACHMENT_DOWNLOADED', {
      courseId,
      metadata: { attachmentId: a.id, mime: a.mime, sizeBytes: a.sizeBytes, ...meta },
    });
  const onPin = async (a: Attachment) => {
    await api.post(`/collab/attachments/${a.id}/pin`, { pinned: !a.pinned });
    if (!a.pinned) {
      track('COLLAB_ATTACHMENT_PINNED', {
        courseId,
        metadata: { attachmentId: a.id, mime: a.mime, sizeBytes: a.sizeBytes, ...meta },
      });
    }
    await loadLatest();
    onPinnedChange?.();
  };

  const staffRemoveMessage = async (m: ChatMessage) => {
    const reason = window.prompt('Why is this message being removed? (kept in the security log)');
    if (!reason?.trim() || !staffActions) return;
    await staffActions.removeMessage(groupId, m.id, reason.trim());
    await loadLatest();
  };
  const staffRemoveFile = async (a: Attachment) => {
    const reason = window.prompt('Why is this file being removed? (kept in the security log)');
    if (!reason?.trim() || !staffActions) return;
    await staffActions.removeAttachment(groupId, a.id, reason.trim());
    await loadLatest();
  };

  const typingNames = rt.typing.map((t) => t.name);

  return (
    <div
      className="flex h-full min-h-0 flex-col text-xs"
      data-testid="collab-chat"
      onDragOver={(e) => e.preventDefault()}
      onDrop={onDrop}
    >
      <div
        className="flex items-center gap-1 border-b border-gray-100 px-2 py-1"
        data-testid="collab-chat-online"
      >
        <span className={`h-2 w-2 rounded-full ${rt.connected ? 'bg-green-500' : 'bg-gray-300'}`} />
        <span className="text-[11px] text-gray-600">
          {rt.connected
            ? rt.online.length
              ? `Online: ${rt.online.map((o) => (o.userId === me.id ? 'you' : o.name)).join(', ')}`
              : 'Connected'
            : 'Reconnecting... You can read the history; sending waits for the connection.'}
        </span>
      </div>

      <div
        ref={listRef}
        onScroll={onScroll}
        onCopy={markChatCopy}
        className="min-h-0 flex-1 space-y-2 overflow-y-auto px-2 py-2"
        data-testid="collab-chat-list"
      >
        {hasMore && (
          <button
            type="button"
            onClick={() => void loadEarlier()}
            className="w-full text-center text-[11px] text-blue-700 hover:underline"
          >
            Load earlier messages
          </button>
        )}
        {!messages.length && (
          <p className="text-gray-500">No messages yet. Say hello to your group.</p>
        )}
        {messages.map((m) => {
          const mine = m.userId === me.id;
          return (
            <div
              key={m.id}
              className="group"
              data-testid="collab-chat-message"
              data-message-id={m.id}
            >
              <div className="flex items-baseline gap-1">
                <span className="font-semibold text-gray-900">{mine ? 'You' : m.author}</span>
                <span className="text-[10px] text-gray-400">
                  {new Date(m.createdAt).toLocaleTimeString([], {
                    hour: '2-digit',
                    minute: '2-digit',
                  })}
                </span>
                {m.editedAt && m.state === 'ok' && (
                  <span className="text-[10px] text-gray-400">(edited)</span>
                )}
              </div>
              {m.replyTo && (
                <div className="mb-0.5 border-l-2 border-gray-300 pl-1.5 text-[11px] text-gray-500">
                  {m.replyTo.author}: {m.replyTo.snippet ?? 'message deleted'}
                </div>
              )}
              {m.state === 'deleted' && <p className="italic text-gray-400">message deleted</p>}
              {m.state === 'removed' && (
                <p className="italic text-gray-400">message removed by staff</p>
              )}
              {m.state === 'ok' &&
                (editing?.id === m.id ? (
                  <div className="space-y-1">
                    <textarea
                      value={editing.text}
                      onChange={(e) => setEditing({ id: m.id, text: e.target.value })}
                      className="w-full rounded border border-gray-300 p-1"
                      aria-label="Edit message"
                      rows={2}
                    />
                    <div className="flex gap-1">
                      <button
                        type="button"
                        onClick={() => void saveEdit()}
                        className="rounded bg-blue-600 px-2 py-0.5 text-white"
                      >
                        Save
                      </button>
                      <button
                        type="button"
                        onClick={() => setEditing(null)}
                        className="rounded border border-gray-300 px-2 py-0.5"
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                ) : (
                  m.body && (
                    <p
                      className="whitespace-pre-wrap break-words text-gray-800"
                      data-testid="collab-chat-body"
                    >
                      {renderChatText(m.body, memberNames)}
                    </p>
                  )
                ))}
              {m.attachments.map((a) => (
                <AttachmentView
                  key={a.id}
                  attachment={a}
                  onDownload={onDownload}
                  onPin={canWrite ? (x) => void onPin(x) : undefined}
                  onInsert={canWrite && onInsertImage ? onInsertImage : undefined}
                  onRemove={staffActions ? (x) => void staffRemoveFile(x) : undefined}
                />
              ))}
              {m.state === 'ok' && (m.reactions.length > 0 || canWrite || !!staffActions) && (
                <div className="mt-0.5 flex flex-wrap items-center gap-1">
                  {m.reactions.map((r) => (
                    <button
                      key={r.emoji}
                      type="button"
                      disabled={!canWrite}
                      onClick={() => void react(m, r.emoji)}
                      className={`rounded-full border px-1.5 text-[11px] ${r.userIds.includes(me.id) ? 'border-blue-400 bg-blue-50' : 'border-gray-200'}`}
                      aria-label={`${r.emoji} ${r.userIds.length}`}
                    >
                      {r.emoji} {r.userIds.length}
                    </button>
                  ))}
                  {canWrite && (
                    <span className="hidden gap-2 text-[11px] text-gray-500 group-hover:flex group-focus-within:flex">
                      <button
                        type="button"
                        onClick={() => setPicker(picker === m.id ? null : m.id)}
                        className="hover:text-gray-800"
                      >
                        React
                      </button>
                      <button
                        type="button"
                        onClick={() => setReplyTo(m)}
                        className="hover:text-gray-800"
                      >
                        Reply
                      </button>
                      {mine && (
                        <>
                          <button
                            type="button"
                            onClick={() => setEditing({ id: m.id, text: m.body ?? '' })}
                            className="hover:text-gray-800"
                          >
                            Edit
                          </button>
                          <button
                            type="button"
                            onClick={() => void del(m)}
                            className="hover:text-gray-800"
                          >
                            Delete
                          </button>
                        </>
                      )}
                    </span>
                  )}
                  {staffActions && (
                    <button
                      type="button"
                      onClick={() => void staffRemoveMessage(m)}
                      className="text-[11px] text-red-700 hover:underline"
                    >
                      Remove message
                    </button>
                  )}
                </div>
              )}
              {picker === m.id && (
                <div className="mt-0.5 flex gap-1" role="group" aria-label="Choose a reaction">
                  {EMOJIS.map((e) => (
                    <button
                      key={e}
                      type="button"
                      onClick={() => void react(m, e)}
                      className="rounded px-1 hover:bg-gray-100"
                    >
                      {e}
                    </button>
                  ))}
                </div>
              )}
            </div>
          );
        })}
      </div>

      <div className="h-4 px-2 text-[10px] text-gray-500" data-testid="collab-typing">
        {typingNames.length > 0 &&
          `${typingNames.join(', ')} ${typingNames.length > 1 ? 'are' : 'is'} typing...`}
      </div>

      {error && (
        <p className="mx-2 mb-1 rounded bg-amber-50 p-1 text-[11px] text-amber-800">{error}</p>
      )}

      {canWrite ? (
        <div className="relative border-t border-gray-200 p-2">
          {replyTo && (
            <div className="mb-1 flex items-center gap-1 rounded bg-gray-50 px-1.5 py-0.5 text-[11px] text-gray-600">
              <span className="min-w-0 flex-1 truncate">
                Replying to {replyTo.author}: {replyTo.body ?? ''}
              </span>
              <button type="button" onClick={() => setReplyTo(null)} aria-label="Cancel reply">
                ×
              </button>
            </div>
          )}
          {(pending.length > 0 || uploading > 0) && (
            <div className="mb-1 flex flex-wrap gap-1">
              {pending.map((a) => (
                <span
                  key={a.id}
                  className="flex items-center gap-1 rounded bg-gray-100 px-1.5 py-0.5 text-[11px]"
                  data-testid="collab-pending-attachment"
                >
                  {a.originalName}
                  <button
                    type="button"
                    onClick={() => setPending((p) => p.filter((x) => x.id !== a.id))}
                    aria-label={`Remove ${a.originalName}`}
                  >
                    ×
                  </button>
                </span>
              ))}
              {uploading > 0 && <span className="text-[11px] text-gray-500">Uploading...</span>}
            </div>
          )}
          {mentionChoices.length > 0 && (
            <ul
              className="absolute bottom-full left-2 mb-1 rounded border border-gray-200 bg-white shadow"
              role="listbox"
              aria-label="Mention a group member"
            >
              {mentionChoices.map((m) => (
                <li key={m.id}>
                  <button
                    type="button"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => pickMention(m)}
                    className="block w-full px-2 py-1 text-left hover:bg-gray-100"
                  >
                    {m.name}
                  </button>
                </li>
              ))}
            </ul>
          )}
          <textarea
            ref={inputRef}
            value={text}
            onChange={(e) => onTextChange(e.target.value, e.target.selectionStart)}
            onPaste={onPaste}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                void send();
              }
            }}
            rows={2}
            placeholder="Message your group. Enter to send, Shift+Enter for a new line. **bold**, _italic_, @name"
            aria-label="Message your group"
            className="w-full resize-none rounded border border-gray-300 p-1.5"
          />
          <div className="mt-1 flex items-center gap-2">
            <input
              ref={fileRef}
              type="file"
              multiple
              className="hidden"
              aria-label="Attach files"
              accept=".png,.jpg,.jpeg,.gif,.webp,.pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.csv,.txt"
              onChange={(e) => {
                void addFiles([...(e.target.files ?? [])]);
                e.target.value = '';
              }}
            />
            <button
              type="button"
              onClick={() => fileRef.current?.click()}
              className="rounded border border-gray-300 px-2 py-0.5 hover:bg-gray-50"
            >
              Attach
            </button>
            <span className="text-[10px] text-gray-400">or paste or drop a file</span>
            <button
              type="button"
              onClick={() => void send()}
              disabled={(!text.trim() && !pending.length) || uploading > 0}
              className="ml-auto rounded bg-blue-600 px-3 py-0.5 text-white disabled:opacity-40"
            >
              Send
            </button>
          </div>
        </div>
      ) : (
        <p className="border-t border-gray-200 p-2 text-[11px] text-gray-500">
          Staff can read the chat but not post.
        </p>
      )}
    </div>
  );
}
