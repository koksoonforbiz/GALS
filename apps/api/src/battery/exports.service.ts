/**
 * Research exports of the battery (IMPLEMENTATION_PLAN.md §5, Phase 5): CSV
 * for R, following the other research exports.
 *
 *  - Learners are pseudonymised with the one research pseudonym
 *    (RESEARCH_EXPORT_SALT; without it the exports refuse). Raters likewise.
 *  - Learner rows only for learners whose research consent allows it (the
 *    same filter as the learning-event exports).
 *  - Contamination flags are recomputed from the visibility and clipboard
 *    streams at export time, so events that reached the server after submit
 *    count too; the flags stored at submit are kept in `flags_at_submit`.
 *  - Only submitted attempts are exported: an open attempt can still change.
 *
 * Staff door only; course owner or admin (raters may not export).
 */
import { Injectable, Optional } from '@nestjs/common';
import { fixRaters, resolveFix, type BatteryFixRow } from '@ats/shared';
import { PrismaService } from '../prisma';
import { researchPseudonym, researchSalt } from '../learning-events/exports/exports.service';
import { csvCell } from '../learning-events/validation/validation.service';
import { TextConsentService } from '../governance/text-consent.service';
import { assertEfaStaff } from '../efa/staff-access';
import { BatteryPlayerService } from './player.service';
import type { BatteryFlags } from './contamination';

export const BATTERY_EXPORTS = [
  'responses',
  'qmatrix',
  'assignments',
  'kcmap',
  'edges',
  'evidence',
] as const;
export type BatteryExport = (typeof BATTERY_EXPORTS)[number];

interface Staff {
  id: string;
  role: string;
}

const OCCASION_ORDER = ['PRE', 'POST_IMMEDIATE', 'R_DELAYED', 'T_NEAR'];
const PLACEHOLDER = /^PLACEHOLDER/;

const cell = (v: unknown) =>
  v == null
    ? ''
    : v instanceof Date
      ? v.toISOString()
      : typeof v === 'object'
        ? JSON.stringify(v)
        : v;
const toCsv = (header: string[], rows: unknown[][]) =>
  [header, ...rows].map((r) => r.map((c) => csvCell(cell(c))).join(',')).join('\n') + '\n';
const list = (xs: string[]) => [...xs].sort().join(';');

export const RESPONSE_COLUMNS = [
  'pid',
  'study_key',
  'study_version',
  'assignment_source',
  'form_order',
  'occasion',
  'form',
  'order_mode',
  'attempt_status',
  'started_at',
  'submitted_at',
  'attempt_active_ms',
  'declaration',
  'attempt_score',
  'attempt_max_score',
  'position',
  'item_id',
  'item_version',
  'item_status',
  'placeholder',
  'isomorph_set',
  'kc_ids',
  'kc_role',
  'format',
  'response',
  'ihlty',
  'confidence',
  'score',
  'max_score',
  'auto_score',
  'scorer',
  'scoring_version',
  'fix_rater1',
  'fix_score1',
  'fix_rater2',
  'fix_score2',
  'fix_adjudicator',
  'fix_adjudicated_score',
  'first_shown_at',
  'first_interaction_at',
  'answered_at',
  'active_ms',
  'hidden_over_10s',
  'longest_hidden_ms',
  'away_over_10s',
  'longest_away_ms',
  'pastes_over_50',
  'longest_paste',
  'copies',
  'flags_at_submit',
] as const;

@Injectable()
export class BatteryExportsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly player: BatteryPlayerService,
    @Optional() private readonly consent?: TextConsentService,
  ) {}

  async csv(staff: Staff, courseId: string, kind: BatteryExport): Promise<string> {
    await assertEfaStaff(this.prisma, staff, courseId);
    const salt = researchSalt();
    const pid = (id: string) => researchPseudonym(id, salt);
    switch (kind) {
      case 'responses':
        return this.responsesCsv(courseId, pid);
      case 'qmatrix':
        return this.qmatrixCsv(courseId);
      case 'assignments':
        return this.assignmentsCsv(courseId, pid);
      case 'kcmap':
        return this.kcmapCsv(courseId);
      case 'edges':
        return this.edgesCsv(courseId);
      case 'evidence':
        return this.evidenceCsv(courseId, pid);
    }
  }

  /** Learners whose research consent allows export (no consent service = tests: everyone). */
  private async allowed(courseId: string): Promise<(id: string) => boolean> {
    if (!this.consent) return () => true;
    const ok = await this.consent.researchConsenting(courseId);
    return (id) => ok.has(id);
  }

  private studies(courseId: string) {
    return this.prisma.batteryStudy.findMany({
      where: { courseId },
      orderBy: { createdAt: 'asc' },
      include: { kcMapVersion: true },
    });
  }

  /** One row per delivered item of every submitted attempt (long format). */
  private async responsesCsv(courseId: string, pid: (id: string) => string) {
    const ok = await this.allowed(courseId);
    const attempts = (
      await this.prisma.batteryAttempt.findMany({
        where: {
          status: { in: ['SUBMITTED', 'SCORED'] },
          assessment: { study: { courseId } },
        },
        include: {
          assessment: { select: { role: true } },
          assignment: {
            select: {
              studyVersion: true,
              formOrder: true,
              source: true,
              study: { select: { studyKey: true } },
            },
          },
          deliveries: {
            orderBy: { position: 'asc' },
            include: {
              item: { select: { status: true, stem: true, kcRole: true } },
              response: { include: { fixScores: true } },
            },
          },
        },
      })
    ).filter((a) => ok(a.studentId));
    attempts.sort(
      (a, b) =>
        pid(a.studentId).localeCompare(pid(b.studentId)) ||
        OCCASION_ORDER.indexOf(a.assessment.role) - OCCASION_ORDER.indexOf(b.assessment.role),
    );

    const rows: unknown[][] = [];
    for (const a of attempts) {
      const flags = await this.player.flags(a.studentId, a.startedAt, a.submittedAt ?? new Date());
      for (const d of a.deliveries) {
        const r = d.response;
        const fix = r ? this.fixColumns(r.fixScores, pid) : ['', '', '', '', '', ''];
        rows.push([
          pid(a.studentId),
          a.assignment.study.studyKey,
          a.assignment.studyVersion,
          a.assignment.source,
          a.assignment.formOrder,
          a.assessment.role,
          a.form,
          a.orderMode,
          a.status,
          a.startedAt,
          a.submittedAt,
          a.activeMs,
          a.declaration,
          a.finalScore,
          a.maxScore,
          d.position,
          d.itemId,
          d.itemVersion,
          d.item.status,
          PLACEHOLDER.test(d.item.stem),
          d.isomorphSet,
          list(d.kcCodes),
          d.item.kcRole,
          d.format,
          r?.response,
          r?.ihlty ?? false,
          r?.confidence,
          r?.finalScore,
          d.maxScore,
          r?.autoScore,
          r?.finalScorer ?? r?.scorer,
          r?.scoringVersion,
          ...fix,
          r?.firstShownAt,
          r?.firstInteractionAt,
          r?.answeredAt,
          r?.activeMs,
          ...flagColumns(flags),
          a.flags,
        ]);
      }
    }
    return toCsv([...RESPONSE_COLUMNS], rows);
  }

  /** The two counting raters (pseudonymised) and the latest adjudication, for FIX. */
  private fixColumns(
    scores: Array<{ raterId: string; role: string; score: number; createdAt: Date }>,
    pid: (id: string) => string,
  ): unknown[] {
    if (!scores.length) return ['', '', '', '', '', ''];
    const rows: BatteryFixRow[] = scores.map((s) => ({
      raterId: s.raterId,
      role: s.role as BatteryFixRow['role'],
      score: s.score,
      createdAt: s.createdAt,
    }));
    const raters = fixRaters(rows);
    const st = resolveFix(rows);
    const adj =
      st.state === 'RESOLVED' && st.scorer === 'human:adjudicator'
        ? rows
            .filter((x) => x.role === 'ADJUDICATOR')
            .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())[0]
        : undefined;
    return [
      raters[0] ? pid(raters[0].raterId) : '',
      raters[0]?.score,
      raters[1] ? pid(raters[1].raterId) : '',
      raters[1]?.score,
      adj ? pid(adj.raterId) : '',
      adj?.score,
    ];
  }

  /** Long-format Q-matrix: one row per item version and KC. */
  private async qmatrixCsv(courseId: string) {
    const versions = [...new Set((await this.studies(courseId)).map((s) => s.kcMapVersionId))];
    const items = await this.prisma.batteryItem.findMany({
      where: { kcMapVersionId: { in: versions } },
      orderBy: [{ itemId: 'asc' }, { version: 'asc' }],
      include: { kcs: { include: { kc: { select: { kcCode: true } } } } },
    });
    const rows: unknown[][] = [];
    for (const i of items)
      for (const kc of i.kcs.map((k) => k.kc.kcCode).sort())
        rows.push([
          i.itemId,
          i.version,
          kc,
          i.form,
          i.isomorphSet,
          i.kcRole,
          i.format,
          i.soloLevel,
          i.family,
          i.tNear,
          i.status,
          PLACEHOLDER.test(i.stem),
        ]);
    return toCsv(
      [
        'item_id',
        'item_version',
        'kc_id',
        'form',
        'isomorph_set',
        'kc_role',
        'format',
        'solo_level',
        'family',
        't_near',
        'item_status',
        'placeholder',
      ],
      rows,
    );
  }

  /** One row per learner and study: the randomisation record. */
  private async assignmentsCsv(courseId: string, pid: (id: string) => string) {
    const ok = await this.allowed(courseId);
    const rows = (
      await this.prisma.batteryAssignment.findMany({
        where: { study: { courseId } },
        include: {
          study: { select: { studyKey: true } },
          block: { select: { blockNo: true, size: true } },
        },
      })
    )
      .filter((a) => ok(a.studentId))
      .sort((a, b) => pid(a.studentId).localeCompare(pid(b.studentId)));
    return toCsv(
      [
        'pid',
        'study_key',
        'study_version',
        'source',
        'form_order',
        'pre_half',
        'pre_prereqs',
        'age_band',
        'age_source',
        'stratum',
        'block_no',
        'block_size',
        'block_position',
        'seed',
        'allocation_version',
        'assigned_at',
      ],
      rows.map((a) => [
        pid(a.studentId),
        a.study.studyKey,
        a.studyVersion,
        a.source,
        a.formOrder,
        list(a.preHalf),
        list(a.prePrereqs),
        a.ageBand,
        a.ageSource,
        a.stratum,
        a.block.blockNo,
        a.block.size,
        a.blockPosition,
        a.seed,
        a.allocationVersion,
        a.createdAt,
      ]),
    );
  }

  /** The KC map version(s) the course's studies use. */
  private async kcmapCsv(courseId: string) {
    const versions = new Map(
      (await this.studies(courseId)).map((s) => [s.kcMapVersionId, s.kcMapVersion]),
    );
    const kcs = await this.prisma.kcMapKc.findMany({
      where: { versionId: { in: [...versions.keys()] } },
      orderBy: [{ versionId: 'asc' }, { session: 'asc' }, { kcCode: 'asc' }],
    });
    return toCsv(
      [
        'kc_map_version',
        'kc_map_sha256',
        'kc_id',
        'level',
        'session',
        'priority',
        'statement',
        'kc_type',
        'target_solo',
        'model_dependent',
        'assessed_in',
        'misconceptions',
        'sme_decision',
        'sme_notes',
      ],
      kcs.map((k) => [
        versions.get(k.versionId)!.version,
        versions.get(k.versionId)!.sourceSha256,
        k.kcCode,
        k.level,
        k.session,
        k.priority,
        k.statement,
        k.kcType,
        k.targetSolo,
        k.modelDependent,
        k.assessedIn,
        k.misconceptions,
        k.smeDecision,
        k.smeNotes,
      ]),
    );
  }

  /** Prerequisite edges: prerequisite_kc_id → kc_id. */
  private async edgesCsv(courseId: string) {
    const versions = new Map(
      (await this.studies(courseId)).map((s) => [s.kcMapVersionId, s.kcMapVersion.version]),
    );
    const edges = await this.prisma.kcMapEdge.findMany({
      where: { versionId: { in: [...versions.keys()] } },
      include: { kc: { select: { kcCode: true } }, prerequisite: { select: { kcCode: true } } },
    });
    edges.sort(
      (a, b) =>
        a.kc.kcCode.localeCompare(b.kc.kcCode) ||
        a.prerequisite.kcCode.localeCompare(b.prerequisite.kcCode),
    );
    return toCsv(
      [
        'kc_map_version',
        'kc_id',
        'prerequisite_kc_id',
        'strength',
        'sme1_rating',
        'sme2_rating',
        'notes',
      ],
      edges.map((e) => [
        versions.get(e.versionId),
        e.kc.kcCode,
        e.prerequisite.kcCode,
        e.strength,
        e.sme1Rating,
        e.sme2Rating,
        e.notes,
      ]),
    );
  }

  /** PRE_TEST KC evidence (one row per scored pre-test response and KC). */
  private async evidenceCsv(courseId: string, pid: (id: string) => string) {
    const ok = await this.allowed(courseId);
    const rows = (
      await this.prisma.batteryKcEvidence.findMany({
        where: { study: { courseId } },
        include: { study: { select: { studyKey: true, studyVersion: true } } },
      })
    )
      .filter((e) => ok(e.studentId))
      .sort(
        (a, b) =>
          pid(a.studentId).localeCompare(pid(b.studentId)) ||
          a.kcCode.localeCompare(b.kcCode) ||
          a.itemId.localeCompare(b.itemId),
      );
    return toCsv(
      [
        'pid',
        'study_key',
        'study_version',
        'source',
        'kc_id',
        'item_id',
        'item_version',
        'score',
        'max_score',
        'ihlty',
        'scorer',
        'scoring_version',
        'observed_at',
      ],
      rows.map((e) => [
        pid(e.studentId),
        e.study.studyKey,
        e.study.studyVersion,
        e.source,
        e.kcCode,
        e.itemId,
        e.itemVersion,
        e.score,
        e.maxScore,
        e.ihlty,
        e.scorer,
        e.scoringVersion,
        e.observedAt,
      ]),
    );
  }
}

function flagColumns(f: BatteryFlags): unknown[] {
  return [
    f.hiddenOver10s,
    f.longestHiddenMs,
    f.awayOver10s,
    f.longestAwayMs,
    f.pastesOver50,
    f.longestPaste,
    f.copies,
  ];
}
