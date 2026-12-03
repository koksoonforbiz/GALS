import { ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma';
import { BlobService } from '../blob/blob.service';
import { CollabConfigService } from './collab-config.service';
import { CollabFlagsService } from './collab-flags.service';

/** Student side of the collab course: the course home and resources. */
@Injectable()
export class CollabHomeService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly flagsService: CollabFlagsService,
    private readonly config: CollabConfigService,
    private readonly blob: BlobService,
  ) {}

  /** The student's open membership in this course (at most one group per project; first project wins). */
  async currentMembership(courseId: string, userId: string) {
    return this.prisma.collabGroupMember.findFirst({
      where: {
        userId,
        leftAt: null,
        group: { archivedAt: null, project: { courseId, archivedAt: null } },
      },
      orderBy: { joinedAt: 'asc' },
      include: { group: { include: { project: true } } },
    });
  }

  async home(courseId: string, user: { id: string; role: string }) {
    const course = await this.prisma.course.findUnique({
      where: { id: courseId },
      select: { id: true, title: true, description: true },
    });
    if (!course) throw new NotFoundException();
    const flags = await this.flagsService.flags(courseId);
    const membership =
      user.role === 'student' ? await this.currentMembership(courseId, user.id) : null;
    if (!membership) return { course, flags, group: null, project: null };

    const project = membership.group.project;
    const [members, milestones, resources] = await Promise.all([
      this.prisma.collabGroupMember.findMany({
        where: { groupId: membership.groupId, leftAt: null },
        orderBy: { joinedAt: 'asc' },
      }),
      this.prisma.collabMilestone.findMany({
        where: { projectId: project.id, archivedAt: null },
        orderBy: [{ position: 'asc' }, { dueAt: 'asc' }],
      }),
      this.prisma.collabResource.findMany({
        where: { projectId: project.id, archivedAt: null },
        orderBy: { createdAt: 'asc' },
        select: {
          id: true,
          kind: true,
          title: true,
          mime: true,
          sizeBytes: true,
          url: true,
          createdAt: true,
        },
      }),
    ]);
    const users = await this.prisma.user.findMany({
      where: { id: { in: members.map((m) => m.userId) } },
      select: { id: true, name: true },
    });
    const nameOf = new Map(users.map((u) => [u.id, u.name]));
    return {
      course,
      flags,
      group: {
        id: membership.group.id,
        name: membership.group.name,
        members: members.map((m) => ({
          id: m.userId,
          name: nameOf.get(m.userId) ?? 'Teammate',
          you: m.userId === user.id,
        })),
      },
      project: {
        id: project.id,
        title: project.title,
        topic: project.topic,
        briefHtml: project.briefHtml,
        milestones: milestones.map((m) => ({
          id: m.id,
          title: m.title,
          description: m.description,
          dueAt: m.dueAt,
        })),
        resources,
      },
    };
  }

  /**
   * Download link for a project resource. Students: only while in a group of
   * that project. Staff: the course's teacher or an admin. 404 when the
   * course is not an enabled collab course.
   */
  async resourceDownload(resourceId: string, user: { id: string; role: string }) {
    const r = await this.prisma.collabResource.findUnique({
      where: { id: resourceId },
      include: { project: { select: { id: true, courseId: true } } },
    });
    if (!r || r.archivedAt || !(await this.config.isCollabCourse(r.project.courseId))) {
      throw new NotFoundException();
    }
    if (user.role === 'student') {
      const member = await this.prisma.collabGroupMember.findFirst({
        where: {
          userId: user.id,
          leftAt: null,
          group: { projectId: r.project.id, archivedAt: null },
        },
        select: { id: true },
      });
      const enrolled = await this.prisma.enrollment.findUnique({
        where: { studentId_courseId: { studentId: user.id, courseId: r.project.courseId } },
        select: { status: true },
      });
      if (!member || enrolled?.status !== 'ACTIVE') throw new ForbiddenException();
    } else if (user.role !== 'admin') {
      const course = await this.prisma.course.findUnique({
        where: { id: r.project.courseId },
        select: { teacherId: true },
      });
      if (course?.teacherId !== user.id) throw new ForbiddenException();
    }
    if (r.kind === 'link') return { url: r.url, external: true, title: r.title };
    return {
      url: await this.blob.getPresignedDownloadUrl({ key: r.objectKey!, expiresIn: 300 }),
      external: false,
      title: r.title,
    };
  }
}
