import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { PrismaService } from '../prisma';
import { BlobService } from '../blob/blob.service';
import { MalwareScanService } from '../rag/shared/malware-scan.service';
import { CollabConfigService } from './collab-config.service';
import { CollabFlagsService } from './collab-flags.service';
import { DATASET_EXTENSIONS, assertAllowedFile, safeFileName } from './collab-files';

export interface UploadedFile {
  originalname: string;
  mimetype: string;
  size: number;
  buffer: Buffer;
}

/** Staff side of the collab course (course, projects, milestones, resources, groups). */
@Injectable()
export class CollabAdminService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: CollabConfigService,
    private readonly flagsService: CollabFlagsService,
    private readonly blob: BlobService,
    private readonly scanner: MalwareScanService,
  ) {}

  /** A new course marked as a collaborative project course (DRAFT, like every new course). */
  async createCourse(user: { id: string }, dto: { title: string; description?: string }) {
    const course = await this.prisma.$transaction(async (tx) => {
      const c = await tx.course.create({
        data: { title: dto.title, description: dto.description ?? '', teacherId: user.id },
      });
      await tx.collabCourseConfig.create({
        data: { courseId: c.id, enabled: true, createdBy: user.id },
      });
      return c;
    });
    this.config.invalidate(course.id);
    return course;
  }

  async overview(courseId: string) {
    const [course, config, flags, projects, enrolments] = await Promise.all([
      this.prisma.course.findUnique({
        where: { id: courseId },
        select: { id: true, title: true, description: true, status: true, teacherId: true },
      }),
      this.prisma.collabCourseConfig.findUnique({ where: { courseId } }),
      this.flagsService.flags(courseId),
      this.prisma.collabProject.findMany({
        where: { courseId, archivedAt: null },
        orderBy: [{ position: 'asc' }, { createdAt: 'asc' }],
        include: {
          milestones: {
            where: { archivedAt: null },
            orderBy: [{ position: 'asc' }, { dueAt: 'asc' }],
          },
          resources: { where: { archivedAt: null }, orderBy: { createdAt: 'asc' } },
          groups: {
            where: { archivedAt: null },
            orderBy: { createdAt: 'asc' },
            include: { members: { orderBy: { joinedAt: 'asc' } } },
          },
        },
      }),
      this.prisma.enrollment.findMany({
        where: { courseId, status: 'ACTIVE' },
        select: { studentId: true },
      }),
    ]);
    if (!course) throw new NotFoundException();
    const userIds = new Set<string>(enrolments.map((e) => e.studentId));
    for (const p of projects)
      for (const g of p.groups) for (const m of g.members) userIds.add(m.userId);
    const users = await this.prisma.user.findMany({
      where: { id: { in: [...userIds] } },
      select: { id: true, name: true, email: true, loginId: true },
    });
    const byId = new Map(users.map((u) => [u.id, u]));
    const demo = new Set(
      (
        await this.prisma.collabDemoAccount.findMany({ where: { userId: { in: [...userIds] } } })
      ).map((d) => d.userId),
    );
    const person = (id: string) => {
      const u = byId.get(id);
      return {
        id,
        name: u?.name ?? 'Unknown',
        loginId: u?.loginId ?? u?.email ?? null,
        demo: demo.has(id),
      };
    };
    return {
      course,
      config,
      flags,
      students: enrolments.map((e) => person(e.studentId)),
      projects: projects.map((p) => ({
        ...p,
        resources: p.resources.map(({ objectKey: _k, ...r }) => r),
        groups: p.groups.map((g) => ({
          ...g,
          members: g.members.map((m) => ({ ...m, person: person(m.userId) })),
        })),
      })),
    };
  }

  async createProject(
    courseId: string,
    user: { id: string },
    dto: { title: string; topic?: string },
  ) {
    const position = await this.prisma.collabProject.count({ where: { courseId } });
    return this.prisma.collabProject.create({
      data: { courseId, title: dto.title, topic: dto.topic ?? null, position, createdBy: user.id },
    });
  }

  updateProject(
    projectId: string,
    dto: { title?: string; topic?: string | null; briefHtml?: string | null; archived?: boolean },
  ) {
    return this.prisma.collabProject.update({
      where: { id: projectId },
      data: {
        ...(dto.title !== undefined ? { title: dto.title } : {}),
        ...(dto.topic !== undefined ? { topic: dto.topic } : {}),
        ...(dto.briefHtml !== undefined ? { briefHtml: dto.briefHtml } : {}),
        ...(dto.archived !== undefined ? { archivedAt: dto.archived ? new Date() : null } : {}),
      },
    });
  }

  async createMilestone(
    projectId: string,
    dto: { title: string; description?: string; dueAt?: string | null },
  ) {
    const position = await this.prisma.collabMilestone.count({ where: { projectId } });
    return this.prisma.collabMilestone.create({
      data: {
        projectId,
        title: dto.title,
        description: dto.description ?? null,
        dueAt: dto.dueAt ? new Date(dto.dueAt) : null,
        position,
      },
    });
  }

  updateMilestone(
    milestoneId: string,
    dto: { title?: string; description?: string | null; dueAt?: string | null; archived?: boolean },
  ) {
    return this.prisma.collabMilestone.update({
      where: { id: milestoneId },
      data: {
        ...(dto.title !== undefined ? { title: dto.title } : {}),
        ...(dto.description !== undefined ? { description: dto.description } : {}),
        ...(dto.dueAt !== undefined ? { dueAt: dto.dueAt ? new Date(dto.dueAt) : null } : {}),
        ...(dto.archived !== undefined ? { archivedAt: dto.archived ? new Date() : null } : {}),
      },
    });
  }

  /** Upload a resource file: type check, ClamAV (fails closed in production), then MinIO. */
  async uploadResource(
    courseId: string,
    projectId: string,
    user: { id: string },
    file: UploadedFile | undefined,
    title: string | undefined,
  ) {
    if (!file) throw new BadRequestException('No file provided');
    const config = await this.prisma.collabCourseConfig.findUnique({ where: { courseId } });
    const maxMb = config?.attachmentMaxMb ?? 20;
    if (file.size > maxMb * 1024 * 1024) {
      throw new BadRequestException(`Files can be at most ${maxMb} MB.`);
    }
    const ext = assertAllowedFile(file.originalname, file.mimetype);
    const scan = await this.scanner.scanBuffer(file.buffer, file.originalname);
    if (!scan.clean) throw new BadRequestException(`File rejected by malware scan: ${scan.reason}`);
    const key = `collab/${courseId}/projects/${projectId}/${randomUUID()}-${safeFileName(file.originalname)}`;
    await this.blob.put({ key, body: file.buffer, contentType: file.mimetype });
    return this.prisma.collabResource.create({
      data: {
        projectId,
        kind: DATASET_EXTENSIONS.has(ext) ? 'dataset' : 'file',
        title: title?.trim() || file.originalname,
        objectKey: key,
        mime: file.mimetype,
        sizeBytes: file.size,
        scanStatus: 'clean',
        uploadedBy: user.id,
      },
    });
  }

  addLink(projectId: string, user: { id: string }, dto: { title: string; url: string }) {
    return this.prisma.collabResource.create({
      data: {
        projectId,
        kind: 'link',
        title: dto.title,
        url: dto.url,
        scanStatus: 'not_scanned',
        uploadedBy: user.id,
      },
    });
  }

  archiveResource(resourceId: string) {
    return this.prisma.collabResource.update({
      where: { id: resourceId },
      data: { archivedAt: new Date() },
    });
  }

  createGroup(projectId: string, user: { id: string }, dto: { name: string }) {
    return this.prisma.collabGroup.create({
      data: { projectId, name: dto.name, createdBy: user.id },
    });
  }

  updateGroup(groupId: string, dto: { name?: string; archived?: boolean }) {
    return this.prisma.collabGroup.update({
      where: { id: groupId },
      data: {
        ...(dto.name !== undefined ? { name: dto.name } : {}),
        ...(dto.archived !== undefined ? { archivedAt: dto.archived ? new Date() : null } : {}),
      },
    });
  }

  /**
   * Put an enrolled student in a group. A student is in at most one group per
   * project at a time: an open membership elsewhere in the project is closed
   * (left_at), never deleted, so the history of moves is kept.
   */
  async addMember(courseId: string, groupId: string, by: { id: string }, userId: string) {
    const group = await this.prisma.collabGroup.findUnique({ where: { id: groupId } });
    if (!group || group.archivedAt) throw new NotFoundException('Group not found');
    const enrolment = await this.prisma.enrollment.findUnique({
      where: { studentId_courseId: { studentId: userId, courseId } },
      select: { status: true },
    });
    if (enrolment?.status !== 'ACTIVE') {
      throw new BadRequestException('Only students enrolled in this course can join a group.');
    }
    return this.prisma.$transaction(async (tx) => {
      const open = await tx.collabGroupMember.findMany({
        where: { userId, leftAt: null, group: { projectId: group.projectId } },
      });
      const already = open.find((m) => m.groupId === groupId);
      if (already) return already;
      const now = new Date();
      for (const m of open) {
        await tx.collabGroupMember.update({
          where: { id: m.id },
          data: { leftAt: now, removedBy: by.id },
        });
      }
      return tx.collabGroupMember.create({
        data: { groupId, userId, addedBy: by.id, joinedAt: now },
      });
    });
  }

  async removeMember(groupId: string, by: { id: string }, userId: string) {
    const open = await this.prisma.collabGroupMember.findFirst({
      where: { groupId, userId, leftAt: null },
    });
    if (!open) throw new NotFoundException('Not a current member of this group');
    return this.prisma.collabGroupMember.update({
      where: { id: open.id },
      data: { leftAt: new Date(), removedBy: by.id },
    });
  }

  async resourceDownloadUrl(resourceId: string) {
    const r = await this.prisma.collabResource.findUnique({ where: { id: resourceId } });
    if (!r || r.archivedAt) throw new NotFoundException();
    if (r.kind === 'link') return { url: r.url, external: true };
    return {
      url: await this.blob.getPresignedDownloadUrl({ key: r.objectKey!, expiresIn: 300 }),
      external: false,
    };
  }

  /** Teacher view: every group with members, documents, last activity and submissions. */
  async groupsOverview(courseId: string) {
    const groups = await this.prisma.collabGroup.findMany({
      where: { archivedAt: null, project: { courseId, archivedAt: null } },
      orderBy: [{ project: { position: 'asc' } }, { createdAt: 'asc' }],
      include: {
        project: { select: { id: true, title: true } },
        members: { where: { leftAt: null }, orderBy: { joinedAt: 'asc' } },
        documents: {
          where: { archivedAt: null },
          orderBy: { createdAt: 'asc' },
          select: { id: true, title: true, kind: true, lastUpdateAt: true },
        },
        submissions: {
          orderBy: { submittedAt: 'desc' },
          select: {
            id: true,
            submittedAt: true,
            submittedBy: true,
            milestone: { select: { title: true } },
            document: { select: { title: true } },
          },
        },
      },
    });
    const userIds = new Set<string>();
    for (const g of groups) {
      g.members.forEach((m) => userIds.add(m.userId));
      g.submissions.forEach((s) => userIds.add(s.submittedBy));
    }
    const users = await this.prisma.user.findMany({
      where: { id: { in: [...userIds] } },
      select: { id: true, name: true },
    });
    const nameOf = new Map(users.map((u) => [u.id, u.name]));
    return groups.map((g) => {
      const times = g.documents.map((d) => d.lastUpdateAt?.getTime() ?? 0).filter(Boolean);
      return {
        id: g.id,
        name: g.name,
        project: g.project,
        members: g.members.map((m) => ({ id: m.userId, name: nameOf.get(m.userId) ?? 'Member' })),
        documents: g.documents,
        lastActivityAt: times.length ? new Date(Math.max(...times)) : null,
        submissions: g.submissions.map((s) => ({
          id: s.id,
          submittedAt: s.submittedAt,
          submittedBy: nameOf.get(s.submittedBy) ?? 'Member',
          milestoneTitle: s.milestone.title,
          documentTitle: s.document.title,
        })),
      };
    });
  }
}
