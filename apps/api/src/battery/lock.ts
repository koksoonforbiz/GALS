/**
 * The assessment lock (IMPLEMENTATION_PLAN.md §4): while a learner has an
 * open battery attempt (started, not submitted), the Learning Assistant,
 * hints, Prompt Lab, nudges and course content refuse with 403
 * BATTERY_LOCKED, logged as BATTERY_LOCK_BLOCKED.
 *
 * Two places enforce it: CourseGateService (every content/AI route that
 * checks module access) and BatteryLockGuard on the AI controllers (every
 * endpoint, including ones that do not name a module). Staff are never locked.
 */
import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  Logger,
} from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { BATTERY_SLUG, type BatteryLockState, type BatteryRole } from '@ats/shared';
import { PrismaService } from '../prisma';
import { ActivityLogService } from '../activity-log/activity-log.service';
import { ActivityAction } from '../activity-log/activity-action.enum';

export async function batteryLockState(
  prisma: PrismaService,
  studentId: string,
): Promise<BatteryLockState> {
  const a = await prisma.batteryAttempt.findFirst({
    where: { studentId, status: 'IN_PROGRESS' },
    orderBy: { startedAt: 'desc' },
    select: {
      id: true,
      assessment: { select: { role: true, study: { select: { courseId: true } } } },
    },
  });
  if (!a) return { locked: false };
  const role = a.assessment.role as BatteryRole;
  return {
    locked: true,
    attemptId: a.id,
    courseId: a.assessment.study.courseId,
    role,
    slug: BATTERY_SLUG[role],
  };
}

export function batteryLockedError(lock: BatteryLockState) {
  return new ForbiddenException({
    statusCode: 403,
    code: 'BATTERY_LOCKED',
    message: 'Finish your knowledge check first. Help and course pages are paused until then.',
    courseId: lock.courseId,
    slug: lock.slug,
  });
}

/** Log a refused call when the learner has a session (best effort). */
export async function logLockBlocked(
  prisma: PrismaService,
  activityLog: Pick<ActivityLogService, 'record'> | null,
  studentId: string,
  lock: BatteryLockState,
  feature: string,
) {
  if (!activityLog || !lock.attemptId) return;
  const session = await prisma.studentSession.findFirst({
    where: { userId: studentId, endedAt: null },
    orderBy: { startedAt: 'desc' },
    select: { id: true },
  });
  if (!session) return;
  await activityLog.record({
    sessionId: session.id,
    userId: studentId,
    action: ActivityAction.BATTERY_LOCK_BLOCKED,
    courseId: lock.courseId,
    metadata: { attemptId: lock.attemptId, feature },
  });
}

/** On the AI controllers: students with an open attempt get 403 BATTERY_LOCKED. */
@Injectable()
export class BatteryLockGuard implements CanActivate {
  private readonly log = new Logger(BatteryLockGuard.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly moduleRef: ModuleRef,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx
      .switchToHttp()
      .getRequest<{
        user?: { id: string; role: string };
        route?: { path?: string };
        url?: string;
      }>();
    const user = req.user;
    if (!user || user.role !== 'student') return true;
    const lock = await batteryLockState(this.prisma, user.id);
    if (!lock.locked) return true;
    let activityLog: ActivityLogService | null = null;
    try {
      activityLog = this.moduleRef.get(ActivityLogService, { strict: false });
    } catch {
      activityLog = null;
    }
    await logLockBlocked(
      this.prisma,
      activityLog,
      user.id,
      lock,
      req.route?.path ?? req.url ?? 'unknown',
    ).catch((e: unknown) => this.log.warn(`lock log failed: ${String(e)}`));
    throw batteryLockedError(lock);
  }
}
