import { NotFoundException } from '@nestjs/common';
import type { PrismaService } from '../prisma';

export interface CourseReader {
  id: string;
  role: string;
}

/**
 * May this user read this course's content? Admin: any course. Teacher: their
 * own courses. Student: courses they are ACTIVELY enrolled in. Used by the
 * student-reachable reads that take a course id (pen-test fixes, 15 December
 * 2026), so that an id from another course gets nothing.
 */
export async function canReadCourse(
  prisma: PrismaService,
  user: CourseReader,
  courseId: string | null | undefined,
): Promise<boolean> {
  if (!courseId) return false;
  if (user.role === 'admin') return true;
  if (user.role === 'teacher') {
    const course = await prisma.course.findUnique({
      where: { id: courseId },
      select: { teacherId: true },
    });
    return course?.teacherId === user.id;
  }
  if (user.role === 'student') {
    const enrolment = await prisma.enrollment.findFirst({
      where: { studentId: user.id, courseId, status: 'ACTIVE' },
      select: { id: true },
    });
    return enrolment !== null;
  }
  return false;
}

/** As canReadCourse, but a refusal is a 404 that does not confirm the id exists. */
export async function assertCanReadCourse(
  prisma: PrismaService,
  user: CourseReader,
  courseId: string | null | undefined,
  what = 'Course',
): Promise<void> {
  if (!(await canReadCourse(prisma, user, courseId))) {
    throw new NotFoundException(`${what} not found`);
  }
}

/** assertCanReadCourse for call sites that only have the user's id. */
export async function assertUserCanReadCourse(
  prisma: PrismaService,
  userId: string,
  courseId: string | null | undefined,
): Promise<void> {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { role: true } });
  await assertCanReadCourse(prisma, { id: userId, role: user?.role ?? 'none' }, courseId);
}
