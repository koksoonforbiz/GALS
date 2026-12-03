import { useState, useRef, useEffect, useCallback, lazy, Suspense } from 'react';
import { useNavigate } from 'react-router-dom';
import { usePageContext } from '../../contexts/PageContext';
import { useActivityLog } from '../../lib/activity-log';
import { api, ApiError } from '../../lib/api';
import { FOCUS_ASSISTANT_EVENT, useNotesOptional } from '../../lib/notes/NotesContext';

const CodeQuestionMessage = lazy(() =>
  import('../code-practice/CodeQuestionMessage').then((m) => ({
    default: m.CodeQuestionMessage,
  })),
);

/**
 * Strip HTML tags from a string. Keeps text content of the elements but
 * drops `<p>`, `<h1>`, etc. and any attributes. Decodes a few common HTML
 * entities so the output reads naturally to the LLM.
 */
function stripHtmlToText(html: string): string {
  if (!html) return '';
  return html
    .replace(/<\/?[A-Za-z][\w.-]*[^>]*>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Walk a BlockDocument JSON value (the shape the AI generator writes into
 * `contentMdx`: `{ version: 2, blocks: [{ type, data: { html, ... }, ... }] }`)
 * and extract human-readable text from every block. Falls back to scanning
 * arbitrary object trees for `html` / `text` / `caption` string fields so
 * we tolerate block schema drift without producing garbage.
 */
function extractTextFromBlockDocument(doc: unknown): string {
  const parts: string[] = [];
  const visit = (node: unknown) => {
    if (!node) return;
    if (typeof node === 'string') {
      const t = node.trim();
      if (t) parts.push(t);
      return;
    }
    if (Array.isArray(node)) {
      for (const x of node) visit(x);
      return;
    }
    if (typeof node === 'object') {
      const o = node as Record<string, unknown>;
      // Common text-bearing fields in our block schema. Prioritise html
      // so we strip tags below; fall back to plain-text equivalents.
      const textFields = [
        'html',
        'text',
        'caption',
        'problem',
        'solution',
        'misconception',
        'correction',
        'question',
        'answer',
        'explanation',
      ];
      for (const f of textFields) {
        if (typeof o[f] === 'string') {
          parts.push(stripHtmlToText(o[f] as string));
        }
      }
      // Recurse into data + nested arrays/objects (skip the metadata/id
      // bookkeeping fields entirely so we don't leak block ids etc.).
      const skip = new Set(['id', 'metadata', 'generationJobId', 'generatedBy', 'version']);
      for (const [k, v] of Object.entries(o)) {
        if (skip.has(k)) continue;
        if (textFields.includes(k)) continue; // already handled above
        if (typeof v === 'object' && v !== null) visit(v);
      }
    }
  };
  visit(doc);
  return parts
    .join('\n\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Best-effort page content → plain-text conversion for the "use entire page"
 * intervention fallback. Handles two formats the platform actually uses:
 *  - BlockDocument JSON (AI-generated lessons: `{ version, blocks: [...] }`)
 *    — parse and walk, pulling text/html out of every block
 *  - Real MDX (legacy / hand-authored): strip `<Component/>` tags,
 *    curly-brace expressions, imports, markdown markers
 * Returns the cleanest plain text we can produce. Crucially, on the JSON
 * path we DO NOT run the MDX regex passes — those treat `{...}` as JSX
 * expressions and butcher the JSON, producing fragments like
 * `,"metadata":}` that confuse the LLM.
 */
function stripMdxToPlainText(mdx: string): string {
  if (!mdx) return '';

  // Try JSON block document first — that's what AI-generated pages store.
  const trimmed = mdx.trim();
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      const parsed = JSON.parse(trimmed);
      const text = extractTextFromBlockDocument(parsed);
      if (text.length > 0) return text;
    } catch {
      // Not valid JSON — fall through to the MDX path.
    }
  }

  let s = mdx;
  // Drop import / export statements (frontmatter-style top blocks).
  s = s.replace(/^(?:import|export)\s+[^\n]+\n/gm, '');
  // Drop JSX element tags (`<Foo bar="..." />`, `<Foo>`, `</Foo>`) but keep
  // the inner text. We strip just the angle-bracketed pieces.
  s = s.replace(/<\/?[A-Za-z][\w.-]*[^>]*>/g, '');
  // Drop curly-brace JS expressions: `{ foo.bar }`, `{value}`. Keep
  // multi-line ones too (non-greedy, with newlines).
  s = s.replace(/\{[\s\S]*?\}/g, '');
  // Drop markdown link / image syntax — keep the visible label.
  s = s.replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1');
  s = s.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1');
  // Drop heading hashes, list markers, blockquote angles, code fences.
  s = s.replace(/^#{1,6}\s+/gm, '');
  s = s.replace(/^[*\-+]\s+/gm, '');
  s = s.replace(/^>\s+/gm, '');
  s = s.replace(/^```[\s\S]*?```$/gm, '');
  // Collapse runs of whitespace.
  s = s.replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n');
  return s.trim();
}
import { ChatMessageContent } from '../ChatMessageContent';
import { ReviewTabView } from './ReviewTabView';
import { PracticeTestingView } from './interventions/PracticeTestingView';
import { InterrogativeElaborationView } from './interventions/InterrogativeElaborationView';
import { StepwiseLearningView } from './interventions/StepwiseLearningView';
import { CodeDecompositionView } from './interventions/CodeDecompositionView';
import { DistributedPracticeView } from './interventions/DistributedPracticeView';
import { rememberOutput } from '../interactive-lesson/prompt-lab/aiOutputs';
import { markShown, shownThisSession, usePromptFlags } from '../../lib/capture/learnerPrompts';
import { LessonScopePicker } from './LessonScopePicker';
import {
  buildScope,
  currentSection,
  quickPickKeys,
  type LessonScope,
} from '../interactive-lesson/lessonScope';
import type { ChatbotMode, ChatMessage, SaveForReviewInput } from './types';
import {
  GraduationCap,
  BookOpen,
  TextSelect,
  Clock,
  BookMarked,
  SendHorizontal,
  Minus,
  Maximize2,
  Minimize2,
  X,
  FlaskConical,
  Layers,
  Footprints,
  MessageCircleQuestion,
  Loader,
  ArrowLeft,
  Zap,
  Sparkles,
  Code2,
  BookmarkPlus,
  BookmarkCheck,
  ListChecks,
} from 'lucide-react';

const STRATEGY_META: Record<
  string,
  { label: string; mode: ChatbotMode; icon: React.ReactNode; description: string }
> = {
  PRACTICE_TESTING: {
    label: 'Practice Testing',
    mode: 'practice-testing',
    icon: <FlaskConical size={12} />,
    description: 'Test your knowledge with quiz questions',
  },
  DISTRIBUTED_PRACTICE: {
    label: 'Distributed Practice',
    mode: 'distributed-practice',
    icon: <Layers size={12} />,
    description: 'Create flashcards for spaced repetition',
  },
  STEPWISE_LEARNING: {
    label: 'Stepwise Learning',
    mode: 'stepwise-learning',
    icon: <Footprints size={12} />,
    description: 'Break it down into guided steps',
  },
  INTERROGATIVE_ELABORATION: {
    label: 'Interrogative Elaboration',
    mode: 'interrogative-elaboration',
    icon: <MessageCircleQuestion size={12} />,
    description: 'Explore why and how through Q&A',
  },
};

/** Display name of a strategy mode ("practice-testing" → "Practice Testing"). */
function strategyLabel(mode: ChatbotMode): string {
  return Object.values(STRATEGY_META).find((m) => m.mode === mode)?.label ?? 'this strategy';
}

/** Activity-log fields describing a lesson scope (empty for a highlight). */
function scopeMeta(scope: LessonScope | null): Record<string, unknown> {
  return scope
    ? {
        scopeKind: scope.kind,
        scopeSlideKeys: scope.slideKeys,
        scopeSectionIds: scope.sectionIds,
        scopeTruncated: scope.truncated,
      }
    : {};
}

interface ChatbotPanelProps {
  /**
   * Optional minimize / maximize handlers. Only the floating wrapper
   * provides these; the docked variant on StudentCourseViewPage leaves
   * them undefined and the corresponding header buttons disappear.
   */
  onMinimize?: () => void;
  onToggleMaximize?: () => void;
  isMaximized?: boolean;
  /** Called when the user clicks "Clear" so the PDF page checkboxes can be reset. */
  onClearAllHighlights?: () => void;
  /**
   * Called just before a strategy launches. Sends pending image slides to VLM
   * and returns the resolved selectedText, or null if nothing changed.
   */
  resolveVlmSlides?: () => Promise<string | null>;
  /**
   * Replaces the "Learning Assistant" title in the header (the docked
   * course-page panel puts its Assistant | Notes switch there).
   */
  headerTitle?: React.ReactNode;
}

/** Intention tag choices (PLAN_B §5 wording). */
const INTENTIONS: Array<[string, string]> = [
  ['explain', 'Explain'],
  ['check_answer', 'Check my answer'],
  ['hint', 'Give me a hint'],
  ['other', 'Something else'],
];

export function ChatbotPanel({
  onMinimize,
  onToggleMaximize,
  isMaximized = false,
  onClearAllHighlights,
  resolveVlmSlides,
  headerTitle,
}: ChatbotPanelProps) {
  const {
    pageType,
    courseId,
    contentId,
    contentTitle,
    contentText,
    selectedText,
    sourceDocumentId,
    pdfCurrentPage,
    codeContext,
    activeCodeQuestion,
    setSelectedText,
    clearSelectedText,
    setCodeContext,
    setActiveCodeQuestion,
    lessonOutline,
    currentSlideKey,
    selectionScope,
    setScopedSelection,
  } = usePageContext();
  const { track, sessionId, flush: flushActivityLog } = useActivityLog();

  const navigate = useNavigate();

  // Persist chatbot history in sessionStorage so closing/reopening the
  // floating panel doesn't wipe the conversation. Keyed by sessionId so
  // a new login starts fresh and different students never see each
  // other's messages.
  const storageKey = sessionId ? `chatbot_history_${sessionId}` : null;

  const [mode, setMode] = useState<ChatbotMode>('chat');
  const [messages, setMessages] = useState<ChatMessage[]>(() => {
    if (!storageKey) return [];
    try {
      const raw = sessionStorage.getItem(storageKey);
      if (!raw) return [];
      const parsed = JSON.parse(raw) as Array<ChatMessage & { timestamp: string }>;
      // Rehydrate Date objects from the JSON string form.
      return parsed.map((m) => ({ ...m, timestamp: new Date(m.timestamp) }));
    } catch {
      return [];
    }
  });
  // Persist on every change. Cheap because sessionStorage is sync and
  // chat history rarely exceeds a few KB.
  useEffect(() => {
    if (!storageKey) return;
    try {
      sessionStorage.setItem(storageKey, JSON.stringify(messages));
    } catch {
      // Quota errors or sessionStorage unavailable — non-fatal.
    }
  }, [messages, storageKey]);
  const [inputValue, setInputValue] = useState('');
  // Intention tag (Prompt B, P5d; WP5 G1): once per item per session.
  const promptFlags = usePromptFlags(courseId ?? null);
  const { sessionId: activitySid } = useActivityLog();
  const [intentionOpen, setIntentionOpen] = useState(false);
  const intentionKey = `intention_tag.${contentId ?? 'course'}`;
  useEffect(() => {
    if (!promptFlags.intention_tag || shownThisSession(activitySid, intentionKey)) return;
    markShown(activitySid, intentionKey);
    setIntentionOpen(true);
    track('AFFORDANCE_SHOWN', {
      courseId: courseId ?? undefined,
      moduleItemId: contentId ?? undefined,
      metadata: { affordance: 'intention_tag' },
    });
  }, [promptFlags.intention_tag, activitySid, intentionKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const chatInputRef = useRef<HTMLInputElement>(null);
  // "Ask" from a highlight or a note: the panel switches to the assistant
  // and the question box takes focus (the selection is already the context).
  useEffect(() => {
    const focus = () => {
      setMode((m) => (m === 'review-tab' ? 'chat' : m));
      window.setTimeout(() => chatInputRef.current?.focus(), 0);
    };
    window.addEventListener(FOCUS_ASSISTANT_EVENT, focus);
    return () => window.removeEventListener(FOCUS_ASSISTANT_EVENT, focus);
  }, []);
  // Save an answer to the course notes (NotebookLM "Save to note").
  const notes = useNotesOptional();
  const [savedToNotes, setSavedToNotes] = useState<Set<string>>(new Set());
  const saveToNotes = async (msg: ChatMessage) => {
    if (!notes || savedToNotes.has(msg.id)) return;
    const saved = await notes.createNote({
      source: 'assistant',
      quote: msg.content.slice(0, 4000),
      body: '',
      color: null,
    });
    if (saved) setSavedToNotes((prev) => new Set(prev).add(msg.id));
  };
  // "Ask about this slide" text belongs to that slide: drop it when the
  // student moves to another slide (it otherwise answered about the old one).
  const slideContextRef = useRef<string | null>(null);
  useEffect(() => {
    if (slideContextRef.current && selectedText === slideContextRef.current) clearSelectedText();
    slideContextRef.current = null;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [contentText]);
  // Lesson scopes: "this slide" ends when the learner moves to another slide;
  // hand-picked slides, sub-sections and the topic stay until cleared, or
  // until the learner opens a different lesson.
  const prevSlideKeyRef = useRef(currentSlideKey);
  useEffect(() => {
    if (prevSlideKeyRef.current === currentSlideKey) return;
    prevSlideKeyRef.current = currentSlideKey;
    if (selectionScope?.followsCurrent) clearSelectedText();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentSlideKey]);
  useEffect(() => {
    if (selectionScope && selectionScope.itemId !== lessonOutline?.itemId) clearSelectedText();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lessonOutline?.itemId, selectionScope?.itemId]);
  /** Open "Choose slides" for a question ('ask') or before starting a strategy. */
  const [scopePicker, setScopePicker] = useState<
    { purpose: 'ask' } | { purpose: 'strategy'; strategy: ChatbotMode } | null
  >(null);
  const [isSending, setIsSending] = useState(false);
  const [isResolvingVlm, setIsResolvingVlm] = useState(false);
  const [isCheckingStepwiseCourse, setIsCheckingStepwiseCourse] = useState(false);
  const [isGeneratingCodeQuestion, setIsGeneratingCodeQuestion] = useState(false);
  const [saveStatus, setSaveStatus] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const [dueCount, setDueCount] = useState(0);
  const [pendingStrategy, setPendingStrategy] = useState<ChatbotMode | null>(null);
  // Set instead of jumping straight into a mode when "Step" finds the
  // course is coding-related — offers a Coding Steps (DBox) / Reading
  // Steps choice rather than deciding for the student. Carries whatever
  // was highlighted (if anything) so either choice can use it.
  const [pendingCodingChoice, setPendingCodingChoice] = useState<{
    effectiveSelectedText: string | null;
  } | null>(null);
  const [pregenReady, setPregenReady] = useState<Record<string, boolean>>({});
  const messagesEndRef = useRef<HTMLDivElement>(null);

  // ─── Save-for-Review Handler ──────────────────────────────
  const handleSaveForReview = useCallback(
    async (data: SaveForReviewInput) => {
      setSaveStatus('saving');
      try {
        await api.post('/learning-interventions/saved-reviews', {
          ...data,
          courseId: courseId || '',
          contentId: contentId || undefined,
          pageType,
        });
        setSaveStatus('saved');
        setTimeout(() => setSaveStatus('idle'), 2000);
      } catch {
        setSaveStatus('error');
        setTimeout(() => setSaveStatus('idle'), 3000);
      }
    },
    [courseId, contentId, pageType],
  );

  // Fetch due cards count
  useEffect(() => {
    api
      .get<{ dueToday: number }>('/learning-interventions/distributed-practice/stats')
      .then((stats) => setDueCount(stats.dueToday))
      .catch(() => {});
  }, [mode]);

  // Fetch pre-generation readiness when document/page changes
  useEffect(() => {
    if (!sourceDocumentId || pdfCurrentPage == null) {
      setPregenReady({});
      return;
    }
    api
      .get<Record<string, boolean>>(
        `/pre-generation/ready?documentId=${sourceDocumentId}&pageNumber=${pdfCurrentPage}`,
      )
      .then((r) => setPregenReady(r))
      .catch(() => setPregenReady({}));
  }, [sourceDocumentId, pdfCurrentPage]);

  // Scroll to bottom when messages change
  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages]);

  // `overrideText` lets a caller send a specific message without going
  // through the input box first — used by the temporary "Test: Generate
  // Coding Question" button below. Normal typed sends omit it and fall
  // back to `inputValue`. Returns whether the reply included a
  // generated code question, so that same test button can jump straight
  // into the DBox view afterward instead of leaving the student to find
  // and click "Step" themselves.
  const handleSend = async (overrideText?: string): Promise<boolean> => {
    const textToSend = overrideText ?? inputValue;
    if (intentionOpen) {
      // Sent without choosing: the tag was skipped.
      setIntentionOpen(false);
      track('AFFORDANCE_DISMISSED', {
        courseId: courseId ?? undefined,
        moduleItemId: contentId ?? undefined,
        metadata: { affordance: 'intention_tag' },
      });
    }
    if (!textToSend.trim() || isSending) return false;

    // Resolve VLM descriptions for any checked image slides so the chat
    // call has the same slide context as the strategy buttons.
    let effectiveSelectedText = selectedText;
    if (resolveVlmSlides) {
      setIsResolvingVlm(true);
      try {
        const resolved = await resolveVlmSlides();
        if (resolved) effectiveSelectedText = resolved;
      } finally {
        setIsResolvingVlm(false);
      }
    }

    const userMsg: ChatMessage = {
      id: crypto.randomUUID(),
      role: 'user',
      content: textToSend,
      timestamp: new Date(),
    };

    setMessages((prev) => [...prev, userMsg]);
    setInputValue('');
    setIsSending(true);

    // Log the outbound chat message to activity log so the teacher's
    // replay timeline shows the student's chatbot conversation. Without
    // this, standard-mode chatbot interactions never appeared in replay
    // (only dialogue-mode messages were tracked).
    track('CHATBOT_MESSAGE_SENT', {
      courseId: courseId ?? undefined,
      moduleItemId: contentId ?? undefined,
      metadata: {
        message: userMsg.content.slice(0, 1000),
        hasSelection: Boolean(selectedText && selectedText.length >= 20),
        selectionLength: selectedText?.length ?? 0,
        contentTitle: contentTitle ?? null,
        pageType,
        ...scopeMeta(selectionScope),
      },
    });
    // Push immediately so the teacher's conversation/text-mining view sees
    // this message without waiting for the 30s buffer flush. Best-effort;
    // a failure here just defers persistence to the next timer tick.
    void flushActivityLog();

    if (!courseId) {
      const assistantMsg: ChatMessage = {
        id: crypto.randomUUID(),
        role: 'assistant',
        content: 'Please navigate to a course first so I can help you with your learning!',
        timestamp: new Date(),
      };
      setMessages((prev) => [...prev, assistantMsg]);
      setIsSending(false);
      return false;
    }

    try {
      // The visible bubble for a code-question reply is deliberately a
      // short acknowledgement (the widget carries the real content — see
      // the codePracticeInstruction on the backend), but the LLM still
      // needs to know what the exercise actually was for follow-ups like
      // "what's the answer?". Expand it here, in the history sent to the
      // backend only — never in what's rendered on screen.
      const conversationHistory = messages.map((m) => ({
        role: m.role as 'user' | 'assistant',
        content:
          m.role === 'assistant' && m.codeQuestion
            ? `${m.content}\n\n(Generated coding exercise — question: "${m.codeQuestion.question}". Starter code:\n${m.codeQuestion.starterCode})`
            : m.content,
      }));

      const result = await api.post<{
        reply: string;
        suggestedStrategy: string | null;
        codeQuestion: { question: string; starterCode: string; language: string } | null;
        turnId?: string;
      }>('/learning-interventions/chat', {
        message: textToSend,
        conversationHistory,
        courseId,
        pageType,
        contentId: contentId || undefined,
        contentTitle: contentTitle || undefined,
        selectedText: effectiveSelectedText || undefined,
        // Which lesson slides the selection was built from (llm_turns
        // selection_source); absent for a highlight.
        selectionScope:
          selectionScope && effectiveSelectedText === selectedText
            ? { kind: selectionScope.kind, slideKeys: selectionScope.slideKeys }
            : undefined,
        // The slide or page on screen: grounds the reply when nothing is
        // selected (interactive lessons have no PDF).
        pageText: contentText ? stripMdxToPlainText(contentText).slice(0, 12_000) : undefined,
        // Bug 1/5/6 (2026-06-12): tell the backend which PDF slide the
        // student is currently viewing so chat() can narrow the
        // grounded PDF text to a small window around it. Without this,
        // the LLM saw the full 50KB cap and answered about slide 1.
        // Undefined for non-PDF surfaces (PAGE-type lessons), which
        // the backend treats as a request for full-document context.
        currentPage:
          typeof pdfCurrentPage === 'number' && pdfCurrentPage > 0 ? pdfCurrentPage : undefined,
        codeContext: codeContext || undefined,
        activeCodeQuestion: activeCodeQuestion || undefined,
      });

      // The reply's id is its llm_turns / chatbot_messages id (copy provenance).
      const turnId = result.turnId || crypto.randomUUID();
      const assistantMsg: ChatMessage = {
        id: turnId,
        role: 'assistant',
        content: result.reply,
        timestamp: new Date(),
        suggestedStrategy: result.suggestedStrategy || undefined,
        codeQuestion: result.codeQuestion || undefined,
      };
      rememberOutput(turnId, result.reply, 'learning_assistant');
      setMessages((prev) => [...prev, assistantMsg]);
      if (result.codeQuestion) {
        setCodeContext(null);
        setActiveCodeQuestion(result.codeQuestion);
      }
      track('CHATBOT_MESSAGE_RECEIVED', {
        courseId,
        moduleItemId: contentId ?? undefined,
        metadata: {
          reply: result.reply.slice(0, 1000),
          turnId,
          suggestedStrategy: result.suggestedStrategy ?? null,
          contentTitle: contentTitle ?? null,
        },
      });
      void flushActivityLog();
      return Boolean(result.codeQuestion);
    } catch (err) {
      // Say what actually went wrong: a 4xx carries a message meant for the
      // student (e.g. the assistant is not set up for this course). The old
      // advice to "use a learning strategy instead" was wrong — strategies
      // use the same backend.
      const errorMsg: ChatMessage = {
        id: crypto.randomUUID(),
        role: 'assistant',
        content:
          err instanceof ApiError && err.status >= 400 && err.status < 500 && err.status !== 401
            ? `The assistant can't answer right now: ${err.message} If this keeps happening, tell your teacher.`
            : "Sorry, the assistant couldn't answer just now. Please try again in a moment.",
        timestamp: new Date(),
      };
      setMessages((prev) => [...prev, errorMsg]);
      return false;
    } finally {
      setIsSending(false);
    }
  };

  const handleInterventionClick = async (type: ChatbotMode) => {
    if (!courseId) return;
    track('STRATEGY_CHIP_CLICKED', {
      courseId,
      moduleItemId: contentId ?? undefined,
      metadata: {
        strategy: type,
        hasSelection: Boolean(selectedText && selectedText.length >= 20),
        selectionLength: selectedText?.length ?? 0,
        ...scopeMeta(selectionScope),
      },
    });

    // Resolve VLM descriptions for any checked image slides before launching
    // (also feeds the coding-course check below, so the exercise it
    // generates can be scoped to whatever's actually highlighted).
    let effectiveSelectedText = selectedText;
    if (resolveVlmSlides) {
      setIsResolvingVlm(true);
      try {
        const resolved = await resolveVlmSlides();
        if (resolved) effectiveSelectedText = resolved;
      } finally {
        setIsResolvingVlm(false);
      }
    }

    // "Step" offers a Coding Steps (DBox) / Reading Steps choice whenever
    // the course is actually about programming, instead of deciding for
    // the student — re-checked on every click rather than trusting
    // leftover `activeCodeQuestion` state, which used to get stuck
    // pointing at whatever question was generated earliest in the
    // session even after navigating to unrelated, non-coding material.
    // Non-coding courses always go straight to the regular flow, no
    // choice shown.
    if (type === 'stepwise-learning') {
      setIsCheckingStepwiseCourse(true);
      try {
        const check = await api.post<{ isCoding: boolean }>(
          '/learning-interventions/stepwise-learning/course-check',
          { courseId },
        );
        if (check.isCoding) {
          setPendingCodingChoice({ effectiveSelectedText });
          return;
        }
        // Not a coding course — clear any stale coding question from
        // earlier in the session so it can't leak into this course's
        // Step flow, then fall through to the normal path below.
        setActiveCodeQuestion(null);
      } catch {
        // Check failed — fall through to the normal reading-comprehension
        // flow rather than blocking the button entirely.
      } finally {
        setIsCheckingStepwiseCourse(false);
      }
    }

    if (effectiveSelectedText) {
      setMode(type);
    } else {
      setPendingStrategy(type);
    }
  };

  const handleChooseCodingSteps = async () => {
    if (!courseId || !pendingCodingChoice) return;
    const { effectiveSelectedText } = pendingCodingChoice;
    setPendingCodingChoice(null);
    setIsGeneratingCodeQuestion(true);
    try {
      const question = await api.post<{
        question: string;
        starterCode: string;
        language: string;
      }>('/learning-interventions/stepwise-learning/generate-code-question', {
        courseId,
        selectedText: effectiveSelectedText || undefined,
      });
      setCodeContext(null);
      setActiveCodeQuestion(question);
      setMode('stepwise-learning');
    } catch {
      const errorMsg: ChatMessage = {
        id: crypto.randomUUID(),
        role: 'assistant',
        content: "Sorry, I couldn't generate a coding exercise right now. Please try again.",
        timestamp: new Date(),
      };
      setMessages((prev) => [...prev, errorMsg]);
    } finally {
      setIsGeneratingCodeQuestion(false);
    }
  };

  const handleChooseReadingSteps = () => {
    if (!pendingCodingChoice) return;
    const { effectiveSelectedText } = pendingCodingChoice;
    setPendingCodingChoice(null);
    // A stale coding question from earlier in the session must not leak
    // into this reading-comprehension session.
    setActiveCodeQuestion(null);
    if (effectiveSelectedText) {
      setMode('stepwise-learning');
    } else {
      setPendingStrategy('stepwise-learning');
    }
  };

  const handleUseEntirePage = () => {
    if (!pendingStrategy) return;
    // Previously this set `selectedText = contentText` (raw MDX), which
    // sent the LLM a wall of `<Component>` tags + curly braces + import
    // statements. The LLM treated that markup as the content and
    // produced noise about syntax — what users perceived as "random
    // output". Strip to plain text first; if there's nothing extractable
    // (PDF page, missing contentMdx) clear instead so the backend's
    // Q2 RAG resolver fires against the course's uploaded materials.
    const plain = stripMdxToPlainText(contentText ?? '');
    if (plain.trim().length >= 20) {
      setSelectedText(plain);
    } else {
      clearSelectedText();
    }
    setTimeout(() => {
      setMode(pendingStrategy);
      setPendingStrategy(null);
    }, 50);
  };

  /**
   * Make a set of lesson slides the assistant's context, then either focus
   * the question box or start the chosen strategy on them.
   */
  const adoptScope = (
    keys: string[],
    opts: {
      via: 'quick' | 'picker';
      followsCurrent?: boolean;
      strategy?: ChatbotMode | null;
    },
  ): boolean => {
    if (!lessonOutline) return false;
    const built = buildScope(lessonOutline, keys, currentSlideKey, {
      followsCurrent: opts.followsCurrent,
    });
    if (!built) return false;
    setScopedSelection(built.scope, built.text);
    onClearAllHighlights?.();
    track('TEXT_SELECTED', {
      courseId: courseId ?? undefined,
      moduleItemId: contentId ?? undefined,
      metadata: {
        source: 'lesson_scope',
        chars: built.text.length,
        via: opts.via,
        purpose: opts.strategy ? 'strategy' : 'ask',
        ...(opts.strategy ? { strategy: opts.strategy } : {}),
        ...scopeMeta(built.scope),
      },
    });
    setScopePicker(null);
    if (opts.strategy) {
      const strategy = opts.strategy;
      setPendingStrategy(null);
      // Same hand-off as "use entire page": let the selection land first.
      setTimeout(() => setMode(strategy), 50);
    } else {
      window.setTimeout(() => chatInputRef.current?.focus(), 0);
    }
    return true;
  };

  const handleDismissPrompt = () => {
    setPendingStrategy(null);
  };

  const handleBackToChat = () => {
    setMode('chat');
  };

  // ─── Review Tab Mode ────────────────────────────────────
  if (mode === 'review-tab') {
    return (
      <div className="flex flex-col h-full bg-white">
        <PanelHeader
          onMinimize={onMinimize}
          onToggleMaximize={onToggleMaximize}
          isMaximized={isMaximized}
          title={headerTitle}
          onReviewTab={() => setMode('review-tab')}
          isReviewTab={true}
        />
        <ReviewTabView onBack={handleBackToChat} />
      </div>
    );
  }

  // ─── Practice Testing Mode ──────────────────────────────
  if (mode === 'practice-testing') {
    return (
      <div className="flex flex-col h-full bg-white">
        <PanelHeader
          onMinimize={onMinimize}
          onToggleMaximize={onToggleMaximize}
          isMaximized={isMaximized}
          title={headerTitle}
          onReviewTab={() => setMode('review-tab')}
          isReviewTab={false}
        />
        <StrategyBackBar label="Practice Testing" onBack={handleBackToChat} />
        <PracticeTestingView
          selectedText={selectedText || ''}
          courseId={courseId || ''}
          contentId={contentId}
          pageType={pageType}
          contentTitle={contentTitle || ''}
          documentId={sourceDocumentId}
          pageNumber={pdfCurrentPage}
          onComplete={handleBackToChat}
          onBack={handleBackToChat}
          onSaveForReview={handleSaveForReview}
        />
      </div>
    );
  }

  // ─── Interrogative Elaboration Mode ─────────────────────
  if (mode === 'interrogative-elaboration') {
    return (
      <div className="flex flex-col h-full bg-white">
        <PanelHeader
          onMinimize={onMinimize}
          onToggleMaximize={onToggleMaximize}
          isMaximized={isMaximized}
          title={headerTitle}
          onReviewTab={() => setMode('review-tab')}
          isReviewTab={false}
        />
        <StrategyBackBar label="Interrogative Elaboration" onBack={handleBackToChat} />
        <InterrogativeElaborationView
          selectedText={selectedText || ''}
          courseId={courseId || ''}
          contentId={contentId}
          pageType={pageType}
          contentTitle={contentTitle || ''}
          documentId={sourceDocumentId}
          pageNumber={pdfCurrentPage}
          onComplete={handleBackToChat}
          onBack={handleBackToChat}
          onSaveForReview={handleSaveForReview}
        />
      </div>
    );
  }

  // ─── Stepwise Learning Mode ─────────────────────────────
  if (mode === 'stepwise-learning') {
    // DBox lives here now: handleInterventionClick checks whether the
    // current course is programming-focused on every "Step" click and,
    // if so, sets activeCodeQuestion to a freshly generated exercise
    // (clearing it otherwise) — so this reflects the CURRENT course, not
    // whatever question happened to exist earliest in the session.
    if (activeCodeQuestion) {
      return (
        <div className="flex flex-col h-full bg-white">
          <PanelHeader
            onMinimize={onMinimize}
            onToggleMaximize={onToggleMaximize}
            isMaximized={isMaximized}
            title={headerTitle}
            onReviewTab={() => setMode('review-tab')}
            isReviewTab={false}
          />
          <StrategyBackBar label="Stepwise Learning" onBack={handleBackToChat} />
          {/* key forces a full remount whenever the active question
              changes — without it, React reuses the same component
              instance across two different generated questions and none
              of its internal state (the editor's `code`, and
              DecompositionPanel's whole session) resets, so a stale
              tree from the previous question stays on screen. */}
          <CodeDecompositionView
            key={activeCodeQuestion.question}
            question={activeCodeQuestion.question}
            starterCode={activeCodeQuestion.starterCode}
          />
        </div>
      );
    }

    // Check for resumable session
    let resumeSessionId: string | null = null;
    try {
      const stored = localStorage.getItem(`stepwise_session_${courseId}`);
      if (stored) {
        const parsed = JSON.parse(stored);
        // Only resume if less than 24 hours old
        if (parsed?.sessionId && Date.now() - parsed.timestamp < 24 * 60 * 60 * 1000) {
          resumeSessionId = parsed.sessionId;
        } else {
          localStorage.removeItem(`stepwise_session_${courseId}`);
        }
      }
    } catch {
      // ignore localStorage errors
    }

    return (
      <div className="flex flex-col h-full bg-white">
        <PanelHeader
          onMinimize={onMinimize}
          onToggleMaximize={onToggleMaximize}
          isMaximized={isMaximized}
          title={headerTitle}
          onReviewTab={() => setMode('review-tab')}
          isReviewTab={false}
        />
        <StrategyBackBar label="Stepwise Learning" onBack={handleBackToChat} />
        <StepwiseLearningView
          selectedText={selectedText || ''}
          courseId={courseId || ''}
          contentId={contentId}
          pageType={pageType}
          contentTitle={contentTitle || ''}
          documentId={sourceDocumentId}
          pageNumber={pdfCurrentPage}
          resumeSessionId={resumeSessionId}
          onComplete={handleBackToChat}
          onBack={handleBackToChat}
          onSaveForReview={handleSaveForReview}
        />
      </div>
    );
  }

  // ─── Distributed Practice Mode ──────────────────────────
  if (mode === 'distributed-practice') {
    return (
      <div className="flex flex-col h-full bg-white">
        <PanelHeader
          onMinimize={onMinimize}
          onToggleMaximize={onToggleMaximize}
          isMaximized={isMaximized}
          title={headerTitle}
          onReviewTab={() => setMode('review-tab')}
          isReviewTab={false}
        />
        <StrategyBackBar label="Distributed Practice" onBack={handleBackToChat} />
        <DistributedPracticeView
          selectedText={selectedText || ''}
          courseId={courseId || ''}
          contentId={contentId}
          pageType={pageType}
          contentTitle={contentTitle || ''}
          documentId={sourceDocumentId}
          pageNumber={pdfCurrentPage}
          onComplete={handleBackToChat}
          onBack={handleBackToChat}
          onSaveForReview={handleSaveForReview}
        />
      </div>
    );
  }

  // ─── Chat Mode ──────────────────────────────────────────
  return (
    <div className="relative flex flex-col h-full bg-white">
      <PanelHeader
        onMinimize={onMinimize}
        onToggleMaximize={onToggleMaximize}
        isMaximized={isMaximized}
        title={headerTitle}
        onReviewTab={() => setMode('review-tab')}
        isReviewTab={false}
      />

      {scopePicker && lessonOutline && (
        <LessonScopePicker
          outline={lessonOutline}
          currentKey={currentSlideKey}
          initialKeys={
            selectionScope?.itemId === lessonOutline.itemId
              ? selectionScope.slideKeys
              : quickPickKeys(lessonOutline, 'slide', currentSlideKey)
          }
          actionLabel={
            scopePicker.purpose === 'strategy'
              ? `Start ${strategyLabel(scopePicker.strategy)}`
              : 'Ask about these slides'
          }
          onCancel={() => setScopePicker(null)}
          onApply={(keys) =>
            adoptScope(keys, {
              via: 'picker',
              strategy: scopePicker.purpose === 'strategy' ? scopePicker.strategy : null,
            })
          }
        />
      )}

      {/* Lesson scope banner: which slides the assistant is working on */}
      {selectedText && selectionScope && (
        <div
          className="px-3 py-1.5 border-b border-blue-200 bg-blue-50 flex items-center gap-2 text-xs"
          data-testid="scope-banner"
        >
          <span className="text-blue-800 truncate flex-1 inline-flex items-center gap-1 min-w-0">
            <Layers size={14} className="shrink-0" />
            <span className="truncate">
              {selectionScope.label}
              {selectionScope.slideKeys.length > 1 && selectionScope.kind !== 'slides'
                ? ` (${selectionScope.slideKeys.length} slides)`
                : ''}
            </span>
          </span>
          {selectionScope.truncated && (
            <span
              className="text-[10px] text-amber-700 whitespace-nowrap"
              title="Only the first part of the text is used"
            >
              shortened
            </span>
          )}
          <button
            onClick={() => setScopePicker({ purpose: 'ask' })}
            className="text-blue-600 hover:text-blue-800 whitespace-nowrap"
          >
            Change
          </button>
          <button
            onClick={() => clearSelectedText()}
            className="text-gray-400 hover:text-gray-600 whitespace-nowrap"
          >
            Clear
          </button>
        </div>
      )}

      {/* Selected text banner */}
      {selectedText && !selectionScope && (
        <div className="px-3 py-1.5 border-b border-yellow-200 bg-yellow-50 flex items-center gap-2 text-xs">
          <span className="text-gray-600 truncate flex-1 inline-flex items-center gap-1">
            <TextSelect size={14} className="shrink-0" />
            &quot;{selectedText.slice(0, 60)}
            {selectedText.length > 60 ? '...' : ''}&quot;
          </span>
          <button
            onClick={() => {
              clearSelectedText();
              onClearAllHighlights?.();
            }}
            className="text-gray-400 hover:text-gray-600 whitespace-nowrap"
          >
            Clear
          </button>
        </div>
      )}

      {/* Due cards banner */}
      {dueCount > 0 && (
        <button
          onClick={() => navigate('/student/review-queue')}
          className="w-full px-3 py-1.5 border-b border-blue-200 bg-blue-50 text-xs text-blue-700 hover:bg-blue-100 transition-colors text-left flex items-center gap-2"
        >
          <Clock size={14} />
          <span>
            You have {dueCount} card{dueCount !== 1 ? 's' : ''} due!
          </span>
          <span className="ml-auto text-blue-500">Go to Review Queue &rarr;</span>
        </button>
      )}

      {/* Messages area */}
      <div className="flex-1 overflow-y-auto p-3 space-y-3">
        {messages.length === 0 ? (
          <div className="text-center text-gray-400 text-xs py-8">
            <div className="mb-2 flex justify-center">
              <GraduationCap size={28} className="text-gray-400" />
            </div>
            <p>Hi! I&apos;m your learning assistant.</p>
            <p className="mt-1">
              Ask me anything about your course material, or select text to use a learning strategy.
            </p>
          </div>
        ) : (
          messages.map((msg) => (
            <div key={msg.id}>
              <div
                className={`flex min-w-0 ${msg.role === 'user' ? 'justify-end' : 'justify-start'}`}
              >
                <div
                  className={`max-w-[80%] min-w-0 overflow-hidden px-3 py-2 rounded-lg text-xs ${
                    msg.role === 'user' ? 'bg-blue-600 text-white' : 'bg-gray-100 text-gray-800'
                  }`}
                  {...(msg.role === 'assistant'
                    ? {
                        'data-gals-ai-output': msg.id,
                        'data-gals-ai-channel': 'learning_assistant',
                      }
                    : {})}
                >
                  {msg.role === 'user' ? (
                    /* User bubbles render verbatim — no markdown / math
                       parsing on the student's own input. Preserves
                       newlines and avoids accidental rendering of
                       user-typed markup. */
                    <p className="whitespace-pre-wrap break-words">{msg.content}</p>
                  ) : (
                    /* `min-w-0` + `overflow-hidden` on the bubble are
                       what let the KaTeX overflow CSS in index.css
                       actually take effect — without them, the
                       inline-block math forces the bubble to grow past
                       80% of the column. */
                    <ChatMessageContent content={msg.content} className="text-xs" />
                  )}
                </div>
              </div>
              {msg.role === 'assistant' && notes && msg.content.trim().length > 0 && (
                <div className="mt-0.5 flex justify-start">
                  <button
                    type="button"
                    onClick={() => void saveToNotes(msg)}
                    disabled={savedToNotes.has(msg.id)}
                    className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] text-gray-400 hover:bg-gray-100 hover:text-gray-700 disabled:hover:bg-transparent disabled:text-green-600"
                  >
                    {savedToNotes.has(msg.id) ? (
                      <>
                        <BookmarkCheck size={11} /> Saved to notes
                      </>
                    ) : (
                      <>
                        <BookmarkPlus size={11} /> Save to notes
                      </>
                    )}
                  </button>
                </div>
              )}
              {/* Inline code question — the LLM decided this message was
                  a request for a coding exercise. Runs entirely
                  client-side via Pyodide; there's no grading, so
                  reporting a run just updates PageContext.codeContext for
                  the next turn (shared with the Playground). */}
              {msg.role === 'assistant' && msg.codeQuestion && (
                <div className="flex justify-start mt-1.5">
                  <div className="max-w-[95%] w-full min-w-0 overflow-hidden px-3 py-2 rounded-lg text-xs bg-gray-100 text-gray-800">
                    <Suspense fallback={<div className="text-gray-400">Loading code editor…</div>}>
                      <CodeQuestionMessage
                        question={msg.codeQuestion.question}
                        starterCode={msg.codeQuestion.starterCode}
                      />
                    </Suspense>
                  </div>
                </div>
              )}
              {/* Strategy suggestion card */}
              {msg.suggestedStrategy && STRATEGY_META[msg.suggestedStrategy] && (
                <div className="flex justify-start mt-1.5">
                  <button
                    onClick={() => {
                      const meta = STRATEGY_META[msg.suggestedStrategy!];
                      if (meta && courseId) {
                        handleInterventionClick(meta.mode);
                      }
                    }}
                    disabled={!courseId}
                    className={`max-w-[80%] flex items-center gap-2 px-3 py-2 rounded-lg border text-xs transition-colors ${
                      courseId
                        ? 'border-blue-300 bg-blue-50 text-blue-700 hover:bg-blue-100 cursor-pointer'
                        : 'border-gray-200 bg-gray-50 text-gray-400 cursor-not-allowed'
                    }`}
                  >
                    {STRATEGY_META[msg.suggestedStrategy]!.icon}
                    <div className="text-left">
                      <div className="font-medium">
                        Try: {STRATEGY_META[msg.suggestedStrategy]!.label}
                      </div>
                      <div className="text-[10px] opacity-75">
                        {STRATEGY_META[msg.suggestedStrategy]!.description}
                      </div>
                    </div>
                  </button>
                </div>
              )}
            </div>
          ))
        )}
        {/* Typing indicator */}
        {isSending && (
          <div className="flex justify-start">
            <div className="max-w-[80%] px-3 py-2 rounded-lg text-xs bg-gray-100 text-gray-500 flex items-center gap-1.5">
              <Loader size={12} className="animate-spin" />
              Thinking...
            </div>
          </div>
        )}
        <div ref={messagesEndRef} />
      </div>

      {/* Choice prompt when strategy clicked without selected text */}
      {pendingStrategy && (
        <div className="px-3 py-2.5 border-t border-blue-200 bg-blue-50">
          <div className="text-xs font-medium text-blue-800 mb-2">
            How would you like to apply {strategyLabel(pendingStrategy)}?
          </div>
          <div className="flex flex-col gap-1.5">
            {/* Interactive lesson: choose how much of the topic to cover. */}
            {lessonOutline && (
              <>
                {quickPickKeys(lessonOutline, 'slide', currentSlideKey).length > 0 && (
                  <ScopeOption
                    icon={<TextSelect size={14} />}
                    title="This slide"
                    hint="Only the slide on screen"
                    onClick={() =>
                      adoptScope(quickPickKeys(lessonOutline, 'slide', currentSlideKey), {
                        via: 'quick',
                        strategy: pendingStrategy,
                      })
                    }
                  />
                )}
                {currentSection(lessonOutline, currentSlideKey) &&
                  quickPickKeys(lessonOutline, 'subsection', currentSlideKey).length > 1 && (
                    <ScopeOption
                      icon={<Layers size={14} />}
                      title="This sub-section"
                      hint={currentSection(lessonOutline, currentSlideKey)!.title}
                      onClick={() =>
                        adoptScope(quickPickKeys(lessonOutline, 'subsection', currentSlideKey), {
                          via: 'quick',
                          strategy: pendingStrategy,
                        })
                      }
                    />
                  )}
                <ScopeOption
                  icon={<BookOpen size={14} />}
                  title="Whole topic"
                  hint={lessonOutline.topicTitle}
                  onClick={() =>
                    adoptScope(quickPickKeys(lessonOutline, 'topic', currentSlideKey), {
                      via: 'quick',
                      strategy: pendingStrategy,
                    })
                  }
                />
                <ScopeOption
                  icon={<ListChecks size={14} />}
                  title="Choose slides…"
                  hint="Pick slides or sub-sections"
                  onClick={() => setScopePicker({ purpose: 'strategy', strategy: pendingStrategy })}
                />
              </>
            )}
            {/* Show "use entire page" whenever we're on a lesson — for
                PAGE-type items the handler extracts text from contentText,
                for PDF-type items it clears selection and lets the backend
                find the matching source PDF via contentId. */}
            {!lessonOutline && (contentText || contentId) && (
              <button
                onClick={handleUseEntirePage}
                className="w-full text-left text-xs px-3 py-2 rounded-lg bg-white border border-blue-200 text-blue-700 hover:bg-blue-100 transition-colors flex items-center gap-2"
              >
                <BookOpen size={14} />
                <div>
                  <div className="font-medium">Use entire page content</div>
                  <div className="text-[10px] text-blue-500">
                    Apply to the full lesson on this page
                  </div>
                </div>
              </button>
            )}
            <button
              onClick={handleDismissPrompt}
              className="w-full text-left text-xs px-3 py-2 rounded-lg bg-white border border-blue-200 text-blue-700 hover:bg-blue-100 transition-colors flex items-center gap-2"
            >
              <TextSelect size={14} />
              <div>
                <div className="font-medium">Select specific text first</div>
                <div className="text-[10px] text-blue-500">
                  Highlight text on the page, then try again
                </div>
              </div>
            </button>
          </div>
        </div>
      )}

      {/* Choice prompt when "Step" finds this is a coding course — Coding
          Steps (DBox) vs the regular reading-comprehension flow, rather
          than deciding for the student. */}
      {pendingCodingChoice && (
        <div className="px-3 py-2.5 border-t border-blue-200 bg-blue-50">
          <div className="text-xs font-medium text-blue-800 mb-2">
            This looks like a coding course. Which kind of step-by-step practice?
          </div>
          <div className="flex flex-col gap-1.5">
            <button
              onClick={() => void handleChooseCodingSteps()}
              className="w-full text-left text-xs px-3 py-2 rounded-lg bg-white border border-blue-200 text-blue-700 hover:bg-blue-100 transition-colors flex items-center gap-2"
            >
              <Code2 size={14} />
              <div>
                <div className="font-medium">Coding Steps</div>
                <div className="text-[10px] text-blue-500">
                  Break a coding exercise into a step tree (DBox)
                </div>
              </div>
            </button>
            <button
              onClick={handleChooseReadingSteps}
              className="w-full text-left text-xs px-3 py-2 rounded-lg bg-white border border-blue-200 text-blue-700 hover:bg-blue-100 transition-colors flex items-center gap-2"
            >
              <Footprints size={14} />
              <div>
                <div className="font-medium">Reading Steps</div>
                <div className="text-[10px] text-blue-500">
                  Break the reading material into comprehension steps
                </div>
              </div>
            </button>
          </div>
        </div>
      )}

      {/* Intervention buttons (always visible) */}
      {!pendingStrategy && !pendingCodingChoice && (
        <div className="px-3 py-2 border-t border-gray-100 bg-gray-50">
          {isResolvingVlm ? (
            <div className="flex items-center gap-2 text-xs text-amber-700 py-1">
              <Loader size={12} className="animate-spin" />
              Describing image slides…
            </div>
          ) : isCheckingStepwiseCourse ? (
            <div className="flex items-center gap-2 text-xs text-amber-700 py-1">
              <Loader size={12} className="animate-spin" />
              Checking course type…
            </div>
          ) : isGeneratingCodeQuestion ? (
            <div className="flex items-center gap-2 text-xs text-amber-700 py-1">
              <Loader size={12} className="animate-spin" />
              Generating a coding exercise…
            </div>
          ) : (
            <>
              <div className="text-xs text-gray-500 mb-1.5">Apply learning strategy:</div>
              {!courseId && (
                <div className="text-[10px] text-amber-600 mb-1">
                  Navigate to a course to use learning strategies.
                </div>
              )}
              <div className="flex flex-wrap gap-1.5">
                <InterventionButton
                  label="Practice"
                  icon={<FlaskConical size={12} />}
                  onClick={() => void handleInterventionClick('practice-testing')}
                  disabled={!courseId}
                  ready={sourceDocumentId ? pregenReady['practice-testing'] : undefined}
                />
                <InterventionButton
                  label="Distributed"
                  icon={<Layers size={12} />}
                  onClick={() => void handleInterventionClick('distributed-practice')}
                  disabled={!courseId}
                  ready={sourceDocumentId ? pregenReady['distributed-practice'] : undefined}
                />
                <InterventionButton
                  label="Step"
                  icon={<Footprints size={12} />}
                  onClick={() => void handleInterventionClick('stepwise-learning')}
                  disabled={!courseId}
                  ready={sourceDocumentId ? pregenReady['stepwise-learning'] : undefined}
                />
                <InterventionButton
                  label="Elab"
                  icon={<MessageCircleQuestion size={12} />}
                  onClick={() => void handleInterventionClick('interrogative-elaboration')}
                  disabled={!courseId}
                  ready={sourceDocumentId ? pregenReady['interrogative-elaboration'] : undefined}
                />
              </div>
            </>
          )}
        </div>
      )}

      {/* Save status indicator */}
      {saveStatus !== 'idle' && (
        <div
          className={`px-3 py-1 text-xs text-center ${
            saveStatus === 'saving'
              ? 'bg-blue-50 text-blue-600'
              : saveStatus === 'saved'
                ? 'bg-green-50 text-green-600'
                : 'bg-red-50 text-red-600'
          }`}
        >
          {saveStatus === 'saving' && 'Saving to Review Tab...'}
          {saveStatus === 'saved' && 'Saved to Review Tab!'}
          {saveStatus === 'error' && 'Failed to save. Try again.'}
        </div>
      )}

      {/* Chat input */}
      <div className="px-3 py-2 border-t border-gray-200">
        {/* Ask about the slide on screen: puts its text in the question
            context (the yellow bar above), like a manual selection. */}
        {!selectedText && lessonOutline && (
          <div className="mb-1.5 flex flex-wrap gap-1.5">
            {quickPickKeys(lessonOutline, 'slide', currentSlideKey).length > 0 && (
              <button
                type="button"
                onClick={() =>
                  adoptScope(quickPickKeys(lessonOutline, 'slide', currentSlideKey), {
                    via: 'quick',
                    followsCurrent: true,
                  })
                }
                className="inline-flex items-center gap-1 rounded-full border border-blue-200 bg-blue-50 px-2.5 py-0.5 text-[11px] font-medium text-blue-700 hover:bg-blue-100"
              >
                <TextSelect size={12} /> Ask about this slide
              </button>
            )}
            <button
              type="button"
              onClick={() => setScopePicker({ purpose: 'ask' })}
              className="inline-flex items-center gap-1 rounded-full border border-blue-200 bg-white px-2.5 py-0.5 text-[11px] font-medium text-blue-700 hover:bg-blue-50"
            >
              <ListChecks size={12} /> Choose slides…
            </button>
          </div>
        )}
        {!selectedText &&
          !lessonOutline &&
          contentText &&
          stripMdxToPlainText(contentText).trim().length >= 20 && (
            <button
              type="button"
              onClick={() => {
                const slideText = stripMdxToPlainText(contentText);
                setSelectedText(slideText);
                slideContextRef.current = slideText;
                chatInputRef.current?.focus();
              }}
              className="mb-1.5 inline-flex items-center gap-1 rounded-full border border-blue-200 bg-blue-50 px-2.5 py-0.5 text-[11px] font-medium text-blue-700 hover:bg-blue-100"
            >
              <TextSelect size={12} /> Ask about this slide
            </button>
          )}
        {intentionOpen && (
          <div className="mb-1.5" data-testid="prompt-intention_tag">
            <div className="mb-1 text-[11px] text-gray-600">What do you need right now?</div>
            <div className="flex flex-wrap gap-1">
              {INTENTIONS.map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => {
                    track('INTENTION_TAGGED', {
                      courseId: courseId ?? undefined,
                      moduleItemId: contentId ?? undefined,
                      metadata: { intention: id, target: 'chatbot' },
                    });
                    setIntentionOpen(false);
                    chatInputRef.current?.focus();
                  }}
                  className="rounded-full border border-gray-300 px-2 py-0.5 text-[11px] text-gray-700 hover:bg-blue-50"
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
        )}
        <div className="flex gap-2">
          <input
            ref={chatInputRef}
            type="text"
            aria-label="Message the learning assistant"
            value={inputValue}
            onChange={(e) => setInputValue(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                void handleSend();
              }
            }}
            placeholder={selectedText ? 'Ask about these slides...' : 'Type a message...'}
            disabled={isSending}
            className="flex-1 text-xs border border-gray-300 rounded-lg px-3 py-1.5 focus:outline-none focus:border-blue-400 disabled:bg-gray-50"
          />
          <button
            onClick={() => void handleSend()}
            disabled={!inputValue.trim() || isSending}
            className="text-sm bg-blue-600 text-white px-3 py-1.5 rounded-lg hover:bg-blue-700 disabled:bg-gray-300 disabled:cursor-not-allowed transition-colors flex items-center justify-center"
          >
            <SendHorizontal size={14} />
          </button>
        </div>
        <p className="mt-1.5 text-center text-[10px] text-gray-400">
          The assistant can make mistakes. Double-check anything important.
        </p>
      </div>
    </div>
  );
}

// ─── Sub-components ──────────────────────────────────────

function PanelHeader({
  onMinimize,
  onToggleMaximize,
  isMaximized,
  onReviewTab,
  isReviewTab,
  title,
}: {
  title?: React.ReactNode;
  // Optional — the docked variant (StudentCourseViewPage) doesn't provide
  // these because the panel is already part of the page layout, not a
  // floating window. When undefined, the minimize / maximize / close
  // buttons aren't rendered. The header still works as a drag handle for
  // the floating wrapper because that uses the .chatbot-drag-handle class.
  onMinimize?: () => void;
  onToggleMaximize?: () => void;
  isMaximized: boolean;
  onReviewTab: () => void;
  isReviewTab: boolean;
}) {
  return (
    <div className="chatbot-drag-handle flex items-center justify-between px-3 py-2 bg-blue-600 text-white cursor-grab active:cursor-grabbing select-none rounded-t-lg">
      {title ?? (
        <div className="flex items-center gap-2 text-sm font-medium">
          <GraduationCap size={18} />
          <span>Learning Assistant</span>
        </div>
      )}
      <div className="flex items-center gap-1">
        <button
          onClick={(e) => {
            e.stopPropagation();
            onReviewTab();
          }}
          className={`w-6 h-6 flex items-center justify-center rounded hover:bg-blue-500 transition-colors ${
            isReviewTab ? 'bg-blue-500' : ''
          }`}
          title="My Reviews"
        >
          <BookMarked size={14} />
        </button>
        {onMinimize && (
          <button
            onClick={(e) => {
              e.stopPropagation();
              onMinimize();
            }}
            className="w-6 h-6 flex items-center justify-center rounded hover:bg-blue-500 transition-colors"
            title="Minimize"
          >
            <Minus size={14} />
          </button>
        )}
        {onToggleMaximize && (
          <button
            onClick={(e) => {
              e.stopPropagation();
              onToggleMaximize();
            }}
            className="w-6 h-6 flex items-center justify-center rounded hover:bg-blue-500 transition-colors"
            title={isMaximized ? 'Restore' : 'Maximize'}
          >
            {isMaximized ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
          </button>
        )}
        {onMinimize && (
          <button
            onClick={(e) => {
              e.stopPropagation();
              onMinimize();
            }}
            className="w-6 h-6 flex items-center justify-center rounded hover:bg-blue-500 transition-colors"
            title="Close"
          >
            <X size={14} />
          </button>
        )}
      </div>
    </div>
  );
}

/** One choice in the "How would you like to apply …?" prompt. */
function ScopeOption({
  icon,
  title,
  hint,
  onClick,
}: {
  icon: React.ReactNode;
  title: string;
  hint: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="w-full text-left text-xs px-3 py-2 rounded-lg bg-white border border-blue-200 text-blue-700 hover:bg-blue-100 transition-colors flex items-center gap-2"
    >
      <span className="shrink-0">{icon}</span>
      <div className="min-w-0">
        <div className="font-medium">{title}</div>
        <div className="text-[10px] text-blue-500 truncate">{hint}</div>
      </div>
    </button>
  );
}

function StrategyBackBar({ label, onBack }: { label: string; onBack: () => void }) {
  return (
    <div className="px-3 py-1.5 border-b border-gray-200 bg-gray-50 flex items-center gap-2">
      <button
        onClick={onBack}
        className="inline-flex items-center gap-1 text-xs text-blue-600 hover:text-blue-800 transition-colors"
      >
        <ArrowLeft size={14} />
        Back
      </button>
      <span className="text-xs text-gray-400">|</span>
      <span className="text-xs font-medium text-gray-600">{label}</span>
    </div>
  );
}

function InterventionButton({
  label,
  icon,
  onClick,
  disabled,
  ready,
}: {
  label: string;
  icon?: React.ReactNode;
  onClick: () => void;
  disabled?: boolean;
  ready?: boolean;
}) {
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      className={`text-xs px-2.5 py-1 rounded-full transition-colors inline-flex items-center gap-1 ${
        disabled
          ? 'bg-gray-100 border border-gray-200 text-gray-400 cursor-not-allowed'
          : 'bg-white border border-gray-300 text-gray-700 hover:bg-blue-50 hover:border-blue-300 hover:text-blue-700'
      }`}
    >
      {icon}
      {label}
      {ready === true && <Zap size={9} className="text-green-500 shrink-0" />}
      {ready === false && <Sparkles size={9} className="text-purple-400 shrink-0" />}
    </button>
  );
}
