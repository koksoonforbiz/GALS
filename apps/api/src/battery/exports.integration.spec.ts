import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { PrismaService } from '../prisma';
import { createTestApp, cleanDatabase } from '../test/setup';
import { CourseGateService } from '../course-gates/course-gate.service';
import { researchPseudonym } from '../learning-events/exports/exports.service';
import { ResearchExportsService } from '../learning-events/exports/exports.service';
import { BatteryAdministrationService, type StartedAttempt } from './administration.service';
import { BatteryPlayerService } from './player.service';
import { BatteryRatingService } from './rating.service';
import { RESPONSE_COLUMNS } from './exports.service';
import { syncKcEvidence } from './evidence';
import { batteryCourse, batteryStudent, TRUNCATE_BATTERY } from './test-fixture';

process.env.RESEARCH_EXPORT_SALT ??= 'battery-exports-integration-salt';
const PASSWORD = 'Test-Passw0rd!';
const DAY = 86_400_000;

/** RFC 4180 parser (quoted cells may hold commas, quotes and line breaks). */
function parseCsv(text: string): Array<Record<string, string>> {
  const rows: string[][] = [];
  let row: string[] = [];
  let cur = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        cur += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else cur += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') {
      row.push(cur);
      cur = '';
    } else if (ch === '\n') {
      row.push(cur);
      rows.push(row);
      row = [];
      cur = '';
    } else cur += ch;
  }
  const [head, ...body] = rows;
  return body.map((r) => Object.fromEntries(head!.map((h, i) => [h, r[i] ?? ''])));
}

/** Battery Phase 5: KC evidence from the pre-test, the research exports, outcomes.csv. */
describe('Battery exports and KC evidence', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let admin: BatteryAdministrationService;
  let player: BatteryPlayerService;
  let rating: BatteryRatingService;
  let gates: CourseGateService;
  let courseId: string;
  let studentId: string;
  let sessionId: string;
  let ownerId: string;
  const ids: Record<string, string> = {};
  const tok: Record<string, string> = {};
  let pre: StartedAttempt;
  const http = () => request(app.getHttpServer());
  const as = (who: string) => (r: request.Test) => r.set('Authorization', `Bearer ${tok[who]}`);
  const get = async (file: string) =>
    (
      await as('owner')(http().get(`/api/battery-admin/courses/${courseId}/export/${file}`)).expect(
        200,
      )
    ).text;
  const pid = (id: string) => researchPseudonym(id, process.env.RESEARCH_EXPORT_SALT!);

  /** Answer nothing but the declaration, submit, and resolve any FIX answer (raters 2 and 2). */
  const finish = async (attemptId: string) => {
    await player.declare(studentId, attemptId, 'NO');
    await player.submit(studentId, attemptId, {}, sessionId);
    const fixes = await prisma.batteryResponse.findMany({
      where: { delivery: { attemptId, format: 'FIX' } },
    });
    for (const f of fixes)
      for (const r of ['r1', 'r2'])
        await rating.rate({ id: ids[r]!, role: 'teacher' }, f.id, { score: 2 });
  };

  beforeAll(async () => {
    ({ app, prisma } = await createTestApp());
    await cleanDatabase(prisma);
    await prisma.$executeRawUnsafe(TRUNCATE_BATTERY);
    admin = app.get(BatteryAdministrationService);
    player = app.get(BatteryPlayerService);
    rating = app.get(BatteryRatingService);
    gates = app.get(CourseGateService);
    const reg = async (who: string, role: string) => {
      const b = (
        await http()
          .post('/api/auth/register')
          .send({
            email: `bx-${who}@test.com`,
            password: PASSWORD,
            termsAccepted: true,
            name: who,
            role,
          })
      ).body;
      tok[who] = b.accessToken;
      ids[who] = b.user.id as string;
      return b.user.id as string;
    };
    ownerId = await reg('owner', 'teacher');
    await reg('r1', 'teacher');
    await reg('r2', 'teacher');
    studentId = await reg('student', 'student');
    const fx = await batteryCourse(prisma, { key: 'bx', teacherId: ownerId });
    courseId = fx.courseId;
    for (const r of ['r1', 'r2'])
      await prisma.efaRaterAssignment.create({
        data: { courseId, taskCode: 'battery', raterId: ids[r]! },
      });
    await batteryStudent(prisma, courseId, studentId, 47);
    sessionId = (await prisma.studentSession.create({ data: { userId: studentId, courseId } })).id;
  }, 120_000);

  afterAll(async () => {
    await prisma.$executeRawUnsafe('TRUNCATE battery_kc_evidence, battery_fix_scores CASCADE');
    await prisma.$executeRawUnsafe(TRUNCATE_BATTERY);
    await prisma.visibility_logs.deleteMany({ where: { userId: studentId } });
    await prisma.efaRaterAssignment.deleteMany({ where: { courseId } });
    await prisma.courseGate.deleteMany({ where: { courseId } });
    await prisma.efaOccasion.deleteMany({ where: { studentId } });
    await cleanDatabase(prisma);
    await app.close();
  });

  it('writes every scored pre-test response as KC evidence (PRE_TEST), per KC', async () => {
    pre = await admin.start(studentId, courseId, 'PRE', { studentSessionId: sessionId });
    const selects = pre.items.filter((i) => i.format === 'SELECT');
    // Placeholder keys: SELECT B. One right, one wrong, one "haven't learned".
    await player.save(studentId, pre.attemptId, [
      { deliveryId: selects[0]!.deliveryId, response: { option: 'B' }, confidence: 4 },
      { deliveryId: selects[1]!.deliveryId, response: { option: 'A' } },
      { deliveryId: selects[2]!.deliveryId, ihlty: true },
    ]);
    await player.declare(studentId, pre.attemptId, 'NO');
    await player.submit(studentId, pre.attemptId, {}, sessionId);

    const deliveries = await prisma.batteryDelivery.findMany({
      where: { attemptId: pre.attemptId },
      include: { response: true },
    });
    const ev = await prisma.batteryKcEvidence.findMany({ where: { studentId } });
    expect(ev).toHaveLength(deliveries.reduce((n, d) => n + d.kcCodes.length, 0));
    expect(new Set(ev.map((e) => e.source))).toEqual(new Set(['PRE_TEST']));
    const byResponse = (deliveryId: string) => {
      const r = deliveries.find((d) => d.id === deliveryId)!;
      return { d: r, rows: ev.filter((e) => e.responseId === r.response!.id) };
    };
    const right = byResponse(selects[0]!.deliveryId);
    expect(right.rows.map((e) => e.kcCode).sort()).toEqual([...right.d.kcCodes].sort());
    expect(right.rows[0]).toMatchObject({
      score: 1,
      maxScore: 1,
      ihlty: false,
      scorer: 'SELECT:key',
    });
    expect(byResponse(selects[1]!.deliveryId).rows[0]).toMatchObject({ score: 0, ihlty: false });
    expect(byResponse(selects[2]!.deliveryId).rows[0]).toMatchObject({
      score: 0,
      ihlty: true,
      scorer: 'ihlty',
    });
    // Idempotent.
    await syncKcEvidence(prisma, pre.attemptId);
    expect(await prisma.batteryKcEvidence.count({ where: { studentId } })).toBe(ev.length);
  });

  it('writes no evidence for the post-test, and exports its FIX scores with pseudonymised raters', async () => {
    const before = await prisma.batteryKcEvidence.count({ where: { studentId } });
    await gates.complete(
      (await prisma.courseGate.findFirstOrThrow({ where: { courseId, occasion: 'S1_PRE' } })).id,
      studentId,
      'auto',
    );
    const post = await admin.start(studentId, courseId, 'POST_IMMEDIATE', {
      studentSessionId: sessionId,
    });
    const fix = post.items.find((i) => i.format === 'FIX')!;
    await player.save(studentId, post.attemptId, [
      { deliveryId: fix.deliveryId, response: { text: 'A rewrite, with "quotes", and commas.' } },
    ]);
    await player.declare(studentId, post.attemptId, 'BOTH');
    await player.submit(studentId, post.attemptId, {}, sessionId);
    const fixId = (
      await prisma.batteryResponse.findUniqueOrThrow({ where: { deliveryId: fix.deliveryId } })
    ).id;

    // Unresolved: the row is there, with no score yet.
    let rows = parseCsv(await get('responses.csv'));
    let row = rows.find((r) => r.occasion === 'POST_IMMEDIATE' && r.format === 'FIX')!;
    expect(row).toMatchObject({ score: '', fix_rater1: '', attempt_status: 'SUBMITTED' });
    expect(JSON.parse(row.response!)).toEqual({ text: 'A rewrite, with "quotes", and commas.' });

    await rating.rate({ id: ids.r1!, role: 'teacher' }, fixId, { score: 3 });
    await rating.rate({ id: ids.r2!, role: 'teacher' }, fixId, { score: 1 });
    await rating.adjudicate({ id: ownerId, role: 'teacher' }, fixId, { score: 2 });
    rows = parseCsv(await get('responses.csv'));
    row = rows.find((r) => r.occasion === 'POST_IMMEDIATE' && r.format === 'FIX')!;
    expect(row).toMatchObject({
      score: '2',
      scorer: 'human:adjudicator',
      fix_rater1: pid(ids.r1!),
      fix_score1: '3',
      fix_rater2: pid(ids.r2!),
      fix_score2: '1',
      fix_adjudicator: pid(ownerId),
      fix_adjudicated_score: '2',
      declaration: 'BOTH',
      attempt_status: 'SCORED',
    });
    expect(await prisma.batteryKcEvidence.count({ where: { studentId } })).toBe(before);
  });

  it('exports one row per delivered item, pseudonymised, with flags recomputed from the streams', async () => {
    // A hidden tab that reached the server only after the pre-test was submitted.
    const a = await prisma.batteryAttempt.findUniqueOrThrow({ where: { id: pre.attemptId } });
    expect(a.flags).toMatchObject({ hiddenOver10s: 0 });
    const t0 = a.startedAt.getTime() + 1;
    const page = `/student/courses/${courseId}/battery/pre`;
    await prisma.visibility_logs.createMany({
      data: [
        {
          sessionId,
          userId: studentId,
          visibleState: 'hidden',
          pageUrl: page,
          timestamp: BigInt(t0),
        },
        {
          sessionId,
          userId: studentId,
          visibleState: 'visible',
          pageUrl: page,
          timestamp: BigInt(t0 + 1),
          hiddenDurationMs: 25_000,
        },
      ],
    });

    const text = await get('responses.csv');
    expect(text).not.toContain(studentId);
    const rows = parseCsv(text);
    expect(Object.keys(rows[0]!)).toEqual([...RESPONSE_COLUMNS]);
    const delivered = await prisma.batteryDelivery.count({
      where: { attempt: { studentId, status: { not: 'IN_PROGRESS' } } },
    });
    expect(rows).toHaveLength(delivered);
    expect(new Set(rows.map((r) => r.pid))).toEqual(new Set([pid(studentId)]));
    const preRows = rows.filter((r) => r.occasion === 'PRE');
    expect(preRows.map((r) => Number(r.position))).toEqual(preRows.map((_, i) => i + 1));
    expect(preRows[0]).toMatchObject({
      study_key: 'bx',
      study_version: 'v0.1',
      assignment_source: 'NEW',
      hidden_over_10s: '1',
      longest_hidden_ms: '25000',
      placeholder: 'true',
      scoring_version: 'battery-score-0.1.0',
    });
    expect(JSON.parse(preRows[0]!.flags_at_submit!)).toMatchObject({ hiddenOver10s: 0 });
    const right = preRows.find((r) => r.response === '{"option":"B"}')!;
    expect(right).toMatchObject({ score: '1', confidence: '4', scorer: 'SELECT:key' });
    expect(preRows.find((r) => r.ihlty === 'true')).toMatchObject({ score: '0', scorer: 'ihlty' });
    // The post-test rows were not on the pre-test page: no flag.
    expect(rows.find((r) => r.occasion === 'POST_IMMEDIATE')!.hidden_over_10s).toBe('0');
  });

  it('exports the Q-matrix, assignments, KC map, edges and evidence', async () => {
    const q = parseCsv(await get('qmatrix.csv'));
    const kcLinks = await prisma.batteryItemKc.count();
    expect(q).toHaveLength(kcLinks);
    expect(q[0]).toMatchObject({ item_id: expect.any(String), kc_id: expect.stringMatching(/K/) });

    const asg = parseCsv(await get('assignments.csv'));
    expect(asg).toEqual([
      expect.objectContaining({
        pid: pid(studentId),
        source: 'NEW',
        age_band: '40to54',
        stratum: expect.any(String),
      }),
    ]);
    expect(asg[0]!.pre_half!.split(';')).toHaveLength(5);
    expect(JSON.stringify(asg)).not.toContain(studentId);

    const kcs = parseCsv(await get('kcmap.csv'));
    expect(kcs).toHaveLength(84);
    expect(kcs.find((k) => k.kc_id === 'P.K1')).toMatchObject({
      level: 'PREREQUISITE',
      session: '0',
    });
    const edges = parseCsv(await get('edges.csv'));
    expect(edges).toHaveLength(131);
    expect(new Set(edges.map((e) => e.strength))).toEqual(new Set(['NECESSARY', 'HELPFUL']));

    const ev = parseCsv(await get('evidence.csv'));
    expect(ev).toHaveLength(await prisma.batteryKcEvidence.count({ where: { studentId } }));
    expect(ev.every((e) => e.pid === pid(studentId) && e.source === 'PRE_TEST')).toBe(true);
  });

  it('fills delayed_test_score in outcomes.csv from the scored delayed form', async () => {
    const post = await prisma.batteryAttempt.findFirstOrThrow({
      where: { studentId, assessment: { role: 'POST_IMMEDIATE' } },
    });
    const at = new Date(post.submittedAt!.getTime() + 8 * DAY);
    const outcomes = () => app.get(ResearchExportsService).outcomesCsv(courseId);
    const delayedOf = (csv: string) =>
      parseCsv(csv).find((r) => r.student === pid(studentId))?.delayed_test_score;
    expect(delayedOf(await outcomes())).toBe('');

    const delayed = await admin.start(studentId, courseId, 'R_DELAYED', {
      now: at,
      studentSessionId: sessionId,
    });
    const sel = delayed.items.find((i) => i.format === 'SELECT')!;
    await player.save(studentId, delayed.attemptId, [
      { deliveryId: sel.deliveryId, response: { option: 'B' } },
    ]);
    await finish(delayed.attemptId);
    const done = await prisma.batteryAttempt.findUniqueOrThrow({
      where: { id: delayed.attemptId },
    });
    expect(done.status).toBe('SCORED');
    expect(delayedOf(await outcomes())).toBe(String(done.finalScore));
    // The delayed form is not a pre-test: no new evidence.
    expect(
      await prisma.batteryKcEvidence.count({
        where: { response: { delivery: { attemptId: delayed.attemptId } } },
      }),
    ).toBe(0);
  });

  it('is for the course owner or an admin: not raters, students or other files', async () => {
    const url = `/api/battery-admin/courses/${courseId}/export`;
    await as('r1')(http().get(`${url}/responses.csv`)).expect(403);
    await as('student')(http().get(`${url}/responses.csv`)).expect(403);
    await as('owner')(http().get(`${url}/secrets.csv`)).expect(404);
    await as('owner')(http().get(`${url}/responses`)).expect(404);
    const r = await as('owner')(http().get(`${url}/edges.csv`)).expect(200);
    expect(r.headers['content-type']).toMatch(/text\/csv/);
    expect(r.headers['content-disposition']).toBe('attachment; filename="battery_edges.csv"');
  });
});
