/**
 * Collaborative project course, Prompt 3: staff set-up, groups, the student
 * home, guards and the demo seed (through the real app, test database).
 */
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import * as bcrypt from 'bcryptjs';
import { PrismaService } from '../prisma';
import { createTestApp, cleanDatabase } from '../test/setup';
import { seedCollabDemo, DEMO_STUDENT_LOGINS, DEMO_TEACHER_LOGIN } from './demo-seed';

const PASSWORD = 'Collab-Test-Pass-1!';

async function wipeCollab(prisma: PrismaService) {
  await prisma.collabGroupMember.deleteMany({});
  await prisma.collabGroup.deleteMany({});
  await prisma.collabMilestone.deleteMany({});
  await prisma.collabResource.deleteMany({});
  await prisma.collabProject.deleteMany({});
  await prisma.collabDemoAccount.deleteMany({});
  await prisma.collabCourseConfig.deleteMany({});
  await prisma.courseFeatureFlag.deleteMany({});
}

describe('Collab course set-up, groups and demo seed (integration)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  const before = process.env.COLLAB_ENABLED;
  const http = () => request(app.getHttpServer());
  type Key = 'teacher' | 'otherTeacher' | 's1' | 's2' | 's3' | 'outsider' | 'otherCourse';
  const tokens = {} as Record<Key, string>;
  const ids = {} as Record<Key | 'course' | 'project' | 'g1' | 'g2', string>;

  const register = async (key: Key, role: 'student' | 'teacher') => {
    const r = await http()
      .post('/api/auth/register')
      .send({
        email: `${key}@collab.test`,
        password: PASSWORD,
        termsAccepted: true,
        name: key,
        role,
      });
    tokens[key] = r.body.accessToken;
    ids[key] = r.body.user.id;
  };
  const as = (key: Key) => ({ Authorization: `Bearer ${tokens[key]}` });

  beforeAll(async () => {
    process.env.COLLAB_ENABLED = 'true';
    ({ app, prisma } = await createTestApp());
    await wipeCollab(prisma);
    await cleanDatabase(prisma);
    for (const k of ['teacher', 'otherTeacher'] as const) await register(k, 'teacher');
    for (const k of ['s1', 's2', 's3', 'outsider', 'otherCourse'] as const)
      await register(k, 'student');
  }, 60_000);

  afterAll(async () => {
    if (before === undefined) delete process.env.COLLAB_ENABLED;
    else process.env.COLLAB_ENABLED = before;
    await wipeCollab(prisma);
    await cleanDatabase(prisma);
    await app.close();
  });

  it('teacher creates a collab course, project, milestone and groups; students get the right view', async () => {
    const course = await http()
      .post('/api/collab/admin/courses')
      .set(as('teacher'))
      .send({ title: 'Collab course', description: 'x' })
      .expect(201);
    ids.course = course.body.id;
    expect(course.body.status).toBe('DRAFT');
    await prisma.course.update({ where: { id: ids.course }, data: { status: 'PUBLISHED' } });
    for (const k of ['s1', 's2', 's3'] as const) {
      await prisma.enrollment.create({ data: { studentId: ids[k], courseId: ids.course } });
    }
    const other = await prisma.course.create({
      data: { title: 'Other', description: '', teacherId: ids.otherTeacher, status: 'PUBLISHED' },
    });
    await prisma.enrollment.create({ data: { studentId: ids.otherCourse, courseId: other.id } });

    const project = await http()
      .post(`/api/collab/admin/courses/${ids.course}/projects`)
      .set(as('teacher'))
      .send({ title: 'Case A', topic: 'Finance' })
      .expect(201);
    ids.project = project.body.id;
    await http()
      .patch(`/api/collab/admin/projects/${ids.project}`)
      .set(as('teacher'))
      .send({ briefHtml: '<p>Brief</p>' })
      .expect(200);
    await http()
      .post(`/api/collab/admin/projects/${ids.project}/milestones`)
      .set(as('teacher'))
      .send({ title: 'Proposal', dueAt: new Date(Date.now() + 86400000).toISOString() })
      .expect(201);
    const g1 = await http()
      .post(`/api/collab/admin/projects/${ids.project}/groups`)
      .set(as('teacher'))
      .send({ name: 'G1' })
      .expect(201);
    const g2 = await http()
      .post(`/api/collab/admin/projects/${ids.project}/groups`)
      .set(as('teacher'))
      .send({ name: 'G2' })
      .expect(201);
    ids.g1 = g1.body.id;
    ids.g2 = g2.body.id;
    for (const k of ['s1', 's2'] as const) {
      await http()
        .post(`/api/collab/admin/groups/${ids.g1}/members`)
        .set(as('teacher'))
        .send({ userId: ids[k] })
        .expect(201);
    }
    // Only enrolled students can join.
    await http()
      .post(`/api/collab/admin/groups/${ids.g1}/members`)
      .set(as('teacher'))
      .send({ userId: ids.outsider })
      .expect(400);

    const home = await http()
      .get(`/api/collab/courses/${ids.course}/home`)
      .set(as('s1'))
      .expect(200);
    expect(home.body.group.name).toBe('G1');
    expect(home.body.group.members.map((m: { id: string }) => m.id).sort()).toEqual(
      [ids.s1, ids.s2].sort(),
    );
    expect(home.body.project.briefHtml).toBe('<p>Brief</p>');
    expect(home.body.project.milestones).toHaveLength(1);
    expect(home.body.flags).toMatchObject({
      collab_meeting_log: true,
      collab_show_contribution: false,
      collab_voice: false,
    });

    // Enrolled but in no group: the waiting state.
    const waiting = await http()
      .get(`/api/collab/courses/${ids.course}/home`)
      .set(as('s3'))
      .expect(200);
    expect(waiting.body.group).toBeNull();
  });

  it('moving a student closes the old membership and keeps the history', async () => {
    await http()
      .post(`/api/collab/admin/groups/${ids.g2}/members`)
      .set(as('teacher'))
      .send({ userId: ids.s2 })
      .expect(201);
    const rows = await prisma.collabGroupMember.findMany({
      where: { userId: ids.s2 },
      orderBy: { joinedAt: 'asc' },
    });
    expect(rows).toHaveLength(2);
    expect(rows[0]!.groupId).toBe(ids.g1);
    expect(rows[0]!.leftAt).not.toBeNull();
    expect(rows[1]!.groupId).toBe(ids.g2);
    expect(rows[1]!.leftAt).toBeNull();
    // Removing again closes, never deletes.
    await http()
      .delete(`/api/collab/admin/groups/${ids.g2}/members/${ids.s2}`)
      .set(as('teacher'))
      .expect(200);
    expect(await prisma.collabGroupMember.count({ where: { userId: ids.s2 } })).toBe(2);
  });

  it('guards: signed out, other course, other teacher and students on admin routes are refused', async () => {
    await http().get(`/api/collab/courses/${ids.course}/home`).expect(401);
    await http().get(`/api/collab/courses/${ids.course}/home`).set(as('otherCourse')).expect(403);
    await http().get(`/api/collab/courses/${ids.course}/home`).set(as('outsider')).expect(403);
    await http().get(`/api/collab/admin/courses/${ids.course}`).set(as('otherTeacher')).expect(403);
    await http().get(`/api/collab/admin/courses/${ids.course}`).set(as('s1')).expect(403);
    await http()
      .post(`/api/collab/admin/projects/${ids.project}/groups`)
      .set(as('otherTeacher'))
      .send({ name: 'x' })
      .expect(403);
    // A course that is not collab: 404 on every collab route.
    const plain = await prisma.course.create({
      data: { title: 'Plain', description: '', teacherId: ids.teacher },
    });
    await http().get(`/api/collab/admin/courses/${plain.id}`).set(as('teacher')).expect(404);
  });

  it('resources: link and file downloads only for members of a group in the project', async () => {
    const link = await http()
      .post(`/api/collab/admin/projects/${ids.project}/links`)
      .set(as('teacher'))
      .send({ title: 'Docs', url: 'https://example.org/docs' })
      .expect(201);
    await http()
      .post(`/api/collab/admin/projects/${ids.project}/links`)
      .set(as('teacher'))
      .send({ title: 'Bad', url: 'javascript:alert(1)' })
      .expect(400);
    const ok = await http()
      .get(`/api/collab/resources/${link.body.id}/download`)
      .set(as('s1'))
      .expect(200);
    expect(ok.body).toMatchObject({ url: 'https://example.org/docs', external: true });
    await http().get(`/api/collab/resources/${link.body.id}/download`).set(as('s3')).expect(403);
    await http()
      .get(`/api/collab/resources/${link.body.id}/download`)
      .set(as('otherCourse'))
      .expect(403);
    await http()
      .get(`/api/collab/resources/${link.body.id}/download`)
      .set(as('teacher'))
      .expect(200);
    // Blocked file types never reach storage.
    await http()
      .post(`/api/collab/admin/projects/${ids.project}/resources`)
      .set(as('teacher'))
      .attach('file', Buffer.from('MZ fake exe'), {
        filename: 'tool.exe',
        contentType: 'application/octet-stream',
      })
      .expect(400);
  });

  it('course flags: collab defaults, staff can change them, the learner prompts are untouched', async () => {
    const r = await http()
      .patch(`/api/collab/admin/courses/${ids.course}/flags`)
      .set(as('teacher'))
      .send({ flag: 'collab_show_contribution', enabled: true })
      .expect(200);
    expect(r.body.flags.collab_show_contribution).toBe(true);
    const learner = await http()
      .get(`/api/course-flags/${ids.course}`)
      .set(as('teacher'))
      .expect(200);
    expect(Object.keys(learner.body.flags).some((k) => k.startsWith('collab_'))).toBe(false);
    await http()
      .patch(`/api/collab/admin/courses/${ids.course}/flags`)
      .set(as('teacher'))
      .send({ flag: 'goal_card', enabled: false })
      .expect(400);
  });

  it('demo seed: creates the course, 8 students and a teacher once; a second run creates nothing', async () => {
    const admin = await prisma.user.create({
      data: {
        email: 'collab-admin@collab.test',
        name: 'Admin',
        role: 'admin',
        passwordHash: await bcrypt.hash(PASSWORD, 4),
        passwordChangedAt: new Date(),
      },
    });
    const first = await seedCollabDemo(app, { actorEmail: admin.email });
    expect(first.credentials.map((c) => c.loginId).sort()).toEqual(
      [DEMO_TEACHER_LOGIN, ...DEMO_STUDENT_LOGINS].sort(),
    );
    expect(first.credentials.every((c) => c.password.length >= 12)).toBe(true);
    const demo = await prisma.user.findMany({ where: { loginId: { in: DEMO_STUDENT_LOGINS } } });
    expect(demo).toHaveLength(8);
    expect(demo.every((u) => u.isTemporaryPassword)).toBe(true);
    expect(await prisma.collabDemoAccount.count()).toBe(9);
    const groups = await prisma.collabGroup.findMany({
      where: { project: { courseId: first.courseId } },
      include: { members: { where: { leftAt: null } } },
    });
    expect(groups.map((g) => g.members.length)).toEqual([4, 4]);
    expect(
      await prisma.collabResource.count({ where: { project: { courseId: first.courseId } } }),
    ).toBe(2);

    const hashesBefore = demo.map((u) => u.passwordHash).sort();
    const second = await seedCollabDemo(app, { actorEmail: admin.email });
    expect(second.courseId).toBe(first.courseId);
    expect(second.credentials).toEqual([]);
    expect(second.created).toEqual([]);
    const after = await prisma.user.findMany({ where: { loginId: { in: DEMO_STUDENT_LOGINS } } });
    expect(after.map((u) => u.passwordHash).sort()).toEqual(hashesBefore);
    expect(
      await prisma.collabGroupMember.count({
        where: { group: { project: { courseId: first.courseId } } },
      }),
    ).toBe(8);

    // A demo student signs in like any student: forced password change, no bypass.
    const login = await http()
      .post('/api/auth/login')
      .send({
        identifier: 'demo.collab01',
        password: first.credentials.find((c) => c.loginId === 'demo.collab01')!.password,
      })
      .expect(201);
    expect(login.body.user.mustChangePassword).toBe(true);
  }, 60_000);
});
