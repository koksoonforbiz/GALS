import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../prisma';
import { CollabDocsService } from './collab-docs.service';
import { CollabFlagsService } from './collab-flags.service';
import { CollabRealtimeService } from './collab-realtime.service';

type CollabUser = { id: string; role: string };

/** A member asked for the weekly goal keeps the question this long before another member is asked. */
export const GOAL_ASK_HOLD_MS = 30 * 60_000;
export const MEETING_HOW = ['in_person', 'video_call', 'messaging', 'other'] as const;
export type MeetingHow = (typeof MEETING_HOW)[number];

export interface PeerRatingInput {
  rateeId: string;
  contribution: number;
  quality: number;
  communication: number;
  reliability: number;
  comment?: string | null;
}

/** Monday 00:00 Singapore time of the week `now` falls in, as a DATE (UTC midnight of that day). */
export function weekStartSgt(now = new Date()): Date {
  const sgt = new Date(now.getTime() + 8 * 3_600_000);
  const fromMonday = (sgt.getUTCDay() + 6) % 7;
  return new Date(Date.UTC(sgt.getUTCFullYear(), sgt.getUTCMonth(), sgt.getUTCDate() - fromMonday));
}

/**
 * Group pop-ups, meeting log and peer ratings (Prompt 10, DESIGN.md section 5).
 *
 * - Weekly group goal: the first member to open the workspace in a week is
 *   asked (a claim row, held for 30 minutes); the answer is shown to every
 *   member at the top of the workspace.
 * - Meeting log: once per session, only after an earlier visit; one tap is
 *   enough and the details can be added to the same row.
 * - Milestone reflection after a submission (individual).
 * - Peer and self ratings at each milestone with peer rating on, once the
 *   group has submitted for it or it is past due. Students can see only what
 *   is still to do, never anyone's scores (staff door only).
 * Each pop-up has a course switch (collab_group_probes, collab_meeting_log,
 * collab_peer_rating). The individual progress check is the existing learner
 * prompt (LearnerPrompts.tsx), with its own switch and limits.
 */
@Injectable()
export class CollabProbesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly docs: CollabDocsService,
    private readonly flags: CollabFlagsService,
    private readonly realtime: CollabRealtimeService,
  ) {}

  /** What the workspace shows: this week's goal, and for students which pop-ups are due. */
  async state(groupId: string, user: CollabUser, sessionId?: string) {
    const { courseId } = await this.docs.groupAccess(groupId, user);
    const f = await this.flags.flags(courseId);
    const goal = f.collab_group_probes ? await this.currentGoal(groupId) : null;
    if (user.role !== 'student') {
      return { flags: this.flagView(f), goal, askMeeting: false, peerRatings: [] };
    }
    const [askMeeting, peerRatings] = await Promise.all([
      f.collab_meeting_log && sessionId
        ? this.meetingDue(groupId, user.id, sessionId)
        : Promise.resolve(false),
      f.collab_peer_rating ? this.pendingPeerRatings(groupId, user.id) : Promise.resolve([]),
    ]);
    return { flags: this.flagView(f), goal, askMeeting, peerRatings };
  }

  /**
   * Should this member be asked for the weekly goal? Claims the question when
   * nobody holds it, so only one member is asked at a time.
   */
  async claimGoalAsk(groupId: string, user: CollabUser, sessionId?: string) {
    const courseId = await this.studentCourse(groupId, user);
    if (!(await this.flags.flags(courseId)).collab_group_probes) return { ask: false };
    const weekStart = weekStartSgt();
    if (await this.currentGoal(groupId)) return { ask: false };
    const last = await this.prisma.collabProbeResponse.findFirst({
      where: { groupId, kind: 'group_goal_ask', weekStart },
      orderBy: { createdAt: 'desc' },
      select: { userId: true, createdAt: true },
    });
    const held = last && Date.now() - last.createdAt.getTime() < GOAL_ASK_HOLD_MS;
    if (held) return { ask: last.userId === user.id };
    await this.prisma.collabProbeResponse.create({
      data: {
        groupId,
        userId: user.id,
        courseId,
        kind: 'group_goal_ask',
        weekStart,
        sessionId: sessionId ?? null,
        answers: {},
      },
    });
    return { ask: true };
  }

  async setGoal(groupId: string, user: CollabUser, text: string, sessionId?: string) {
    const courseId = await this.studentCourse(groupId, user);
    if (!(await this.flags.flags(courseId)).collab_group_probes) throw new NotFoundException();
    const row = await this.prisma.collabProbeResponse.create({
      data: {
        groupId,
        userId: user.id,
        courseId,
        kind: 'group_goal',
        weekStart: weekStartSgt(),
        sessionId: sessionId ?? null,
        answers: { goal: text },
        affordanceId: 'collab_group_goal',
      },
    });
    await this.realtime.publish(groupId, { type: 'probes:update', id: row.id });
    return this.currentGoal(groupId);
  }

  /** One row per member and session; a second call (the optional details) updates it. */
  async logMeeting(
    groupId: string,
    user: CollabUser,
    dto: {
      sessionId: string;
      met: boolean;
      how?: MeetingHow | null;
      minutes?: number | null;
      decided?: string | null;
    },
  ) {
    const courseId = await this.studentCourse(groupId, user);
    if (!(await this.flags.flags(courseId)).collab_meeting_log) throw new NotFoundException();
    const details = dto.met
      ? { how: dto.how ?? null, minutes: dto.minutes ?? null, decided: dto.decided?.trim() || null }
      : { how: null, minutes: null, decided: null };
    const row = await this.prisma.collabMeetingLog.upsert({
      where: {
        userId_sessionId_groupId: { userId: user.id, sessionId: dto.sessionId, groupId },
      },
      create: {
        groupId,
        userId: user.id,
        courseId,
        sessionId: dto.sessionId,
        met: dto.met,
        ...details,
      },
      update: { met: dto.met, ...details },
    });
    return { id: row.id, met: row.met, how: row.how, minutes: row.minutes, decided: row.decided };
  }

  /** Individual reflection after the group submitted for a milestone; a second answer replaces the first. */
  async reflect(
    groupId: string,
    user: CollabUser,
    dto: {
      milestoneId: string;
      wentWell?: string | null;
      change?: string | null;
      sessionId?: string;
    },
  ) {
    const courseId = await this.studentCourse(groupId, user);
    if (!(await this.flags.flags(courseId)).collab_group_probes) throw new NotFoundException();
    const wentWell = dto.wentWell?.trim() || null;
    const change = dto.change?.trim() || null;
    if (!wentWell && !change) throw new BadRequestException('Write at least one answer.');
    const submitted = await this.prisma.collabSubmission.findFirst({
      where: { groupId, milestoneId: dto.milestoneId },
      select: { id: true },
    });
    if (!submitted)
      throw new BadRequestException('Your group has not submitted for this milestone.');
    const existing = await this.prisma.collabProbeResponse.findFirst({
      where: {
        groupId,
        userId: user.id,
        kind: 'milestone_reflection',
        milestoneId: dto.milestoneId,
      },
      select: { id: true },
    });
    const answers = { wentWell, change };
    if (existing) {
      await this.prisma.collabProbeResponse.update({
        where: { id: existing.id },
        data: { answers },
      });
      return { id: existing.id, updated: true };
    }
    const row = await this.prisma.collabProbeResponse.create({
      data: {
        groupId,
        userId: user.id,
        courseId,
        kind: 'milestone_reflection',
        milestoneId: dto.milestoneId,
        sessionId: dto.sessionId ?? null,
        answers,
        affordanceId: 'collab_milestone_reflection',
      },
    });
    return { id: row.id, updated: false };
  }

  /** Ratings for every current member, the rater included. Replaces earlier ratings for the milestone. */
  async ratePeers(
    groupId: string,
    user: CollabUser,
    milestoneId: string,
    ratings: PeerRatingInput[],
  ) {
    const courseId = await this.studentCourse(groupId, user);
    if (!(await this.flags.flags(courseId)).collab_peer_rating) throw new NotFoundException();
    const open = (await this.openMilestones(groupId)).find((m) => m.id === milestoneId);
    if (!open) throw new BadRequestException('Peer ratings for this milestone are not open.');
    const members = await this.currentMembers(groupId);
    const want = new Set(members.map((m) => m.userId));
    const got = new Set(ratings.map((r) => r.rateeId));
    if (
      got.size !== ratings.length ||
      got.size !== want.size ||
      [...want].some((id) => !got.has(id))
    )
      throw new BadRequestException('Rate every member of your group, including yourself, once.');
    await this.prisma.$transaction(
      ratings.map((r) => {
        const scores = {
          contribution: r.contribution,
          quality: r.quality,
          communication: r.communication,
          reliability: r.reliability,
          comment: r.comment?.trim() || null,
        };
        return this.prisma.collabPeerRating.upsert({
          where: {
            milestoneId_raterId_rateeId: { milestoneId, raterId: user.id, rateeId: r.rateeId },
          },
          create: {
            milestoneId,
            groupId,
            courseId,
            raterId: user.id,
            rateeId: r.rateeId,
            ...scores,
          },
          update: scores,
        });
      }),
    );
    return { saved: ratings.length };
  }

  /** Staff door: everything the group's members reported, with names. */
  async staffSelfReports(groupId: string) {
    const group = await this.prisma.collabGroup.findUnique({
      where: { id: groupId },
      select: { projectId: true },
    });
    if (!group) throw new NotFoundException();
    const [probes, meetings, ratings, milestones] = await Promise.all([
      this.prisma.collabProbeResponse.findMany({
        where: { groupId, kind: { in: ['group_goal', 'milestone_reflection'] } },
        orderBy: { createdAt: 'desc' },
      }),
      this.prisma.collabMeetingLog.findMany({ where: { groupId }, orderBy: { createdAt: 'desc' } }),
      this.prisma.collabPeerRating.findMany({
        where: { groupId },
        orderBy: [{ milestoneId: 'asc' }, { raterId: 'asc' }],
      }),
      this.prisma.collabMilestone.findMany({
        where: { projectId: group.projectId },
        select: { id: true, title: true },
      }),
    ]);
    const ids = new Set<string>();
    for (const p of probes) ids.add(p.userId);
    for (const m of meetings) ids.add(m.userId);
    for (const r of ratings) {
      ids.add(r.raterId);
      ids.add(r.rateeId);
    }
    const names = await this.names([...ids]);
    const title = new Map(milestones.map((m) => [m.id, m.title]));
    const who = (id: string) => names.get(id) ?? 'Former member';
    return {
      goals: probes
        .filter((p) => p.kind === 'group_goal')
        .map((p) => ({
          id: p.id,
          weekStart: p.weekStart,
          goal: (p.answers as { goal?: string }).goal ?? '',
          by: who(p.userId),
          at: p.createdAt,
        })),
      reflections: probes
        .filter((p) => p.kind === 'milestone_reflection')
        .map((p) => ({
          id: p.id,
          milestone: title.get(p.milestoneId ?? '') ?? '',
          by: who(p.userId),
          at: p.createdAt,
          wentWell: (p.answers as { wentWell?: string | null }).wentWell ?? null,
          change: (p.answers as { change?: string | null }).change ?? null,
        })),
      meetingLogs: meetings.map((m) => ({
        id: m.id,
        by: who(m.userId),
        at: m.createdAt,
        met: m.met,
        how: m.how,
        minutes: m.minutes,
        decided: m.decided,
      })),
      peerRatings: ratings.map((r) => ({
        id: r.id,
        milestone: title.get(r.milestoneId) ?? '',
        rater: who(r.raterId),
        ratee: who(r.rateeId),
        self: r.raterId === r.rateeId,
        contribution: r.contribution,
        quality: r.quality,
        communication: r.communication,
        reliability: r.reliability,
        comment: r.comment,
        at: r.updatedAt,
      })),
    };
  }

  // ---------------------------------------------------------------------------

  private flagView(f: Record<string, boolean>) {
    return {
      groupGoal: !!f.collab_group_probes,
      reflection: !!f.collab_group_probes,
      meetingLog: !!f.collab_meeting_log,
      peerRating: !!f.collab_peer_rating,
    };
  }

  private async studentCourse(groupId: string, user: CollabUser): Promise<string> {
    if (user.role !== 'student') throw new ForbiddenException();
    return (await this.docs.groupAccess(groupId, user)).courseId;
  }

  private async currentGoal(groupId: string) {
    const row = await this.prisma.collabProbeResponse.findFirst({
      where: { groupId, kind: 'group_goal', weekStart: weekStartSgt() },
      orderBy: { createdAt: 'desc' },
    });
    if (!row) return null;
    const names = await this.names([row.userId]);
    return {
      id: row.id,
      goal: (row.answers as { goal?: string }).goal ?? '',
      setBy: names.get(row.userId) ?? 'A former member',
      setAt: row.createdAt,
    };
  }

  /** Not yet answered in this session, and the member has visited this group in an earlier session. */
  private async meetingDue(groupId: string, userId: string, sessionId: string) {
    const [answered, earlier] = await Promise.all([
      this.prisma.collabMeetingLog.findUnique({
        where: { userId_sessionId_groupId: { userId, sessionId, groupId } },
        select: { id: true },
      }),
      this.prisma.collabSessionLink.findFirst({
        where: { userId, groupId, sessionId: { not: sessionId } },
        select: { id: true },
      }),
    ]);
    return !answered && !!earlier;
  }

  /** Milestones with peer rating on that the group has submitted for, or that are past due. */
  private async openMilestones(groupId: string) {
    const group = await this.prisma.collabGroup.findUniqueOrThrow({
      where: { id: groupId },
      select: { projectId: true },
    });
    const [milestones, submitted] = await Promise.all([
      this.prisma.collabMilestone.findMany({
        where: { projectId: group.projectId, archivedAt: null, peerRating: true },
        orderBy: [{ position: 'asc' }, { dueAt: 'asc' }],
        select: { id: true, title: true, dueAt: true },
      }),
      this.prisma.collabSubmission.findMany({
        where: { groupId },
        select: { milestoneId: true },
        distinct: ['milestoneId'],
      }),
    ]);
    const done = new Set(submitted.map((s) => s.milestoneId));
    const now = Date.now();
    return milestones.filter((m) => done.has(m.id) || (m.dueAt && m.dueAt.getTime() < now));
  }

  private async pendingPeerRatings(groupId: string, userId: string) {
    const open = await this.openMilestones(groupId);
    if (!open.length) return [];
    const members = await this.currentMembers(groupId);
    const rated = await this.prisma.collabPeerRating.findMany({
      where: { groupId, raterId: userId, milestoneId: { in: open.map((m) => m.id) } },
      select: { milestoneId: true, rateeId: true },
    });
    const names = await this.names(members.map((m) => m.userId));
    const roster = members.map((m) => ({
      id: m.userId,
      name: names.get(m.userId) ?? 'Member',
      self: m.userId === userId,
    }));
    return open
      .filter((m) =>
        members.some(
          (mem) => !rated.some((r) => r.milestoneId === m.id && r.rateeId === mem.userId),
        ),
      )
      .map((m) => ({ milestoneId: m.id, title: m.title, members: roster }));
  }

  private currentMembers(groupId: string) {
    return this.prisma.collabGroupMember.findMany({
      where: { groupId, leftAt: null },
      orderBy: { joinedAt: 'asc' },
      select: { userId: true },
    });
  }

  private async names(ids: string[]): Promise<Map<string, string>> {
    if (!ids.length) return new Map();
    const users = await this.prisma.user.findMany({
      where: { id: { in: ids } },
      select: { id: true, name: true },
    });
    return new Map(users.map((u) => [u.id, u.name ?? 'Member']));
  }
}
