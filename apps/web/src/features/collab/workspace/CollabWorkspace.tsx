import { Suspense, lazy, useCallback, useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api, ApiError } from '../../../lib/api';
import { useAuth } from '../../../contexts/AuthContext';
import { useActivityLog } from '../../../lib/activity-log';
import BriefView from '../BriefView';
import DocEditor, { type CommentAnchor, type DocEditorApi } from './DocEditor';
import ResourceViewer, { type WorkspaceResource } from './ResourceViewer';
import { downloadSubmission } from './submissionDownload';
import ChatPanel from './ChatPanel';
import AiPanel, { AiStaffView } from './AiPanel';
import CommentsPanel from './CommentsPanel';
import SourcesPanel, { AddSourceDialog } from './SourcesPanel';
import GroupPrompts from './GroupPrompts';
import type { ImportTable } from './SheetEditor';

// The spreadsheet library is large: its own lazy chunk, loaded when a spreadsheet opens.
const SheetEditor = lazy(() => import('./SheetEditor'));
import type { PastePayload } from './DocEditor';
import type { PasteChipData } from './editorExtensions';
import { useRealtimeEvent } from './realtime';
import { useGroupRealtime } from './realtime';
import type { Attachment, StaffCollabActions } from './chatModel';
import { requestReplaySnapshot } from '../../../lib/recording/captureOverrides';

/** How often the document tabs are checked for teammates' new documents (fallback for the live channel). */
const DOC_LIST_REFRESH_MS = 30_000;

/** Course capture settings (Prompt 9); null when they could not be loaded (today's defaults). */
export interface CaptureSettings {
  webcamKbps: number | null;
  snapshotMode: 'default' | 'lean';
}

/**
 * Group workspace (Prompts 4 and 5). Three panels like the lesson page:
 *   left:   project brief, milestones (status, submit), resources and
 *           datasets, Sources (Prompt 8);
 *   centre: document tabs and the live editor;
 *   right:  Group chat and Comments (Prompt 6), My AI assistant (Prompt 7).
 * Panels collapse; fits a 1280 px laptop screen. Staff open the same page
 * read-only from the staff door.
 */

interface DocSummary {
  id: string;
  title: string;
  kind: string;
  lastUpdateAt: string | null;
}
interface Milestone {
  id: string;
  title: string;
  description: string | null;
  dueAt: string | null;
}
interface WorkspaceData {
  access: 'write' | 'read';
  course: { id: string; title: string } | null;
  group: { id: string; name: string; members: Array<{ id: string; name: string; you: boolean }> };
  project: {
    id: string;
    title: string;
    topic: string | null;
    briefHtml: string | null;
    milestones: Milestone[];
    resources: WorkspaceResource[];
  };
}
interface Submission {
  id: string;
  milestoneId: string;
  milestoneTitle: string;
  documentId: string;
  documentTitle: string;
  submittedAt: string;
  submittedBy: string;
}

const KINDS: Array<[string, string]> = [
  ['proposal', 'Proposal'],
  ['analysis', 'Analysis'],
  ['report', 'Final report'],
  ['other', 'Other'],
  ['sheet', 'Spreadsheet'],
];
const RIGHT_TABS = [
  ['chat', 'Group chat'],
  ['ai', 'My AI assistant'],
  ['comments', 'Comments'],
] as const;

function formatDate(iso: string | null): string {
  return iso
    ? new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })
    : 'No due date';
}

/**
 * `backTo` and `staffActions` are given by the staff route (teacherRoutes.tsx)
 * so the student bundle never carries staff paths
 * (scripts/two-door/check-student-bundle.mjs).
 */
export default function CollabWorkspace({
  backTo,
  staffActions,
  capture,
}: {
  backTo?: (courseId: string) => string;
  staffActions?: StaffCollabActions;
  /** Given by the student route (StudentWorkspaceRoute.tsx) once the settings are loaded. */
  capture?: CaptureSettings | null;
} = {}) {
  const { courseId = '', groupId = '' } = useParams<{ courseId: string; groupId: string }>();
  const staffView = backTo !== undefined;
  const { user } = useAuth();
  const { track, sessionId } = useActivityLog();
  const [ws, setWs] = useState<WorkspaceData | null>(null);
  const [docs, setDocs] = useState<DocSummary[]>([]);
  const [subs, setSubs] = useState<Submission[]>([]);
  const [active, setActive] = useState<string | null>(null);
  const [focusChart, setFocusChart] = useState<{ docId: string; chartId: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [newTitle, setNewTitle] = useState('');
  const [newKind, setNewKind] = useState('proposal');
  const [leftOpen, setLeftOpen] = useState(true);
  const [rightOpen, setRightOpen] = useState(true);
  const [rightTab, setRightTab] = useState<(typeof RIGHT_TABS)[number][0]>('chat');
  const [briefOpen, setBriefOpen] = useState(false);
  const [viewing, setViewing] = useState<WorkspaceResource | null>(null);
  const [submitFor, setSubmitFor] = useState<string | null>(null);
  const [submitDoc, setSubmitDoc] = useState('');
  const [notice, setNotice] = useState<string | null>(null);
  const [unread, setUnread] = useState(0);
  const [editorApi, setEditorApi] = useState<DocEditorApi | null>(null);
  const [commentDraft, setCommentDraft] = useState<CommentAnchor | null>(null);
  const [pinned, setPinned] = useState<Attachment[]>([]);
  const [viewingPinned, setViewingPinned] = useState<Attachment | null>(null);
  const [panelNote, setPanelNote] = useState<string | null>(null);
  const [opened, setOpened] = useState<Array<{ id: string; title: string }>>([]);
  const [pastes, setPastes] = useState<PasteChipData[]>([]);
  const [addSourceFor, setAddSourceFor] = useState<string | null>(null);
  const [importFor, setImportFor] = useState<{ docId: string; table: ImportTable } | null>(null);
  const [reflectFor, setReflectFor] = useState<{ milestoneId: string; title: string } | null>(null);
  const rt = useGroupRealtime(groupId, user?.id ?? '', !!ws && !!user);
  const loaded = !!ws;

  const load = useCallback(async () => {
    try {
      const [w, d, s] = await Promise.all([
        api.get<WorkspaceData>(`/collab/groups/${groupId}/workspace`),
        api.get<{ documents: DocSummary[] }>(`/collab/groups/${groupId}/documents`),
        api.get<{ submissions: Submission[] }>(`/collab/groups/${groupId}/submissions`),
      ]);
      setWs(w);
      setDocs(d.documents);
      setSubs(s.submissions);
      setActive((a) => a ?? d.documents[0]?.id ?? null);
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
  }, [load]);

  // Document list without a page reload: pushed when a teammate creates a
  // document, after every realtime reconnect, every 30 s while the tab is
  // visible (in case the live channel is down) and on the refresh button.
  const [refreshing, setRefreshing] = useState(false);
  const refreshDocs = useCallback(async () => {
    try {
      const d = await api.get<{ documents: DocSummary[] }>(`/collab/groups/${groupId}/documents`);
      setDocs(d.documents);
      setActive((a) =>
        a && d.documents.some((x) => x.id === a) ? a : (d.documents[0]?.id ?? null),
      );
    } catch {
      // keep the current list; the next refresh tries again
    }
  }, [groupId]);
  const refreshClick = async () => {
    setRefreshing(true);
    await Promise.all([refreshDocs(), new Promise((r) => window.setTimeout(r, 400))]);
    setRefreshing(false);
  };
  useRealtimeEvent(rt.socket, 'documents:update', () => void refreshDocs());
  useEffect(() => {
    // Every connect, the first included: a document created while the live
    // channel was still connecting would otherwise wait for the 30 s check.
    if (!loaded || rt.epoch < 1) return;
    void refreshDocs();
  }, [rt.epoch]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!loaded) return;
    const tick = () => {
      if (document.visibilityState === 'visible') void refreshDocs();
    };
    const timer = window.setInterval(tick, DOC_LIST_REFRESH_MS);
    window.addEventListener('focus', tick);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', tick);
    };
  }, [loaded, refreshDocs]);

  // Capture (Prompt 9): the workspace opened, with the collab context; the
  // session joined to the group (again whenever the session changes, for
  // example after 30 minutes idle), so exports can join sessions to groups.
  const projectId = ws?.project.id;
  useEffect(() => {
    if (!loaded || staffView || !projectId) return;
    track('COLLAB_WORKSPACE_OPENED', {
      courseId,
      metadata: {
        groupId,
        projectId,
        documentCount: docs.length,
        memberCount: ws?.group.members.length ?? 0,
        snapshotMode: capture?.snapshotMode ?? 'default',
        webcamKbps: capture?.webcamKbps ?? 800,
      },
    });
    // once per open workspace
  }, [loaded, staffView, groupId]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!loaded || staffView || !sessionId) return;
    void api.post(`/collab/groups/${groupId}/session-link`, { sessionId }).catch(() => undefined); // capture never blocks the learner
  }, [loaded, staffView, sessionId, groupId]);

  // Lean replay snapshots (Prompt 9): one after each panel or document switch.
  const firstSwitch = useRef(true);
  useEffect(() => {
    if (firstSwitch.current) {
      firstSwitch.current = false;
      return;
    }
    const raf = window.requestAnimationFrame(() => requestReplaySnapshot('collab-switch'));
    return () => window.cancelAnimationFrame(raf);
  }, [active, rightTab, leftOpen, rightOpen, briefOpen, viewing?.id, viewingPinned?.id]);

  const loadPinned = useCallback(async () => {
    try {
      const r = await api.get<{ attachments: Attachment[] }>(
        `/collab/groups/${groupId}/attachments?pinned=true`,
      );
      setPinned(r.attachments);
    } catch {
      // the chat still works without the pinned list
    }
  }, [groupId]);
  useEffect(() => {
    void loadPinned();
  }, [loadPinned]);

  const onUnread = useCallback((n: number) => setUnread(n), []);
  const onEditorReady = useCallback((a: DocEditorApi | null) => setEditorApi(a), []);
  const onCommentRequest = useCallback((a: CommentAnchor) => {
    setCommentDraft(a);
    setRightOpen(true);
    setRightTab('comments');
  }, []);

  // Paste sources (Prompt 8): the server works out where each paste came from.
  const loadPastes = useCallback(async () => {
    if (!active) return setPastes([]);
    try {
      const r = await api.get<{ pastes: PasteChipData[] }>(`/collab/documents/${active}/pastes`);
      setPastes(r.pastes);
    } catch {
      // chips are a convenience; the document works without them
    }
  }, [active]);
  useEffect(() => {
    void loadPastes();
  }, [loadPastes, rt.epoch]);
  useRealtimeEvent<{ data?: { documentId?: string } }>(rt.socket, 'pastes:update', (e) => {
    if (!e.data?.documentId || e.data.documentId === active) void loadPastes();
  });
  useEffect(() => {
    if (!editorApi || editorApi.documentId !== active || !user) return;
    editorApi.setPastes(pastes, user.id, (id) => setAddSourceFor(id));
  }, [editorApi, pastes, active, user]);

  const onPaste = useCallback(
    (p: PastePayload) => {
      if (!active || ws?.access !== 'write') return;
      void api
        .post<{
          recorded: boolean;
          paste?: PasteChipData & { length: number };
          ai?: { aiMessageId: string; llmTurnId: string | null; similarity: number };
        }>(`/collab/groups/${groupId}/pastes`, {
          documentId: active,
          text: p.text.slice(0, 100_000),
          html: p.html || undefined,
          marker: p.marker ?? undefined,
          startRel: p.startRel ?? undefined,
          endRel: p.endRel ?? undefined,
          ownHost: window.location.hostname,
        })
        .then((r) => {
          if (!r.recorded || !r.paste) return;
          const meta = { groupId, projectId: ws?.project.id, documentId: active };
          track('COLLAB_PASTE_WITH_SOURCE', {
            courseId,
            metadata: {
              pasteId: r.paste.id,
              method: r.paste.method,
              confidence: r.paste.confidence,
              length: p.text.length,
              domain: r.paste.sourceDomain ?? undefined,
              ...meta,
            },
          });
          if (r.ai) {
            track('COLLAB_AI_PASTE_MATCHED', {
              courseId,
              metadata: {
                aiMessageId: r.ai.aiMessageId,
                llmTurnId: r.ai.llmTurnId ?? undefined,
                similarity: r.ai.similarity,
                length: p.text.length,
                ...meta,
              },
            });
          }
          setPastes((cur) => (cur.some((x) => x.id === r.paste!.id) ? cur : [...cur, r.paste!]));
        })
        .catch(() => undefined);
    },
    [active, ws, groupId, courseId, track],
  );

  const insertImage = (a: Attachment) => {
    if (editorApi?.insertImage(a.id, a.originalName)) {
      track('COLLAB_ATTACHMENT_INSERTED', {
        courseId,
        metadata: {
          attachmentId: a.id,
          documentId: editorApi.documentId,
          mime: a.mime,
          sizeBytes: a.sizeBytes,
          groupId,
          projectId: ws?.project.id,
        },
      });
      setPanelNote(null);
    } else {
      setPanelNote('Open a document and click where the image should go, then try again.');
    }
  };

  const createDoc = async () => {
    const doc = await api.post<DocSummary>(`/collab/groups/${groupId}/documents`, {
      title: newTitle.trim(),
      kind: newKind,
    });
    setNewTitle('');
    await load();
    setActive(doc.id);
  };

  /** "Open spreadsheet" on a linked chart in a document. */
  const openSheetChart = useCallback(
    (sheetDocId: string, chartId: string) => {
      if (!docs.some((d) => d.id === sheetDocId)) {
        setNotice('That spreadsheet is no longer in this project.');
        return;
      }
      setFocusChart({ docId: sheetDocId, chartId });
      setActive(sheetDocId);
    },
    [docs],
  );

  const submit = async (milestoneId: string) => {
    if (!submitDoc) return;
    // Linked charts in the submitted document are brought up to date first.
    if (editorApi?.documentId === submitDoc) {
      await editorApi.refreshLinkedCharts().catch(() => 0);
    }
    const s = await api.post<{ id: string; milestoneId: string; documentId: string }>(
      `/collab/groups/${groupId}/submissions`,
      {
        milestoneId,
        documentId: submitDoc,
      },
    );
    track('COLLAB_SUBMISSION_CREATED', {
      courseId,
      metadata: {
        submissionId: s.id,
        milestoneId,
        documentId: submitDoc,
        groupId,
        projectId: ws?.project.id,
      },
    });
    setSubmitFor(null);
    setSubmitDoc('');
    setNotice('Submitted. Everyone in your group can see it below the milestone.');
    const m = ws?.project.milestones.find((x) => x.id === milestoneId);
    setReflectFor({ milestoneId, title: m?.title ?? 'this milestone' });
    await load();
  };

  /** A dataset copied into a new group spreadsheet (the original resource is unchanged). */
  const openAsSheet = async (r: WorkspaceResource) => {
    const table = await api.get<ImportTable>(`/collab/resources/${r.id}/table`);
    const doc = await api.post<DocSummary>(`/collab/groups/${groupId}/documents`, {
      title: `${r.title} (spreadsheet)`.slice(0, 200),
      kind: 'sheet',
    });
    setImportFor({ docId: doc.id, table: { columns: table.columns, rows: table.rows } });
    await refreshDocs();
    setViewing(null);
    setActive(doc.id);
  };

  const openResource = (r: WorkspaceResource) => {
    const meta = {
      resourceId: r.id,
      kind: r.kind,
      groupId,
      projectId: ws?.project.id,
      mime: r.mime ?? undefined,
    };
    if (r.kind === 'link') {
      track('COLLAB_RESOURCE_OPENED', { courseId, metadata: meta });
      window.open(r.url ?? '#', '_blank', 'noopener,noreferrer');
      return;
    }
    track('COLLAB_RESOURCE_OPENED', { courseId, metadata: meta });
    // The AI assistant may use resources this student has opened.
    setOpened((cur) => [...cur.filter((x) => x.id !== r.id), { id: r.id, title: r.title }]);
    setViewing(r);
  };

  if (error) return <div className="p-6 text-sm text-red-600">{error}</div>;
  if (!ws || !user)
    return <div className="p-6 text-sm text-gray-500">Opening your workspace...</div>;
  const canWrite = ws.access === 'write';
  const now = Date.now();

  return (
    <div
      className="flex h-[calc(100vh-4rem)] min-h-0 flex-col"
      data-testid="collab-workspace"
      data-access={ws.access}
    >
      <div className="flex items-center gap-2 border-b border-gray-200 bg-white px-3 py-2 text-sm">
        <Link
          to={backTo ? backTo(courseId) : `/student/courses/${courseId}`}
          className="text-xs text-gray-500 hover:text-gray-800"
        >
          {staffView ? 'Back to the course' : 'Back to the project'}
        </Link>
        <span className="font-medium text-gray-900">{ws.project.title}</span>
        <span className="text-xs text-gray-500">
          {ws.group.name}: {ws.group.members.map((m) => m.name).join(', ')}
        </span>
        {!canWrite && (
          <span className="ml-auto rounded bg-amber-50 px-2 py-0.5 text-xs text-amber-800">
            Read only
          </span>
        )}
      </div>

      <GroupPrompts
        groupId={groupId}
        courseId={courseId}
        projectId={ws.project.id}
        sessionId={sessionId}
        staffView={staffView}
        track={track}
        rt={rt}
        reflectFor={reflectFor}
        onReflectHandled={() => setReflectFor(null)}
      />

      <div className="flex min-h-0 flex-1">
        {/* Left panel */}
        {leftOpen ? (
          <aside
            // pb-28: room to scroll the last items clear of the sensing widgets
            // (webcam preview, sensing panel) that float at the bottom left.
            className="w-72 shrink-0 overflow-y-auto border-r border-gray-200 bg-gray-50 p-3 pb-28 text-sm"
            data-testid="collab-left-panel"
          >
            <div className="mb-2 flex justify-end">
              <button
                type="button"
                onClick={() => setLeftOpen(false)}
                className="text-xs text-gray-500 hover:text-gray-800"
                aria-label="Hide the project panel"
              >
                Hide
              </button>
            </div>
            <section className="mb-4" data-replay-region="collab-brief">
              <button
                type="button"
                onClick={() => setBriefOpen((o) => !o)}
                className="mb-1 text-xs font-semibold text-gray-800"
                aria-expanded={briefOpen}
              >
                {briefOpen ? 'Project brief (hide)' : 'Project brief (show)'}
              </button>
              {briefOpen &&
                (ws.project.briefHtml ? (
                  <BriefView html={ws.project.briefHtml} />
                ) : (
                  <p className="text-xs text-gray-500">No brief yet.</p>
                ))}
            </section>

            <section
              className="mb-4"
              data-replay-region="collab-milestones"
              data-testid="collab-milestones"
            >
              <h3 className="mb-1 text-xs font-semibold text-gray-800">Milestones</h3>
              {notice && (
                <p className="mb-2 rounded bg-green-50 p-2 text-xs text-green-800">{notice}</p>
              )}
              <ul className="space-y-2">
                {ws.project.milestones.map((m) => {
                  const done = subs.filter((s) => s.milestoneId === m.id);
                  const overdue =
                    !done.length && m.dueAt !== null && new Date(m.dueAt).getTime() < now;
                  return (
                    <li key={m.id} className="rounded border border-gray-200 bg-white p-2">
                      <div className="flex items-baseline justify-between gap-2">
                        <span className="font-medium text-gray-900">{m.title}</span>
                        <span
                          className={`text-[11px] ${done.length ? 'text-green-700' : overdue ? 'text-amber-700' : 'text-gray-500'}`}
                        >
                          {done.length
                            ? 'Submitted'
                            : overdue
                              ? `Overdue (${formatDate(m.dueAt)})`
                              : formatDate(m.dueAt)}
                        </span>
                      </div>
                      {done.map((s) => (
                        <p
                          key={s.id}
                          className="mt-1 text-[11px] text-gray-600"
                          data-testid="collab-submission"
                        >
                          {s.documentTitle}, by {s.submittedBy},{' '}
                          {new Date(s.submittedAt).toLocaleString()}{' '}
                          <button
                            type="button"
                            className="text-blue-600 hover:underline"
                            onClick={() => void downloadSubmission(s.id, `${s.documentTitle}.html`)}
                          >
                            Download
                          </button>
                        </p>
                      ))}
                      {canWrite &&
                        (submitFor === m.id ? (
                          <div className="mt-2 space-y-1">
                            <select
                              value={submitDoc}
                              onChange={(e) => setSubmitDoc(e.target.value)}
                              aria-label="Document to submit"
                              className="w-full rounded border border-gray-300 px-1 py-0.5 text-xs"
                            >
                              <option value="">Choose a document...</option>
                              {docs
                                .filter((d) => d.kind !== 'sheet')
                                .map((d) => (
                                  <option key={d.id} value={d.id}>
                                    {d.title}
                                  </option>
                                ))}
                            </select>
                            <p className="text-[11px] text-gray-500">
                              A copy of the document as it is now is saved for your teacher. You can
                              keep editing afterwards.
                            </p>
                            <div className="flex gap-1">
                              <button
                                type="button"
                                disabled={!submitDoc}
                                onClick={() => void submit(m.id)}
                                className="rounded bg-blue-600 px-2 py-0.5 text-xs text-white disabled:opacity-40"
                              >
                                Submit
                              </button>
                              <button
                                type="button"
                                onClick={() => setSubmitFor(null)}
                                className="rounded border border-gray-300 px-2 py-0.5 text-xs"
                              >
                                Cancel
                              </button>
                            </div>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setSubmitFor(m.id)}
                            className="mt-1 text-[11px] text-blue-600 hover:underline"
                          >
                            {done.length ? 'Submit again' : 'Submit a document'}
                          </button>
                        ))}
                    </li>
                  );
                })}
              </ul>
            </section>

            <section className="mb-4" data-replay-region="collab-resources">
              <h3 className="mb-1 text-xs font-semibold text-gray-800">Resources and datasets</h3>
              <ul className="space-y-1">
                {ws.project.resources.map((r) => (
                  <li key={r.id}>
                    <button
                      type="button"
                      onClick={() => openResource(r)}
                      className="w-full truncate text-left text-xs text-blue-700 hover:underline"
                      title={r.title}
                    >
                      {r.title}
                      {r.kind === 'dataset' && (
                        <span className="ml-1 rounded bg-gray-200 px-1 text-[10px] text-gray-700">
                          dataset
                        </span>
                      )}
                    </button>
                  </li>
                ))}
              </ul>
              {pinned.length > 0 && (
                <>
                  <h4 className="mb-1 mt-2 text-[11px] font-semibold text-gray-600">
                    Pinned from chat
                  </h4>
                  <ul className="space-y-1" data-testid="collab-pinned">
                    {pinned.map((a) => (
                      <li key={a.id}>
                        <button
                          type="button"
                          onClick={() => setViewingPinned(a)}
                          className="w-full truncate text-left text-xs text-blue-700 hover:underline"
                          title={a.originalName}
                        >
                          {a.originalName}
                        </button>
                      </li>
                    ))}
                  </ul>
                </>
              )}
            </section>

            <section data-replay-region="collab-sources">
              <h3 className="mb-1 text-xs font-semibold text-gray-800">Sources</h3>
              <SourcesPanel
                groupId={groupId}
                courseId={courseId}
                projectId={ws.project.id}
                canWrite={canWrite}
                rt={rt}
              />
            </section>
          </aside>
        ) : (
          <button
            type="button"
            onClick={() => setLeftOpen(true)}
            className="w-6 shrink-0 border-r border-gray-200 bg-gray-50 text-xs text-gray-500"
            aria-label="Show the project panel"
          >
            ›
          </button>
        )}

        {/* Centre */}
        <main className="relative flex min-w-0 flex-1 flex-col bg-white">
          <div className="flex max-h-24 shrink-0 flex-wrap items-center gap-1 overflow-y-auto border-b border-gray-200 px-3 py-1.5">
            {docs.map((d) => (
              <button
                key={d.id}
                type="button"
                onClick={() => {
                  setViewing(null);
                  setViewingPinned(null);
                  setActive(d.id);
                }}
                className={`rounded px-3 py-1 text-sm ${active === d.id && !viewing && !viewingPinned ? 'bg-blue-600 text-white' : active === d.id ? 'bg-blue-100 text-blue-800' : 'text-gray-700 hover:bg-gray-100'}`}
                data-testid="collab-doc-tab"
              >
                {d.kind === 'sheet' && (
                  <span aria-label="Spreadsheet" className="mr-1">
                    &#9638;
                  </span>
                )}
                {d.title}
              </button>
            ))}
            <button
              type="button"
              onClick={() => void refreshClick()}
              disabled={refreshing}
              title="Refresh the document list"
              aria-label="Refresh the document list"
              className="rounded px-2 py-1 text-sm text-gray-600 hover:bg-gray-100 disabled:opacity-50"
              data-testid="collab-doc-refresh"
            >
              <span className={`inline-block ${refreshing ? 'animate-spin' : ''}`}>&#x21bb;</span>
            </button>
            {canWrite && (
              <div className="ml-auto flex items-center gap-1">
                <input
                  value={newTitle}
                  onChange={(e) => setNewTitle(e.target.value)}
                  placeholder="New document title"
                  aria-label="New document title"
                  className="w-40 rounded border border-gray-300 px-2 py-0.5 text-xs"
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
                  onClick={() => void createDoc()}
                  className="rounded bg-blue-600 px-2 py-0.5 text-xs text-white disabled:opacity-40"
                >
                  New document
                </button>
              </div>
            )}
          </div>
          <div className="relative min-h-0 flex-1">
            {active && docs.find((d) => d.id === active)?.kind === 'sheet' ? (
              <Suspense
                fallback={<p className="p-6 text-sm text-gray-500">Opening the spreadsheet...</p>}
              >
                <SheetEditor
                  key={active}
                  documentId={active}
                  groupId={groupId}
                  courseId={courseId}
                  access={ws.access}
                  me={{ id: user.id, name: user.name }}
                  title={docs.find((d) => d.id === active)?.title ?? 'Spreadsheet'}
                  importTable={importFor?.docId === active ? importFor.table : null}
                  onImported={() => setImportFor(null)}
                  focusChart={focusChart?.docId === active ? focusChart.chartId : null}
                  onFocused={() => setFocusChart(null)}
                />
              </Suspense>
            ) : active ? (
              <DocEditor
                key={active}
                documentId={active}
                groupId={groupId}
                courseId={courseId}
                projectId={ws.project.id}
                access={ws.access}
                me={{ id: user.id, name: user.name }}
                members={ws.group.members}
                title={docs.find((d) => d.id === active)?.title ?? 'Document'}
                onReady={onEditorReady}
                onCommentRequest={onCommentRequest}
                onPaste={onPaste}
                onOpenSheet={openSheetChart}
              />
            ) : (
              <p className="p-6 text-sm text-gray-500">
                {canWrite
                  ? 'Your group has no documents yet. Create one above to start writing together.'
                  : 'This group has no documents yet.'}
              </p>
            )}
            {viewingPinned && (
              <ResourceViewer
                resource={{
                  id: viewingPinned.id,
                  kind: 'file',
                  title: viewingPinned.originalName,
                  mime: viewingPinned.mime,
                  sizeBytes: viewingPinned.sizeBytes,
                  url: null,
                }}
                downloadPath={`/collab/attachments/${viewingPinned.id}/download`}
                onClose={() => setViewingPinned(null)}
                onDownload={() =>
                  track('COLLAB_ATTACHMENT_DOWNLOADED', {
                    courseId,
                    metadata: {
                      attachmentId: viewingPinned.id,
                      mime: viewingPinned.mime,
                      sizeBytes: viewingPinned.sizeBytes,
                      groupId,
                      projectId: ws.project.id,
                    },
                  })
                }
              />
            )}
            {viewing && (
              <ResourceViewer
                resource={viewing}
                onClose={() => setViewing(null)}
                onOpenAsSheet={
                  canWrite && viewing.kind === 'dataset' ? () => openAsSheet(viewing) : undefined
                }
                onDownload={() =>
                  track('COLLAB_RESOURCE_DOWNLOADED', {
                    courseId,
                    metadata: {
                      resourceId: viewing.id,
                      kind: viewing.kind,
                      groupId,
                      projectId: ws.project.id,
                      mime: viewing.mime ?? undefined,
                    },
                  })
                }
              />
            )}
          </div>
        </main>

        {/* Right panel: kept mounted while hidden so the chat keeps its unread count. */}
        <aside
          className={`${rightOpen ? 'flex' : 'hidden'} w-80 shrink-0 flex-col border-l border-gray-200 bg-white`}
          data-testid="collab-right-panel"
        >
          <div className="flex items-center border-b border-gray-200 text-xs" role="tablist">
            {RIGHT_TABS.map(([key, label]) => (
              <button
                key={key}
                type="button"
                role="tab"
                aria-selected={rightTab === key}
                onClick={() => setRightTab(key)}
                className={`flex-1 px-2 py-2 ${rightTab === key ? 'border-b-2 border-blue-600 font-semibold text-blue-700' : 'text-gray-600'}`}
              >
                {label}
                {key === 'chat' && unread > 0 && (
                  <span
                    className="ml-1 rounded-full bg-blue-600 px-1.5 text-[10px] text-white"
                    data-testid="collab-unread"
                  >
                    {unread}
                  </span>
                )}
              </button>
            ))}
            <button
              type="button"
              onClick={() => setRightOpen(false)}
              className="px-2 text-gray-500 hover:text-gray-800"
              aria-label="Hide the side panel"
            >
              ×
            </button>
          </div>
          {panelNote && (
            <p className="border-b border-amber-200 bg-amber-50 px-3 py-1 text-[11px] text-amber-800">
              {panelNote}
            </p>
          )}
          <div
            className={`min-h-0 flex-1 ${rightTab === 'chat' ? 'flex flex-col' : 'hidden'}`}
            data-replay-region="collab-chat"
          >
            <ChatPanel
              groupId={groupId}
              courseId={courseId}
              projectId={ws.project.id}
              access={ws.access}
              me={{ id: user.id, name: user.name }}
              members={ws.group.members}
              rt={rt}
              visible={rightOpen && rightTab === 'chat'}
              onUnread={onUnread}
              onInsertImage={active ? insertImage : undefined}
              onPinnedChange={() => void loadPinned()}
              staffActions={staffActions}
            />
          </div>
          {rightTab === 'ai' && (
            <div className="flex min-h-0 flex-1 flex-col" data-replay-region="collab-ai">
              {canWrite ? (
                <AiPanel
                  groupId={groupId}
                  courseId={courseId}
                  projectId={ws.project.id}
                  me={{ id: user.id, name: user.name }}
                  documentId={active}
                  documentTitle={docs.find((d) => d.id === active)?.title ?? null}
                  openedResources={opened}
                  editor={editorApi}
                />
              ) : staffActions ? (
                <AiStaffView groupId={groupId} staffActions={staffActions} />
              ) : null}
            </div>
          )}
          {rightTab === 'comments' && (
            <div className="min-h-0 flex-1 overflow-y-auto" data-replay-region="collab-comments">
              <CommentsPanel
                documentId={active}
                groupId={groupId}
                courseId={courseId}
                projectId={ws.project.id}
                access={ws.access}
                editor={editorApi}
                rt={rt}
                draft={commentDraft}
                onDraftDone={() => setCommentDraft(null)}
              />
            </div>
          )}
        </aside>
        {!rightOpen && (
          <button
            type="button"
            onClick={() => setRightOpen(true)}
            className="w-6 shrink-0 border-l border-gray-200 bg-gray-50 text-xs text-gray-500"
            aria-label="Show the side panel"
          >
            ‹{unread > 0 ? ` ${unread}` : ''}
          </button>
        )}
      </div>
      {addSourceFor && (
        <AddSourceDialog
          pasteId={addSourceFor}
          courseId={courseId}
          groupId={groupId}
          projectId={ws.project.id}
          onClose={() => setAddSourceFor(null)}
        />
      )}
    </div>
  );
}
