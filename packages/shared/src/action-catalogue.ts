/**
 * The action catalogue: one entry per ActivityAction (Prompt B, B1). It is
 * the source of truth for what the platform records:
 *   level     ACT (learner action) | SYS (system) | QUALITY (capture health)
 *             | REF (reference outcome)
 *   side      who writes it: the browser, the API, or both
 *   kind      instant, or interval (has a duration or a closing event)
 *   surface   where it happens (Prompt A coverage matrix)
 *   textFields free-text metadata keys (recorded: consent is on the study
 *             consent form; TEXT_CONSENT_IN_APP=true gates them again)
 *   required / optional  metadata keys and their JSON type. Seeded on
 *             2026-11-26 from the keys present in every / some stored row
 *             of the local database (observedN rows); edit by hand since.
 *   deprecated in the enum, no emitter (kept: enum values are never dropped)
 *
 * docs/process-mining/ACTION_CATALOGUE.md is generated from this file
 * (pnpm --filter @ats/shared run gen:catalogue). CI checks that code, the
 * Prisma enum and library.v2.json agree with it
 * (apps/api/src/learning-events/catalogue.spec.ts).
 */
import { z } from 'zod';

export type ActionLevel = 'ACT' | 'SYS' | 'QUALITY' | 'REF';
export type MetaType = 'string' | 'number' | 'boolean' | 'object' | 'array' | 'any';

export interface ActionSpec {
  level: ActionLevel;
  side: 'client' | 'server' | 'both';
  kind: 'instant' | 'interval';
  surface: string;
  deprecated?: boolean;
  textFields?: string[];
  required?: Record<string, MetaType>;
  optional?: Record<string, MetaType>;
  /** Rows of this action in the local database when the catalogue was seeded. */
  observedN?: number;
}

export const ACTION_CATALOGUE = {
  SESSION_START: {
    level: 'SYS',
    side: 'server',
    kind: 'instant',
    surface: 'D Cross-cutting',
    required: { ipAddress: 'string', userAgent: 'string' },
    observedN: 610,
  },
  SESSION_END: {
    level: 'SYS',
    side: 'server',
    kind: 'instant',
    surface: 'D Cross-cutting',
    required: { durationSecs: 'number' },
    optional: { reason: 'string' },
    observedN: 672,
  },
  SESSION_HEARTBEAT: {
    level: 'SYS',
    side: 'client',
    kind: 'instant',
    surface: 'D Cross-cutting',
    deprecated: true,
  },
  MODULE_OPENED: {
    level: 'ACT',
    side: 'client',
    kind: 'instant',
    surface: 'B Mode A course page',
    required: { courseTitle: 'string', mode: 'string', moduleCount: 'number' },
    observedN: 471,
  },
  MODULE_ITEM_VIEWED: {
    level: 'ACT',
    side: 'client',
    kind: 'instant',
    surface: 'B Mode A course page; D Cross-cutting (every route change)',
    optional: {
      itemTitle: 'string',
      itemType: 'string',
      path: 'string',
      pdfFilename: 'string',
      search: 'string',
      summary: 'string',
    },
    observedN: 3938,
  },
  ASSESSMENT_STARTED: {
    level: 'REF',
    side: 'server', // one writer per action (CAP-02/21)
    kind: 'instant',
    surface: 'B legacy assessments (quiz)',
    required: { summary: 'string' },
    observedN: 536,
  },
  QUESTION_VIEWED: {
    level: 'ACT',
    side: 'client',
    kind: 'interval',
    surface: 'B Mode A practice testing / stepwise; B legacy assessment',
    optional: {
      interventionType: 'string',
      questionIndex: 'number',
      questionType: 'string',
      stepNumber: 'number',
      summary: 'string',
      totalSteps: 'number',
    },
    observedN: 768,
  },
  QUESTION_ANSWERED: {
    level: 'ACT',
    side: 'client',
    kind: 'instant',
    surface: 'B Mode A / C Mode B strategies',
    textFields: ['answer'],
    required: { interventionType: 'string' },
    optional: {
      action: 'string',
      answer: 'string',
      answerChanges: 'number',
      attempts: 'number',
      cardId: 'string',
      cardIndex: 'number',
      chatTurnCount: 'number',
      direction: 'string',
      editCount: 'number',
      flipped: 'boolean',
      hintShown: 'boolean',
      isCorrect: 'boolean',
      latencyMs: 'number',
      latencyMsToFirstKey: 'number',
      latencyMsToSubmit: 'number',
      peakChars: 'number',
      questionIndex: 'number',
      questionLength: 'number',
      questionType: 'string',
      seenCount: 'number',
      showAnswer: 'boolean',
      source: 'string',
      stepNumber: 'number',
      suggestionIndex: 'any',
      timeOnBackMs: 'number',
      timeOnFrontMs: 'number',
      totalCharsTyped: 'number',
      totalSteps: 'number',
      wordCount: 'number',
      wordsTyped: 'number',
    },
    observedN: 870,
  },
  ASSESSMENT_SUBMITTED: {
    level: 'REF',
    side: 'server', // one writer per action (CAP-02/21)
    kind: 'instant',
    surface: 'B legacy assessments (quiz)',
    required: { summary: 'string' },
    observedN: 515,
  },
  ASSESSMENT_GRADED: {
    level: 'REF',
    side: 'client',
    kind: 'instant',
    surface: 'B legacy assessments',
    deprecated: true,
  },
  DIALOGUE_SESSION_STARTED: {
    level: 'ACT',
    side: 'both',
    kind: 'interval',
    surface: 'C Mode B dialogue',
    required: { summary: 'string' },
    observedN: 51,
  },
  DIALOGUE_MESSAGE_SENT: {
    level: 'ACT',
    side: 'both',
    kind: 'instant',
    surface: 'C Mode B dialogue',
    textFields: ['messageText'],
    required: { role: 'string', summary: 'string' },
    optional: { messageText: 'string' },
    observedN: 82,
  },
  DIALOGUE_MESSAGE_RECEIVED: {
    level: 'ACT',
    side: 'server',
    kind: 'instant',
    surface: 'C Mode B dialogue',
    textFields: ['messageText'],
    required: { messageText: 'string', role: 'string', summary: 'string' },
    observedN: 50,
  },
  DIALOGUE_SESSION_ENDED: {
    level: 'ACT',
    side: 'client',
    kind: 'interval',
    surface: 'C Mode B dialogue',
    optional: { reason: 'string' },
    observedN: 2,
  },
  CHATBOT_MESSAGE_SENT: {
    level: 'ACT',
    side: 'client',
    kind: 'instant',
    surface: 'B Learning Assistant (docked chatbot, also beside lessons)',
    textFields: ['message'],
    required: { hasSelection: 'boolean' },
    optional: {
      contentTitle: 'string',
      message: 'string',
      messageChars: 'number',
      pageType: 'string',
      selectionLength: 'number',
      // Set when the context was built from chosen lesson slides (lessonScope.ts).
      scopeKind: 'string',
      scopeSlideKeys: 'array',
      scopeSectionIds: 'array',
      scopeTruncated: 'boolean',
    },
    observedN: 530,
  },
  CHATBOT_MESSAGE_RECEIVED: {
    level: 'ACT',
    side: 'client',
    kind: 'instant',
    surface: 'B Learning Assistant',
    textFields: ['reply'],
    optional: {
      contentTitle: 'string',
      reply: 'string',
      replyChars: 'number',
      suggestedStrategy: 'any',
    },
    observedN: 518,
  },
  INTERVENTION_TRIGGERED: {
    level: 'SYS',
    side: 'server',
    kind: 'instant',
    surface: 'A Interactive lesson (nudge); B Mode A / C Mode B strategy launch',
    required: { interventionType: 'string', triggerReason: 'string' },
    optional: { config: 'object', summary: 'string' },
    observedN: 308,
  },
  INTERVENTION_VIEWED: {
    level: 'ACT',
    side: 'client',
    kind: 'interval',
    surface: 'A Interactive lesson (nudge); B Mode A / C Mode B strategies',
    required: { contentTitle: 'string', hasSelection: 'boolean', interventionType: 'string' },
    optional: {
      cardCount: 'number',
      coverageMode: 'string',
      keyConceptCount: 'number',
      mcqCount: 'number',
      questionCount: 'number',
      resumed: 'boolean',
      shortAnswerCount: 'number',
      suggestedQuestionCount: 'number',
      totalSteps: 'number',
    },
    observedN: 265,
  },
  INTERVENTION_COMPLETED: {
    level: 'ACT',
    side: 'client',
    kind: 'interval',
    surface: 'A Interactive lesson (nudge accept); B Mode A / C Mode B strategies',
    required: { completed: 'boolean', interventionType: 'string', totalDurationMs: 'number' },
    optional: {
      averageAttemptsPerStep: 'number',
      cardsViewed: 'number',
      chatTurnCount: 'number',
      conceptsCovered: 'number',
      correctCount: 'number',
      depthRating: 'string',
      maxRepeatViews: 'number',
      percentCorrect: 'number',
      questionsAsked: 'number',
      score: 'number',
      stepsPassed: 'number',
      suggestionsUsed: 'number',
      totalAttempts: 'number',
      totalCards: 'number',
      totalQuestions: 'number',
      totalSteps: 'number',
    },
    observedN: 130,
  },
  INTERVENTION_DISMISSED: {
    level: 'ACT',
    side: 'client',
    kind: 'instant',
    surface: 'A Interactive lesson (nudge)',
  },
  PRACTICE_TEST_CONFIGURED: {
    level: 'SYS',
    side: 'server',
    kind: 'instant',
    surface: 'B Mode A / C Mode B practice testing',
    required: {
      coverageFallback: 'any',
      coverageMode: 'string',
      interventionType: 'string',
      mcqCount: 'number',
      pageEnd: 'any',
      pageStart: 'any',
      shortAnswerCount: 'number',
      subtopic: 'any',
      usedDefaults: 'boolean',
      usedTeacherDefaults: 'boolean',
    },
    observedN: 118,
  },
  SPACED_REP_CARD_VIEWED: {
    level: 'ACT',
    side: 'client',
    kind: 'instant',
    surface: 'B Mode A distributed practice; B review queue',
    required: { cardId: 'string' },
    optional: {
      cardCount: 'number',
      cardIndex: 'number',
      interventionType: 'string',
      seenCount: 'number',
      summary: 'string',
    },
    observedN: 307,
  },
  SPACED_REP_CARD_RATED: {
    level: 'ACT',
    side: 'server', // one writer per action (CAP-02/21)
    kind: 'instant',
    surface: 'B review queue',
    required: { cardId: 'string', summary: 'string' },
    optional: { nextReviewAt: 'string', quality: 'string', rating: 'number' },
    observedN: 254,
  },
  STUDY_MATERIAL_UPLOADED: {
    level: 'ACT',
    side: 'client',
    kind: 'instant',
    surface: 'C Mode B sources',
    required: { documentId: 'string', fileName: 'string', summary: 'string' },
    observedN: 41,
  },
  STUDY_GUIDE_GENERATED: {
    level: 'ACT',
    side: 'client',
    kind: 'instant',
    surface: 'C Mode B Guide tab',
    deprecated: true,
  },
  STUDIO_OUTPUT_REQUESTED: {
    level: 'ACT',
    side: 'client',
    kind: 'instant',
    surface: 'C Mode B "Studio" tab (study tools)',
    optional: { summary: 'string', type: 'string' },
    observedN: 1,
  },
  STUDIO_OUTPUT_VIEWED: {
    level: 'ACT',
    side: 'client',
    kind: 'instant',
    surface: 'C Mode B "Studio" tab',
    deprecated: true,
  },
  FEEDBACK_RECEIVED: {
    level: 'ACT',
    side: 'server',
    kind: 'instant',
    surface: 'B assessments; A Checkpoint AI feedback',
    textFields: ['feedback'],
    required: { source: 'string', slideKey: 'string', status: 'string', latencyMs: 'number' },
    optional: { verdict: 'string', model: 'string', feedback: 'string', answerChars: 'number' },
  },
  RECORDING_STARTED: {
    level: 'SYS',
    side: 'client',
    kind: 'interval',
    surface: 'D Cross-cutting (sensing)',
    required: { wallClockOffset: 'number' },
    observedN: 534,
  },
  RECORDING_STOPPED: {
    level: 'SYS',
    side: 'client',
    kind: 'interval',
    surface: 'D Cross-cutting (sensing)',
    observedN: 173,
  },
  RECORDING_SEGMENT_UPLOADED: {
    level: 'SYS',
    side: 'server',
    kind: 'interval',
    surface: 'D Cross-cutting (sensing)',
    required: { durationMs: 'number', fileSizeBytes: 'number', segmentId: 'string' },
    observedN: 903,
  },
  RECORDING_UPLOAD_FAILED: {
    level: 'QUALITY',
    side: 'server',
    kind: 'instant',
    surface: 'D Cross-cutting (sensing)',
    required: { error: 'string', segmentId: 'string' },
    observedN: 10,
  },
  RECORDING_RESUMED: {
    level: 'SYS',
    side: 'client',
    kind: 'instant',
    surface: 'D Cross-cutting (sensing)',
    deprecated: true,
  },
  PUPIL_SIZE_TRACKING_STARTED: {
    level: 'SYS',
    side: 'client',
    kind: 'interval',
    surface: 'D Cross-cutting (sensing)',
    observedN: 339,
  },
  PUPIL_SIZE_TRACKING_STOPPED: {
    level: 'SYS',
    side: 'client',
    kind: 'interval',
    surface: 'D Cross-cutting (sensing)',
    observedN: 1,
  },
  PUPIL_SIZE_BATCH_SUBMITTED: {
    level: 'SYS',
    side: 'server',
    kind: 'instant',
    surface: 'D Cross-cutting (sensing)',
    required: { readingCount: 'number' },
    observedN: 8103,
  },
  WEBGAZER_TRACKING_STARTED: {
    level: 'SYS',
    side: 'client',
    kind: 'interval',
    surface: 'D Cross-cutting (sensing)',
    observedN: 336,
  },
  WEBGAZER_TRACKING_STOPPED: {
    level: 'SYS',
    side: 'client',
    kind: 'interval',
    surface: 'D Cross-cutting (sensing)',
    observedN: 25,
  },
  WEBGAZER_CALIBRATION_STARTED: {
    level: 'SYS',
    side: 'server', // one writer per action (CAP-02/21)
    kind: 'instant',
    surface: 'D Cross-cutting (sensing)',
    required: { triggeredBy: 'string' },
    observedN: 307,
  },
  WEBGAZER_CALIBRATION_COMPLETED: {
    level: 'SYS',
    side: 'server', // one writer per action (CAP-02/21)
    kind: 'instant',
    surface: 'D Cross-cutting (sensing)',
    optional: { accuracy: 'number', triggeredBy: 'string' },
    observedN: 158,
  },
  WEBGAZER_CALIBRATION_SKIPPED: {
    level: 'SYS',
    side: 'client',
    kind: 'instant',
    surface: 'D Cross-cutting (sensing)',
    observedN: 297,
  },
  WEBGAZER_BATCH_SUBMITTED: {
    level: 'SYS',
    side: 'server',
    kind: 'instant',
    surface: 'D Cross-cutting (sensing)',
    required: { readingCount: 'number' },
    observedN: 5107,
  },
  WEBGAZER_RECALIBRATION_PROMPTED: {
    level: 'SYS',
    side: 'client',
    kind: 'instant',
    surface: 'D Cross-cutting (sensing)',
    deprecated: true,
  },
  PYFEAT_JOB_ENQUEUED: {
    level: 'SYS',
    side: 'server',
    kind: 'instant',
    surface: 'D Cross-cutting (sensing)',
    required: { jobId: 'string', sourceMinioKey: 'string' },
    observedN: 815,
  },
  PYFEAT_JOB_COMPLETED: {
    level: 'SYS',
    side: 'client',
    kind: 'instant',
    surface: 'D Cross-cutting (sensing)',
    deprecated: true,
  },
  PYFEAT_JOB_FAILED: {
    level: 'QUALITY',
    side: 'client',
    kind: 'instant',
    surface: 'D Cross-cutting (sensing)',
    deprecated: true,
  },
  EMOTION_SELF_REPORT: {
    level: 'REF',
    side: 'client',
    kind: 'instant',
    surface: 'D Cross-cutting',
    required: { emotion: 'string' },
    observedN: 170,
  },
  CODE_DECOMP_TREE_CHECKED: {
    level: 'ACT',
    side: 'server',
    kind: 'instant',
    surface: 'B Mode A Coding Steps (DBox code decomposition)',
    required: { correctCount: 'number', formationCheckCount: 'number', nodeCount: 'number' },
    observedN: 28,
  },
  CODE_DECOMP_NODE_HINT_VIEWED: {
    level: 'ACT',
    side: 'server',
    kind: 'instant',
    surface: 'B Mode A Coding Steps (DBox code decomposition)',
    required: { nodeId: 'string', stage: 'string', tier: 'string' },
    observedN: 16,
  },
  CODE_DECOMP_NODE_REVEALED: {
    level: 'ACT',
    side: 'server',
    kind: 'instant',
    surface: 'B Mode A Coding Steps (DBox code decomposition)',
    required: { stage: 'string' },
    optional: { mode: 'string', nodeId: 'string' },
    observedN: 56,
  },
  CODE_DECOMP_STAGE_ADVANCED: {
    level: 'ACT',
    side: 'server',
    kind: 'instant',
    surface: 'B Mode A Coding Steps (DBox code decomposition)',
    required: { fromStage: 'string', nodeCount: 'number', toStage: 'string' },
    observedN: 14,
  },
  CODE_DECOMP_MATCH_CHECKED: {
    level: 'ACT',
    side: 'server',
    kind: 'instant',
    surface: 'B Mode A Coding Steps (DBox code decomposition)',
    required: { implementedCount: 'number', matchCheckCount: 'number', nodeCount: 'number' },
    observedN: 6,
  },
  SLIDE_ENTERED: {
    level: 'ACT',
    side: 'client',
    kind: 'interval',
    surface: 'A Interactive lesson',
    required: {
      libraryVersion: 'string',
      seq: 'number',
      slideKey: 'string',
      slideType: 'string',
      visitNo: 'number',
    },
    observedN: 121,
  },
  SLIDE_EXITED: {
    level: 'ACT',
    side: 'client',
    kind: 'interval',
    surface: 'A Interactive lesson',
    required: {
      dwellMs: 'number',
      elapsedMs: 'number',
      exitReason: 'string',
      libraryVersion: 'string',
      maxVisiblePct: 'number',
      seq: 'number',
      slideKey: 'string',
      slideType: 'string',
    },
    observedN: 94,
  },
  ATTEMPT_STARTED: {
    level: 'ACT',
    side: 'client',
    kind: 'instant',
    surface: 'A Interactive lesson',
    required: {
      fieldKey: 'string',
      libraryVersion: 'string',
      msFromSlideEnter: 'number',
      seq: 'number',
      slideKey: 'string',
      slideType: 'string',
    },
    observedN: 14,
  },
  PREDICTION_COMMITTED: {
    level: 'ACT',
    side: 'client',
    kind: 'instant',
    surface: 'A Interactive lesson',
    textFields: ['text'],
    optional: {
      chars: 'number',
      kind: 'string',
      libraryVersion: 'string',
      msOnSlide: 'number',
      seq: 'number',
      slideKey: 'string',
      slideType: 'string',
      text: 'string',
    },
    observedN: 2,
  },
  REFERENCE_REVEALED: {
    level: 'ACT',
    side: 'client',
    kind: 'instant',
    surface: 'A Interactive lesson',
    required: {
      auto: 'boolean',
      libraryVersion: 'string',
      msSinceCommit: 'number',
      revealKind: 'string',
      seq: 'number',
      slideKey: 'string',
      slideType: 'string',
    },
    optional: { item: 'number' },
    observedN: 9,
  },
  GAP_NOTED: {
    level: 'ACT',
    side: 'client',
    kind: 'instant',
    surface: 'A Interactive lesson',
    textFields: ['text'],
    optional: {
      chars: 'number',
      item: 'number',
      libraryVersion: 'string',
      noGapStated: 'boolean',
      seq: 'number',
      slideKey: 'string',
      slideType: 'string',
      text: 'string',
    },
    observedN: 1,
  },
  BELIEF_COMMITTED: {
    level: 'ACT',
    side: 'client',
    kind: 'instant',
    surface: 'A Interactive lesson',
    textFields: ['text'],
    optional: {
      chars: 'number',
      choice: 'string',
      item: 'number',
      libraryVersion: 'string',
      msOnSlide: 'number',
      seq: 'number',
      slideKey: 'string',
      slideType: 'string',
      text: 'string',
    },
    observedN: 4,
  },
  BELIEF_REVISED: {
    level: 'ACT',
    side: 'client',
    kind: 'instant',
    surface: 'A Interactive lesson',
    optional: {
      changed: 'string',
      item: 'number',
      libraryVersion: 'string',
      seq: 'number',
      slideKey: 'string',
      slideType: 'string',
    },
    observedN: 4,
  },
  MCQ_ANSWERED: { level: 'ACT', side: 'client', kind: 'instant', surface: 'A Interactive lesson' },
  RATIONALE_SUBMITTED: {
    level: 'ACT',
    side: 'client',
    kind: 'instant',
    surface: 'A Interactive lesson',
    textFields: ['text'],
  },
  SELF_CHECK_SUBMITTED: {
    level: 'ACT',
    side: 'client',
    kind: 'instant',
    surface: 'A Interactive lesson',
    textFields: ['text'],
    optional: {
      chars: 'number',
      item: 'number',
      libraryVersion: 'string',
      msOnSlide: 'number',
      seq: 'number',
      slideKey: 'string',
      slideType: 'string',
      text: 'string',
    },
    observedN: 3,
  },
  RESULTS_RECORDED: {
    level: 'ACT',
    side: 'client',
    kind: 'instant',
    surface: 'A Interactive lesson',
    textFields: ['text'],
    optional: {
      chars: 'number',
      libraryVersion: 'string',
      msOnSlide: 'number',
      seq: 'number',
      slideKey: 'string',
      slideType: 'string',
      text: 'string',
    },
    observedN: 1,
  },
  CRITERION_SELF_SCORED: {
    level: 'ACT',
    side: 'client',
    kind: 'instant',
    surface: 'A Interactive lesson',
    required: {
      criterion: 'number',
      libraryVersion: 'string',
      seq: 'number',
      slideKey: 'string',
      slideType: 'string',
      value: 'number',
    },
    observedN: 5,
  },
  REFLECTION_SUBMITTED: {
    level: 'ACT',
    side: 'client',
    kind: 'instant',
    surface: 'A Interactive lesson',
    textFields: ['parts', 'text'],
  },
  CONFIDENCE_RATED: {
    level: 'ACT',
    side: 'client',
    kind: 'instant',
    surface: 'A Interactive lesson',
    optional: {
      item: 'string',
      libraryVersion: 'string',
      seq: 'number',
      slideKey: 'string',
      slideType: 'string',
      timing: 'string',
      value: 'number',
    },
    observedN: 1,
  },
  IDLE_STARTED: {
    level: 'ACT',
    side: 'client',
    kind: 'interval',
    surface: 'A Interactive lesson; D every other surface (metadata.surface)',
    required: { idleThresholdMs: 'number' },
    optional: { libraryVersion: 'string', seq: 'number', slideKey: 'string', surface: 'string' },
    observedN: 5,
  },
  IDLE_ENDED: {
    level: 'ACT',
    side: 'client',
    kind: 'interval',
    surface: 'A Interactive lesson; D every other surface (metadata.surface)',
    optional: { idleMs: 'number', libraryVersion: 'string', slideKey: 'string', surface: 'string' },
  },
  RUN_SETTINGS_RECORDED: {
    level: 'ACT',
    side: 'client',
    kind: 'instant',
    surface: 'A Prompt Lab (exercise/task/stretch slides)',
    optional: {
      libraryVersion: 'string',
      model: 'string',
      seq: 'number',
      slideKey: 'string',
      slideType: 'string',
      temperature: 'any',
      toolsEnabled: 'boolean',
    },
    observedN: 1,
  },
  PROMPT_GOAL_DECLARED: {
    level: 'ACT',
    side: 'client',
    kind: 'instant',
    surface: 'A Prompt Lab (exercise/task/stretch slides)',
    textFields: ['text'],
    optional: {
      chars: 'number',
      libraryVersion: 'string',
      seq: 'number',
      slideKey: 'string',
      slideType: 'string',
      text: 'string',
    },
    observedN: 1,
  },
  PROMPT_SUBMITTED: {
    level: 'ACT',
    side: 'client',
    kind: 'instant',
    surface: 'A Prompt Lab (exercise/task/stretch slides)',
    optional: {
      declaredExperiment: 'boolean',
      libraryVersion: 'string',
      model: 'string',
      promptTokens: 'number',
      runId: 'string',
      sampleNo: 'number',
      seq: 'number',
      slideKey: 'string',
      slideType: 'string',
      testCaseKey: 'any',
      versionNo: 'any',
    },
    observedN: 2,
  },
  OUTPUT_REGENERATED: {
    level: 'ACT',
    side: 'client',
    kind: 'instant',
    surface: 'A Prompt Lab (exercise/task/stretch slides)',
  },
  AI_OUTPUT_VIEWED: {
    level: 'ACT',
    side: 'client',
    kind: 'interval',
    surface: 'A Prompt Lab (exercise/task/stretch slides)',
    optional: {
      dwellMs: 'number',
      libraryVersion: 'string',
      responseWords: 'number',
      runId: 'string',
      seq: 'number',
      slideKey: 'string',
      slideType: 'string',
    },
    observedN: 2,
  },
  PROMPT_VERSION_SAVED: {
    level: 'ACT',
    side: 'client',
    kind: 'instant',
    surface: 'A Prompt Lab (exercise/task/stretch slides)',
  },
  PROMPT_REVISION_TAGGED: {
    level: 'ACT',
    side: 'client',
    kind: 'instant',
    surface: 'A Prompt Lab (exercise/task/stretch slides)',
  },
  TOKEN_COUNT_CHECKED: {
    level: 'ACT',
    side: 'client',
    kind: 'instant',
    surface: 'A Prompt Lab (exercise/task/stretch slides)',
    optional: {
      chars: 'number',
      learnerGuess: 'number',
      libraryVersion: 'string',
      seq: 'number',
      slideKey: 'string',
      slideType: 'string',
      tokens: 'number',
    },
    observedN: 2,
  },
  TEST_CASE_RUN: {
    level: 'ACT',
    side: 'client',
    kind: 'instant',
    surface: 'A Prompt Lab (exercise/task/stretch slides)',
  },
  TEST_RESULT_RECORDED: {
    level: 'ACT',
    side: 'client',
    kind: 'instant',
    surface: 'A Prompt Lab (exercise/task/stretch slides)',
  },
  OUTPUT_RATED: {
    level: 'ACT',
    side: 'client',
    kind: 'instant',
    surface: 'A Prompt Lab (exercise/task/stretch slides)',
  },
  OUTPUT_VERIFIED: {
    level: 'ACT',
    side: 'client',
    kind: 'instant',
    surface: 'A Prompt Lab (exercise/task/stretch slides)',
  },
  OUTPUT_COPIED: {
    level: 'ACT',
    side: 'client',
    kind: 'instant',
    surface: 'A Prompt Lab (exercise/task/stretch slides)',
  },
  OUTPUT_PASTED: {
    level: 'ACT',
    side: 'client',
    kind: 'instant',
    surface: 'A Interactive lesson (any [data-field-key] field)',
  },
  OUTPUT_EDITED: {
    level: 'ACT',
    side: 'client',
    kind: 'instant',
    surface: 'A Prompt Lab (exercise/task/stretch slides)',
  },
  TRANSFER_TASK_SUBMITTED: {
    level: 'REF',
    side: 'client',
    kind: 'instant',
    surface: 'A Interactive lesson',
    textFields: ['text'],
  },
  EF_OCCASION_STARTED: {
    level: 'REF',
    side: 'server',
    kind: 'interval',
    surface: 'E EF puzzles (/student/courses/:id/puzzles/:occasion)',
    required: { occasion: 'string' },
    observedN: 27,
  },
  EF_OCCASION_COMPLETED: {
    level: 'REF',
    side: 'server',
    kind: 'interval',
    surface: 'E EF puzzles (/student/courses/:id/puzzles/:occasion)',
    required: { durationMs: 'number', occasion: 'string' },
    observedN: 6,
  },
  EF_TASK_STARTED: {
    level: 'REF',
    side: 'server',
    kind: 'interval',
    surface: 'E EF puzzles (/student/courses/:id/puzzles/:occasion)',
    required: { attempt: 'number', occasion: 'string', of: 'number', task: 'string' },
    observedN: 77,
  },
  EF_TASK_COMPLETED: {
    level: 'REF',
    side: 'server',
    kind: 'interval',
    surface: 'E EF puzzles (/student/courses/:id/puzzles/:occasion)',
    required: { attempt: 'number', durationMs: 'number', occasion: 'string', task: 'string' },
    observedN: 64,
  },
  EF_TASK_INTERRUPTED: {
    level: 'QUALITY',
    side: 'server',
    kind: 'instant',
    surface: 'E EF puzzles (/student/courses/:id/puzzles/:occasion)',
    required: { attempt: 'number', occasion: 'string', task: 'string' },
    observedN: 8,
  },
  EF_QUESTIONNAIRE_SUBMITTED: {
    level: 'REF',
    side: 'server',
    kind: 'instant',
    surface: 'E EF puzzles (/student/courses/:id/puzzles/:occasion)',
    required: { items: 'number', occasion: 'string' },
    observedN: 20,
  },
  GATE_UNLOCKED: {
    level: 'SYS',
    side: 'server',
    kind: 'instant',
    surface: 'D Cross-cutting (course gates, staff override)',
    required: { by: 'string', gateId: 'string', occasion: 'string' },
    observedN: 6,
  },
  KNOWLEDGE_TEST_OPENED: {
    level: 'REF',
    side: 'client',
    kind: 'interval',
    surface: 'F Knowledge tests (/knowledge-check)',
    required: {
      attemptId: 'string',
      form: 'string',
      kind: 'string',
      order: 'string',
    },
    // null for the pre-test and post-test (not tied to a session)
    optional: { sessionNo: 'number' },
    observedN: 32,
  },
  KNOWLEDGE_TEST_ITEM_VIEWED: {
    level: 'REF',
    side: 'client',
    kind: 'instant',
    surface: 'F Knowledge tests (/knowledge-check)',
    required: { msFromOpen: 'number', slot: 'number', type: 'string' },
    observedN: 250,
  },
  KNOWLEDGE_TEST_ITEM_ANSWERED: {
    level: 'REF',
    side: 'client',
    kind: 'instant',
    surface: 'F Knowledge tests (/knowledge-check)',
    required: { attemptNo: 'number', changed: 'boolean', slot: 'number', type: 'string' },
    optional: { chars: 'number', option: 'string', options: 'array' },
    observedN: 43,
  },
  KNOWLEDGE_TEST_ITEM_SKIPPED: {
    level: 'REF',
    side: 'client',
    kind: 'instant',
    surface: 'F Knowledge tests (/knowledge-check)',
    required: { slot: 'number' },
    observedN: 187,
  },
  KNOWLEDGE_TEST_SUBMITTED: {
    level: 'REF',
    side: 'server',
    kind: 'interval',
    surface: 'F Knowledge tests (/knowledge-check)',
    required: {
      attemptId: 'string',
      durationMs: 'number',
      form: 'string',
      kind: 'string',
      omitted: 'number',
      sessionNo: 'any',
    },
    observedN: 14,
  },
  KNOWLEDGE_TEST_GATE_BLOCKED: {
    level: 'SYS',
    side: 'server',
    kind: 'instant',
    surface: 'F Knowledge tests (/knowledge-check)',
    required: { kind: 'string', reason: 'string', sessionNo: 'any' },
    observedN: 39,
  },
  BATTERY_OPENED: {
    level: 'REF',
    side: 'client',
    kind: 'interval',
    surface: 'H Battery pre/post checks (/battery)',
    required: {
      attemptId: 'string',
      form: 'string',
      items: 'number',
      resumed: 'boolean',
      role: 'string',
    },
  },
  BATTERY_ITEM_SHOWN: {
    level: 'REF',
    side: 'client',
    kind: 'instant',
    surface: 'H Battery pre/post checks (/battery)',
    required: { attemptId: 'string', format: 'string', position: 'number' },
  },
  BATTERY_ITEM_ANSWERED: {
    level: 'REF',
    side: 'client',
    kind: 'instant',
    surface: 'H Battery pre/post checks (/battery)',
    required: {
      attemptId: 'string',
      changed: 'boolean',
      format: 'string',
      ihlty: 'boolean',
      position: 'number',
    },
    optional: {
      chars: 'number',
      confidence: 'number',
      option: 'string',
      order: 'array',
      reason: 'string',
      tier1: 'string',
      tier2: 'string',
      verdict: 'string',
    },
  },
  BATTERY_ITEM_EXITED: {
    level: 'REF',
    side: 'client',
    kind: 'instant',
    surface: 'H Battery pre/post checks (/battery)',
    required: { activeMs: 'number', attemptId: 'string', dwellMs: 'number', position: 'number' },
  },
  BATTERY_DECLARATION: {
    level: 'REF',
    side: 'client',
    kind: 'instant',
    surface: 'H Battery pre/post checks (/battery)',
    required: { attemptId: 'string', declaration: 'string' },
  },
  BATTERY_SUBMITTED: {
    level: 'REF',
    side: 'server',
    kind: 'interval',
    surface: 'H Battery pre/post checks (/battery)',
    required: {
      attemptId: 'string',
      flags: 'object',
      form: 'string',
      ihlty: 'number',
      omitted: 'number',
      role: 'string',
    },
    optional: { activeMs: 'number', declaration: 'string' },
  },
  BATTERY_GATE_BLOCKED: {
    level: 'SYS',
    side: 'server',
    kind: 'instant',
    surface: 'H Battery pre/post checks (/battery)',
    required: { reason: 'string', role: 'string' },
  },
  BATTERY_LOCK_BLOCKED: {
    level: 'SYS',
    side: 'server',
    kind: 'instant',
    surface: 'H Battery pre/post checks (/battery)',
    required: { attemptId: 'string', feature: 'string' },
  },
  NOTE_CREATED: {
    level: 'ACT',
    side: 'client',
    kind: 'instant',
    surface: 'G Course Notes tab / page highlights (study_notes)',
    required: {
      anchored: 'boolean',
      chars: 'number',
      color: 'any',
      libraryVersion: 'string',
      noteId: 'string',
      quoteChars: 'number',
      slideKey: 'string',
      source: 'string',
    },
    observedN: 12,
  },
  NOTE_EDITED: {
    level: 'ACT',
    side: 'client',
    kind: 'instant',
    surface: 'G Course Notes tab / page highlights (study_notes)',
  },
  NOTE_DELETED: {
    level: 'ACT',
    side: 'client',
    kind: 'instant',
    surface: 'G Course Notes tab / page highlights (study_notes)',
  },
  HIGHLIGHT_CREATED: {
    level: 'ACT',
    side: 'client',
    kind: 'instant',
    surface: 'G Course Notes tab / page highlights (study_notes)',
    required: {
      color: 'string',
      libraryVersion: 'string',
      noteId: 'string',
      quoteChars: 'number',
      slideKey: 'string',
      source: 'string',
    },
    observedN: 12,
  },
  HIGHLIGHT_DELETED: {
    level: 'ACT',
    side: 'client',
    kind: 'instant',
    surface: 'G Course Notes tab / page highlights (study_notes)',
  },
  NOTES_VIEWED: {
    level: 'ACT',
    side: 'client',
    kind: 'instant',
    surface: 'G Course Notes tab / page highlights (study_notes)',
    required: { libraryVersion: 'string', noteCount: 'number' },
    observedN: 6,
  },
  CAMERA_BLOCKED: {
    level: 'QUALITY',
    side: 'client',
    kind: 'interval',
    surface: 'D Cross-cutting (webcam)',
    optional: { reason: 'string' },
    observedN: 2,
  },
  CAMERA_RESTORED: {
    level: 'QUALITY',
    side: 'client',
    kind: 'interval',
    surface: 'D Cross-cutting (webcam)',
    optional: { blockedMs: 'number', reason: 'string' },
    observedN: 1,
  },
  PAGE_LEFT: {
    level: 'SYS',
    side: 'client',
    kind: 'instant',
    surface: 'D Cross-cutting',
    required: { path: 'string' },
  },
  /** Practice-test item graded (correct, grader). */
  QUESTION_GRADED: {
    level: 'REF',
    side: 'server',
    kind: 'instant',
    surface: 'B Learning Assistant strategies',
    required: {
      interventionType: 'string',
      questionIndex: 'number',
      correct: 'boolean',
      graderType: 'string',
    },
    optional: { questionType: 'string', answered: 'boolean' },
  },
  /** Stepwise comprehension check judged correct. */
  STEP_CHECK_PASS: {
    level: 'REF',
    side: 'server',
    kind: 'instant',
    surface: 'B Learning Assistant strategies',
    required: { stepNumber: 'number', attempt: 'number', graderStatus: 'string' },
  },
  /** Stepwise check judged incorrect, or the grader failed (graderStatus error; the attempt is not counted). */
  STEP_CHECK_FAIL: {
    level: 'REF',
    side: 'server',
    kind: 'instant',
    surface: 'B Learning Assistant strategies',
    required: { stepNumber: 'number', attempt: 'number', graderStatus: 'string' },
  },
  /** Step passed after the last allowed attempt (answer shown), not by a correct answer. */
  STEP_FORCE_PASS: {
    level: 'SYS',
    side: 'server',
    kind: 'instant',
    surface: 'B Learning Assistant strategies',
    required: { stepNumber: 'number', attempt: 'number' },
  },
  /** Stepwise hint opened. */
  STEP_HINT_VIEWED: {
    level: 'ACT',
    side: 'client',
    kind: 'instant',
    surface: 'B Learning Assistant strategies',
    required: { stepNumber: 'number' },
    optional: { level: 'number' },
  },
  /** Practice-test results shown. */
  PRACTICE_RESULTS_VIEWED: {
    level: 'ACT',
    side: 'client',
    kind: 'instant',
    surface: 'B Learning Assistant strategies',
    required: { score: 'number' },
    optional: { totalQuestions: 'number' },
  },
  /** Explanation of a practice item expanded. */
  PRACTICE_EXPLANATION_VIEWED: {
    level: 'ACT',
    side: 'client',
    kind: 'instant',
    surface: 'B Learning Assistant strategies',
    required: { questionIndex: 'number' },
    optional: { correct: 'boolean' },
  },
  /** Note written on a practice result. */
  PRACTICE_NOTE_ADDED: {
    level: 'ACT',
    side: 'client',
    kind: 'instant',
    surface: 'B Learning Assistant strategies',
    textFields: ['text'],
    required: { chars: 'number' },
    optional: { text: 'string', questionIndex: 'number' },
  },
  /** Practice test saved to My Reviews. */
  PRACTICE_SAVED_TO_REVIEWS: {
    level: 'ACT',
    side: 'client',
    kind: 'instant',
    surface: 'B Learning Assistant strategies',
    optional: { reviewId: 'string' },
  },
  /** Try again: a new attempt at the practice test. */
  PRACTICE_RETRY_STARTED: {
    level: 'ACT',
    side: 'client',
    kind: 'instant',
    surface: 'B Learning Assistant strategies',
    optional: { attemptNo: 'number', previousInterventionId: 'string' },
  },
  /** Review queue (SM-2) opened. */
  REVIEW_QUEUE_OPENED: {
    level: 'ACT',
    side: 'client',
    kind: 'instant',
    surface: 'C Review queue',
    required: { dueCards: 'number' },
  },
  /** A review card shown (front). */
  CARD_VIEWED: {
    level: 'ACT',
    side: 'client',
    kind: 'instant',
    surface: 'C Review queue',
    required: { cardId: 'string' },
    optional: { flipped: 'boolean' },
  },
  /** Left a module item: dwell and active time (closes MODULE_ITEM_VIEWED). */
  ITEM_EXITED: {
    level: 'ACT',
    side: 'client',
    kind: 'interval',
    surface: 'D Course pages (Mode A)',
    required: { dwellMs: 'number', activeMs: 'number', reason: 'string' },
  },
  /** A PDF page was on screen: page and active time. */
  PDF_PAGE_VIEWED: {
    level: 'ACT',
    side: 'client',
    kind: 'interval',
    surface: 'D Course pages (Mode A)',
    required: { page: 'number', activeMs: 'number' },
    optional: { pageCount: 'number' },
  },
  /**
   * Text selected on a page (with the text: study consent form), or, with
   * source 'lesson_scope', lesson slides chosen as the assistant's context
   * (one slide, several, sub-sections, slides so far or the whole topic).
   */
  TEXT_SELECTED: {
    level: 'ACT',
    side: 'client',
    kind: 'instant',
    surface: 'D Course pages (Mode A)',
    textFields: ['text'],
    required: { chars: 'number', source: 'string' },
    optional: {
      page: 'number',
      text: 'string',
      via: 'string',
      purpose: 'string',
      strategy: 'string',
      scopeKind: 'string',
      scopeSlideKeys: 'array',
      scopeSectionIds: 'array',
      scopeTruncated: 'boolean',
    },
  },
  /** A learning-strategy chip clicked in the chatbot. */
  STRATEGY_CHIP_CLICKED: {
    level: 'ACT',
    side: 'client',
    kind: 'instant',
    surface: 'B Learning Assistant (docked chatbot, also beside lessons)',
    required: { strategy: 'string', hasSelection: 'boolean' },
    optional: {
      selectionLength: 'number',
      scopeKind: 'string',
      scopeSlideKeys: 'array',
      scopeSectionIds: 'array',
      scopeTruncated: 'boolean',
    },
  },
  /** A learner prompt was shown. */
  AFFORDANCE_SHOWN: {
    level: 'SYS',
    side: 'client',
    kind: 'instant',
    surface: 'E Learner prompts (WP5 G1, G2, G9)',
    required: { affordance: 'string' },
  },
  /** A learner prompt was closed without an answer. */
  AFFORDANCE_DISMISSED: {
    level: 'ACT',
    side: 'client',
    kind: 'instant',
    surface: 'E Learner prompts (WP5 G1, G2, G9)',
    required: { affordance: 'string' },
    optional: { msShown: 'number' },
  },
  /** Session goal chosen or written (goal card). */
  GOAL_SET: {
    level: 'ACT',
    side: 'client',
    kind: 'instant',
    surface: 'E Learner prompts (WP5 G1, G2, G9)',
    textFields: ['goal'],
    required: { goal: 'string', source: 'string' },
    optional: { chars: 'number' },
  },
  /** Why the learner opens help (intention tag). */
  INTENTION_TAGGED: {
    level: 'ACT',
    side: 'client',
    kind: 'instant',
    surface: 'E Learner prompts (WP5 G1, G2, G9)',
    required: { intention: 'string', target: 'string' },
  },
  /** Progress check answered: on track / stuck / not sure. */
  PROGRESS_CHECKED: {
    level: 'ACT',
    side: 'client',
    kind: 'instant',
    surface: 'E Learner prompts (WP5 G1, G2, G9)',
    required: { status: 'string' },
    optional: { activeMinutes: 'number' },
  },
  /** Confidence slider after a graded answer (0-100). */
  ANSWER_CONFIDENCE_RATED: {
    level: 'ACT',
    side: 'client',
    kind: 'instant',
    surface: 'E Learner prompts (WP5 G1, G2, G9)',
    required: { value: 'number', target: 'string' },
    optional: { questionIndex: 'number', interventionId: 'string' },
  },
  /** Back after a break: pick up where you left off, or not. */
  RESUME_ANSWERED: {
    level: 'ACT',
    side: 'client',
    kind: 'instant',
    surface: 'E Learner prompts (WP5 G1, G2, G9)',
    required: { choice: 'string', awayMs: 'number' },
  },
  /** End-of-session reflection (learned / still unclear). */
  SESSION_REFLECTION_SUBMITTED: {
    level: 'ACT',
    side: 'client',
    kind: 'instant',
    surface: 'E Learner prompts (WP5 G1, G2, G9)',
    textFields: ['learned', 'unclear'],
    required: { learnedChars: 'number', unclearChars: 'number' },
    optional: { learned: 'string', unclear: 'string' },
  },
  /** An announcement (maintenance, incident, notice) was shown to the learner. */
  ANNOUNCEMENT_VIEWED: {
    level: 'SYS',
    side: 'client',
    kind: 'instant',
    surface: 'D Cross-cutting (announcements)',
    required: { announcementId: 'string', kind: 'string' },
  },
  /** The learner acknowledged an announcement. */
  ANNOUNCEMENT_ACKNOWLEDGED: {
    level: 'ACT',
    side: 'client',
    kind: 'instant',
    surface: 'D Cross-cutting (announcements)',
    required: { announcementId: 'string', kind: 'string' },
  },
  // Collaborative project course, shared documents (docs/collab/DESIGN.md
  // section 7). Ids, counts and lengths only: document text lives in the
  // collab tables (collab_doc_update), never in the event stream.
  /**
   * The group workspace was opened. Every COLLAB_ event carries the collab
   * context: courseId on the event, groupId and projectId in metadata; the
   * session is also joined to the group in collab_session_link (Prompt 9).
   */
  COLLAB_WORKSPACE_OPENED: {
    level: 'ACT',
    side: 'client',
    kind: 'instant',
    surface: 'K Collaborative project course workspace (/student/collab)',
    required: { groupId: 'string', projectId: 'string' },
    optional: {
      documentCount: 'number',
      memberCount: 'number',
      snapshotMode: 'string',
      webcamKbps: 'number',
    },
  },
  /** A shared document tab was opened in the group workspace. */
  COLLAB_DOC_OPENED: {
    level: 'ACT',
    side: 'client',
    kind: 'instant',
    surface: 'K Collaborative project course workspace (/student/collab)',
    required: { documentId: 'string', groupId: 'string' },
    optional: { projectId: 'string', access: 'string' },
  },
  /** Editing summary for every 10 s of editing in a shared document. */
  COLLAB_DOC_EDIT_BATCH: {
    level: 'ACT',
    side: 'client',
    kind: 'interval',
    surface: 'K Collaborative project course workspace (/student/collab)',
    required: {
      documentId: 'string',
      groupId: 'string',
      charsInserted: 'number',
      charsDeleted: 'number',
    },
    optional: {
      ownCharsDeleted: 'number',
      othersCharsDeleted: 'number',
      blocksTouched: 'number',
      windowMs: 'number',
      projectId: 'string',
      // Spreadsheets (kind 'sheet'): change batches and cell changes in the window; chars stay 0.
      kind: 'string',
      sheetOpBatches: 'number',
      sheetCellOps: 'number',
    },
  },
  /**
   * Every 5 s while the learner reads a shared document (tab visible and
   * focused, input in the last 120 s): whose text is in view, as characters
   * per author user id over the blocks on screen. Counts only, never text.
   */
  COLLAB_DOC_VIEWPORT: {
    level: 'ACT',
    side: 'client',
    kind: 'interval',
    surface: 'K Collaborative project course workspace (/student/collab)',
    required: { documentId: 'string', groupId: 'string', authorsInView: 'object' },
    optional: {
      projectId: 'string',
      ownCharsInView: 'number',
      othersCharsInView: 'number',
      blocksInView: 'number',
      windowMs: 'number',
    },
  },
  /** A member set or changed (edited) the group's goal for the week (Prompt 10). Goal text is in collab_probe_response. */
  COLLAB_GROUP_GOAL_SET: {
    level: 'ACT',
    side: 'client',
    kind: 'instant',
    surface: 'K Collaborative project course workspace (/student/collab)',
    required: { groupId: 'string' },
    optional: { projectId: 'string', goalLength: 'number', msShown: 'number', edited: 'boolean' },
  },
  /** "Has your group talked outside GALS since your last visit?" answered; details in collab_meeting_log. */
  COLLAB_MEETING_LOG_ANSWERED: {
    level: 'ACT',
    side: 'client',
    kind: 'instant',
    surface: 'K Collaborative project course workspace (/student/collab)',
    required: { groupId: 'string', met: 'boolean' },
    optional: {
      projectId: 'string',
      how: 'string',
      minutes: 'number',
      hasDecided: 'boolean',
      withDetails: 'boolean',
    },
  },
  /** Peer and self ratings submitted for a milestone; the scores are only in collab_peer_rating (staff only). */
  COLLAB_PEER_RATING_SUBMITTED: {
    level: 'ACT',
    side: 'client',
    kind: 'instant',
    surface: 'K Collaborative project course workspace (/student/collab)',
    required: { groupId: 'string', milestoneId: 'string', rateeCount: 'number' },
    optional: { projectId: 'string', withComments: 'number' },
  },
  /** Individual milestone reflection after a submission; answers in collab_probe_response. */
  COLLAB_REFLECTION_SUBMITTED: {
    level: 'ACT',
    side: 'client',
    kind: 'instant',
    surface: 'K Collaborative project course workspace (/student/collab)',
    required: { groupId: 'string', milestoneId: 'string' },
    optional: { projectId: 'string', wentWellLength: 'number', changeLength: 'number' },
  },
  /**
   * A chart in a group spreadsheet was changed (change: added | edited |
   * deleted | moved | resized | copied | restored). The chart's type and the
   * size of its cell range; never the cell values.
   */
  COLLAB_SHEET_CHART_CHANGED: {
    level: 'ACT',
    side: 'client',
    kind: 'instant',
    surface: 'K Collaborative project course workspace (/student/collab)',
    required: { documentId: 'string', groupId: 'string', chartId: 'string', change: 'string' },
    optional: { chartType: 'string', cells: 'number', projectId: 'string' },
  },
  /**
   * A spreadsheet chart in a shared document: pasted (linked to its table),
   * unlinked, updated from the spreadsheet with "Update now", or resized
   * (change: pasted | unlinked | refreshed | resized). documentId is the
   * text document, sheetDocumentId the spreadsheet; never the values.
   */
  COLLAB_DOC_CHART_CHANGED: {
    level: 'ACT',
    side: 'client',
    kind: 'instant',
    surface: 'K Collaborative project course workspace (/student/collab)',
    required: {
      documentId: 'string',
      groupId: 'string',
      sheetDocumentId: 'string',
      chartId: 'string',
      change: 'string',
    },
    optional: { linked: 'boolean', projectId: 'string' },
  },
  /** An earlier version of a shared document was opened (read-only). */
  COLLAB_DOC_VERSION_VIEWED: {
    level: 'ACT',
    side: 'client',
    kind: 'instant',
    surface: 'K Collaborative project course workspace (/student/collab)',
    required: { documentId: 'string', snapshotId: 'string' },
    optional: { groupId: 'string' },
  },
  /** An earlier version was restored (as new, logged edits). */
  COLLAB_DOC_RESTORED: {
    level: 'ACT',
    side: 'client',
    kind: 'instant',
    surface: 'K Collaborative project course workspace (/student/collab)',
    required: { documentId: 'string', snapshotId: 'string' },
    optional: { groupId: 'string' },
  },
  /** A project resource or dataset was opened in the workspace viewer. */
  COLLAB_RESOURCE_OPENED: {
    level: 'ACT',
    side: 'client',
    kind: 'instant',
    surface: 'K Collaborative project course workspace (/student/collab)',
    required: { resourceId: 'string', kind: 'string' },
    optional: { groupId: 'string', projectId: 'string', mime: 'string' },
  },
  /** A project resource or dataset was downloaded. */
  COLLAB_RESOURCE_DOWNLOADED: {
    level: 'ACT',
    side: 'client',
    kind: 'instant',
    surface: 'K Collaborative project course workspace (/student/collab)',
    required: { resourceId: 'string', kind: 'string' },
    optional: { groupId: 'string', projectId: 'string', mime: 'string' },
  },
  /** A group member submitted a document for a milestone. */
  COLLAB_SUBMISSION_CREATED: {
    level: 'ACT',
    side: 'client',
    kind: 'instant',
    surface: 'K Collaborative project course workspace (/student/collab)',
    required: { submissionId: 'string', milestoneId: 'string', documentId: 'string' },
    optional: { groupId: 'string', projectId: 'string' },
  },
  /** A group chat message was sent (counts and ids only; the text stays in collab tables). */
  COLLAB_CHAT_MESSAGE_SENT: {
    level: 'ACT',
    side: 'client',
    kind: 'instant',
    surface: 'K Collaborative project course workspace (/student/collab)',
    required: { messageId: 'string', length: 'number' },
    optional: {
      groupId: 'string',
      hasMention: 'boolean',
      replyTo: 'string',
      attachmentCount: 'number',
    },
  },
  /** A member edited their own chat message (the first version is kept). */
  COLLAB_CHAT_EDITED: {
    level: 'ACT',
    side: 'client',
    kind: 'instant',
    surface: 'K Collaborative project course workspace (/student/collab)',
    required: { messageId: 'string', length: 'number' },
    optional: { groupId: 'string' },
  },
  /** A member deleted their own chat message (soft delete; text kept for research). */
  COLLAB_CHAT_DELETED: {
    level: 'ACT',
    side: 'client',
    kind: 'instant',
    surface: 'K Collaborative project course workspace (/student/collab)',
    required: { messageId: 'string' },
    optional: { groupId: 'string' },
  },
  /** A file was attached in the group chat (after type checks, scan and metadata removal). */
  COLLAB_ATTACHMENT_UPLOADED: {
    level: 'ACT',
    side: 'client',
    kind: 'instant',
    surface: 'K Collaborative project course workspace (/student/collab)',
    required: { attachmentId: 'string', mime: 'string', sizeBytes: 'number' },
    optional: { groupId: 'string' },
  },
  /** A chat attachment was downloaded or opened. */
  COLLAB_ATTACHMENT_DOWNLOADED: {
    level: 'ACT',
    side: 'client',
    kind: 'instant',
    surface: 'K Collaborative project course workspace (/student/collab)',
    required: { attachmentId: 'string', mime: 'string' },
    optional: { groupId: 'string', sizeBytes: 'number' },
  },
  /** A chat attachment was pinned to the group's resources. */
  COLLAB_ATTACHMENT_PINNED: {
    level: 'ACT',
    side: 'client',
    kind: 'instant',
    surface: 'K Collaborative project course workspace (/student/collab)',
    required: { attachmentId: 'string', mime: 'string' },
    optional: { groupId: 'string', sizeBytes: 'number' },
  },
  /** A chat image was inserted into a shared document. */
  COLLAB_ATTACHMENT_INSERTED: {
    level: 'ACT',
    side: 'client',
    kind: 'instant',
    surface: 'K Collaborative project course workspace (/student/collab)',
    required: { attachmentId: 'string', documentId: 'string' },
    optional: { groupId: 'string', mime: 'string', sizeBytes: 'number' },
  },
  /** A comment thread was started on selected document text. */
  COLLAB_COMMENT_CREATED: {
    level: 'ACT',
    side: 'client',
    kind: 'instant',
    surface: 'K Collaborative project course workspace (/student/collab)',
    required: { threadId: 'string', documentId: 'string' },
    optional: { groupId: 'string', starter: 'string', length: 'number', quoteLength: 'number' },
  },
  /** A reply was added to a document comment thread. */
  COLLAB_COMMENT_REPLIED: {
    level: 'ACT',
    side: 'client',
    kind: 'instant',
    surface: 'K Collaborative project course workspace (/student/collab)',
    required: { threadId: 'string', documentId: 'string' },
    optional: { groupId: 'string', starter: 'string', length: 'number' },
  },
  /** A document comment thread was resolved. */
  COLLAB_COMMENT_RESOLVED: {
    level: 'ACT',
    side: 'client',
    kind: 'instant',
    surface: 'K Collaborative project course workspace (/student/collab)',
    required: { threadId: 'string', documentId: 'string' },
    optional: { groupId: 'string' },
  },
  /** A student asked their private AI assistant (lengths and context counts only). */
  COLLAB_AI_MESSAGE_SENT: {
    level: 'ACT',
    side: 'client',
    kind: 'instant',
    surface: 'K Collaborative project course workspace (/student/collab)',
    required: { aiMessageId: 'string', length: 'number' },
    optional: {
      groupId: 'string',
      projectId: 'string',
      documentId: 'string',
      resourceCount: 'number',
    },
  },
  /** The private AI assistant replied. */
  COLLAB_AI_REPLY_RECEIVED: {
    level: 'ACT',
    side: 'client',
    kind: 'instant',
    surface: 'K Collaborative project course workspace (/student/collab)',
    required: { aiMessageId: 'string', length: 'number' },
    optional: {
      groupId: 'string',
      projectId: 'string',
      llmTurnId: 'string',
      latencyMs: 'number',
      citationCount: 'number',
    },
  },
  /** A student inserted an AI reply into a shared document. */
  COLLAB_AI_INSERTED: {
    level: 'ACT',
    side: 'client',
    kind: 'instant',
    surface: 'K Collaborative project course workspace (/student/collab)',
    required: { aiMessageId: 'string', documentId: 'string' },
    optional: { groupId: 'string', projectId: 'string', llmTurnId: 'string', length: 'number' },
  },
  /** A student shared an AI reply to the group chat. */
  COLLAB_AI_SHARED: {
    level: 'ACT',
    side: 'client',
    kind: 'instant',
    surface: 'K Collaborative project course workspace (/student/collab)',
    required: { aiMessageId: 'string', chatMessageId: 'string' },
    optional: { groupId: 'string', projectId: 'string', llmTurnId: 'string', length: 'number' },
  },
  /** Text pasted into a document matched one of the student's own AI replies. */
  COLLAB_AI_PASTE_MATCHED: {
    level: 'ACT',
    side: 'client',
    kind: 'instant',
    surface: 'K Collaborative project course workspace (/student/collab)',
    required: { aiMessageId: 'string', documentId: 'string' },
    optional: {
      groupId: 'string',
      projectId: 'string',
      llmTurnId: 'string',
      similarity: 'number',
      length: 'number',
    },
  },
  /** Text pasted into a shared document, with where it came from (domain only here; the full address stays in collab tables). */
  COLLAB_PASTE_WITH_SOURCE: {
    level: 'ACT',
    side: 'client',
    kind: 'instant',
    surface: 'K Collaborative project course workspace (/student/collab)',
    required: { pasteId: 'string', method: 'string', confidence: 'number', length: 'number' },
    optional: { documentId: 'string', domain: 'string', groupId: 'string', projectId: 'string' },
  },
  /** A source was added to the group's Sources: by hand, or for a pasted block whose source was unknown. */
  COLLAB_SOURCE_ADDED: {
    level: 'ACT',
    side: 'client',
    kind: 'instant',
    surface: 'K Collaborative project course workspace (/student/collab)',
    required: { sourceId: 'string', kind: 'string', via: 'string' },
    optional: { domain: 'string', pasteId: 'string', groupId: 'string', projectId: 'string' },
  },
} satisfies Record<string, ActionSpec>;

export type CatalogueAction = keyof typeof ACTION_CATALOGUE;

/**
 * Library v2 vocabulary (library.v2.json `actions`) that is not itself a
 * platform action: how each term is realised on the platform, or that it
 * has no emitter yet. A library term must be a catalogue action or listed
 * here (CI check (c)).
 */
export const LIBRARY_VOCABULARY: Record<
  string,
  { status: 'renamed' | 'not_emitted'; realisedAs: string }
> = {
  TASK_OPENED: {
    status: 'renamed',
    realisedAs: 'MODULE_ITEM_VIEWED / MODULE_OPENED (no rule reads them)',
  },
  INSTRUCTIONS_VIEWED: {
    status: 'renamed',
    realisedAs: 'SLIDE_EXITED slideType=objectives, dwell >= T_orient (M01, rules.ts:162)',
  },
  REQUIREMENTS_VIEWED: {
    status: 'renamed',
    realisedAs: 'SLIDE_EXITED slideType=objectives (M01, rules.ts:162)',
  },
  RUBRIC_VIEWED: {
    status: 'renamed',
    realisedAs:
      'SLIDE_EXITED slideType=selfscore before (M01) or after (M14) first ATTEMPT_STARTED',
  },
  GOAL_ENTERED: {
    status: 'not_emitted',
    realisedAs: 'only PROMPT_GOAL_DECLARED inside the Prompt Lab',
  },
  PLAN_CREATED: { status: 'not_emitted', realisedAs: 'no emitter or substitute in code' },
  PLAN_EDITED: { status: 'not_emitted', realisedAs: 'no emitter or substitute in code' },
  RESOURCE_SELECTED: { status: 'not_emitted', realisedAs: 'no emitter or substitute in code' },
  CONTENT_OPENED: { status: 'renamed', realisedAs: 'SLIDE_ENTERED' },
  CONTENT_VIEWED: {
    status: 'renamed',
    realisedAs:
      'SLIDE_EXITED dwellMs >= T_read on title/theory/figure/example/concept (rules.ts:65,195)',
  },
  CONTENT_REVISITED: {
    status: 'renamed',
    realisedAs: 'derived visitNo from SLIDE_ENTERED incl. prior sessions (rules.ts:121)',
  },
  SEARCH_SUBMITTED: { status: 'not_emitted', realisedAs: 'notes search and PDF search not logged' },
  EXAMPLE_OPENED: {
    status: 'renamed',
    realisedAs: 'SLIDE_EXITED slideType=example inside M03 (rules.ts:65)',
  },
  EXPLANATION_REQUESTED: {
    status: 'not_emitted',
    realisedAs: 'chatbot turns are not typed as explanation requests',
  },
  EXPLANATION_VIEWED: { status: 'not_emitted', realisedAs: 'no emitter' },
  PROBLEM_OPENED: {
    status: 'renamed',
    realisedAs: 'SLIDE_ENTERED on mcq/check/exercise (no rule reads it)',
  },
  STEP_SUBMITTED: {
    status: 'not_emitted',
    realisedAs:
      'not mapped although stepwise QUESTION_ANSWERED carries stepNumber/isCorrect/attempts',
  },
  ANSWER_SUBMITTED: {
    status: 'renamed',
    realisedAs: 'MCQ_ANSWERED / SELF_CHECK_SUBMITTED / RESULTS_RECORDED (M06, M15, M24)',
  },
  CORRECT_RECORDED: { status: 'renamed', realisedAs: 'MCQ_ANSWERED.correct=true (M07, M23)' },
  INCORRECT_RECORDED: { status: 'renamed', realisedAs: 'MCQ_ANSWERED.correct!=true (M07)' },
  ERROR_TYPE_RECORDED: {
    status: 'renamed',
    realisedAs: 'MCQ_ANSWERED.misconceptionId (M07 detail)',
  },
  ANSWER_REVISED: {
    status: 'renamed',
    realisedAs: 'derived: re-save of a committed slide/item (revisions(), rules.ts:135) for M21',
  },
  HINT_REQUESTED: {
    status: 'not_emitted',
    realisedAs: 'not mapped although CODE_DECOMP_NODE_HINT_VIEWED exists',
  },
  HINT_OPENED: {
    status: 'not_emitted',
    realisedAs:
      'not mapped although CODE_DECOMP_NODE_HINT_VIEWED and stepwise QUESTION_ANSWERED.hintShown exist',
  },
  FEEDBACK_OPENED: {
    status: 'not_emitted',
    realisedAs: 'Checkpoint AI feedback and practice-test results are shown but never logged',
  },
  ERROR_REVIEWED: { status: 'not_emitted', realisedAs: 'no emitter or substitute in code' },
  SOLUTION_REQUESTED: {
    status: 'not_emitted',
    realisedAs: 'not mapped although CODE_DECOMP_NODE_REVEALED and stepwise showAnswer exist',
  },
  TUTOR_MESSAGE_SENT: { status: 'renamed', realisedAs: 'CHATBOT_MESSAGE_SENT (M08)' },
  PEER_HELP_REQUESTED: { status: 'not_emitted', realisedAs: 'no emitter or substitute in code' },
  HELP_DISMISSED: {
    status: 'not_emitted',
    realisedAs: 'listed as M12 input (rules.ts:895); no emitter',
  },
  PROGRESS_VIEWED: {
    status: 'not_emitted',
    realisedAs: 'course progress on the home page (bdf6ecd) is not logged',
  },
  SCORE_VIEWED: { status: 'not_emitted', realisedAs: 'no emitter or substitute in code' },
  RUBRIC_COMPARED: { status: 'not_emitted', realisedAs: 'no emitter or substitute in code' },
  ANSWER_COMPARED: { status: 'not_emitted', realisedAs: 'no emitter or substitute in code' },
  RETRY_STARTED: { status: 'not_emitted', realisedAs: 'no emitter or substitute in code' },
  RETURN_TO_CONTENT: {
    status: 'not_emitted',
    realisedAs: 'derivable from backward SLIDE_ENTERED but no deriver',
  },
  RESOURCE_CHANGED: { status: 'not_emitted', realisedAs: 'no emitter or substitute in code' },
  TASK_ABANDONED: {
    status: 'renamed',
    realisedAs: 'derived inside M20 (open off-task interval, rules.ts:551)',
  },
  TASK_RESUMED: {
    status: 'renamed',
    realisedAs: 'derived inside M20 interruption_resumed (rules.ts:561)',
  },
  FOCUS_LOST: {
    status: 'renamed',
    realisedAs: 'visibility_logs visibleState hidden|blurred (M20, M25 rules.ts:504)',
  },
  FOCUS_RETURNED: {
    status: 'renamed',
    realisedAs: 'visibility_logs visibleState visible (M20, M25)',
  },
  SESSION_STARTED: { status: 'renamed', realisedAs: 'SESSION_START' },
  SESSION_ENDED: { status: 'renamed', realisedAs: 'SESSION_END' },
  AI_HELP_PROMPT_CLASSIFIED: {
    status: 'renamed',
    realisedAs: 'ai_prompt_classifications rows (M33, M08 label); not an activity_logs action',
  },
  RAPID_RESPONSE_FLAGGED: {
    status: 'renamed',
    realisedAs: 'derived inside M24 isLowEffort (rules.ts:110)',
  },
  NEXT_ITEM_OPENED: {
    status: 'not_emitted',
    realisedAs: 'derivable from MODULE_ITEM_VIEWED / SLIDE_ENTERED but no deriver',
  },
  INTERVENTION_DISPLAYED: {
    status: 'renamed',
    realisedAs:
      'INTERVENTION_TRIGGERED (shown flag, nudges only) / INTERVENTION_VIEWED; but code also feeds learner-launched strategies into M34',
  },
  INTERVENTION_ACCEPTED: {
    status: 'renamed',
    realisedAs: 'INTERVENTION_COMPLETED (nudge accept, InteractiveLesson.tsx:163) (M34)',
  },
  DELAYED_TEST_SUBMITTED: {
    status: 'not_emitted',
    realisedAs: 'KNOWLEDGE_TEST_SUBMITTED kind=POST_STUDY could serve',
  },
  WORK_ARTIFACT_SUBMITTED: {
    status: 'not_emitted',
    realisedAs: 'no emitter or substitute in code',
  },
};

const ZOD: Record<MetaType, z.ZodTypeAny> = {
  string: z.string(),
  number: z.number(),
  boolean: z.boolean(),
  object: z.record(z.unknown()),
  array: z.array(z.unknown()),
  any: z.unknown(),
};

/** The metadata schema of an action: required keys typed, optional keys typed when present, others allowed. */
export function metadataSchema(action: string): z.ZodTypeAny | null {
  const spec = (ACTION_CATALOGUE as Record<string, ActionSpec>)[action];
  if (!spec) return null;
  const shape: Record<string, z.ZodTypeAny> = {};
  for (const [k, t] of Object.entries(spec.required ?? {})) shape[k] = ZOD[t];
  for (const [k, t] of Object.entries(spec.optional ?? {})) shape[k] = ZOD[t].nullish();
  return z.object(shape).passthrough();
}

/** Missing or mistyped metadata for an action ([] when valid; null when the action is unknown). */
export function checkMetadata(action: string, metadata: unknown): string[] | null {
  const schema = metadataSchema(action);
  if (!schema) return null;
  const r = schema.safeParse(metadata ?? {});
  return r.success
    ? []
    : r.error.issues.map((i) => `${i.path.join('.') || '(metadata)'}:${i.code}`);
}
