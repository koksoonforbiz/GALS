import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { PrismaService } from '../prisma';
import { createTestApp, cleanDatabase } from '../test/setup';
import { CourseGateService } from '../course-gates/course-gate.service';
import { BatteryAdministrationService } from './administration.service';
import { BatteryPlayerService } from './player.service';
import { batteryCourse, batteryStudent, TRUNCATE_BATTERY } from './test-fixture';

const PASSWORD = 'Test-Passw0rd!';

/** Battery Phase 4: rule scores at submit, the blinded FIX queue, adjudication, agreement. */
describe('Battery scoring (HTTP)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let admin: BatteryAdministrationService;
  let player: BatteryPlayerService;
  let gates: CourseGateService;
  let courseId: string;
  let studentId: string;
  const tok: Record<string, string> = {};
  let fixResponseId: string;
  const http = () => request(app.getHttpServer());
  const as = (who: string) => (r: request.Test) => r.set('Authorization', `Bearer ${tok[who]}`);

  beforeAll(async () => {
    ({ app, prisma } = await createTestApp());
    await cleanDatabase(prisma);
    await prisma.$executeRawUnsafe(TRUNCATE_BATTERY);
    admin = app.get(BatteryAdministrationService);
    player = app.get(BatteryPlayerService);
    gates = app.get(CourseGateService);
    const reg = async (who: string, role: string) => {
      const b = (
        await http()
          .post('/api/auth/register')
          .send({
            email: `bs-${who}@test.com`,
            password: PASSWORD,
            termsAccepted: true,
            name: who,
            role,
          })
      ).body;
      tok[who] = b.accessToken;
      return b.user.id as string;
    };
    const owner = await reg('owner', 'teacher');
    const r1 = await reg('r1', 'teacher');
    const r2 = await reg('r2', 'teacher');
    await reg('other', 'teacher');
    studentId = await reg('student', 'student');
    const fx = await batteryCourse(prisma, { key: 'bs', teacherId: owner });
    courseId = fx.courseId;
    for (const raterId of [r1, r2])
      await prisma.efaRaterAssignment.create({ data: { courseId, taskCode: 'battery', raterId } });
    await batteryStudent(prisma, courseId, studentId, 30);
  }, 120_000);

  afterAll(async () => {
    await prisma.$executeRawUnsafe('TRUNCATE battery_fix_scores CASCADE');
    await prisma.$executeRawUnsafe(TRUNCATE_BATTERY);
    await prisma.efaRaterAssignment.deleteMany({ where: { courseId } });
    await prisma.courseGate.deleteMany({ where: { courseId } });
    await prisma.efaOccasion.deleteMany({ where: { studentId } });
    await cleanDatabase(prisma);
    await app.close();
  });

  it('scores rules at submit: the pre-test (no FIX) is SCORED at once', async () => {
    const pre = await admin.start(studentId, courseId, 'PRE');
    // Placeholder keys: SELECT B, VERIFY "Not correct; C". Answer the first right, the second wrong.
    const selects = pre.items.filter((i) => i.format === 'SELECT');
    await player.save(studentId, pre.attemptId, [
      { deliveryId: selects[0]!.deliveryId, response: { option: 'B' } },
      { deliveryId: selects[1]!.deliveryId, response: { option: 'A' } },
      { deliveryId: selects[2]!.deliveryId, ihlty: true },
    ]);
    await player.declare(studentId, pre.attemptId, 'NO');
    await player.submit(studentId, pre.attemptId, {});
    const a = await prisma.batteryAttempt.findUniqueOrThrow({
      where: { id: pre.attemptId },
      include: { deliveries: { include: { response: true } } },
    });
    expect(a).toMatchObject({
      status: 'SCORED',
      autoScore: 1,
      finalScore: 1,
      scoringVersion: 'battery-score-0.1.0',
    });
    const rules = a.deliveries.map((d) => d.response!.scorer).sort();
    expect(rules.filter((x) => x === 'ihlty')).toHaveLength(1);
    expect(rules.filter((x) => x === 'omitted')).toHaveLength(16);
    expect(a.deliveries.every((d) => d.response!.finalScore !== null)).toBe(true);
  });

  it('leaves the post-test SUBMITTED until its FIX response is scored', async () => {
    await gates.complete(
      (await prisma.courseGate.findFirstOrThrow({ where: { courseId, occasion: 'S1_PRE' } })).id,
      studentId,
      'auto',
    );
    const post = await admin.start(studentId, courseId, 'POST_IMMEDIATE');
    const fix = post.items.find((i) => i.format === 'FIX')!;
    const seq = post.items.find((i) => i.format === 'SEQUENCE')!;
    await player.save(studentId, post.attemptId, [
      {
        deliveryId: fix.deliveryId,
        response: { text: 'Write a 3-line summary for the finance team, plain words, no jargon.' },
      },
      { deliveryId: seq.deliveryId, response: { order: ['A', 'C', 'D', 'B'] } }, // one adjacent swap → 1
    ]);
    await player.declare(studentId, post.attemptId, 'NO');
    await player.submit(studentId, post.attemptId, {});
    const a = await prisma.batteryAttempt.findUniqueOrThrow({ where: { id: post.attemptId } });
    expect(a).toMatchObject({ status: 'SUBMITTED', autoScore: 1, finalScore: null });
    fixResponseId = (
      await prisma.batteryResponse.findUniqueOrThrow({ where: { deliveryId: fix.deliveryId } })
    ).id;
  });

  it('gives raters a blinded queue, two raters only', async () => {
    const n1 = await as('r1')(
      http().get(`/api/battery-admin/courses/${courseId}/rating/next`),
    ).expect(200);
    expect(n1.body.remaining).toBe(1);
    expect(n1.body.next).toMatchObject({ responseId: fixResponseId, myScore: null });
    expect(n1.body.next.rubric).toMatchObject({ '0': expect.any(String), '3': expect.any(String) });
    expect(n1.body.next.text).toMatch(/finance team/);
    for (const leak of [
      'studentId',
      'attemptId',
      'role',
      'form',
      'courseId',
      'occasion',
      'condition',
    ])
      expect(Object.keys(n1.body.next)).not.toContain(leak);

    await as('r1')(
      http()
        .post(`/api/battery-admin/rating/${fixResponseId}`)
        .send({ score: 3, shownAt: n1.body.next.shownAt }),
    ).expect(201);
    expect(
      (await as('r1')(http().get(`/api/battery-admin/courses/${courseId}/rating/next`))).body.next,
    ).toBeNull();
    const r2 = await as('r2')(
      http().post(`/api/battery-admin/rating/${fixResponseId}`).send({ score: 1 }),
    ).expect(201);
    expect(r2.body.state).toBe('NEEDS_ADJUDICATION');
    const third = await as('owner')(
      http().post(`/api/battery-admin/rating/${fixResponseId}`).send({ score: 2 }),
    ).expect(409);
    expect(third.body.code).toBe('TWO_RATERS');
    await as('other')(http().get(`/api/battery-admin/courses/${courseId}/rating/next`)).expect(403);
    await as('student')(http().get(`/api/battery-admin/courses/${courseId}/rating/next`)).expect(
      403,
    );
  });

  it('sends a disagreement over 1 point to the owner, not to a rater', async () => {
    await as('r1')(
      http().post(`/api/battery-admin/adjudication/${fixResponseId}`).send({ score: 2 }),
    ).expect(403);
    const list = await as('owner')(
      http().get(`/api/battery-admin/courses/${courseId}/adjudication`),
    ).expect(200);
    expect(list.body.items).toEqual([
      expect.objectContaining({ responseId: fixResponseId, raterScores: [3, 1] }),
    ]);
    const adj = await as('owner')(
      http()
        .post(`/api/battery-admin/adjudication/${fixResponseId}`)
        .send({ score: 2, note: 'anchor 2' }),
    ).expect(201);
    expect(adj.body).toEqual({ state: 'RESOLVED', final: 2 });
    const a = await prisma.batteryAttempt.findFirstOrThrow({
      where: {
        studentId,
        status: 'SCORED',
        form: { not: undefined },
        deliveries: { some: { format: 'FIX' } },
      },
    });
    expect(a.finalScore).toBe(3); // 1 (sequence) + 2 (adjudicated FIX)
  });

  it('keeps every score: a correction is a new row and re-settles', async () => {
    const r = await as('r2')(
      http().post(`/api/battery-admin/rating/${fixResponseId}`).send({ score: 2 }),
    ).expect(201);
    expect(r.body).toEqual({ state: 'RESOLVED', final: 2.5 }); // 3 and 2 → mean
    const resp = await prisma.batteryResponse.findUniqueOrThrow({
      where: { id: fixResponseId },
      include: { fixScores: true },
    });
    expect(resp).toMatchObject({ finalScore: 2.5, finalScorer: 'human:mean' });
    expect(resp.fixScores).toHaveLength(4);
    await expect(
      prisma.batteryFixScore.update({ where: { id: resp.fixScores[0]!.id }, data: { score: 0 } }),
    ).rejects.toThrow(/append-only/);
  });

  it('reports agreement', async () => {
    const g = await as('owner')(
      http().get(`/api/battery-admin/courses/${courseId}/agreement`),
    ).expect(200);
    expect(g.body).toMatchObject({
      responses: 1,
      waitingRaters: 0,
      waitingAdjudication: 0,
      adjudicated: 0,
    });
    expect(g.body.overall).toMatchObject({ n: 1, exact: 0, withinOne: 1 });
    expect(g.body.items).toHaveLength(1);
    await as('r1')(http().get(`/api/battery-admin/courses/${courseId}/agreement`)).expect(403);
  });
});
