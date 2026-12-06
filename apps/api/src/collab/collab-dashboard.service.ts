import { Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import * as Y from 'yjs';
import { PrismaService } from '../prisma';
import {
  CATEGORIES,
  gini,
  sheetAuthorship,
  textAuthorship,
  toRuns,
  topSequences,
  topShare,
  transitions,
  wordCount,
  type Run,
  type SheetEntryLike,
} from './collab-dashboard';

/**
 * The teacher's group dashboard (PI request, 6 December 2026; staff door
 * only, /api/collab/admin/groups/:groupId/dashboard). For every member of a
 * group, over a time range:
 *  - contribution: writing (text still in the documents, from the Yjs
 *    structure; edits from the 10 s edit summaries), spreadsheets, discussion,
 *    AI use, sources, planning and reflection, submissions, active time,
 *    typing and clipboard, peer ratings received; balance across members;
 *  - thinking process: what members asked the AI (and its replies), group
 *    goals, reflections, meeting decisions, comments and chat, in time order;
 *  - action metrics: every workspace action counted per member;
 *  - sequences: each member's actions grouped into runs of one category, the
 *    transitions between categories and the most frequent three-step paths.
 * Authorship is the documents' state now; everything else is filtered by the
 * range. Computed on request (fine at PoC scale; a worker can take it over).
 */

const MAX_EVENTS = 60_000;
const MAX_RUNS_PER_MEMBER = 3_000;
const MAX_THINKING = 2_000;
const REPLY_CHARS = 1_500;
const MAX_ROWS = 20_000;

type Counts = Record<string, number>;
const inc = (o: Counts, k: string, by = 1) => (o[k] = (o[k] ?? 0) + by);

export interface ThinkingItem {
  at: string;
  userId: string;
  kind:
    | 'ai_question'
    | 'ai_reply'
    | 'goal'
    | 'reflection'
    | 'meeting'
    | 'comment'
    | 'chat'
    | 'submission';
  text: string;
  context?: string;
}

@Injectable()
export class CollabDashboardService {
  constructor(private readonly prisma: PrismaService) {}

  async groupDashboard(groupId: string, range: { from?: Date; to?: Date }) {
    const group = await this.prisma.collabGroup.findUnique({
      where: { id: groupId },
      include: {
        project: { select: { id: true, title: true, courseId: true } },
        members: { orderBy: { joinedAt: 'asc' } },
      },
    });
    if (!group) throw new NotFoundException();
    const courseId = group.project.courseId;
    const from = range.from ?? new Date(0);
    const to = range.to ?? new Date(Date.now() + 60_000);

    // Current members first (in joining order), then former members.
    const current = new Set(group.members.filter((m) => !m.leftAt).map((m) => m.userId));
    const memberIds = [...new Set(group.members.map((m) => m.userId))].sort(
      (a, b) => Number(current.has(b)) - Number(current.has(a)),
    );
    const users = await this.prisma.user.findMany({
      where: { id: { in: memberIds } },
      select: { id: true, name: true, loginId: true },
    });
    const userById = new Map(users.map((u) => [u.id, u]));
    const members = memberIds.map((id) => ({
      userId: id,
      name: userById.get(id)?.name ?? 'Member',
      loginId: userById.get(id)?.loginId ?? null,
      current: current.has(id),
    }));
    const isMember = new Set(memberIds);

    const [docs, activity, discussion, ai, sources, regulation, capture] = await Promise.all([
      this.documents(groupId),
      this.activity(courseId, groupId, memberIds, from, to),
      this.discussion(groupId, from, to),
      this.ai(groupId, from, to),
      this.sources(groupId, from, to),
      this.regulation(groupId, group.projectId, from, to),
      this.capture(courseId, groupId, memberIds, from, to),
    ]);

    // Contribution per member.
    const contribution = memberIds.map((id) => ({
      userId: id,
      writing: {
        charsSurviving: docs.textSurviving[id] ?? 0,
        charsAuthored: docs.textAuthored[id] ?? 0,
        editBatches: activity.edits[id]?.batches ?? 0,
        charsInserted: activity.edits[id]?.inserted ?? 0,
        charsDeleted: activity.edits[id]?.deleted ?? 0,
        othersCharsDeleted: activity.edits[id]?.others ?? 0,
        documentsCreated: docs.created[id] ?? 0,
      },
      sheets: {
        batches: docs.sheetBatches[id] ?? 0,
        cellChanges: docs.sheetCellOps[id] ?? 0,
        cellsShown: docs.sheetCells[id] ?? 0,
        chartChanges: activity.counts[id]?.COLLAB_SHEET_CHART_CHANGED ?? 0,
      },
      discussion: {
        chatMessages: discussion.messages[id] ?? 0,
        chatWords: discussion.words[id] ?? 0,
        replies: discussion.replies[id] ?? 0,
        mentions: discussion.mentions[id] ?? 0,
        attachments: discussion.attachments[id] ?? 0,
        comments: discussion.comments[id] ?? 0,
        threadsStarted: discussion.threads[id] ?? 0,
        threadsResolved: discussion.resolved[id] ?? 0,
      },
      ai: {
        questions: ai.questions[id] ?? 0,
        inserted: ai.inserted[id] ?? 0,
        shared: ai.shared[id] ?? 0,
        pasteMatches: activity.counts[id]?.COLLAB_AI_PASTE_MATCHED ?? 0,
      },
      sources: {
        pastes: sources.pastes[id] ?? 0,
        withSource: sources.withSource[id] ?? 0,
        byMethod: sources.byMethod[id] ?? {},
      },
      regulation: {
        goals: regulation.goals[id] ?? 0,
        reflections: regulation.reflections[id] ?? 0,
        meetingLogs: regulation.meetings[id] ?? 0,
        peerRatingsGiven: regulation.given[id] ?? 0,
      },
      submissions: regulation.submissions[id] ?? 0,
      time: {
        activeMinutes: activity.time[id]?.minutes ?? 0,
        sessions: activity.time[id]?.sessions ?? 0,
        first: activity.time[id]?.first ?? null,
        last: activity.time[id]?.last ?? null,
      },
      typing: { keystrokes: capture.keys[id] ?? 0, bursts: capture.bursts[id] ?? 0 },
      clipboard: capture.clipboard[id] ?? {},
      peerRated: regulation.received[id] ?? null,
      selfRated: regulation.self[id] ?? null,
    }));

    const dims = {
      'Text in documents': contribution.map((c) => c.writing.charsSurviving),
      'Sheet cells': contribution.map((c) => c.sheets.cellsShown),
      'Chat messages': contribution.map((c) => c.discussion.chatMessages),
      Comments: contribution.map((c) => c.discussion.comments),
      'AI questions': contribution.map((c) => c.ai.questions),
      'Active minutes': contribution.map((c) => c.time.activeMinutes),
    };
    const currentIdx = memberIds.map((id, i) => (current.has(id) ? i : -1)).filter((i) => i >= 0);
    const balance = Object.fromEntries(
      Object.entries(dims).map(([k, v]) => {
        const values = currentIdx.map((i) => v[i]!);
        return [k, { gini: gini(values), topShare: topShare(values) }];
      }),
    );

    // Thinking process, in time order (the most recent MAX_THINKING items).
    const thinking = [...ai.thinking, ...discussion.thinking, ...regulation.thinking]
      .filter((t) => isMember.has(t.userId))
      .sort((a, b) => a.at.localeCompare(b.at))
      .slice(-MAX_THINKING);

    // Sequences.
    const perMember: Record<string, Run[]> = {};
    const all = CATEGORIES.map(() => CATEGORIES.map(() => 0));
    const top: Record<string, ReturnType<typeof topSequences>> = {};
    const matrices: Record<string, number[][]> = {};
    for (const id of memberIds) {
      const runs = toRuns(activity.events[id] ?? []);
      const m = transitions(runs);
      m.forEach((row, i) => row.forEach((v, j) => (all[i]![j]! += v)));
      matrices[id] = m;
      top[id] = topSequences(runs);
      perMember[id] = runs.slice(-MAX_RUNS_PER_MEMBER);
    }
    const allRuns = memberIds.flatMap((id) => toRuns(activity.events[id] ?? []));

    return {
      group: { id: group.id, name: group.name, project: group.project, courseId },
      range: { from: range.from?.toISOString() ?? null, to: range.to?.toISOString() ?? null },
      members,
      documents: docs.list,
      contribution,
      balance,
      thinking,
      actions: {
        counts: activity.counts,
        truncated: activity.truncated,
      },
      sequences: {
        categories: CATEGORIES,
        runs: perMember,
        transitions: { ...matrices, all },
        top: { ...top, all: topSequences(allRuns) },
      },
      generatedAt: new Date().toISOString(),
    };
  }

  /** Authorship in every group document, from its current Yjs state. */
  private async documents(groupId: string) {
    const docs = await this.prisma.collabDocument.findMany({
      where: { groupId, archivedAt: null },
      select: { id: true, title: true, kind: true, createdBy: true, createdAt: true },
      orderBy: { createdAt: 'asc' },
    });
    const textSurviving: Counts = {};
    const textAuthored: Counts = {};
    const sheetBatches: Counts = {};
    const sheetCellOps: Counts = {};
    const sheetCells: Counts = {};
    const created: Counts = {};
    const list: Array<{
      id: string;
      title: string;
      kind: string;
      createdAt: Date;
      /** Characters (text) or cells now showing (sheets) per user id; 'unknown' and 'imported' apart. */
      byUser: Counts;
      charts?: number;
    }> = [];
    for (const d of docs) {
      if (d.createdBy) inc(created, d.createdBy);
      const ydoc = await this.load(d.id);
      if (d.kind === 'sheet') {
        const entries = ydoc.getArray<SheetEntryLike>('sheetOps').toArray();
        const s = sheetAuthorship(entries);
        for (const [u, n] of Object.entries(s.batches)) inc(sheetBatches, u, n);
        for (const [u, n] of Object.entries(s.cellOps)) inc(sheetCellOps, u, n);
        for (const [u, n] of Object.entries(s.cellsShown)) inc(sheetCells, u, n);
        list.push({ ...d, byUser: s.cellsShown, charts: ydoc.getMap('sheetCharts').size });
      } else {
        const clients = await this.prisma.collabDocClient.findMany({
          where: { documentId: d.id },
          select: { yjsClientId: true, userId: true },
        });
        const t = textAuthorship(
          ydoc,
          new Map(clients.map((c) => [Number(c.yjsClientId), c.userId])),
        );
        for (const [u, n] of Object.entries(t.surviving)) inc(textSurviving, u, n);
        for (const [u, n] of Object.entries(t.authored)) inc(textAuthored, u, n);
        list.push({ ...d, byUser: t.surviving });
      }
      ydoc.destroy();
    }
    return { list, textSurviving, textAuthored, sheetBatches, sheetCellOps, sheetCells, created };
  }

  /** A document's state: the latest snapshot plus every later update (garbage collection off). */
  private async load(documentId: string): Promise<Y.Doc> {
    const snapshot = await this.prisma.collabDocSnapshot.findFirst({
      where: { documentId },
      orderBy: { upToUpdateId: 'desc' },
      select: { state: true, upToUpdateId: true },
    });
    const updates = await this.prisma.collabDocUpdate.findMany({
      where: { documentId, ...(snapshot ? { id: { gt: snapshot.upToUpdateId } } : {}) },
      orderBy: { id: 'asc' },
      select: { update: true },
    });
    const ydoc = new Y.Doc({ gc: false });
    const parts = [
      ...(snapshot ? [new Uint8Array(snapshot.state)] : []),
      ...updates.map((u) => new Uint8Array(u.update)),
    ];
    if (parts.length) Y.applyUpdate(ydoc, Y.mergeUpdates(parts));
    return ydoc;
  }

  /**
   * Workspace actions of the members in this course (and this group, for
   * actions that name one) within the range.
   */
  private async activity(
    courseId: string,
    groupId: string,
    memberIds: string[],
    from: Date,
    to: Date,
  ) {
    const scope = Prisma.sql`course_id = ${courseId}::uuid
      AND user_id = ANY(${memberIds}::uuid[])
      AND occurred_at >= ${from} AND occurred_at < ${to}
      AND (metadata->>'groupId' IS NULL OR metadata->>'groupId' = ${groupId})`;
    const [countRows, editRows, timeRows, eventRows] = await Promise.all([
      this.prisma.$queryRaw<Array<{ userId: string; action: string; n: number }>>`
        SELECT user_id::text AS "userId", action::text AS action, count(*)::int AS n
        FROM activity_logs WHERE ${scope} GROUP BY 1, 2`,
      this.prisma.$queryRaw<
        Array<{
          userId: string;
          batches: number;
          inserted: number;
          deleted: number;
          others: number;
        }>
      >`
        SELECT user_id::text AS "userId", count(*)::int AS batches,
          coalesce(sum((metadata->>'charsInserted')::numeric), 0)::int AS inserted,
          coalesce(sum((metadata->>'charsDeleted')::numeric), 0)::int AS deleted,
          coalesce(sum((metadata->>'othersCharsDeleted')::numeric), 0)::int AS others
        FROM activity_logs
        WHERE ${scope} AND action = 'COLLAB_DOC_EDIT_BATCH'
          AND coalesce(metadata->>'kind', '') <> 'sheet'
        GROUP BY 1`,
      this.prisma.$queryRaw<
        Array<{ userId: string; minutes: number; sessions: number; first: Date; last: Date }>
      >`
        SELECT user_id::text AS "userId",
          count(DISTINCT date_trunc('minute', occurred_at))::int AS minutes,
          count(DISTINCT session_id)::int AS sessions,
          min(occurred_at) AS first, max(occurred_at) AS last
        FROM activity_logs WHERE ${scope} AND action::text LIKE 'COLLAB\\_%'
        GROUP BY 1`,
      this.prisma.$queryRaw<Array<{ userId: string; action: string; at: Date }>>`
        SELECT user_id::text AS "userId", action::text AS action, occurred_at AS at
        FROM activity_logs WHERE ${scope} AND action::text LIKE 'COLLAB\\_%'
        ORDER BY occurred_at DESC LIMIT ${MAX_EVENTS}`,
    ]);
    const counts: Record<string, Counts> = {};
    for (const r of countRows) (counts[r.userId] ??= {})[r.action] = r.n;
    const edits = Object.fromEntries(editRows.map((r) => [r.userId, r]));
    const time = Object.fromEntries(timeRows.map((r) => [r.userId, r]));
    const events: Record<string, Array<{ t: number; action: string }>> = {};
    for (let i = eventRows.length - 1; i >= 0; i--) {
      const r = eventRows[i]!;
      (events[r.userId] ??= []).push({ t: r.at.getTime(), action: r.action });
    }
    return { counts, edits, time, events, truncated: eventRows.length >= MAX_EVENTS };
  }

  /** Chat, comments and attachments. */
  private async discussion(groupId: string, from: Date, to: Date) {
    const range = { gte: from, lt: to };
    const [messages, comments, threads, resolved, attachments] = await Promise.all([
      this.prisma.collabChatMessage.findMany({
        where: { groupId, createdAt: range },
        orderBy: { seq: 'desc' },
        take: MAX_ROWS,
        select: {
          userId: true,
          body: true,
          replyToId: true,
          mentions: true,
          attachmentIds: true,
          createdAt: true,
          deletedAt: true,
          removedByStaffAt: true,
        },
      }),
      this.prisma.collabComment.findMany({
        where: { thread: { document: { groupId } }, createdAt: range, deletedAt: null },
        take: MAX_ROWS,
        orderBy: { createdAt: 'desc' },
        select: {
          userId: true,
          body: true,
          createdAt: true,
          thread: { select: { quote: true, document: { select: { title: true } } } },
        },
      }),
      this.prisma.collabCommentThread.groupBy({
        by: ['createdBy'],
        where: { document: { groupId }, createdAt: range },
        _count: { _all: true },
      }),
      this.prisma.collabCommentThread.groupBy({
        by: ['resolvedBy'],
        where: { document: { groupId }, resolvedAt: range },
        _count: { _all: true },
      }),
      this.prisma.collabAttachment.groupBy({
        by: ['uploadedBy'],
        where: { groupId, createdAt: range, removedAt: null },
        _count: { _all: true },
      }),
    ]);
    const out = {
      messages: {} as Counts,
      words: {} as Counts,
      replies: {} as Counts,
      mentions: {} as Counts,
      comments: {} as Counts,
      threads: {} as Counts,
      resolved: {} as Counts,
      attachments: {} as Counts,
      thinking: [] as ThinkingItem[],
    };
    for (const m of messages) {
      if (m.removedByStaffAt || m.deletedAt) continue;
      inc(out.messages, m.userId);
      inc(out.words, m.userId, wordCount(m.body));
      if (m.replyToId) inc(out.replies, m.userId);
      inc(out.mentions, m.userId, m.mentions.length);
      out.thinking.push({
        at: m.createdAt.toISOString(),
        userId: m.userId,
        kind: 'chat',
        text: m.body,
      });
    }
    for (const c of comments) {
      inc(out.comments, c.userId);
      out.thinking.push({
        at: c.createdAt.toISOString(),
        userId: c.userId,
        kind: 'comment',
        text: c.body,
        context: `On "${c.thread.quote.slice(0, 120)}" in ${c.thread.document.title}`,
      });
    }
    for (const t of threads) inc(out.threads, t.createdBy, t._count._all);
    for (const t of resolved) if (t.resolvedBy) inc(out.resolved, t.resolvedBy, t._count._all);
    for (const a of attachments) inc(out.attachments, a.uploadedBy, a._count._all);
    return out;
  }

  /** The private AI assistant: questions, replies, inserts and shares. */
  private async ai(groupId: string, from: Date, to: Date) {
    const range = { gte: from, lt: to };
    const [messages, links] = await Promise.all([
      this.prisma.collabAiMessage.findMany({
        where: { conversation: { groupId }, createdAt: range },
        orderBy: { createdAt: 'desc' },
        take: MAX_ROWS,
        select: {
          role: true,
          content: true,
          createdAt: true,
          documentId: true,
          conversation: { select: { userId: true } },
        },
      }),
      this.prisma.collabAiLink.groupBy({
        by: ['userId', 'target'],
        where: { aiMessage: { conversation: { groupId } }, createdAt: range },
        _count: { _all: true },
      }),
    ]);
    const docIds = [...new Set(messages.map((m) => m.documentId).filter((x): x is string => !!x))];
    const titles = new Map(
      (
        await this.prisma.collabDocument.findMany({
          where: { id: { in: docIds } },
          select: { id: true, title: true },
        })
      ).map((d) => [d.id, d.title]),
    );
    const questions: Counts = {};
    const inserted: Counts = {};
    const shared: Counts = {};
    const thinking: ThinkingItem[] = [];
    for (const m of messages) {
      const userId = m.conversation.userId;
      const isQuestion = m.role === 'user';
      if (isQuestion) inc(questions, userId);
      thinking.push({
        at: m.createdAt.toISOString(),
        userId,
        kind: isQuestion ? 'ai_question' : 'ai_reply',
        text: isQuestion ? m.content : m.content.slice(0, REPLY_CHARS),
        ...(m.documentId && titles.get(m.documentId)
          ? { context: `While in ${titles.get(m.documentId)}` }
          : {}),
      });
    }
    for (const l of links)
      inc(l.target === 'document' ? inserted : shared, l.userId, l._count._all);
    return { questions, inserted, shared, thinking };
  }

  /** Pasted text and where it came from. */
  private async sources(groupId: string, from: Date, to: Date) {
    const rows = await this.prisma.collabPasteProvenance.findMany({
      where: { groupId, createdAt: { gte: from, lt: to } },
      take: MAX_ROWS,
      select: {
        userId: true,
        method: true,
        sourceUrl: true,
        sourceDomain: true,
        internalRef: true,
      },
    });
    const pastes: Counts = {};
    const withSource: Counts = {};
    const byMethod: Record<string, Counts> = {};
    for (const r of rows) {
      inc(pastes, r.userId);
      if (r.sourceUrl || r.sourceDomain || r.internalRef) inc(withSource, r.userId);
      inc((byMethod[r.userId] ??= {}), r.method);
    }
    return { pastes, withSource, byMethod };
  }

  /** Goals, reflections, meeting logs, peer ratings and submissions. */
  private async regulation(groupId: string, projectId: string, from: Date, to: Date) {
    const range = { gte: from, lt: to };
    const [probes, meetings, ratings, submissions, milestones] = await Promise.all([
      this.prisma.collabProbeResponse.findMany({
        where: { groupId, kind: { in: ['group_goal', 'milestone_reflection'] }, createdAt: range },
        select: { userId: true, kind: true, answers: true, milestoneId: true, createdAt: true },
      }),
      this.prisma.collabMeetingLog.findMany({ where: { groupId, createdAt: range } }),
      this.prisma.collabPeerRating.findMany({ where: { groupId, updatedAt: range } }),
      this.prisma.collabSubmission.findMany({
        where: { groupId, submittedAt: range },
        select: {
          submittedBy: true,
          submittedAt: true,
          milestoneId: true,
          document: { select: { title: true } },
        },
      }),
      this.prisma.collabMilestone.findMany({
        where: { projectId },
        select: { id: true, title: true },
      }),
    ]);
    const title = new Map(milestones.map((m) => [m.id, m.title]));
    const goals: Counts = {};
    const reflections: Counts = {};
    const meetingsBy: Counts = {};
    const given: Counts = {};
    const subs: Counts = {};
    const thinking: ThinkingItem[] = [];
    for (const p of probes) {
      const a = p.answers as { goal?: string; wentWell?: string | null; change?: string | null };
      if (p.kind === 'group_goal') {
        inc(goals, p.userId);
        thinking.push({
          at: p.createdAt.toISOString(),
          userId: p.userId,
          kind: 'goal',
          text: a.goal ?? '',
        });
      } else {
        inc(reflections, p.userId);
        const parts = [
          a.wentWell ? `Went well: ${a.wentWell}` : '',
          a.change ? `Would change: ${a.change}` : '',
        ].filter(Boolean);
        thinking.push({
          at: p.createdAt.toISOString(),
          userId: p.userId,
          kind: 'reflection',
          text: parts.join('\n') || '(no answer)',
          context: title.get(p.milestoneId ?? '') ?? undefined,
        });
      }
    }
    for (const m of meetings) {
      inc(meetingsBy, m.userId);
      const how = [m.how, m.minutes ? `${m.minutes} min` : ''].filter(Boolean).join(', ');
      thinking.push({
        at: m.createdAt.toISOString(),
        userId: m.userId,
        kind: 'meeting',
        text: m.met
          ? `Met${how ? ` (${how})` : ''}.${m.decided ? ` Decided: ${m.decided}` : ''}`
          : 'Did not meet since the last visit.',
      });
    }
    const sums: Record<
      string,
      {
        n: number;
        contribution: number;
        quality: number;
        communication: number;
        reliability: number;
      }
    > = {};
    const self: Record<
      string,
      { contribution: number; quality: number; communication: number; reliability: number }
    > = {};
    for (const r of ratings) {
      inc(given, r.raterId);
      const scores = {
        contribution: r.contribution,
        quality: r.quality,
        communication: r.communication,
        reliability: r.reliability,
      };
      if (r.raterId === r.rateeId) {
        self[r.rateeId] = scores;
        continue;
      }
      const s = (sums[r.rateeId] ??= {
        n: 0,
        contribution: 0,
        quality: 0,
        communication: 0,
        reliability: 0,
      });
      s.n += 1;
      s.contribution += r.contribution;
      s.quality += r.quality;
      s.communication += r.communication;
      s.reliability += r.reliability;
    }
    const avg = (x: number, n: number) => Number((x / n).toFixed(2));
    const received = Object.fromEntries(
      Object.entries(sums).map(([id, s]) => [
        id,
        {
          n: s.n,
          contribution: avg(s.contribution, s.n),
          quality: avg(s.quality, s.n),
          communication: avg(s.communication, s.n),
          reliability: avg(s.reliability, s.n),
        },
      ]),
    );
    for (const s of submissions) {
      inc(subs, s.submittedBy);
      thinking.push({
        at: s.submittedAt.toISOString(),
        userId: s.submittedBy,
        kind: 'submission',
        text: `Submitted "${s.document.title}"`,
        context: title.get(s.milestoneId) ?? undefined,
      });
    }
    return {
      goals,
      reflections,
      meetings: meetingsBy,
      given,
      received,
      self,
      submissions: subs,
      thinking,
    };
  }

  /**
   * Typing and clipboard in the workspace. Clipboard rows carry the page, so
   * they are matched to this group's workspace exactly. Keystroke rows carry
   * no page: they count when they fall inside a session's span of workspace
   * actions in this group (plus a minute either side).
   */
  private async capture(
    courseId: string,
    groupId: string,
    memberIds: string[],
    from: Date,
    to: Date,
  ) {
    const prefix = `/student/collab/${courseId}/groups/${groupId}%`;
    const [keyRows, clipRows] = await Promise.all([
      this.prisma.$queryRaw<Array<{ userId: string; keys: number; bursts: number }>>`
        WITH spans AS (
          SELECT user_id, session_id, min(occurred_at) AS s, max(occurred_at) AS e
          FROM activity_logs
          WHERE course_id = ${courseId}::uuid AND user_id = ANY(${memberIds}::uuid[])
            AND occurred_at >= ${from} AND occurred_at < ${to}
            AND metadata->>'groupId' = ${groupId}
          GROUP BY 1, 2
        )
        SELECT k."userId" AS "userId", coalesce(sum(k."keystrokeCount"), 0)::int AS keys,
          count(*)::int AS bursts
        FROM keystroke_logs k
        JOIN spans ON k."sessionId" = spans.session_id::text AND k."userId" = spans.user_id::text
        WHERE k."timestamp" BETWEEN (extract(epoch FROM spans.s) * 1000)::bigint - 60000
          AND (extract(epoch FROM spans.e) * 1000)::bigint + 60000
        GROUP BY 1`,
      this.prisma.$queryRaw<Array<{ userId: string; action: string; n: number }>>`
        SELECT "userId", action, count(*)::int AS n
        FROM clipboard_logs
        WHERE "userId" = ANY(${memberIds}) AND "pageUrl" LIKE ${prefix}
          AND "timestamp" >= ${BigInt(from.getTime())} AND "timestamp" < ${BigInt(to.getTime())}
        GROUP BY 1, 2`,
    ]);
    const keys: Counts = {};
    const bursts: Counts = {};
    for (const r of keyRows) {
      keys[r.userId] = r.keys;
      bursts[r.userId] = r.bursts;
    }
    const clipboard: Record<string, Counts> = {};
    for (const r of clipRows) (clipboard[r.userId] ??= {})[r.action] = r.n;
    return { keys, bursts, clipboard };
  }
}
