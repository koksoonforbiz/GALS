import {
  BadRequestException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { SecurityEventService } from '../auth/security-event.service';
import { MailerService } from '../mailer';
import { PrismaService } from '../prisma';

/** Percentages of the allowance at which staff are alerted. 100 = AI stopped. */
export const AI_ALERT_THRESHOLDS = [50, 75, 90, 95, 100] as const;

export const AI_LIMIT_MESSAGE =
  'You have used all of your AI allowance for this study. Your lessons, quizzes and puzzles still work. The research team has been told and can raise your allowance.';

/**
 * Background research calls made about a student, not for them. They never
 * use up the student's allowance and are never refused.
 */
const NOT_COUNTED = ['prompt_classifier'];

/**
 * Follow-up calls that finish an answer the student already asked for. They
 * count, but are not refused: refusing would throw away the paid first answer.
 */
const NEVER_REFUSED = new Set([...NOT_COUNTED, 'faithfulness_check', 'dialogue_title']);

const refusable = (feature: string) => !NEVER_REFUSED.has(feature) && !feature.endsWith('_retry');

/** 429 the student sees when their own total allowance is used up. */
export class StudentAiLimitException extends HttpException {
  constructor() {
    super(
      {
        statusCode: HttpStatus.TOO_MANY_REQUESTS,
        code: 'AI_LIMIT_REACHED',
        message: AI_LIMIT_MESSAGE,
      },
      HttpStatus.TOO_MANY_REQUESTS,
    );
  }
}

/** For catch blocks that replace errors with their own text: let this one through. */
export function rethrowStudentAiLimit(err: unknown): void {
  if (err instanceof StudentAiLimitException) throw err;
}

interface Staff {
  id: string;
  role: string;
}

const round2 = (n: number) => Math.round(n * 100) / 100;

/**
 * Total AI allowance per student in Singapore dollars, across every course
 * and session (LlmUsageQuotaService is the separate per-day cap on whoever's
 * key pays). Spending is the sum of the student's llm_usage_logs rows, so it
 * survives restarts and always matches the usage reports. Check before, record
 * after, like the daily cap: a burst of parallel calls can overshoot slightly.
 *
 * Off unless LLM_STUDENT_LIMIT_SGD is set or staff gave the student a limit.
 */
@Injectable()
export class StudentAiBudgetService {
  private readonly logger = new Logger(StudentAiBudgetService.name);
  /** Roles don't change in practice; saves a query on every AI call. */
  private readonly studentCache = new Map<string, boolean>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly securityEvents: SecurityEventService,
    private readonly mailer: MailerService,
  ) {}

  private positive(key: string): number | null {
    const n = Number(this.config.get<string>(key));
    return Number.isFinite(n) && n > 0 ? n : null;
  }

  defaultLimitSgd(): number | null {
    return this.positive('LLM_STUDENT_LIMIT_SGD');
  }

  /** Fixed rate: AWS bills in US dollars, the study budget is in SGD. */
  sgdPerUsd(): number {
    return this.positive('LLM_SGD_PER_USD') ?? 1.3;
  }

  private async isStudent(userId: string): Promise<boolean> {
    const hit = this.studentCache.get(userId);
    if (hit !== undefined) return hit;
    const u = await this.prisma.user.findUnique({ where: { id: userId }, select: { role: true } });
    const is = u?.role === 'student';
    if (this.studentCache.size > 10_000) this.studentCache.clear();
    this.studentCache.set(userId, is);
    return is;
  }

  async limitSgd(studentId: string): Promise<number | null> {
    const row = await this.prisma.llmStudentLimit.findUnique({ where: { userId: studentId } });
    return row ? Number(row.limitSgd) : this.defaultLimitSgd();
  }

  async spentSgd(studentId: string): Promise<number> {
    const sum = await this.prisma.llmUsageLog.aggregate({
      where: { userId: studentId, feature: { notIn: NOT_COUNTED } },
      _sum: { totalCost: true },
    });
    return (sum._sum.totalCost ?? 0) * this.sgdPerUsd();
  }

  /** Throws StudentAiLimitException when this student's allowance is used up. */
  async assertWithin(userId: string | undefined, feature: string): Promise<void> {
    if (!userId || !refusable(feature) || !(await this.isStudent(userId))) return;
    const limit = await this.limitSgd(userId);
    if (limit === null) return;
    if ((await this.spentSgd(userId)) >= limit) {
      this.logger.warn(`Student AI allowance used up: userId=${userId} limit=S$${limit}`);
      throw new StudentAiLimitException();
    }
  }

  /**
   * After a call was logged: open an alert for every percentage newly passed.
   * Never throws, so a problem here cannot lose the student's answer.
   */
  async afterSpend(userId: string | undefined, costUsd: number): Promise<void> {
    if (!userId || costUsd <= 0) return;
    try {
      if (!(await this.isStudent(userId))) return;
      const limit = await this.limitSgd(userId);
      if (limit === null) return;
      const spent = await this.spentSgd(userId);
      const passed = AI_ALERT_THRESHOLDS.filter((t) => spent >= (limit * t) / 100);
      if (!passed.length) return;
      const known = await this.prisma.llmStudentAlert.findMany({
        where: { userId, limitSgd: limit },
        select: { thresholdPct: true },
      });
      const fresh = passed.filter((t) => !known.some((k) => k.thresholdPct === t));
      if (!fresh.length) return;
      const top = fresh[fresh.length - 1]!;
      // One open alert per student: the highest percentage passed.
      const { count } = await this.prisma.llmStudentAlert.createMany({
        data: fresh.map((t) => ({
          userId,
          thresholdPct: t,
          limitSgd: limit,
          spentSgd: spent,
          ...(t === top ? {} : { resolvedAt: new Date(), resolution: 'superseded' }),
        })),
        skipDuplicates: true,
      });
      if (!count) return; // a parallel call got there first
      await this.prisma.llmStudentAlert.updateMany({
        where: { userId, resolvedAt: null, thresholdPct: { lt: top } },
        data: { resolvedAt: new Date(), resolution: 'superseded' },
      });
      this.logger.warn(
        `Student AI allowance ${top}% used: userId=${userId} spent=S$${spent.toFixed(2)} limit=S$${limit}`,
      );
      if (top === 100) {
        this.securityEvents.record({
          type: 'USAGE_QUOTA_EXCEEDED',
          userId,
          metadata: { studentLimitSgd: limit, totalSpentSgd: round2(spent) },
        });
      }
      await this.email(userId, top, spent, limit);
    } catch (err) {
      this.logger.error(`Student AI allowance check failed: ${(err as Error).message}`);
    }
  }

  /** Email is optional: only with AI_ALERT_EMAILS (and working SMTP settings). */
  private async email(userId: string, pct: number, spent: number, limit: number): Promise<void> {
    const to = (this.config.get<string>('AI_ALERT_EMAILS') ?? '')
      .split(',')
      .map((e) => e.trim())
      .filter(Boolean);
    if (!to.length) return;
    const u = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { name: true, loginId: true },
    });
    const who = u?.loginId ?? u?.name ?? userId;
    void this.mailer
      .sendStaffAlert(
        to,
        `GALS: ${who} has used ${pct}% of the AI allowance`,
        `${who} has used S$${spent.toFixed(2)} of S$${limit.toFixed(2)} (${pct}% passed).${
          pct === 100 ? ' AI features are now stopped for this student.' : ''
        }\n\nTo raise or keep the limit, sign in to the staff portal and answer the alert at the top of the page.`,
      )
      .catch((err) => this.logger.error(`AI allowance email failed: ${(err as Error).message}`));
  }

  // ── staff ──────────────────────────────────────────────────────────────

  /** Admins see every student; teachers the students of their own courses. */
  private scope(staff: Staff) {
    return {
      role: 'student' as const,
      ...(staff.role === 'admin'
        ? {}
        : { enrollments: { some: { course: { teacherId: staff.id } } } }),
    };
  }

  private async assertCanManage(staff: Staff, studentId: string): Promise<void> {
    const u = await this.prisma.user.findFirst({
      where: { id: studentId, ...this.scope(staff) },
      select: { id: true },
    });
    if (u) return;
    if (staff.role === 'admin') throw new NotFoundException('Student not found');
    throw new ForbiddenException('You can only manage students in your own courses');
  }

  async overview(staff: Staff) {
    const students = await this.prisma.user.findMany({
      where: { ...this.scope(staff), isActive: true },
      select: { id: true, name: true, loginId: true, email: true },
      orderBy: { createdAt: 'asc' },
    });
    const ids = students.map((s) => s.id);
    const [sums, limits] = await Promise.all([
      this.prisma.llmUsageLog.groupBy({
        by: ['userId'],
        where: { userId: { in: ids }, feature: { notIn: NOT_COUNTED } },
        _sum: { totalCost: true },
      }),
      this.prisma.llmStudentLimit.findMany({ where: { userId: { in: ids } } }),
    ]);
    const spent = new Map(sums.map((r) => [r.userId, (r._sum.totalCost ?? 0) * this.sgdPerUsd()]));
    const own = new Map(limits.map((l) => [l.userId, Number(l.limitSgd)]));
    const defaultLimitSgd = this.defaultLimitSgd();
    return {
      defaultLimitSgd,
      sgdPerUsd: this.sgdPerUsd(),
      students: students
        .map((s) => {
          const limitSgd = own.get(s.id) ?? defaultLimitSgd;
          const spentSgd = spent.get(s.id) ?? 0;
          return {
            id: s.id,
            name: s.name,
            loginId: s.loginId ?? s.email,
            spentSgd: round2(spentSgd),
            limitSgd,
            ownLimit: own.has(s.id),
            percent: limitSgd ? Math.floor((spentSgd / limitSgd) * 100) : null,
          };
        })
        .sort((a, b) => (b.percent ?? 0) - (a.percent ?? 0) || b.spentSgd - a.spentSgd),
    };
  }

  async openAlerts(staff: Staff) {
    const alerts = await this.prisma.llmStudentAlert.findMany({
      where: { resolvedAt: null },
      orderBy: [{ thresholdPct: 'desc' }, { createdAt: 'asc' }],
    });
    if (!alerts.length) return [];
    const students = await this.prisma.user.findMany({
      where: { id: { in: alerts.map((a) => a.userId) }, ...this.scope(staff) },
      select: { id: true, name: true, loginId: true, email: true },
    });
    const byId = new Map(students.map((s) => [s.id, s]));
    const out = [];
    for (const a of alerts) {
      const s = byId.get(a.userId);
      if (!s) continue;
      out.push({
        id: a.id,
        studentId: s.id,
        name: s.name,
        loginId: s.loginId ?? s.email,
        thresholdPct: a.thresholdPct,
        spentSgd: round2(await this.spentSgd(s.id)),
        limitSgd: Number(a.limitSgd),
        createdAt: a.createdAt,
      });
    }
    return out;
  }

  /** Give one student their own limit. Answers any open alert. */
  async setLimit(staff: Staff, studentId: string, raw: unknown) {
    if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < 1 || raw > 1000) {
      throw new BadRequestException('Enter a limit between S$1 and S$1,000.');
    }
    await this.assertCanManage(staff, studentId);
    const limit = round2(raw);
    const spent = await this.spentSgd(studentId);
    const now = new Date();
    await this.prisma.$transaction([
      this.prisma.llmStudentLimit.upsert({
        where: { userId: studentId },
        create: { userId: studentId, limitSgd: limit, updatedBy: staff.id },
        update: { limitSgd: limit, updatedBy: staff.id },
      }),
      this.prisma.llmStudentAlert.updateMany({
        where: { userId: studentId, resolvedAt: null },
        data: { resolvedAt: now, resolvedBy: staff.id, resolution: 'changed' },
      }),
      // Percentages already behind the student under the new limit are not news.
      this.prisma.llmStudentAlert.createMany({
        data: AI_ALERT_THRESHOLDS.filter((t) => spent >= (limit * t) / 100).map((t) => ({
          userId: studentId,
          thresholdPct: t,
          limitSgd: limit,
          spentSgd: spent,
          resolvedAt: now,
          resolvedBy: staff.id,
          resolution: 'already_passed',
        })),
        skipDuplicates: true,
      }),
    ]);
    this.logger.log(`Student AI limit set: userId=${studentId} limit=S$${limit} by=${staff.id}`);
    return { studentId, limitSgd: limit, spentSgd: round2(spent) };
  }

  /** Staff decided not to raise it; the next percentage alerts again. */
  async keepLimit(staff: Staff, alertId: string) {
    const alert = await this.prisma.llmStudentAlert.findUnique({ where: { id: alertId } });
    if (!alert) throw new NotFoundException('Alert not found');
    await this.assertCanManage(staff, alert.userId);
    await this.prisma.llmStudentAlert.updateMany({
      where: { id: alertId, resolvedAt: null },
      data: { resolvedAt: new Date(), resolvedBy: staff.id, resolution: 'kept' },
    });
    return { id: alertId };
  }
}
