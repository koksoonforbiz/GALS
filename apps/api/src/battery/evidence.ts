/**
 * KC evidence from the pre-test (IMPLEMENTATION_PLAN.md §3.5, Phase 5).
 *
 * Every scored PRE response becomes one row per KC its item loads on
 * (source PRE_TEST), so a later mastery model can use the pre-test as priors.
 * No mastery model is built here. The item's whole score counts for each of
 * its KCs (no splitting across KCs: that is the model's job).
 *
 * The rows are derived from battery_responses and kept in step with them:
 * written at PRE submit for rule-scored items, and again whenever a FIX
 * response settles (a correction can change or re-open the final score;
 * while unresolved the row is absent). Other occasions write nothing.
 */
import type { Prisma } from '@prisma/client';
import type { PrismaService } from '../prisma';

type Db = PrismaService | Prisma.TransactionClient;

export const EVIDENCE_ROLES = ['PRE'] as const;

/** Bring the KC evidence of one attempt in line with its final scores. Idempotent. */
export async function syncKcEvidence(db: Db, attemptId: string): Promise<number> {
  const a = await db.batteryAttempt.findUnique({
    where: { id: attemptId },
    select: {
      studentId: true,
      status: true,
      assessment: { select: { role: true, studyId: true } },
      deliveries: {
        select: {
          itemId: true,
          itemVersion: true,
          item: { select: { kcs: { select: { kc: { select: { id: true, kcCode: true } } } } } },
          response: {
            select: {
              id: true,
              ihlty: true,
              finalScore: true,
              finalScorer: true,
              maxScore: true,
              scoringVersion: true,
              answeredAt: true,
            },
          },
        },
      },
    },
  });
  if (!a || a.status === 'IN_PROGRESS') return 0;
  if (!(EVIDENCE_ROLES as readonly string[]).includes(a.assessment.role)) return 0;
  let written = 0;
  for (const d of a.deliveries) {
    const r = d.response;
    if (!r) continue;
    if (r.finalScore === null) {
      await db.batteryKcEvidence.deleteMany({ where: { responseId: r.id } });
      continue;
    }
    for (const { kc } of d.item.kcs) {
      const data = {
        studentId: a.studentId,
        studyId: a.assessment.studyId,
        kcCode: kc.kcCode,
        itemId: d.itemId,
        itemVersion: d.itemVersion,
        source: 'PRE_TEST' as const,
        score: r.finalScore,
        maxScore: r.maxScore,
        ihlty: r.ihlty,
        scorer: r.finalScorer ?? 'unknown',
        scoringVersion: r.scoringVersion ?? 'unknown',
        observedAt: r.answeredAt,
      };
      await db.batteryKcEvidence.upsert({
        where: { responseId_kcId: { responseId: r.id, kcId: kc.id } },
        create: { ...data, responseId: r.id, kcId: kc.id },
        update: data,
      });
      written++;
    }
  }
  return written;
}
