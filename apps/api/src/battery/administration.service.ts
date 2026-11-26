/**
 * Battery administration (IMPLEMENTATION_PLAN.md §4, Phase 2): status of each
 * occasion for a learner, and starting (or resuming) an occasion. Starting
 * builds the exact item list from the assignment and the configuration and
 * stores it (attempt + deliveries, one transaction) before any item is sent.
 */
import {
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, type BatteryStudy } from '@prisma/client';
import {
  BATTERY_SELECTED_RESPONSE,
  batteryConfigSchema,
  type BatteryConfig,
  type BatteryOccasionStatus,
  type BatteryRole,
  type BatteryStudentItem,
  type BatterySavedResponse,
} from '@ats/shared';
import { PrismaService } from '../prisma';
import { CourseGateService } from '../course-gates/course-gate.service';
import { BatteryAssignmentError, BatteryAssignmentService } from './assignment.service';
import { buildItemList, SamplerError, type BankItem } from './sampler';
import { occasionStatus, studyRoles, BATTERY_REASON } from './schedule';
import { PLACEHOLDER_PREFIX } from './items';
import { ActivityLogService } from '../activity-log/activity-log.service';
import { ActivityAction } from '../activity-log/activity-action.enum';

export interface BatteryStatus {
  enabled: boolean;
  /** asks for the learner's age at the start (no EF A1 answer and no assignment yet) */
  needsAge: boolean;
  occasions: BatteryOccasionStatus[];
}

export interface StartedAttempt {
  attemptId: string;
  role: BatteryRole;
  form: string;
  resumed: boolean;
  instructions: string;
  practiceItem: boolean;
  items: BatteryStudentItem[];
  /** saved answers, for resuming */
  saved: BatterySavedResponse[];
  declaration: string | null;
}

type DeliveryWithItem = Prisma.BatteryDeliveryGetPayload<{ include: { item: true } }>;

/** What a learner sees of one delivered item: never the key, rationale, rubric, KC or estimates. */
export function studentItem(d: DeliveryWithItem): BatteryStudentItem {
  const o = d.item.options as Record<string, unknown>;
  const base: BatteryStudentItem = {
    deliveryId: d.id,
    position: d.position,
    format: d.format,
    stem: d.item.stem,
    selectedResponse: BATTERY_SELECTED_RESPONSE.has(d.format),
  };
  switch (d.format) {
    case 'SELECT':
      return { ...base, choices: o.choices as BatteryStudentItem['choices'] };
    case 'VERIFY':
      return {
        ...base,
        verdicts: o.verdicts as BatteryStudentItem['verdicts'],
        reasons: o.reasons as BatteryStudentItem['reasons'],
      };
    case 'SCENARIO':
      return {
        ...base,
        tier1: o.tier1 as BatteryStudentItem['tier1'],
        tier2: o.tier2 as BatteryStudentItem['tier2'],
      };
    case 'SEQUENCE':
      return { ...base, steps: o.steps as BatteryStudentItem['steps'] };
    case 'FIX':
      return { ...base, maxChars: o.maxChars as number };
  }
}

@Injectable()
export class BatteryAdministrationService {
  private readonly log = new Logger(BatteryAdministrationService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly gates: CourseGateService,
    private readonly assignments: BatteryAssignmentService,
    private readonly activityLog: ActivityLogService,
  ) {}

  /** The study a course runs: the one its BATTERY gates point to. */
  async studyForCourse(courseId: string): Promise<BatteryStudy | null> {
    const gate = await this.prisma.courseGate.findFirst({
      where: { courseId, kind: 'BATTERY' },
      orderBy: { sequence: 'asc' },
    });
    const studyId = (gate?.config as { studyId?: string } | null)?.studyId;
    return studyId ? this.prisma.batteryStudy.findUnique({ where: { id: studyId } }) : null;
  }

  /** Took the old knowledge-test pre-study check before the switch (decision 2026-11-26). */
  async isLegacy(studentId: string, courseId: string): Promise<boolean> {
    const [gateDone, attempt] = await Promise.all([
      this.prisma.studentGateCompletion.findFirst({
        where: { studentId, gate: { courseId, kind: 'KNOWLEDGE_TEST', occasion: 'PRE_STUDY' } },
        select: { gateId: true },
      }),
      this.prisma.knowledgeTestAttempt.findFirst({
        where: {
          status: { in: ['SUBMITTED', 'SCORED'] },
          assignment: { studentId, courseId, kind: 'PRE_STUDY' },
        },
        select: { id: true },
      }),
    ]);
    return !!gateDone || !!attempt;
  }

  private async assertEnrolled(studentId: string, courseId: string) {
    const e = await this.prisma.enrollment.findUnique({
      where: { studentId_courseId: { studentId, courseId } },
      select: { status: true },
    });
    if (e?.status !== 'ACTIVE') throw new ForbiddenException('You are not enrolled in this course');
  }

  async status(studentId: string, courseId: string, now = new Date()): Promise<BatteryStatus> {
    await this.assertEnrolled(studentId, courseId);
    const study = await this.studyForCourse(courseId);
    if (!study) return { enabled: false, needsAge: false, occasions: [] };
    const cfg = batteryConfigSchema.parse(study.config);
    const [steps, legacy, assignment, gates] = await Promise.all([
      this.gates.studentSteps(studentId, courseId),
      this.isLegacy(studentId, courseId),
      this.assignments.find(study.id, studentId),
      this.prisma.courseGate.findMany({
        where: { courseId, kind: 'BATTERY' },
        select: { id: true, occasion: true },
      }),
    ]);
    const attempts = assignment
      ? await this.prisma.batteryAttempt.findMany({
          where: { assignmentId: assignment.id },
          include: { assessment: { select: { role: true } } },
        })
      : [];
    const byRole = new Map(attempts.map((a) => [a.assessment.role as BatteryRole, a]));
    const gateIdByOcc = new Map(gates.map((g) => [g.occasion, g.id]));
    const stepOf = (occ: string) => steps.find((s) => s.gateId === gateIdByOcc.get(occ));
    const needsAge = !assignment && (await this.assignments.efAge(studentId, courseId)) === null;
    return {
      enabled: true,
      needsAge,
      occasions: studyRoles(cfg).map((role) =>
        occasionStatus({
          role,
          cfg,
          legacy,
          steps,
          gate: role === 'PRE' || role === 'POST_IMMEDIATE' ? stepOf(role) : undefined,
          attempt: byRole.get(role),
          postAttempt: byRole.get('POST_IMMEDIATE'),
          now,
        }),
      ),
    };
  }

  private async logBlocked(
    studentId: string,
    courseId: string,
    role: BatteryRole,
    s: BatteryOccasionStatus | undefined,
    sessionId?: string,
  ) {
    const sid =
      sessionId ??
      (
        await this.prisma.studentSession.findFirst({
          where: { userId: studentId, endedAt: null },
          orderBy: { startedAt: 'desc' },
          select: { id: true },
        })
      )?.id;
    if (!sid) return;
    await this.activityLog
      .record({
        sessionId: sid,
        userId: studentId,
        action: ActivityAction.BATTERY_GATE_BLOCKED,
        courseId,
        metadata: {
          role,
          reason:
            s?.state === 'submitted' ? 'ALREADY_SUBMITTED' : (s?.reasonCode ?? 'NOT_CONFIGURED'),
        },
      })
      .catch(() => undefined);
  }

  private refuse(s: BatteryOccasionStatus | undefined) {
    return new ForbiddenException({
      statusCode: 403,
      code:
        s?.state === 'submitted'
          ? BATTERY_REASON.ALREADY_SUBMITTED
          : (s?.reasonCode ?? BATTERY_REASON.NOT_CONFIGURED),
      message: s?.reason ?? 'This knowledge check is not available now.',
    });
  }

  /** The study's deliverable bank (item fields the sampler needs). */
  private async bank(study: BatteryStudy): Promise<BankItem[]> {
    const rows = await this.prisma.batteryItem.findMany({
      where: { kcMapVersionId: study.kcMapVersionId },
      include: { kcs: { include: { kc: { select: { kcCode: true } } } } },
    });
    return rows.map((r) => ({
      id: r.id,
      itemId: r.itemId,
      version: r.version,
      form: r.form,
      isomorphSet: r.isomorphSet,
      kcCodes: r.kcs.map((k) => k.kc.kcCode).sort(),
      format: r.format,
      family: r.family,
      tNear: r.tNear,
      status: r.status,
      stem: r.stem,
    }));
  }

  /**
   * Start an occasion, or resume the open attempt. The deliveries are
   * stored before this returns, and a resumed attempt returns exactly the
   * stored items in the stored order.
   */
  async start(
    studentId: string,
    courseId: string,
    role: BatteryRole,
    opts: { age?: number; studentSessionId?: string; now?: Date } = {},
  ): Promise<StartedAttempt> {
    const st = await this.status(studentId, courseId, opts.now);
    if (!st.enabled) throw this.refuse(undefined);
    const occ = st.occasions.find((o) => o.role === role);
    if (!occ || (occ.state !== 'available' && occ.state !== 'in_progress')) {
      await this.logBlocked(studentId, courseId, role, occ, opts.studentSessionId);
      throw this.refuse(occ);
    }

    const study = (await this.studyForCourse(courseId))!;
    const cfg: BatteryConfig = batteryConfigSchema.parse(study.config);
    const legacy = await this.isLegacy(studentId, courseId);
    let assignment;
    try {
      assignment = await this.assignments.assign(study.id, studentId, {
        source: legacy ? 'LEGACY_PRE' : 'NEW',
        age: opts.age,
      });
    } catch (e) {
      if (e instanceof BatteryAssignmentError)
        throw new ForbiddenException({ statusCode: 403, code: e.code, message: e.message });
      throw e;
    }
    const assessment = await this.prisma.batteryAssessment.findUnique({
      where: { studyId_role: { studyId: study.id, role } },
    });
    if (!assessment) throw new NotFoundException(`${role} is not set up for this study`);

    const existing = await this.loadAttempt(assignment.id, assessment.id);
    if (existing) return this.view(existing, cfg, role, true);

    let list;
    try {
      list = buildItemList(role, assignment, cfg, await this.bank(study));
    } catch (e) {
      if (e instanceof SamplerError) {
        this.log.error(`battery ${study.studyKey} ${study.studyVersion} ${role}: ${e.message}`);
        if (e.code === 'NOT_APPLICABLE') throw this.refuse(occ);
        throw new ConflictException({
          statusCode: 409,
          code: e.code,
          message: 'This knowledge check is not ready yet. Please tell your teacher.',
        });
      }
      throw e;
    }
    if (
      process.env.NODE_ENV === 'production' &&
      list.items.some((p) => p.item.stem.startsWith(PLACEHOLDER_PREFIX))
    )
      throw new ConflictException({
        statusCode: 409,
        code: 'PLACEHOLDER_ITEMS',
        message: 'This knowledge check is not ready yet. Please tell your teacher.',
      });

    try {
      await this.prisma.$transaction(async (tx) => {
        const attempt = await tx.batteryAttempt.create({
          data: {
            assignmentId: assignment.id,
            assessmentId: assessment.id,
            studentId,
            studentSessionId: opts.studentSessionId,
            form: list.form as 'A' | 'B' | 'C' | 'T1' | 'T2',
            orderMode: list.orderMode,
            orderSeed: list.orderSeed,
            itemCount: list.items.length,
            maxScore: list.maxScore,
            scoringVersion: assessment.scoringVersion,
          },
        });
        await tx.batteryDelivery.createMany({
          data: list.items.map((p, i) => ({
            attemptId: attempt.id,
            position: i + 1,
            itemPk: p.item.id,
            itemId: p.item.itemId,
            itemVersion: p.item.version,
            form: p.item.form as 'A' | 'B' | 'C' | 'T1' | 'T2',
            isomorphSet: p.item.isomorphSet,
            kcCodes: p.item.kcCodes,
            format: p.item.format,
            maxScore: p.maxScore,
          })),
        });
      });
    } catch (e) {
      // A concurrent start for the same occasion won: return what it stored.
      if (!(e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002')) throw e;
    }
    const stored = await this.loadAttempt(assignment.id, assessment.id);
    return this.view(stored!, cfg, role, false);
  }

  private loadAttempt(assignmentId: string, assessmentId: string) {
    return this.prisma.batteryAttempt.findUnique({
      where: { assignmentId_assessmentId: { assignmentId, assessmentId } },
      include: {
        deliveries: { include: { item: true, response: true }, orderBy: { position: 'asc' } },
      },
    });
  }

  private view(
    a: NonNullable<Awaited<ReturnType<BatteryAdministrationService['loadAttempt']>>>,
    cfg: BatteryConfig,
    role: BatteryRole,
    resumed: boolean,
  ): StartedAttempt {
    return {
      attemptId: a.id,
      role,
      form: a.form,
      resumed,
      instructions: cfg.instructions,
      practiceItem: cfg.practiceItem,
      items: a.deliveries.map(studentItem),
      saved: a.deliveries
        .filter((d) => d.response)
        .map((d) => ({
          deliveryId: d.id,
          response: (d.response!.response ?? null) as BatterySavedResponse['response'],
          ihlty: d.response!.ihlty,
          confidence: d.response!.confidence,
          activeMs: d.response!.activeMs,
          firstShownAt: d.response!.firstShownAt?.toISOString() ?? null,
        })),
      declaration: a.declaration,
    };
  }
}
