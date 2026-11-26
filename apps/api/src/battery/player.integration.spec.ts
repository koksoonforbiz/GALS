import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { BatteryStudentItem } from '@ats/shared';
import { PrismaService } from '../prisma';
import { createTestApp, cleanDatabase } from '../test/setup';
import { batteryCourse, batteryStudent, TRUNCATE_BATTERY } from './test-fixture';

const PASSWORD = 'Test-Passw0rd!';

/** Battery Phase 3 over HTTP: player, flags, submit, and the assessment lock. */
describe('Battery player and lock (HTTP)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let token: string;
  let teacherToken: string;
  let studentId: string;
  let courseId: string;
  let moduleItemId: string;
  let sessionId: string;
  let attemptId: string;
  let items: BatteryStudentItem[];
  const http = () => request(app.getHttpServer());
  const as = (t: string) => (r: request.Test) =>
    r.set('Authorization', `Bearer ${t}`).set('x-session-id', sessionId);

  beforeAll(async () => {
    ({ app, prisma } = await createTestApp());
    await cleanDatabase(prisma);
    await prisma.$executeRawUnsafe(TRUNCATE_BATTERY);
    const reg = async (email: string, role: string) =>
      (
        await http()
          .post('/api/auth/register')
          .send({ email, password: PASSWORD, termsAccepted: true, name: email, role })
      ).body;
    const t = await reg('bp-t@test.com', 'teacher');
    const s = await reg('bp-s@test.com', 'student');
    teacherToken = t.accessToken;
    token = s.accessToken;
    studentId = s.user.id;
    const fx = await batteryCourse(prisma, { key: 'bp', teacherId: t.user.id });
    courseId = fx.courseId;
    await batteryStudent(prisma, courseId, studentId, 41);
    moduleItemId = (
      await prisma.moduleItem.create({
        data: { moduleId: fx.modules[0]!, title: 'Reading', type: 'PDF', orderIndex: 1 },
      })
    ).id;
    sessionId = (await prisma.studentSession.create({ data: { userId: studentId, courseId } })).id;
  }, 120_000);

  afterAll(async () => {
    await prisma.$executeRawUnsafe(TRUNCATE_BATTERY);
    await prisma.visibility_logs.deleteMany({ where: { userId: studentId } });
    await prisma.clipboard_logs.deleteMany({ where: { userId: studentId } });
    await prisma.courseGate.deleteMany({ where: { courseId } });
    await prisma.efaOccasion.deleteMany({ where: { studentId } });
    await cleanDatabase(prisma);
    await app.close();
  });

  it('starts the pre-test and locks AI help and course content', async () => {
    const st = await as(token)(http().get(`/api/battery/courses/${courseId}/status`)).expect(200);
    expect(st.body.occasions[0]).toMatchObject({ role: 'PRE', state: 'available' });
    const start = await as(token)(
      http().post(`/api/battery/courses/${courseId}/attempts`).send({ role: 'PRE' }),
    ).expect(201);
    attemptId = start.body.attemptId;
    items = start.body.items;
    expect(items).toHaveLength(19);
    expect(JSON.stringify(start.body)).not.toMatch(/answerKey|rubric|kcCodes|"key"/);

    const lock = await as(token)(http().get('/api/battery/lock')).expect(200);
    expect(lock.body).toMatchObject({ locked: true, courseId, role: 'PRE', slug: 'pre' });

    for (const [method, url] of [
      ['post', '/api/learning-interventions/chat'],
      ['post', '/api/prompt-lab/run'],
      ['post', '/api/nudges/evaluate'],
      ['get', `/api/items/${moduleItemId}/download-url`],
    ] as const) {
      const r = await as(token)(http()[method](url).send({ courseId, message: 'help' }));
      expect([method, url, r.status, r.body.code]).toEqual([method, url, 403, 'BATTERY_LOCKED']);
    }
    // Staff are never locked.
    const tr = await as(teacherToken)(http().post('/api/learning-interventions/chat').send({}));
    expect(tr.body.code).not.toBe('BATTERY_LOCKED');
    const logged = await prisma.activityLog.count({
      where: { userId: studentId, action: 'BATTERY_LOCK_BLOCKED' },
    });
    expect(logged).toBeGreaterThanOrEqual(4);
  });

  it('autosaves answers and refuses ones that do not fit the item', async () => {
    const select = items.find((i) => i.format === 'SELECT')!;
    const verify = items.find((i) => i.format === 'VERIFY')!;
    const now = new Date().toISOString();
    await as(token)(
      http()
        .patch(`/api/battery/attempts/${attemptId}/responses`)
        .send({
          responses: [
            {
              deliveryId: select.deliveryId,
              response: { option: select.choices![1]!.id },
              confidence: 3,
              firstShownAt: now,
              firstInteractionAt: now,
              answeredAt: now,
              activeMs: 4200,
            },
            {
              deliveryId: verify.deliveryId,
              ihlty: true,
              confidence: 1,
              firstShownAt: now,
              activeMs: 1500,
            },
          ],
        }),
    ).expect(200);
    const bad = await as(token)(
      http()
        .patch(`/api/battery/attempts/${attemptId}/responses`)
        .send({ responses: [{ deliveryId: select.deliveryId, response: { option: 'Z' } }] }),
    ).expect(400);
    expect(bad.body.message).toMatch(/unknown option/);
    // Resume returns the saved answers.
    const again = await as(token)(
      http().post(`/api/battery/courses/${courseId}/attempts`).send({ role: 'PRE' }),
    ).expect(201);
    expect(again.body.resumed).toBe(true);
    expect(again.body.saved).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          deliveryId: select.deliveryId,
          response: { option: select.choices![1]!.id },
          confidence: 3,
        }),
        expect.objectContaining({ deliveryId: verify.deliveryId, ihlty: true, response: null }),
      ]),
    );
  });

  it('needs the declaration, records flags, freezes the attempt and lifts the lock', async () => {
    const r = await as(token)(
      http().post(`/api/battery/attempts/${attemptId}/submit`).send({}),
    ).expect(400);
    expect(r.body.code).toBe('DECLARATION_REQUIRED');
    await as(token)(
      http().post(`/api/battery/attempts/${attemptId}/declaration`).send({ declaration: 'NOTES' }),
    ).expect(201);

    // A 30 s hidden tab and a long paste on the battery page.
    const a = await prisma.batteryAttempt.findUniqueOrThrow({ where: { id: attemptId } });
    // Stamped between start and submit (the visible row carries the hidden span's length).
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
          hiddenDurationMs: 30_000,
        },
      ],
    });
    await prisma.clipboard_logs.create({
      data: {
        sessionId,
        userId: studentId,
        action: 'paste',
        textLength: 120,
        pageUrl: page,
        timestamp: BigInt(t0 + 2),
      },
    });

    await new Promise((r) => setTimeout(r, 30)); // submit after the events
    const fix = items.find((i) => i.format === 'FIX');
    await as(token)(
      http().post(`/api/battery/attempts/${attemptId}/submit`).send({ activeMs: 600_000 }),
    )
      .expect(201)
      .expect({ submitted: true });
    expect(fix).toBeUndefined(); // the pre-test has no FIX item

    const done = await prisma.batteryAttempt.findUniqueOrThrow({
      where: { id: attemptId },
      include: { deliveries: { include: { response: true } } },
    });
    // No FIX item on the pre-test: scored by rule at submit (Phase 4).
    expect(done).toMatchObject({ status: 'SCORED', declaration: 'NOTES', activeMs: 600_000 });
    expect(done.flags).toMatchObject({
      hiddenOver10s: 1,
      longestHiddenMs: 30_000,
      pastesOver50: 1,
      longestPaste: 120,
    });
    expect(done.deliveries.every((d) => d.response)).toBe(true);
    const preGate = await prisma.courseGate.findFirstOrThrow({
      where: { courseId, kind: 'BATTERY', occasion: 'PRE' },
    });
    expect(
      await prisma.studentGateCompletion.count({ where: { gateId: preGate.id, studentId } }),
    ).toBe(1);
    const ev = await prisma.activityLog.findFirstOrThrow({
      where: { userId: studentId, action: 'BATTERY_SUBMITTED' },
    });
    expect(ev.metadata).toMatchObject({
      attemptId,
      role: 'PRE',
      omitted: 17,
      ihlty: 1,
      declaration: 'NOTES',
    });

    await as(token)(
      http().patch(`/api/battery/attempts/${attemptId}/responses`).send({ responses: [] }),
    ).expect(409);
    expect((await as(token)(http().get('/api/battery/lock')).expect(200)).body).toEqual({
      locked: false,
    });
    const chat = await as(token)(http().post('/api/learning-interventions/chat').send({}));
    expect(chat.body.code).not.toBe('BATTERY_LOCKED');
  });

  it('logs a refused start', async () => {
    await as(token)(
      http().post(`/api/battery/courses/${courseId}/attempts`).send({ role: 'PRE' }),
    ).expect(403);
    const ev = await prisma.activityLog.findFirst({
      where: { userId: studentId, action: 'BATTERY_GATE_BLOCKED' },
    });
    expect(ev?.metadata).toMatchObject({ role: 'PRE', reason: 'ALREADY_SUBMITTED' });
  });

  it('refuses the server-written actions from the browser', async () => {
    const r = await as(token)(
      http()
        .post('/api/activity-log/batch')
        .send({
          events: [{ action: 'BATTERY_SUBMITTED', sessionId, courseId, metadata: { attemptId } }],
        }),
    );
    expect(
      await prisma.activityLog.count({ where: { userId: studentId, action: 'BATTERY_SUBMITTED' } }),
    ).toBe(1);
    expect(r.status).toBeLessThan(500);
  });
});
