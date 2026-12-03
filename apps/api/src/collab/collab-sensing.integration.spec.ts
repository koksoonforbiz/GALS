/**
 * Collaborative project course, Prompt 9: workspace capture settings, the
 * session link and collab events in the activity log, through the real app
 * and test database.
 */
import { createTestApp, cleanDatabase } from '../test/setup';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { randomUUID } from 'node:crypto';
import { PrismaService } from '../prisma';
import { wipeCollabTables } from './test-helpers';

const PASSWORD = 'Collab-Test-Pass-1!';

describe('Collab sensing (integration)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  const env = { enabled: process.env.COLLAB_ENABLED };
  const http = () => request(app.getHttpServer());
  type Key = 'teacher' | 'member' | 'member2' | 'outsider';
  const tokens = {} as Record<Key, string>;
  const ids = {} as Record<Key | 'course' | 'plainCourse' | 'project' | 'group' | 'group2', string>;
  const as = (k: Key) => ({ Authorization: `Bearer ${tokens[k]}` });
  const openSession = async (k: Key) =>
    (await http().post('/api/activity-log/session/open').set(as(k))).body.sessionId as string;

  beforeAll(async () => {
    process.env.COLLAB_ENABLED = 'true';
    ({ app, prisma } = await createTestApp());
    await wipeCollabTables(prisma);
    await cleanDatabase(prisma);
    for (const [k, role] of [
      ['teacher', 'teacher'],
      ['member', 'student'],
      ['member2', 'student'],
      ['outsider', 'student'],
    ] as const) {
      const r = await http()
        .post('/api/auth/register')
        .send({
          email: `${k}@sensing.test`,
          password: PASSWORD,
          termsAccepted: true,
          name: k,
          role,
        });
      tokens[k] = r.body.accessToken;
      ids[k] = r.body.user.id;
    }
    ids.course = (
      await http()
        .post('/api/collab/admin/courses')
        .set(as('teacher'))
        .send({ title: 'Sensing course' })
        .expect(201)
    ).body.id;
    // An ordinary (existing-style) course: no collab_course_config row.
    ids.plainCourse = (
      await prisma.course.create({
        data: {
          title: 'Ordinary course',
          description: '',
          teacherId: ids.teacher,
          status: 'PUBLISHED',
        },
      })
    ).id;
    for (const k of ['member', 'member2', 'outsider'] as const) {
      await prisma.enrollment.create({ data: { studentId: ids[k], courseId: ids.course } });
      await prisma.enrollment.create({ data: { studentId: ids[k], courseId: ids.plainCourse } });
    }
    ids.project = (
      await http()
        .post(`/api/collab/admin/courses/${ids.course}/projects`)
        .set(as('teacher'))
        .send({ title: 'P' })
        .expect(201)
    ).body.id;
    for (const [key, name, members] of [
      ['group', 'G', ['member', 'member2']],
      ['group2', 'G2', ['outsider']],
    ] as const) {
      ids[key] = (
        await http()
          .post(`/api/collab/admin/projects/${ids.project}/groups`)
          .set(as('teacher'))
          .send({ name })
          .expect(201)
      ).body.id;
      for (const m of members) {
        await http()
          .post(`/api/collab/admin/groups/${ids[key]}/members`)
          .set(as('teacher'))
          .send({ userId: ids[m] })
          .expect(201);
      }
    }
  }, 60_000);

  afterAll(async () => {
    if (env.enabled === undefined) delete process.env.COLLAB_ENABLED;
    else process.env.COLLAB_ENABLED = env.enabled;
    await wipeCollabTables(prisma);
    await cleanDatabase(prisma);
    await app.close();
  });

  it("capture settings default to today's values; an ordinary course has none", async () => {
    const r = await http()
      .get(`/api/collab/courses/${ids.course}/capture`)
      .set(as('member'))
      .expect(200);
    expect(r.body).toEqual({ webcamKbps: null, snapshotMode: 'default' });
    // Not a collab course: 404, so the web keeps today's constants.
    await http()
      .get(`/api/collab/courses/${ids.plainCourse}/capture`)
      .set(as('member'))
      .expect(404);
    // Switch off: 404 for every collab route.
    process.env.COLLAB_ENABLED = 'false';
    try {
      await http().get(`/api/collab/courses/${ids.course}/capture`).set(as('member')).expect(404);
    } finally {
      process.env.COLLAB_ENABLED = 'true';
    }
  });

  it('staff set the bitrate and the lean snapshot mode; students read them', async () => {
    const settings = (body: object) =>
      http()
        .patch(`/api/collab/admin/courses/${ids.course}/settings`)
        .set(as('teacher'))
        .send(body);
    expect((await settings({ webcamKbps: 400, snapshotMode: 'lean' }).expect(200)).body).toEqual({
      webcamKbps: 400,
      snapshotMode: 'lean',
    });
    expect(
      (await http().get(`/api/collab/courses/${ids.course}/capture`).set(as('member'))).body,
    ).toEqual({ webcamKbps: 400, snapshotMode: 'lean' });
    // The AI cap alone leaves the capture settings as they are.
    expect((await settings({ aiDailyCap: 25 }).expect(200)).body).toEqual({ aiDailyCap: 25 });
    expect(
      await prisma.collabCourseConfig.findUnique({
        where: { courseId: ids.course },
        select: { aiDailyCap: true, webcamKbps: true, snapshotMode: true },
      }),
    ).toEqual({ aiDailyCap: 25, webcamKbps: 400, snapshotMode: 'lean' });
    // Back to the defaults: stored as null, read as today's values.
    expect((await settings({ webcamKbps: 800, snapshotMode: 'default' }).expect(200)).body).toEqual(
      { webcamKbps: null, snapshotMode: 'default' },
    );
    const row = await prisma.collabCourseConfig.findUnique({ where: { courseId: ids.course } });
    expect(row).toMatchObject({ webcamKbps: null, snapshotMode: null });
    // Only the listed values; never an empty change; never a student.
    await settings({ webcamKbps: 500 }).expect(400);
    await settings({ snapshotMode: 'fast' }).expect(400);
    await settings({}).expect(400);
    await http()
      .patch(`/api/collab/admin/courses/${ids.course}/settings`)
      .set(as('member'))
      .send({ snapshotMode: 'lean' })
      .expect(403);
  });

  it("joins the student's own session to the group, once per session", async () => {
    const sessionId = await openSession('member');
    const link = (k: Key, sid: string, group = ids.group) =>
      http().post(`/api/collab/groups/${group}/session-link`).set(as(k)).send({ sessionId: sid });
    expect((await link('member', sessionId).expect(201)).body).toEqual({
      linked: true,
      openedCount: 1,
    });
    expect((await link('member', sessionId).expect(201)).body.openedCount).toBe(2);
    const rows = await prisma.collabSessionLink.findMany({ where: { sessionId } });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      userId: ids.member,
      courseId: ids.course,
      projectId: ids.project,
      groupId: ids.group,
    });
    // Someone else's session, another group, staff, a missing session.
    await link('member2', sessionId).expect(404);
    await link('outsider', await openSession('outsider')).expect(403);
    await link('teacher', sessionId).expect(403);
    await link('member', randomUUID()).expect(404);
    await http()
      .post(`/api/collab/groups/${ids.group}/session-link`)
      .set(as('member'))
      .send({ sessionId: 'nope' })
      .expect(400);
  });

  it('workspace and viewport events reach the activity log with the collab context', async () => {
    const sessionId = await openSession('member2');
    const tabId = randomUUID();
    const at = new Date().toISOString();
    const res = await http()
      .post('/api/activity-log/batch')
      .set(as('member2'))
      .set('X-Session-Id', sessionId)
      .send({
        sessionId,
        events: [
          {
            action: 'COLLAB_WORKSPACE_OPENED',
            occurredAt: at,
            courseId: ids.course,
            clientEventId: randomUUID(),
            clientSeq: 1,
            tabId,
            metadata: { groupId: ids.group, projectId: ids.project, snapshotMode: 'lean' },
          },
          {
            action: 'COLLAB_DOC_VIEWPORT',
            occurredAt: at,
            courseId: ids.course,
            clientEventId: randomUUID(),
            clientSeq: 2,
            tabId,
            metadata: {
              documentId: randomUUID(),
              groupId: ids.group,
              projectId: ids.project,
              authorsInView: { [ids.member]: 120, [ids.member2]: 40 },
              ownCharsInView: 40,
              othersCharsInView: 120,
              blocksInView: 3,
            },
          },
        ],
      })
      .expect(201);
    expect(res.body).toMatchObject({ accepted: 2, failed: 0 });
    const rows = await prisma.activityLog.findMany({
      where: { sessionId, action: { in: ['COLLAB_WORKSPACE_OPENED', 'COLLAB_DOC_VIEWPORT'] } },
      orderBy: { clientSeq: 'asc' },
    });
    expect(rows.map((r) => r.action)).toEqual(['COLLAB_WORKSPACE_OPENED', 'COLLAB_DOC_VIEWPORT']);
    expect(rows[0]).toMatchObject({ courseId: ids.course });
    expect(rows[1]!.metadata).toMatchObject({
      groupId: ids.group,
      authorsInView: { [ids.member]: 120, [ids.member2]: 40 },
    });
  });
});
