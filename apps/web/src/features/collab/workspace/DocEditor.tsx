import { useEffect, useRef, useState, type ClipboardEvent } from 'react';
import type { EditorState } from '@tiptap/pm/state';
import { EditorContent, Mark, useEditor, type Editor } from '@tiptap/react';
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
import { authorsInView, clientsInView } from './viewportCapture';
import { lastInputAt, T_IDLE_MS } from '../../../lib/capture/activeTime';
import { counts, formattingExtensions, pageGeometry } from './docFormatting';
import { setPageGeometry } from './docPages';
import DocToolbar from './DocToolbar';
import { uploadAttachment } from './chatModel';
import { readClip } from './chartClipboard';
import {
  SIZES,
  SNAPSHOT_ORIGIN,
  SheetChartNode,
  sameChart,
  snapshots,
  writeSnapshot,
  type ChartContext,
  type ChartNodeAttrs,
} from './linkedChart';

/** COLLAB_DOC_VIEWPORT cadence while reading (DESIGN.md section 7). */
const VIEWPORT_MS = 5_000;
import {
  AI_INSERT_META,
  AiSource,
  CollabImage,
  CommentHighlights,
  PasteCapture,
  PasteChips,
  anchorAt,
  pastesKey,
  positionAnchor,
  type PasteChipData,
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
  /** Source chips under pasted blocks (Prompt 8). */
  setPastes: (
    pastes: PasteChipData[],
    meId: string,
    onAddSource: (pasteId: string) => void,
  ) => void;
  /**
   * Bring the saved copies of linked spreadsheet charts up to date (before
   * the document is submitted). Resolves with how many were updated.
   */
  refreshLinkedCharts: () => Promise<number>;
}

export interface PastePayload {
  text: string;
  html: string;
  marker: unknown;
  startRel: string | null;
  endRel: string | null;
}

export interface DocEditorProps {
  /** Called with the editor's API once ready (null when it closes). */
  onReady?: (api: DocEditorApi | null) => void;
  /** The member pressed "Comment" with text selected. */
  onCommentRequest?: (anchor: CommentAnchor) => void;
  /** A paste of 20+ characters, reported after it happened (Prompt 8 paste sources). */
  onPaste?: (p: PastePayload) => void;
  documentId: string;
  groupId: string;
  courseId: string;
  projectId?: string;
  access: 'write' | 'read';
  me: { id: string; name: string };
  /** Group members, to turn authors in view into user ids (Prompt 9). */
  members?: Array<{ id: string; name: string }>;
  /** Document title (print, download). */
  title?: string;
  /** "Open spreadsheet" on a linked chart. */
  onOpenSheet?: (sheetDocId: string, chartId: string) => void;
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
  members,
  conn,
  onReady,
  onCommentRequest,
  onPaste,
  onOpenSheet,
  title = 'Document',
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

  // Paste sources: what was on the clipboard, then (after the paste) its range.
  const pasteRef = useRef(onPaste);
  pasteRef.current = onPaste;
  const pending = useRef<Omit<PastePayload, 'startRel' | 'endRel'> | null>(null);
  const onRange = useRef<((from: number, to: number, state: EditorState) => void) | null>(null);
  onRange.current = (from, to, state) => {
    const p = pending.current;
    pending.current = null;
    if (!p || !pasteRef.current) return;
    pasteRef.current({
      ...p,
      startRel: anchorAt(state, from, 'right'),
      endRel: anchorAt(state, to, 'left'),
    });
  };
  // Linked spreadsheet charts (linkedChart.ts): what their views need.
  const editorRef = useRef<Editor | null>(null);
  const chartCtx = useRef<ChartContext>({
    ydoc,
    canEdit: () => false,
    me,
    groupId,
  }).current;
  chartCtx.ydoc = ydoc;
  chartCtx.me = me;
  chartCtx.groupId = groupId;
  chartCtx.canEdit = () => !!editorRef.current?.isEditable && !editorRef.current.isDestroyed;
  chartCtx.openSheet = onOpenSheet;
  chartCtx.changed = (change, a) =>
    track('COLLAB_DOC_CHART_CHANGED', {
      courseId,
      metadata: {
        documentId,
        groupId,
        projectId,
        sheetDocumentId: a.sheetDocId,
        chartId: a.chartId,
        change,
        linked: a.linked,
      },
    });

  const editor = useEditor(
    {
      editable: access === 'write',
      editorProps: {
        handlePaste: (view, event) => {
          const data = event.clipboardData;
          // A chart copied from a group spreadsheet: pasted as a linked chart.
          const clip = readClip(data);
          if (clip) {
            if (!view.editable) return true;
            const type = view.state.schema.nodes.sheetChart;
            if (!type) return false;
            const linkId = crypto.randomUUID();
            const near = (Object.values(SIZES) as number[]).reduce((a, b) =>
              Math.abs(b - clip.w) < Math.abs(a - clip.w) ? b : a,
            );
            const attrs: ChartNodeAttrs = {
              linkId,
              sheetDocId: clip.sheetDocId,
              chartId: clip.chartId,
              groupId: clip.groupId,
              // Another group's spreadsheet cannot be opened here: kept as it is.
              linked: clip.groupId === chartCtx.groupId,
              width: near,
              ratio: Math.min(1.2, Math.max(0.3, clip.h / Math.max(1, clip.w))),
              title: clip.look.title || 'Chart',
            };
            writeSnapshot(ydoc, linkId, {
              look: clip.look,
              data: clip.data,
              sheetTitle: clip.sheetTitle,
              at: Date.now(),
              by: chartCtx.me.id,
            });
            view.dispatch(view.state.tr.replaceSelectionWith(type.create(attrs)).scrollIntoView());
            chartCtx.changed?.('pasted', attrs);
            pending.current = null;
            return true;
          }
          const text = data?.getData('text/plain') ?? '';
          pending.current = null;
          if (data && text.trim().length >= 20 && view.editable) {
            let marker: unknown = null;
            try {
              const raw = data.getData('application/x-gals-source');
              marker = raw ? JSON.parse(raw) : null;
            } catch {
              marker = null;
            }
            pending.current = {
              text,
              html: (data.getData('text/html') ?? '').slice(0, 200_000),
              marker,
            };
          }
          return false; // the paste itself carries on as normal
        },
      },
      extensions: [
        StarterKit.configure({
          undoRedo: false,
          link: { openOnClick: false, autolink: true, protocols: ['http', 'https', 'mailto'] },
        }),
        ...formattingExtensions(),
        YChange,
        CollabImage,
        SheetChartNode.configure({ ctx: chartCtx }),
        CommentHighlights,
        AiSource,
        PasteChips,
        PasteCapture.configure({ onRange }),
        Collaboration.configure({
          document: ydoc,
          ySyncOptions: { permanentUserData: pud, colors: COLLAB_COLORS },
        }),
        CollaborationCaret.configure({ provider, user: { name: me.name, color: myColor.dark } }),
      ],
    },
    [ydoc],
  );
  editorRef.current = editor;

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
      if (tr.local && tr.origin !== 'server-fallback' && tr.origin !== SNAPSHOT_ORIGIN)
        addTransaction(win, tr, own);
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

  // Capture: whose text is in view, every 5 s while reading (Prompt 9). Only
  // while the tab is visible and focused and the learner gave input in the
  // last 120 s (the lesson idle rule), so an untouched tab never keeps a
  // session open. Not while an earlier version is shown.
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const membersRef = useRef(members ?? []);
  membersRef.current = members ?? [];
  const viewingRef = useRef(false);
  viewingRef.current = !!viewing;
  useEffect(() => {
    if (!editor) return;
    const fragment = ydoc.getXmlFragment('default');
    let last = Date.now();
    const timer = window.setInterval(() => {
      const now = Date.now();
      const windowMs = now - last;
      last = now;
      const input = lastInputAt();
      if (document.hidden || !document.hasFocus() || input == null || now - input >= T_IDLE_MS)
        return;
      const container = scrollRef.current;
      if (!container || editor.isDestroyed || viewingRef.current) return;
      try {
        const { byClient, blocks } = clientsInView(editor.view, fragment, container);
        if (!blocks) return;
        const { authors, own, others } = authorsInView(
          byClient,
          (c) => (c === ydoc.clientID ? me.name : pud.getUserByClientId(c)),
          membersRef.current,
          me.id,
        );
        track('COLLAB_DOC_VIEWPORT', {
          courseId,
          metadata: {
            documentId,
            groupId,
            projectId,
            authorsInView: authors,
            ownCharsInView: own,
            othersCharsInView: others,
            blocksInView: blocks,
            windowMs,
          },
        });
      } catch {
        // capture never blocks the learner
      }
    }, VIEWPORT_MS);
    return () => window.clearInterval(timer);
  }, [editor, ydoc, pud, documentId, groupId, courseId, projectId, me.id, me.name, track]);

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
      setPastes: (pastes, meId, onAddSource) => {
        if (editor.isDestroyed) return;
        editor.view.dispatch(editor.state.tr.setMeta(pastesKey, { pastes, meId, onAddSource }));
      },
      refreshLinkedCharts: async () => {
        const { currentState } = await import('./linkedSheets');
        if (editor.isDestroyed || !editor.isEditable) return 0;
        const map = snapshots(ydoc);
        let n = 0;
        editor.state.doc.descendants((node) => {
          if (node.type.name !== 'sheetChart') return true;
          const a = node.attrs as ChartNodeAttrs;
          const live = a.linked ? currentState(a.sheetDocId, a.chartId) : undefined;
          const snap = map.get(a.linkId);
          if (live?.status === 'live' && !sameChart(snap, live.look, live.data)) {
            writeSnapshot(ydoc, a.linkId, {
              look: live.look,
              data: live.data,
              sheetTitle: snap?.sheetTitle ?? '',
              at: Date.now(),
              by: me.id,
            });
            n++;
          }
          return false;
        });
        return n;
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
  }, [editor, onReady, documentId, ydoc, me.id]);

  // Pages (A4 proportions) as wide as the panel allows, up to a real A4 width.
  const lastWidth = useRef(0);
  useEffect(() => {
    const el = scrollRef.current;
    if (!editor || !el) return;
    const fit = () => {
      const g = pageGeometry(el.clientWidth - 32);
      if (Math.abs(g.width - lastWidth.current) < 4) return;
      lastWidth.current = g.width;
      setPageGeometry(editor, g);
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, [editor]);

  // Word count for the status line, refreshed at most once a second.
  const [wordCount, setWordCount] = useState({ words: 0, characters: 0 });
  useEffect(() => {
    if (!editor) return;
    let timer = 0;
    const update = () => {
      if (timer) return;
      timer = window.setTimeout(() => {
        timer = 0;
        setWordCount(counts(editor));
      }, 1000);
    };
    setWordCount(counts(editor));
    editor.on('update', update);
    return () => {
      editor.off('update', update);
      window.clearTimeout(timer);
    };
  }, [editor]);

  const insertImageFile = async (file: File) => {
    if (!editor) return;
    const a = await uploadAttachment(groupId, file);
    editor
      .chain()
      .focus()
      .insertContent({ type: 'collabImage', attrs: { attachmentId: a.id, alt: a.originalName } })
      .run();
  };

  // Copies from this document carry a GALS marker, so a paste into another
  // document of the group shows where it came from (Prompt 8).
  const markCopy = (e: ClipboardEvent<HTMLDivElement>) => {
    try {
      const marker = JSON.stringify({ kind: 'document', id: documentId, groupId });
      const html = e.clipboardData.getData('text/html');
      e.clipboardData.setData('application/x-gals-source', marker);
      if (html) e.clipboardData.setData('text/html', `<!--gals-source:${marker}-->${html}`);
    } catch {
      // the copy itself is unaffected
    }
  };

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
        <span className="ml-auto text-gray-500" data-testid="collab-word-count">
          {wordCount.words} {wordCount.words === 1 ? 'word' : 'words'}
        </span>
      </div>

      <style>
        {'.collab-authorship .collab-ai-text{border-bottom:1px dashed #7c3aed;background:rgba(124,58,237,.06)}' +
          '.collab-paste-chip{display:flex;gap:8px;margin:-6px 0 10px;font-size:11px;color:#6b7280;user-select:none}' +
          '.collab-paste-chip a{color:#4b5563;text-decoration:underline}' +
          '.collab-paste-chip button{color:#2563eb}' +
          // Teammates' carets: a thin line with a small name tag above it. Without
          // these rules the tag is a block element: a full-width bar that pushes
          // the text down and moves lines while people click.
          '.collaboration-carets__caret{border-left:1px solid;border-right:1px solid;margin-left:-1px;margin-right:-1px;pointer-events:none;position:relative;word-break:normal}' +
          '.collaboration-carets__label{position:absolute;top:-1.35em;left:-1px;border-radius:3px 3px 3px 0;color:#fff;font-size:11px;font-weight:600;line-height:normal;padding:1px 4px;white-space:nowrap;user-select:none;pointer-events:none}' +
          // Pages: white sheets on grey, Google Docs style (gaps and page numbers are widgets from docPages.ts).
          '.collab-pages .ProseMirror{background:#fff;box-shadow:0 1px 3px rgba(0,0,0,.18);margin:0 auto;outline:none;color:#111}' +
          '.collab-page-gap-band{background:#f3f4f6;box-shadow:inset 0 3px 3px -3px rgba(0,0,0,.18),inset 0 -3px 3px -3px rgba(0,0,0,.18)}' +
          '.collab-page-number{color:#9ca3af;font-size:11px}' +
          '.collab-page-break{position:relative;border-top:1px dashed #9ca3af;margin:18px 0;height:0}' +
          ".collab-page-break::after{content:'Page break';position:absolute;top:-9px;left:50%;transform:translateX(-50%);background:#fff;padding:0 6px;font-size:10px;color:#6b7280}" +
          '.collab-find-match{background:#fef08a}.collab-find-current{background:#fb923c;color:#fff}' +
          '.collab-pages table{border-collapse:collapse;width:100%;margin:8px 0;table-layout:fixed}' +
          '.collab-pages td,.collab-pages th{border:1px solid #d1d5db;padding:4px 6px;vertical-align:top;position:relative}' +
          '.collab-pages th{background:#f3f4f6;font-weight:600}' +
          '.collab-pages td>p,.collab-pages th>p{margin:0}' +
          '.collab-pages .selectedCell::after{content:"";position:absolute;inset:0;background:rgba(59,130,246,.15);pointer-events:none}' +
          '.collab-pages ul[data-type=taskList]{list-style:none;padding-left:0}' +
          '.collab-pages ul[data-type=taskList] li{display:flex;gap:6px;align-items:flex-start}' +
          '.collab-pages ul[data-type=taskList] li>label{margin-top:2px}' +
          '.collab-pages ul[data-type=taskList] li>div{flex:1}' +
          '.collab-pages a{color:#2563eb;text-decoration:underline}'}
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

      <DocToolbar
        editor={editor}
        editable={
          access === 'write' &&
          (status === 'live' || status === 'offline' || status === 'connecting') &&
          !authorship &&
          !viewing
        }
        title={title}
        onImageFile={access === 'write' ? insertImageFile : undefined}
      />

      <div className="flex min-h-0 flex-1">
        <div
          ref={scrollRef}
          className="collab-pages min-h-0 flex-1 overflow-auto bg-gray-100 px-4 py-4"
          data-replay-region={`collab-editor:${documentId}`}
          data-replay-mask="editor"
          onCopy={markCopy}
          onCut={markCopy}
        >
          <EditorContent
            editor={editor}
            className={`prose prose-sm mx-auto max-w-none focus:outline-none ${authorship ? 'collab-authorship' : ''}`}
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
