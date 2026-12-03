import type { ReactNode } from 'react';
import { api, ApiError } from '../../../lib/api';

/** Shapes returned by /api/collab chat, attachment and comment routes (Prompt 6). */
export interface Attachment {
  id: string;
  originalName: string;
  mime: string;
  sizeBytes: number;
  width: number | null;
  height: number | null;
  isImage: boolean;
  removed: boolean;
  pinned: boolean;
  uploadedBy: string;
  createdAt: string;
}
export interface ChatMessage {
  id: string;
  seq: string;
  clientId: string;
  userId: string;
  author: string;
  state: 'ok' | 'deleted' | 'removed';
  body: string | null;
  bodyFormat: string;
  mentions: string[];
  replyTo: { id: string; author: string; snippet: string | null } | null;
  attachments: Attachment[];
  reactions: Array<{ emoji: string; userIds: string[] }>;
  createdAt: string;
  editedAt: string | null;
}
export interface Member {
  id: string;
  name: string;
  you: boolean;
}
export const EMOJIS = ['👍', '❤️', '😂', '🎉', '🤔', '👀'] as const;

/** Staff-door actions, passed in by the staff route so the student bundle never carries staff paths. */
export interface StaffCollabActions {
  removeMessage: (groupId: string, messageId: string, reason: string) => Promise<unknown>;
  removeAttachment: (groupId: string, attachmentId: string, reason: string) => Promise<unknown>;
  listAiConversations: (
    groupId: string,
  ) => Promise<Array<{ userId: string; name: string; messages: import('./AiPanel').AiMessage[] }>>;
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

export function fileKind(a: Pick<Attachment, 'mime' | 'originalName'>): string {
  const ext = /\.([a-z0-9]+)$/i.exec(a.originalName)?.[1]?.toLowerCase() ?? '';
  if (a.mime === 'application/pdf') return 'PDF';
  if (['doc', 'docx'].includes(ext)) return 'Word';
  if (['xls', 'xlsx'].includes(ext)) return 'Excel';
  if (['ppt', 'pptx'].includes(ext)) return 'PowerPoint';
  if (ext === 'csv') return 'CSV';
  if (a.mime.startsWith('image/')) return 'Image';
  return 'Text';
}

/** Presigned link for an attachment (5 minutes), cached briefly per page. */
const urlCache = new Map<string, { url: string; at: number }>();
export async function attachmentUrl(id: string): Promise<string> {
  const hit = urlCache.get(id);
  if (hit && Date.now() - hit.at < 4 * 60_000) return hit.url;
  const r = await api.get<{ url: string }>(`/collab/attachments/${id}/download`);
  urlCache.set(id, { url: r.url, at: Date.now() });
  return r.url;
}

/** Multipart upload of one file to the group's attachments. */
export async function uploadAttachment(groupId: string, file: File): Promise<Attachment> {
  const form = new FormData();
  form.append('file', file);
  const sessionId = sessionStorage.getItem('ats_session_id');
  const res = await fetch(`/api/collab/groups/${groupId}/attachments`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${localStorage.getItem('token') ?? ''}`,
      ...(sessionId ? { 'X-Session-Id': sessionId } : {}),
    },
    body: form,
  });
  const body = (await res.json().catch(() => ({}))) as Attachment & { message?: string | string[] };
  if (!res.ok) {
    const msg = Array.isArray(body.message) ? body.message.join(' ') : body.message;
    throw new ApiError(res.status, msg ?? `Upload failed (${res.status})`);
  }
  return body;
}

const LINK = /https?:\/\/[^\s<>()]+[^\s<>().,;:!?'"]/g;

/**
 * Simple formatting without HTML: **bold**, _italic_, `code`, http(s) links
 * and @mentions of group members. Everything is rendered as React text, so a
 * message can never inject markup.
 */
export function renderChatText(body: string, mentionNames: string[]): ReactNode[] {
  const out: ReactNode[] = [];
  let key = 0;
  const names = [...mentionNames].sort((a, b) => b.length - a.length);
  const inline = (text: string): ReactNode[] => {
    const parts: ReactNode[] = [];
    const re = /(\*\*[^*\n]+\*\*|_[^_\n]+_|`[^`\n]+`)/g;
    let last = 0;
    for (let m = re.exec(text); m; m = re.exec(text)) {
      if (m.index > last) parts.push(...linksAndMentions(text.slice(last, m.index)));
      const tok = m[0];
      if (tok.startsWith('**')) parts.push(<strong key={key++}>{tok.slice(2, -2)}</strong>);
      else if (tok.startsWith('`'))
        parts.push(
          <code key={key++} className="rounded bg-gray-100 px-1 text-[11px]">
            {tok.slice(1, -1)}
          </code>,
        );
      else parts.push(<em key={key++}>{tok.slice(1, -1)}</em>);
      last = m.index + tok.length;
    }
    if (last < text.length) parts.push(...linksAndMentions(text.slice(last)));
    return parts;
  };
  const linksAndMentions = (text: string): ReactNode[] => {
    const parts: ReactNode[] = [];
    let last = 0;
    for (const m of text.matchAll(LINK)) {
      if (m.index! > last) parts.push(...mentions(text.slice(last, m.index)));
      parts.push(
        <a
          key={key++}
          href={m[0]}
          target="_blank"
          rel="noopener noreferrer"
          className="text-blue-700 underline"
        >
          {m[0]}
        </a>,
      );
      last = m.index! + m[0].length;
    }
    if (last < text.length) parts.push(...mentions(text.slice(last)));
    return parts;
  };
  const mentions = (text: string): ReactNode[] => {
    if (!names.length) return [text];
    const parts: ReactNode[] = [];
    let rest = text;
    while (rest) {
      let best: { i: number; name: string } | null = null;
      for (const n of names) {
        const i = rest.indexOf(`@${n}`);
        if (i >= 0 && (!best || i < best.i)) best = { i, name: n };
      }
      if (!best) {
        parts.push(rest);
        break;
      }
      if (best.i > 0) parts.push(rest.slice(0, best.i));
      parts.push(
        <span key={key++} className="rounded bg-blue-50 px-0.5 font-medium text-blue-800">
          @{best.name}
        </span>,
      );
      rest = rest.slice(best.i + best.name.length + 1);
    }
    return parts;
  };
  body.split('\n').forEach((line, i) => {
    if (i > 0) out.push(<br key={key++} />);
    out.push(...inline(line));
  });
  return out;
}
