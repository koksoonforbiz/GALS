/**
 * The learner side of an open attempt (IMPLEMENTATION_PLAN.md §4, Phase 3):
 * autosave answers and timing, the closing self-declaration, and submit.
 * After submit nothing can change (409 ALREADY_SUBMITTED). Submit also
 * computes the contamination flags, completes the course gate (PRE,
 * POST_IMMEDIATE), writes PRE responses as KC evidence and logs BATTERY_SUBMITTED. No score or feedback is
 * returned: the answer is only { submitted: true }.
 */
import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, type BatteryDeclaration } from '@prisma/client';
import {
  BATTERY_SCORING_VERSION,
  scoreBatteryItem,
  type BatteryAnswer,
  type BatteryKey,
  type BatteryLockState,
  type BatteryResponseEntry,
  type BatterySubmitRequest,
  type BatteryRole,
} from '@ats/shared';
import { PrismaService } from '../prisma';
import { CourseGateService } from '../course-gates/course-gate.service';
import { ActivityLogService } from '../activity-log/activity-log.service';
import { ActivityAction } from '../activity-log/activity-action.enum';
import { mergeEntry, type StoredResponse } from './responses';
import { contaminationFlags, type BatteryFlags } from './contamination';
import { syncKcEvidence } from './evidence';
import { batteryLockState } from './lock';

@Injectable()
export class BatteryPlayerService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly gates: CourseGateService,
    private readonly activityLog: ActivityLogService,
  ) {}

  lock(studentId: string): Promise<BatteryLockState> {
    return batteryLockState(this.prisma, studentId);
  }

  private async openAttempt(studentId: string, attemptId: string) {
    const a = await this.prisma.batteryAttempt.findUnique({
      where: { id: attemptId },
      include: {
        assessment: { select: { role: true, study: { select: { courseId: true } } } },
        deliveries: {
          include: { item: { select: { options: true, answerKey: true } }, response: true },
        },
      },
    });
    if (!a || a.studentId !== studentId) throw new NotFoundException('Attempt not found');
    if (a.status !== 'IN_PROGRESS')
      throw new ConflictException({
        statusCode: 409,
        code: 'ALREADY_SUBMITTED',
        message: 'This knowledge check has been submitted.',
      });
    return a;
  }

  private async write(
    tx: Prisma.TransactionClient,
    a: Awaited<ReturnType<BatteryPlayerService['openAttempt']>>,
    entries: BatteryResponseEntry[],
  ) {
    const byId = new Map(a.deliveries.map((d) => [d.id, d]));
    for (const e of entries) {
      const d = byId.get(e.deliveryId);
      if (!d) throw new BadRequestException(`delivery ${e.deliveryId} is not part of this attempt`);
      const stored: StoredResponse | null = d.response
        ? {
            response: d.response.response as StoredResponse['response'],
            ihlty: d.response.ihlty,
            confidence: d.response.confidence,
            firstShownAt: d.response.firstShownAt,
            firstInteractionAt: d.response.firstInteractionAt,
            answeredAt: d.response.answeredAt,
            activeMs: d.response.activeMs,
          }
        : null;
      let next: StoredResponse;
      try {
        next = mergeEntry(d.format, d.item.options as Record<string, unknown>, stored, e);
      } catch (err) {
        throw new BadRequestException(`item ${d.position}: ${(err as Error).message}`);
      }
      const data = {
        response: next.response === null ? Prisma.DbNull : (next.response as Prisma.InputJsonValue),
        ihlty: next.ihlty,
        confidence: next.confidence,
        firstShownAt: next.firstShownAt,
        firstInteractionAt: next.firstInteractionAt,
        answeredAt: next.answeredAt,
        activeMs: next.activeMs,
      };
      const saved = await tx.batteryResponse.upsert({
        where: { deliveryId: d.id },
        create: { deliveryId: d.id, maxScore: d.maxScore, ...data },
        update: data,
      });
      d.response = saved; // later entries in the same call build on this one
    }
  }

  async save(studentId: string, attemptId: string, entries: BatteryResponseEntry[]) {
    const a = await this.openAttempt(studentId, attemptId);
    await this.prisma.$transaction((tx) => this.write(tx, a, entries));
    return { saved: entries.length };
  }

  async declare(studentId: string, attemptId: string, declaration: BatteryDeclaration) {
    await this.openAttempt(studentId, attemptId);
    await this.prisma.batteryAttempt.update({ where: { id: attemptId }, data: { declaration } });
    return { ok: true };
  }

  /** Flags from the learner's visibility and clipboard streams on the battery page. */
  async flags(studentId: string, from: Date, to: Date): Promise<BatteryFlags> {
    const sessions = await this.prisma.studentSession.findMany({
      where: {
        userId: studentId,
        startedAt: { lte: to },
        OR: [{ endedAt: null }, { endedAt: { gte: from } }],
      },
      select: { id: true },
    });
    const ids = sessions.map((s) => s.id);
    const range = { gte: BigInt(from.getTime() - 60_000), lte: BigInt(to.getTime()) };
    const [vis, clip] = ids.length
      ? await Promise.all([
          this.prisma.visibility_logs.findMany({
            where: { sessionId: { in: ids }, timestamp: range },
            select: { visibleState: true, pageUrl: true, timestamp: true, hiddenDurationMs: true },
          }),
          this.prisma.clipboard_logs.findMany({
            where: { sessionId: { in: ids }, timestamp: range },
            select: { action: true, pageUrl: true, timestamp: true, textLength: true },
          }),
        ])
      : [[], []];
    return contaminationFlags(vis, clip, { fromMs: from.getTime(), toMs: to.getTime() });
  }

  async submit(
    studentId: string,
    attemptId: string,
    body: BatterySubmitRequest,
    sessionId?: string,
  ) {
    const a = await this.openAttempt(studentId, attemptId);
    if (!a.declaration)
      throw new BadRequestException({
        statusCode: 400,
        code: 'DECLARATION_REQUIRED',
        message: 'Answer the last question (notes or AI tools) first.',
      });
    const now = new Date();
    const flags = await this.flags(studentId, a.startedAt, now);
    const role = a.assessment.role as BatteryRole;
    const courseId = a.assessment.study.courseId;

    const counts = await this.prisma.$transaction(async (tx) => {
      if (body.responses?.length) await this.write(tx, a, body.responses);
      // Every delivered item gets a response row, so exports have one row per item.
      const missing = a.deliveries.filter((d) => !d.response);
      if (missing.length)
        await tx.batteryResponse.createMany({
          data: missing.map((d) => ({ deliveryId: d.id, maxScore: d.maxScore })),
          skipDuplicates: true,
        });
      const rows = await tx.batteryResponse.findMany({
        where: { delivery: { attemptId } },
        select: {
          id: true,
          response: true,
          ihlty: true,
          delivery: { select: { format: true, item: { select: { answerKey: true } } } },
        },
      });
      // Rule scores now; FIX waits for two human raters (never an LLM).
      let auto = 0;
      let hasFix = false;
      for (const r of rows) {
        const s = scoreBatteryItem(
          r.delivery.format,
          r.delivery.item.answerKey as BatteryKey,
          r.response as BatteryAnswer | null,
          r.ihlty,
        );
        if (s.score === null) {
          hasFix = true;
          await tx.batteryResponse.update({
            where: { id: r.id },
            data: { scorer: s.rule, scoringVersion: BATTERY_SCORING_VERSION },
          });
          continue;
        }
        auto += s.score;
        await tx.batteryResponse.update({
          where: { id: r.id },
          data: {
            autoScore: s.score,
            scorer: s.rule,
            scoringVersion: BATTERY_SCORING_VERSION,
            finalScore: s.score,
            finalScorer: s.rule,
            scoredAt: now,
          },
        });
      }
      const done = await tx.batteryAttempt.updateMany({
        where: { id: attemptId, status: 'IN_PROGRESS' },
        data: {
          status: hasFix ? 'SUBMITTED' : 'SCORED',
          submittedAt: now,
          activeMs: body.activeMs ?? null,
          flags: flags as unknown as Prisma.InputJsonValue,
          autoScore: auto,
          scoringVersion: BATTERY_SCORING_VERSION,
          ...(hasFix ? {} : { finalScore: auto, scoredAt: now }),
        },
      });
      if (!done.count)
        throw new ConflictException({
          statusCode: 409,
          code: 'ALREADY_SUBMITTED',
          message: 'Already submitted.',
        });
      // PRE responses become KC evidence (source PRE_TEST), in the same transaction.
      await syncKcEvidence(tx, attemptId);
      return {
        omitted: rows.filter((r) => r.response === null && !r.ihlty).length,
        ihlty: rows.filter((r) => r.ihlty).length,
      };
    });

    if (role === 'PRE' || role === 'POST_IMMEDIATE')
      await this.gates.completeByKind(courseId, 'BATTERY', role, studentId);
    const sid = sessionId ?? a.studentSessionId ?? null;
    if (sid)
      await this.activityLog
        .record({
          sessionId: sid,
          userId: studentId,
          action: ActivityAction.BATTERY_SUBMITTED,
          courseId,
          metadata: {
            attemptId,
            role,
            form: a.form,
            omitted: counts.omitted,
            ihlty: counts.ihlty,
            flags,
            declaration: a.declaration,
            ...(body.activeMs !== undefined ? { activeMs: body.activeMs } : {}),
          },
        })
        .catch(() => undefined);
    return { submitted: true };
  }
}
