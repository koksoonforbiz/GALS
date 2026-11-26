/**
 * Switch a course from the knowledge-test study checks to the battery
 * (IMPLEMENTATION_PLAN.md §6). One transaction:
 *
 *  1. The old knowledge-test PRE_STUDY and POST_STUDY gates: removed when
 *     nobody completed them, otherwise kept as not required (their
 *     completions and every attempt stay).
 *  2. Battery gates in the same places: PRE before Session 1 (sequence 30),
 *     POST_IMMEDIATE after Session 8 (sequence 900), config { studyId }.
 *     The EF post-study warm-up (910/920) stays after the post-test.
 *  3. Learners who completed the old pre-study check keep it as their only
 *     pre-test (decision 2026-11-26): their battery PRE gate is completed as
 *     a staff override with that reason, so nothing locks them.
 *
 * The 16 session checks are not touched.
 */
import type { PrismaClient } from '@prisma/client';
import { courseSessions } from '../knowledge-tests/course-sessions';
import type { PrismaService } from '../prisma';

export const BATTERY_GATE_SEQUENCE = { PRE: 30, POST_IMMEDIATE: 900 } as const;
export const LEGACY_REASON =
  'Kept the old pre-study knowledge check as their pre-test (battery LEGACY_PRE)';

export interface SwitchReport {
  courseId: string;
  studyId: string;
  oldGates: Array<{
    occasion: string;
    completions: number;
    action: 'removed' | 'not required' | 'absent';
  }>;
  batteryGates: Array<{
    occasion: string;
    moduleId: string;
    sequence: number;
    action: 'created' | 'updated';
  }>;
  legacyLearners: number;
  legacyCompletionsAdded: number;
}

export async function switchToBattery(
  prisma: PrismaClient | PrismaService,
  input: { courseId: string; studyId: string; staffId: string; dryRun?: boolean },
): Promise<SwitchReport> {
  const { courseId, studyId, staffId } = input;
  const study = await prisma.batteryStudy.findUnique({ where: { id: studyId } });
  if (!study || study.courseId !== courseId)
    throw new Error('the study does not belong to this course');
  const sessions = await courseSessions(prisma as PrismaService, courseId);
  const s1 = sessions.find((s) => s.sessionNo === 1);
  const s8 = sessions.find((s) => s.sessionNo === 8);
  if (!s1 || !s8) throw new Error('the course needs modules titled "Session 1…" and "Session 8…"');

  const report: SwitchReport = {
    courseId,
    studyId,
    oldGates: [],
    batteryGates: [],
    legacyLearners: 0,
    legacyCompletionsAdded: 0,
  };

  const run = async (tx: Parameters<Parameters<PrismaClient['$transaction']>[0]>[0]) => {
    // Who kept the old pre-test: completed its gate, or submitted it.
    const oldPre = await tx.courseGate.findUnique({
      where: {
        courseId_kind_occasion: { courseId, kind: 'KNOWLEDGE_TEST', occasion: 'PRE_STUDY' },
      },
      include: { completions: { select: { studentId: true } } },
    });
    const submitted = await tx.knowledgeTestAttempt.findMany({
      where: {
        status: { in: ['SUBMITTED', 'SCORED'] },
        assignment: { courseId, kind: 'PRE_STUDY' },
      },
      select: { assignment: { select: { studentId: true } } },
    });
    const legacy = new Set([
      ...(oldPre?.completions.map((c) => c.studentId) ?? []),
      ...submitted.map((a) => a.assignment.studentId),
    ]);
    report.legacyLearners = legacy.size;

    for (const occasion of ['PRE_STUDY', 'POST_STUDY']) {
      const g = await tx.courseGate.findUnique({
        where: { courseId_kind_occasion: { courseId, kind: 'KNOWLEDGE_TEST', occasion } },
        include: { _count: { select: { completions: true } } },
      });
      if (!g) {
        report.oldGates.push({ occasion, completions: 0, action: 'absent' });
        continue;
      }
      if (g._count.completions) {
        await tx.courseGate.update({ where: { id: g.id }, data: { required: false } });
        report.oldGates.push({
          occasion,
          completions: g._count.completions,
          action: 'not required',
        });
      } else {
        await tx.courseGate.delete({ where: { id: g.id } });
        report.oldGates.push({ occasion, completions: 0, action: 'removed' });
      }
    }

    const wanted = [
      {
        occasion: 'PRE',
        position: 'BEFORE_MODULE' as const,
        moduleId: s1.moduleId,
        sequence: BATTERY_GATE_SEQUENCE.PRE,
      },
      {
        occasion: 'POST_IMMEDIATE',
        position: 'AFTER_MODULE' as const,
        moduleId: s8.moduleId,
        sequence: BATTERY_GATE_SEQUENCE.POST_IMMEDIATE,
      },
    ];
    let preGateId = '';
    for (const w of wanted) {
      const where = {
        courseId_kind_occasion: { courseId, kind: 'BATTERY' as const, occasion: w.occasion },
      };
      const had = await tx.courseGate.findUnique({ where });
      const data = {
        position: w.position,
        moduleId: w.moduleId,
        sequence: w.sequence,
        required: true,
        config: { studyId },
      };
      const g = await tx.courseGate.upsert({
        where,
        create: { courseId, kind: 'BATTERY', occasion: w.occasion, ...data },
        update: data,
      });
      if (w.occasion === 'PRE') preGateId = g.id;
      report.batteryGates.push({
        occasion: w.occasion,
        moduleId: w.moduleId,
        sequence: w.sequence,
        action: had ? 'updated' : 'created',
      });
    }

    for (const studentId of legacy) {
      const exists = await tx.studentGateCompletion.findUnique({
        where: { gateId_studentId: { gateId: preGateId, studentId } },
      });
      if (exists) continue;
      await tx.studentGateCompletion.create({
        data: {
          gateId: preGateId,
          studentId,
          source: 'override',
          overrideBy: staffId,
          reason: LEGACY_REASON,
        },
      });
      report.legacyCompletionsAdded++;
    }
    if (input.dryRun) throw new DryRun(report);
  };

  try {
    await (prisma as PrismaClient).$transaction(run, { timeout: 60_000 });
  } catch (e) {
    if (e instanceof DryRun) return e.report;
    throw e;
  }
  return report;
}

/** Thrown inside the transaction to roll a dry run back. */
class DryRun extends Error {
  constructor(readonly report: SwitchReport) {
    super('dry run');
  }
}
