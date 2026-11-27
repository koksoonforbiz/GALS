/**
 * Human scoring of FIX responses (IMPLEMENTATION_PLAN.md §5, Phase 4).
 * Never an LLM: battery responses live in their own tables, which no grader
 * reads (see rating.spec.ts for the import check).
 *
 *  - Two raters per response, blind to learner, occasion, form and condition:
 *    the payload has an opaque response id, the item stem, the anchored 0–3
 *    rubric and the text. Each rater sees the queue in their own shuffled
 *    order (sha256 of rater and response).
 *  - Raters can correct their score: a new row, the old one stays (history).
 *  - 0 or 1 point apart → the mean; more than 1 apart → adjudication by the
 *    course owner or an admin who was not one of the two raters.
 *  - When every FIX response of an attempt is resolved, the attempt is SCORED.
 *    PRE KC evidence follows the final scores (evidence.ts).
 *
 * Who: course owner and admins; staff named as raters for the course
 * (efa_rater_assignments) may rate, not adjudicate.
 */
import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { createHash } from 'crypto';
import { cohensKappa, fixRaters, resolveFix, type BatteryFixRow } from '@ats/shared';
import { PrismaService } from '../prisma';
import { assertEfaStaff } from '../efa/staff-access';
import { syncKcEvidence } from './evidence';

export interface Staff {
  id: string;
  role: string;
}

const responseInclude = {
  fixScores: true,
  delivery: {
    select: {
      itemId: true,
      format: true,
      item: { select: { stem: true, rubric: true, options: true, contentSha256: true } },
      attempt: {
        select: {
          id: true,
          status: true,
          assessment: { select: { study: { select: { courseId: true } } } },
        },
      },
    },
  },
} as const;

type Loaded = NonNullable<Awaited<ReturnType<BatteryRatingService['load']>>>;

@Injectable()
export class BatteryRatingService {
  constructor(private readonly prisma: PrismaService) {}

  private load(responseId: string) {
    return this.prisma.batteryResponse.findUnique({
      where: { id: responseId },
      include: responseInclude,
    });
  }

  /** Submitted FIX responses of a course. */
  private courseFix(courseId: string) {
    return this.prisma.batteryResponse.findMany({
      where: {
        delivery: {
          format: 'FIX',
          attempt: {
            status: { in: ['SUBMITTED', 'SCORED'] },
            assessment: { study: { courseId } },
          },
        },
      },
      include: responseInclude,
    });
  }

  private rows(r: Loaded): BatteryFixRow[] {
    return r.fixScores.map((s) => ({
      raterId: s.raterId,
      role: s.role,
      score: s.score,
      createdAt: s.createdAt,
    }));
  }

  private async loadForStaff(staff: Staff, responseId: string, opts: { raters: boolean }) {
    const r = await this.load(responseId);
    if (!r || r.delivery.format !== 'FIX' || r.delivery.attempt.status === 'IN_PROGRESS')
      throw new NotFoundException('Not found');
    await assertEfaStaff(this.prisma, staff, r.delivery.attempt.assessment.study.courseId, opts);
    return r;
  }

  /** The blinded view of one response. */
  private blinded(staff: Staff, r: Loaded) {
    const mine = r.fixScores
      .filter((s) => s.raterId === staff.id && s.role === 'RATER')
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())[0];
    return {
      responseId: r.id,
      stem: r.delivery.item.stem,
      rubric: r.delivery.item.rubric as Record<'0' | '1' | '2' | '3', string>,
      maxChars: (r.delivery.item.options as { maxChars?: number }).maxChars ?? 2000,
      text: (r.response as { text?: string } | null)?.text ?? '',
      shownAt: new Date().toISOString(),
      myScore: mine?.score ?? null,
    };
  }

  /** Next response this rater has not scored, in their own order. */
  async next(staff: Staff, courseId: string) {
    await assertEfaStaff(this.prisma, staff, courseId, { raters: true });
    const key = (id: string) => createHash('sha256').update(`${staff.id}:${id}`).digest('hex');
    const queue = (await this.courseFix(courseId))
      .filter((r) => {
        const raters = fixRaters(this.rows(r));
        return raters.length < 2 && !raters.some((x) => x.raterId === staff.id);
      })
      .sort((a, b) => key(a.id).localeCompare(key(b.id)));
    return { remaining: queue.length, next: queue[0] ? this.blinded(staff, queue[0]) : null };
  }

  /** One response (to correct a score already given). */
  async item(staff: Staff, responseId: string) {
    return this.blinded(staff, await this.loadForStaff(staff, responseId, { raters: true }));
  }

  async rate(
    staff: Staff,
    responseId: string,
    body: { score: number; shownAt?: string; note?: string },
  ) {
    const r = await this.loadForStaff(staff, responseId, { raters: true });
    const raters = fixRaters(this.rows(r));
    if (!raters.some((x) => x.raterId === staff.id) && raters.length >= 2)
      throw new ConflictException({
        statusCode: 409,
        code: 'TWO_RATERS',
        message: 'Two raters have already scored this answer.',
      });
    await this.prisma.batteryFixScore.create({
      data: {
        responseId,
        raterId: staff.id,
        role: 'RATER',
        score: body.score,
        rubricVersion: r.delivery.item.contentSha256,
        shownAt: body.shownAt ? new Date(body.shownAt) : new Date(),
        note: body.note,
      },
    });
    return this.settle(responseId);
  }

  /** Double-scored responses more than 1 point apart, with no adjudication yet. */
  async disagreements(staff: Staff, courseId: string) {
    await assertEfaStaff(this.prisma, staff, courseId);
    const items = (await this.courseFix(courseId))
      .map((r) => ({ r, st: resolveFix(this.rows(r)) }))
      .filter((x) => x.st.state === 'NEEDS_ADJUDICATION')
      .map(({ r, st }) => ({ ...this.blinded(staff, r), raterScores: st.raters }));
    return { items };
  }

  async adjudicate(
    staff: Staff,
    responseId: string,
    body: { score: number; shownAt?: string; note?: string },
  ) {
    const r = await this.loadForStaff(staff, responseId, { raters: false });
    const rows = this.rows(r);
    const st = resolveFix(rows);
    const adjudicated = rows.some((x) => x.role === 'ADJUDICATOR');
    if (st.state === 'NEEDS_RATERS' || (st.state === 'RESOLVED' && !adjudicated))
      throw new ConflictException({
        statusCode: 409,
        code: 'NOT_A_DISAGREEMENT',
        message: 'Adjudication is only for two raters more than 1 point apart.',
      });
    if (fixRaters(rows).some((x) => x.raterId === staff.id))
      throw new ConflictException({
        statusCode: 409,
        code: 'RATER_CANNOT_ADJUDICATE',
        message: 'You scored this answer as a rater; another person must adjudicate.',
      });
    await this.prisma.batteryFixScore.create({
      data: {
        responseId,
        raterId: staff.id,
        role: 'ADJUDICATOR',
        score: body.score,
        rubricVersion: r.delivery.item.contentSha256,
        shownAt: body.shownAt ? new Date(body.shownAt) : new Date(),
        note: body.note,
      },
    });
    return this.settle(responseId);
  }

  /** Recompute the response's final score and the attempt's state. */
  private async settle(responseId: string) {
    const r = (await this.load(responseId))!;
    const st = resolveFix(this.rows(r));
    const now = new Date();
    await this.prisma.batteryResponse.update({
      where: { id: responseId },
      data:
        st.state === 'RESOLVED'
          ? { finalScore: st.final, finalScorer: st.scorer, scoredAt: now }
          : { finalScore: null, finalScorer: null, scoredAt: null },
    });
    const attemptId = r.delivery.attempt.id;
    const all = await this.prisma.batteryResponse.findMany({
      where: { delivery: { attemptId } },
      select: { finalScore: true },
    });
    const complete = all.every((x) => x.finalScore !== null);
    await this.prisma.batteryAttempt.update({
      where: { id: attemptId },
      data: complete
        ? {
            status: 'SCORED',
            finalScore: all.reduce((s, x) => s + (x.finalScore ?? 0), 0),
            scoredAt: now,
          }
        : { status: 'SUBMITTED', finalScore: null, scoredAt: null },
    });
    await syncKcEvidence(this.prisma, attemptId);
    return { state: st.state, ...(st.state === 'RESOLVED' ? { final: st.final } : {}) };
  }

  /**
   * Agreement between the two raters: exact and within-1 agreement and
   * quadratic-weighted κ on the 0–3 scale, overall and per item.
   */
  async agreement(staff: Staff, courseId: string) {
    await assertEfaStaff(this.prisma, staff, courseId);
    const responses = await this.courseFix(courseId);
    const summarise = (pairs: Array<[number, number]>) => ({
      n: pairs.length,
      exact: pairs.length ? pairs.filter(([a, b]) => a === b).length / pairs.length : null,
      withinOne: pairs.length
        ? pairs.filter(([a, b]) => Math.abs(a - b) <= 1).length / pairs.length
        : null,
      kappaQuadratic: cohensKappa(pairs, 'quadratic', [0, 1, 2, 3]),
    });
    const all: Array<[number, number]> = [];
    const byItem = new Map<string, Array<[number, number]>>();
    let adjudicated = 0;
    let waitingRaters = 0;
    let waitingAdjudication = 0;
    for (const r of responses) {
      const rows = this.rows(r);
      const st = resolveFix(rows);
      if (st.state === 'NEEDS_RATERS') {
        waitingRaters++;
        continue;
      }
      if (st.state === 'NEEDS_ADJUDICATION') waitingAdjudication++;
      if (st.state === 'RESOLVED' && st.scorer === 'human:adjudicator') adjudicated++;
      all.push(st.raters);
      byItem.set(r.delivery.itemId, [...(byItem.get(r.delivery.itemId) ?? []), st.raters]);
    }
    return {
      responses: responses.length,
      waitingRaters,
      waitingAdjudication,
      adjudicated,
      overall: summarise(all),
      items: [...byItem.entries()]
        .sort((a, b) => a[0].localeCompare(b[0]))
        .map(([itemId, pairs]) => ({ itemId, ...summarise(pairs) })),
    };
  }
}
