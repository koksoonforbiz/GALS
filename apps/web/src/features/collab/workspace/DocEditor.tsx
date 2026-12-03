import { useEffect, useRef, useState } from 'react';
import { EditorContent, Mark, useEditor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import Collaboration from '@tiptap/extension-collaboration';
import CollaborationCaret from '@tiptap/extension-collaboration-caret';
import { HocuspocusProvider } from '@hocuspocus/provider';
import { IndexeddbPersistence } from 'y-indexeddb';
import { ySyncPluginKey, yXmlFragmentToProseMirrorRootNode } from '@tiptap/y-tiptap';
import * as Y from 'yjs';
import { api } from '../../../lib/api';
import { useActivityLog } from '../../../lib/activity-log';
import { COLLAB_COLORS, colorFor } from './collabColors';
import { addTransaction, emptyWindow, hasEdits } from './editCapture';
import {
  AI_INSERT_META,
  AiSource,
  CollabImage,
  CommentHighlights,
  positionAnchor,
  commentsKey,
  selectionAnchor,
  threadRange,
  type AnchoredThread,
} from './editorExtensions';

/**
 * Live shared document (Prompt 4): Tiptap bound to Yjs through Hocuspocus
 * (/collab/doc), with live cursors, presence, an authorship view, version
 * history and offline editing (y-indexeddb).
 *
 * Connection rules:
 *  - online and connected: live editing;
 *  - offline (browser has no network): editing continues, kept on this
 *    computer, merged when the connection comes back;
 *  - online but the live service cannot be reached: read-only view of the
 *    latest saved version, with a friendly message, until it reconnects.
 */

/** Mark the sync plugin uses to colour text by author in snapshot views. */
const YChange = Mark.create({
  name: 'ychange',
  inclusive: false,
  addAttributes() {
    return { user: { default: null }, type: { default: null }, color: { default: null } };
  },
  parseHTML() {
    return [{ tag: 'ychange' }];
  },
  renderHTML({ mark }: { mark: { attrs: Record<string, unknown> } }) {
    const color = mark.attrs.color as { light?: string } | null;
    const removed = mark.attrs.type === 'removed';
    return [
      'ychange',
      {
        'data-user': mark.attrs.user ?? '',
        title: mark.attrs.user ? `Written by ${mark.attrs.user}` : '',
        style: `background-color: ${color?.light ?? 'transparent'};${removed ? ' text-decoration: line-through;' : ''}`,
      },
      0,
    ];
  },
});

type Status = 'connecting' | 'live' | 'offline' | 'paused';
interface Peer {
  clientId: number;
  name: string;
  color: string;
}
interface Version {
  id: string;
  createdAt: string;
  reason: string;
}

export interface CommentAnchor {
  anchorStart: string;
  anchorEnd: string;
  quote: string;
}

/** What the side panels may ask of the open document (Prompt 6). */
export interface DocEditorApi {
  documentId: string;
  selectionAnchor: () => CommentAnchor | null;
  setThreads: (threads: AnchoredThread[], active: string | null) => void;
  focusThread: (t: AnchoredThread) => boolean;
  insertImage: (attachmentId: string, alt: string) => boolean;
  /** Insert an AI reply at the cursor, marked as AI text; returns the position anchor, or null. */
  insertAiText: (
    text: string,
    mark: { turnId: string; by: string },
  ) => { positionRel: string | null } | null;
}

export interface DocEditorProps {
  /** Called with the editor's API once ready (null when it closes). */
  onReady?: (api: DocEditorApi | null) => void;
  /** The member pressed "Comment" with text selected. */
  onCommentRequest?: (anchor: CommentAnchor) => void;
  /** Text pasted into the document (for AI paste matching), with its position anchor. */
  onPasteText?: (text: string, positionRel: string | null) => void;
  documentId: string;
  groupId: string;
  courseId: string;
  projectId?: string;
  access: 'write' | 'read';
  me: { id: string; name: string };
}

function wsUrl(): string {
  const proto = window.location.protocol === 'https:' ? 'wss' : 'ws';
  return `${proto}://${window.location.host}/collab/doc`;
}

function fromBase64(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

interface Conn {
  ydoc: Y.Doc;
  provider: HocuspocusProvider;
  pud: Y.PermanentUserData;
}

/**
 * Creates the Y.Doc, local store and live connection inside an effect (not
 * useMemo), so React's development double-mount cannot leave the editor with
 * a destroyed connection. gc off so history and authorship stay available.
 */
export default function DocEditor(props: DocEditorProps) {
  const { documentId, me } = props;
  const [conn, setConn] = useState<Conn | null>(null);
  useEffect(() => {
    const ydoc = new Y.Doc({ gc: false });
    const store = new IndexeddbPersistence(`gals-collab-${documentId}`, ydoc);
    const pud = new Y.PermanentUserData(ydoc);
    pud.setUserMapping(ydoc, ydoc.clientID, me.name);
    const provider = new HocuspocusProvider({
      url: wsUrl(),
      name: `doc:${documentId}`,
      document: ydoc,
      token: async () =>
        (await api.post<{ token: string }>(`/collab/documents/${documentId}/ticket`)).token,
    });
    setConn({ ydoc, provider, pud });
    return () => {
      provider.destroy();
      void store.destroy();
      ydoc.destroy();
      setConn(null);
    };
  }, [documentId, me.name]);
  if (!conn) return <div className="p-6 text-sm text-gray-500">Opening the document...</div>;
  return <DocEditorLive key={conn.ydoc.guid} {...props} conn={conn} />;
}

function DocEditorLive({
  documentId,
  groupId,
  courseId,
  projectId,
  access,
  me,
  conn,
  onReady,
  onCommentRequest,
  onPasteText,
}: DocEditorProps & { conn: Conn }) {
  const { ydoc, provider, pud } = conn;
  const { track } = useActivityLog();
  const [status, setStatus] = useState<Status>('connecting');
  const [unsynced, setUnsynced] = useState(0);
  const [peers, setPeers] = useState<Peer[]>([]);
  const [authorship, setAuthorship] = useState(false);
  const [versions, setVersions] = useState<Version[] | null>(null);
  const [viewing, setViewing] = useState<{ id: string; doc: Y.Doc; createdAt: string } | null>(
    null,
  );
  const myColor = colorFor(me.id);

  const pasteRef = useRef(onPasteText);
  pasteRef.current = onPasteText;
  const editor = useEditor(
    {
      editable: access === 'write',
      editorProps: {
        handlePaste: (view, event) => {
          const text = event.clipboardData?.getData('text/plain') ?? '';
          if (text.trim().length >= 40 && view.editable && pasteRef.current) {
            pasteRef.current(text, positionAnchor(view.state, view.state.selection.from));
          }
          return false; // the paste itself carries on as normal
        },
      },
      extensions: [
        StarterKit.configure({ undoRedo: false }),
        YChange,
        CollabImage,
        CommentHighlights,
        AiSource,
        Collaboration.configure({
          document: ydoc,
          ySyncOptions: { permanentUserData: pud, colors: COLLAB_COLORS },
        }),
        CollaborationCaret.configure({ provider, user: { name: me.name, color: myColor.dark } }),
      ],
    },
    [ydoc],
  );

  // Connection status, presence and the read-only fallback.
  const pausedTimer = useRef<number | null>(null);
  useEffect(() => {
    const onStatus = ({ status: s }: { status: string }) => {
      if (s === 'connected') {
        if (pausedTimer.current) window.clearTimeout(pausedTimer.current);
        setStatus('live');
      } else if (!navigator.onLine) {
        setStatus('offline');
      } else if (!pausedTimer.current) {
        pausedTimer.current = window.setTimeout(async () => {
          pausedTimer.current = null;
          if (provider.configuration.websocketProvider.status === 'connected') return;
          setStatus('paused');
          try {
            const s2 = await api.get<{ state: string }>(`/collab/documents/${documentId}/state`);
            if (s2.state) Y.applyUpdate(ydoc, fromBase64(s2.state), 'server-fallback');
          } catch {
            // nothing saved yet, or the API is unreachable too
          }
        }, 8_000);
      }
    };
    const onAwareness = () => {
      const list: Peer[] = [];
      provider.awareness?.getStates().forEach((st, clientId) => {
        const u = (st as { user?: { name?: string; color?: string } }).user;
        if (u?.name) list.push({ clientId, name: u.name, color: u.color ?? '#999' });
      });
      setPeers(list);
    };
    const onUnsynced = ({ number }: { number: number }) => setUnsynced(number);
    const goOffline = () => setStatus('offline');
    provider.on('status', onStatus);
    provider.on('unsyncedChanges', onUnsynced);
    provider.awareness?.on('change', onAwareness);
    window.addEventListener('offline', goOffline);
    return () => {
      provider.off('status', onStatus);
      provider.off('unsyncedChanges', onUnsynced);
      provider.awareness?.off('change', onAwareness);
      window.removeEventListener('offline', goOffline);
      if (pausedTimer.current) window.clearTimeout(pausedTimer.current);
    };
  }, [provider, ydoc, documentId]);

  // Editable only while live or offline (never while paused or viewing history).
  useEffect(() => {
    if (!editor) return;
    editor.setEditable(
      access === 'write' &&
        (status === 'live' || status === 'offline' || status === 'connecting') &&
        !authorship &&
        !viewing,
    );
  }, [editor, access, status, authorship, viewing]);

  // Capture: document opened; editing summaries every 10 s (counts only).
  useEffect(() => {
    track('COLLAB_DOC_OPENED', { courseId, metadata: { documentId, groupId, projectId, access } });
    let win = emptyWindow();
    const own = new Set<number>([ydoc.clientID]);
    const onTr = (tr: Y.Transaction) => {
      if (tr.local && tr.origin !== 'server-fallback') addTransaction(win, tr, own);
    };
    ydoc.on('afterTransaction', onTr);
    const timer = window.setInterval(() => {
      if (!hasEdits(win)) return;
      const w = win;
      win = emptyWindow();
      track('COLLAB_DOC_EDIT_BATCH', {
        courseId,
        metadata: {
          documentId,
          groupId,
          projectId,
          charsInserted: w.charsInserted,
          charsDeleted: w.charsDeleted,
          ownCharsDeleted: w.ownCharsDeleted,
          othersCharsDeleted: w.othersCharsDeleted,
          blocksTouched: w.blocksTouched,
          windowMs: Date.now() - w.startedAt,
        },
      });
    }, 10_000);
    return () => {
      ydoc.off('afterTransaction', onTr);
      window.clearInterval(timer);
    };
  }, [ydoc, documentId, groupId, courseId, projectId, access, track]);

  const binding = () => (editor ? ySyncPluginKey.getState(editor.state)?.binding : null);

  // The API the comments and chat panels use.
  const [hint, setHint] = useState<string | null>(null);
  useEffect(() => {
    if (!editor || !onReady) return;
    onReady({
      documentId,
      selectionAnchor: () => selectionAnchor(editor),
      setThreads: (threads, active) => {
        if (editor.isDestroyed) return;
        editor.view.dispatch(editor.state.tr.setMeta(commentsKey, { threads, active }));
      },
      focusThread: (t) => {
        const r = threadRange(editor.state, t);
        if (!r) return false;
        editor.commands.setTextSelection(r);
        editor.commands.scrollIntoView();
        return true;
      },
      insertAiText: (text, mark) => {
        if (!editor.isEditable) return null;
        const positionRel = positionAnchor(editor.state, editor.state.selection.from);
        const paragraphs = text
          .split(/\n+/)
          .map((p) => p.trim())
          .filter(Boolean)
          .map((p) => ({
            type: 'paragraph',
            content: [{ type: 'text', text: p, marks: [{ type: 'aiSource', attrs: mark }] }],
          }));
        if (!paragraphs.length) return null;
        const ok = editor
          .chain()
          .focus()
          .command(({ tr }) => {
            tr.setMeta(AI_INSERT_META, true);
            return true;
          })
          .insertContent(paragraphs)
          .run();
        return ok ? { positionRel } : null;
      },
      insertImage: (attachmentId, alt) => {
        if (!editor.isEditable) return false;
        return editor
          .chain()
          .focus()
          .insertContent({ type: 'collabImage', attrs: { attachmentId, alt } })
          .run();
      },
    });
    return () => onReady(null);
  }, [editor, onReady, documentId]);

  const requestComment = () => {
    if (!editor || !onCommentRequest) return;
    const a = selectionAnchor(editor);
    if (!a) {
      setHint('Select some text in the document first, then press Comment.');
      window.setTimeout(() => setHint(null), 4000);
      return;
    }
    onCommentRequest(a);
  };

  const toggleAuthorship = () => {
    const b = binding();
    if (!b) return;
    if (authorship) {
      b.unrenderSnapshot();
      setAuthorship(false);
    } else {
      setViewing(null);
      b.renderSnapshot(Y.snapshot(ydoc), Y.emptySnapshot);
      setAuthorship(true);
    }
  };

  const openHistory = async () => {
    const r = await api.get<{ versions: Version[] }>(`/collab/documents/${documentId}/versions`);
    setVersions(r.versions);
  };

  const viewVersion = async (v: Version) => {
    const b = binding();
    if (!b) return;
    const r = await api.get<{ state: string }>(`/collab/documents/${documentId}/versions/${v.id}`);
    const old = new Y.Doc({ gc: false });
    Y.applyUpdate(old, fromBase64(r.state));
    const snap = Y.snapshot(old);
    if (authorship) setAuthorship(false);
    b.renderSnapshot(snap, snap);
    setViewing({ id: v.id, doc: old, createdAt: v.createdAt });
    track('COLLAB_DOC_VERSION_VIEWED', {
      courseId,
      metadata: { documentId, snapshotId: v.id, groupId },
    });
  };

  const closeVersion = () => {
    binding()?.unrenderSnapshot();
    setViewing(null);
  };

  const restoreVersion = () => {
    if (!viewing || !editor) return;
    const json = yXmlFragmentToProseMirrorRootNode(
      viewing.doc.getXmlFragment('default'),
      editor.schema,
    ).toJSON();
    binding()?.unrenderSnapshot();
    setViewing(null);
    // Restoring is ordinary editing by this member, so it is logged like any edit.
    editor.setEditable(true);
    editor.commands.setContent(json);
    track('COLLAB_DOC_RESTORED', {
      courseId,
      metadata: { documentId, snapshotId: viewing.id, groupId },
    });
  };

  const statusText: Record<Status, string> = {
    connecting: 'Connecting...',
    live: unsynced > 0 ? 'Saving...' : 'All changes saved',
    offline:
      'You are offline. Your changes are kept on this computer and will be shared when you reconnect.',
    paused:
      "Live editing is paused. You are seeing your group's latest saved version. We will reconnect automatically.",
  };

  return (
    <div
      className="flex h-full min-h-0 flex-col"
      data-testid="collab-doc-editor"
      data-doc-status={status}
    >
      <div className="flex flex-wrap items-center gap-2 border-b border-gray-200 px-3 py-2 text-xs">
        <span
          className={`rounded px-2 py-0.5 ${
            status === 'live'
              ? 'bg-green-50 text-green-700'
              : status === 'connecting'
                ? 'bg-gray-100 text-gray-600'
                : 'bg-amber-50 text-amber-800'
          }`}
          data-testid="collab-doc-status"
        >
          {statusText[status]}
        </span>
        <div className="ml-auto flex items-center gap-1" data-testid="collab-presence">
          {peers.map((p) => (
            <span
              key={p.clientId}
              title={p.name}
              className="inline-flex h-6 w-6 items-center justify-center rounded-full text-[10px] font-semibold text-white"
              style={{ backgroundColor: p.color }}
            >
              {p.name.slice(0, 2).toUpperCase()}
            </span>
          ))}
        </div>
        {access === 'write' && onCommentRequest && !viewing && !authorship && (
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={requestComment}
            className="rounded border border-gray-300 px-2 py-0.5 hover:bg-gray-50"
            data-testid="collab-comment-button"
          >
            Comment
          </button>
        )}
        <button
          type="button"
          onClick={toggleAuthorship}
          className="rounded border border-gray-300 px-2 py-0.5 hover:bg-gray-50"
          aria-pressed={authorship}
        >
          {authorship ? 'Hide authorship' : 'Show authorship'}
        </button>
        <button
          type="button"
          onClick={() => void openHistory()}
          className="rounded border border-gray-300 px-2 py-0.5 hover:bg-gray-50"
        >
          Version history
        </button>
      </div>

      <style>
        {
          '.collab-authorship .collab-ai-text{border-bottom:1px dashed #7c3aed;background:rgba(124,58,237,.06)}'
        }
      </style>
      {hint && (
        <div className="border-b border-amber-200 bg-amber-50 px-3 py-1 text-xs text-amber-800">
          {hint}
        </div>
      )}
      {viewing && (
        <div className="flex items-center gap-2 border-b border-blue-200 bg-blue-50 px-3 py-1.5 text-xs text-blue-900">
          Viewing the version from {new Date(viewing.createdAt).toLocaleString()} (read only).
          {access === 'write' && (
            <button
              type="button"
              onClick={restoreVersion}
              className="rounded bg-blue-600 px-2 py-0.5 text-white"
            >
              Restore this version
            </button>
          )}
          <button
            type="button"
            onClick={closeVersion}
            className="rounded border border-blue-300 px-2 py-0.5"
          >
            Back to the live document
          </button>
        </div>
      )}

      <div className="flex min-h-0 flex-1">
        <div
          className="min-h-0 flex-1 overflow-y-auto px-6 py-4"
          data-replay-region={`collab-editor:${documentId}`}
        >
          <EditorContent
            editor={editor}
            className={`prose prose-sm max-w-none focus:outline-none ${authorship ? 'collab-authorship' : ''}`}
          />
        </div>
        {versions && (
          <aside className="w-60 shrink-0 overflow-y-auto border-l border-gray-200 p-3 text-xs">
            <div className="mb-2 flex items-center justify-between">
              <span className="font-semibold text-gray-800">Versions</span>
              <button
                type="button"
                onClick={() => setVersions(null)}
                className="text-gray-500 hover:text-gray-800"
              >
                Close
              </button>
            </div>
            {versions.length === 0 ? (
              <p className="text-gray-500">
                No saved versions yet. Versions are saved automatically as your group writes.
              </p>
            ) : (
              <ul className="space-y-1">
                {versions.map((v) => (
                  <li key={v.id}>
                    <button
                      type="button"
                      onClick={() => void viewVersion(v)}
                      className="w-full rounded px-1 py-0.5 text-left hover:bg-gray-100"
                    >
                      {new Date(v.createdAt).toLocaleString()}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </aside>
        )}
      </div>
    </div>
  );
}
