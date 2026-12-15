import { Injectable, NotFoundException, ForbiddenException } from '@nestjs/common';
import { PrismaService } from '../prisma';
import type { CreateTopic, UpdateTopic } from '@ats/shared';
import { assertCanReadCourse, type CourseReader } from '../common/course-access';
import { withoutAnswerKey } from '../common/answer-key';

@Injectable()
export class TopicsService {
  constructor(private readonly prisma: PrismaService) {}

  async create(teacherId: string, dto: CreateTopic) {
    // Verify course ownership
    const course = await this.prisma.course.findUnique({
      where: { id: dto.courseId },
    });

    if (!course) {
      throw new NotFoundException(`Course ${dto.courseId} not found`);
    }

    if (course.teacherId !== teacherId) {
      throw new ForbiddenException('You can only add topics to your own courses');
    }

    return this.prisma.topic.create({
      data: dto,
      include: {
        _count: { select: { questions: true } },
      },
    });
  }

  /** GET /topics?courseId=: only for a course the caller may read. */
  async findByCourseFor(courseId: string, user: CourseReader) {
    await assertCanReadCourse(this.prisma, user, courseId);
    return this.findByCourse(courseId);
  }

  /**
   * GET /topics/:id: only for a course the caller may read; students get the
   * questions without answer keys (they never need this route in the app).
   */
  async findOneFor(id: string, user: CourseReader) {
    const topic = await this.findOne(id).catch(() => null);
    if (!topic) throw new NotFoundException(`Topic ${id} not found`);
    await assertCanReadCourse(this.prisma, user, topic.courseId, `Topic ${id}`);
    if (user.role !== 'student') return topic;
    return { ...topic, questions: topic.questions.map((q) => withoutAnswerKey(q)) };
  }

  async findByCourse(courseId: string) {
    return this.prisma.topic.findMany({
      where: { courseId },
      orderBy: { orderIndex: 'asc' },
      include: {
        _count: { select: { questions: true } },
      },
    });
  }

  async findOne(id: string) {
    const topic = await this.prisma.topic.findUnique({
      where: { id },
      include: {
        course: {
          select: { id: true, title: true, teacherId: true },
        },
        questions: {
          orderBy: { createdAt: 'asc' },
        },
      },
    });

    if (!topic) {
      throw new NotFoundException(`Topic ${id} not found`);
    }

    return topic;
  }

  async update(id: string, teacherId: string, dto: UpdateTopic) {
    const topic = await this.prisma.topic.findUnique({
      where: { id },
      include: { course: true },
    });

    if (!topic) {
      throw new NotFoundException(`Topic ${id} not found`);
    }

    if (topic.course.teacherId !== teacherId) {
      throw new ForbiddenException('You can only update topics in your own courses');
    }

    return this.prisma.topic.update({
      where: { id },
      data: dto,
      include: {
        _count: { select: { questions: true } },
      },
    });
  }

  async remove(id: string, teacherId: string) {
    const topic = await this.prisma.topic.findUnique({
      where: { id },
      include: { course: true },
    });

    if (!topic) {
      throw new NotFoundException(`Topic ${id} not found`);
    }

    if (topic.course.teacherId !== teacherId) {
      throw new ForbiddenException('You can only delete topics in your own courses');
    }

    await this.prisma.topic.delete({ where: { id } });

    return { deleted: true };
  }
}
