/**
 * Collaborative project course through the real app (I1): with the switch
 * off every collab route is 404; with it on and no collab course nothing is
 * visible; an enabled course answers only to its own students and staff.
 */
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { PrismaService } from '../prisma';
import { createTestApp, cleanDatabase } from '../test/setup';
import { CollabConfigService } from './collab-config.service';
import { wipeCollabTables } from './test-helpers';

const PASSWORD = 'Collab-Test-Pass-1!';

describe('CollabModule (integration)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let studentToken: string;
  let outsiderToken: string;
  let courseId: string;
  const http = () => request(app.getHttpServer());
  const before = process.env.COLLAB_ENABLED;

  const register = async (email: string, role: 'student' | 'teacher') =>
    (
      await http()
        .post('/api/auth/register')
        .send({ email, password: PASSWORD, termsAccepted: true, name: email, role })
    ).body as { accessToken: string; user: { id: string } };

  beforeAll(async () => {
    ({ app, prisma } = await createTestApp());
    await cleanDatabase(prisma);
    const teacher = await register('collab-teacher@test.com', 'teacher');
    const student = await register('collab-student@test.com', 'student');
    const outsider = await register('collab-outsider@test.com', 'student');
    studentToken = student.accessToken;
    outsiderToken = outsider.accessToken;
    const course = await prisma.course.create({
      data: {
        title: 'Collab test',
        description: 'Collab test course',
        teacherId: teacher.user.id,
        status: 'PUBLISHED',
      },
    });
    courseId = course.id;
    await prisma.enrollment.create({ data: { studentId: student.user.id, courseId } });
  }, 60_000);

  afterAll(async () => {
    if (before === undefined) delete process.env.COLLAB_ENABLED;
    else process.env.COLLAB_ENABLED = before;
    await wipeCollabTables(prisma);
    await cleanDatabase(prisma);
    await app.close();
  });

  it('switch off: every collab route is 404, even for an enrolled student of a configured course', async () => {
    delete process.env.COLLAB_ENABLED;
    await prisma.collabCourseConfig.upsert({
      where: { courseId },
      create: { courseId, enabled: true },
      update: { enabled: true },
    });
    await http().get('/api/collab/health').expect(404);
    await http()
      .get(`/api/collab/courses/${courseId}/context`)
      .set('Authorization', `Bearer ${studentToken}`)
      .expect(404);
    // Existing routes still answer as before.
    await http()
      .get(`/api/courses/${courseId}`)
      .set('Authorization', `Bearer ${studentToken}`)
      .expect(200);
    await prisma.collabCourseConfig.deleteMany({});
  });

  it('switch on, no collab course: health only; the course is not collab', async () => {
    process.env.COLLAB_ENABLED = 'true';
    const health = await http().get('/api/collab/health').expect(200);
    expect(health.body).toEqual({ enabled: true });
    await http()
      .get(`/api/collab/courses/${courseId}/context`)
      .set('Authorization', `Bearer ${studentToken}`)
      .expect(404);
  });

  it('switch on, enabled course: its student gets the context; signed out and outsiders are refused', async () => {
    process.env.COLLAB_ENABLED = 'true';
    await prisma.collabCourseConfig.create({ data: { courseId, enabled: true } });
    // The previous test cached this course as "not collab" (30 s per process);
    // the admin write path will call invalidate() the same way.
    app.get(CollabConfigService).invalidate(courseId);
    const ok = await http()
      .get(`/api/collab/courses/${courseId}/context`)
      .set('Authorization', `Bearer ${studentToken}`)
      .expect(200);
    expect(ok.body).toEqual({ courseId, collab: true });
    await http().get(`/api/collab/courses/${courseId}/context`).expect(401);
    await http()
      .get(`/api/collab/courses/${courseId}/context`)
      .set('Authorization', `Bearer ${outsiderToken}`)
      .expect(403);
  });
});
