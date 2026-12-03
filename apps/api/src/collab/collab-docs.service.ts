import {
  ForbiddenException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import * as Y from 'yjs';
import { PrismaService } from '../prisma';
import { CollabConfigService } from './collab-config.service';

export type CollabAccess = 'write' | 'read';
export interface CollabUser {
  id: string;
  role: string;
}

/** Lifetime of a collab ticket (DESIGN.md D10). */
export const COLLAB_TICKET_TTL_S = 300;

/**
 * Shared documents of a group and the tickets apps/collab accepts.
 * Access: students who are current members of the group (and enrolled) may
 * read and write; the course's teacher and admins may read (staff door).
 */
@Injectable()
export class CollabDocsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: CollabConfigService,
  ) {}

  /** Resolve the group and check access; 404 for unknown groups and courses that are not collab. */
  async groupAccess(
    groupId: string,
    user: CollabUser,
  ): Promise<{ courseId: string; access: CollabAccess }> {
    const group = await this.prisma.collabGroup.findUnique({
      where: { id: groupId },
      include: { project: { select: { courseId: true, archivedAt: true } } },
    });
    if (!group || group.archivedAt || group.project.archivedAt) throw new NotFoundException();
    const courseId = group.project.courseId;
    if (!(await this.config.isCollabCourse(courseId))) throw new NotFoundException();
    if (user.role === 'student') {
      const [member, enrolment] = await Promise.all([
        this.prisma.collabGroupMember.findFirst({
          where: { groupId, userId: user.id, leftAt: null },
          select: { id: true },
        }),
        this.prisma.enrollment.findUnique({
          where: { studentId_courseId: { studentId: user.id, courseId } },
          select: { status: true },
        }),
      ]);
      if (!member || enrolment?.status !== 'ACTIVE')
        throw new ForbiddenException('Not a member of this group');
      return { courseId, access: 'write' };
    }
    if (user.role === 'admin') return { courseId, access: 'read' };
    const course = await this.prisma.course.findUnique({
      where: { id: courseId },
      select: { teacherId: true },
    });
    if (user.role === 'teacher' && course?.teacherId === user.id)
      return { courseId, access: 'read' };
    throw new ForbiddenException();
  }

  async documentAccess(documentId: string, user: CollabUser) {
    const doc = await this.prisma.collabDocument.findUnique({ where: { id: documentId } });
    if (!doc || doc.archivedAt) throw new NotFoundException();
    const access = await this.groupAccess(doc.groupId, user);
    return { doc, ...access };
  }

  listDocuments(groupId: string) {
    return this.prisma.collabDocument.findMany({
      where: { groupId, archivedAt: null },
      orderBy: { createdAt: 'asc' },
      select: {
        id: true,
        title: true,
        kind: true,
        createdAt: true,
        lastUpdateAt: true,
        createdBy: true,
      },
    });
  }

  createDocument(groupId: string, user: CollabUser, dto: { title: string; kind?: string }) {
    return this.prisma.collabDocument.create({
      data: { groupId, title: dto.title, kind: dto.kind ?? 'other', createdBy: user.id },
      select: {
        id: true,
        title: true,
        kind: true,
        createdAt: true,
        lastUpdateAt: true,
        createdBy: true,
      },
    });
  }

  /**
   * A short-lived ticket for apps/collab. Signed with COLLAB_TICKET_SECRET
   * (separate from JWT_SECRET, so the collab container never holds the
   * sign-in secret). Staff get read-only tickets, and only on the staff door.
   */
  async issueTicket(
    documentId: string,
    user: CollabUser,
    opts: { door: 'public' | 'private'; sessionId?: string },
  ) {
    const secret = process.env.COLLAB_TICKET_SECRET;
    if (!secret || secret.length < 32) {
      throw new ServiceUnavailableException('Live editing is not set up on this server yet.');
    }
    const { doc, access } = await this.documentAccess(documentId, user);
    if (access === 'read' && opts.door === 'public') throw new ForbiddenException();
    const room = `doc:${doc.id}`;
    const jwt = new JwtService({ secret });
    const token = jwt.sign(
      {
        sub: user.id,
        room,
        doc: doc.id,
        group: doc.groupId,
        access,
        ...(opts.sessionId ? { sid: opts.sessionId } : {}),
      },
      {
        algorithm: 'HS256',
        expiresIn: COLLAB_TICKET_TTL_S,
        audience: 'gals-collab',
        issuer: 'gals-api',
      },
    );
    return { token, room, access, expiresInS: COLLAB_TICKET_TTL_S };
  }

  /**
   * Ticket for the group's chat and presence room on /collab/rt (Prompt 6).
   * Same rules as document tickets: staff read-only and only on the staff door.
   */
  async issueGroupTicket(
    groupId: string,
    user: CollabUser,
    opts: { door: 'public' | 'private'; sessionId?: string },
  ) {
    const secret = process.env.COLLAB_TICKET_SECRET;
    if (!secret || secret.length < 32) {
      throw new ServiceUnavailableException('Live chat is not set up on this server yet.');
    }
    const { access } = await this.groupAccess(groupId, user);
    if (access === 'read' && opts.door === 'public') throw new ForbiddenException();
    const me = await this.prisma.user.findUnique({
      where: { id: user.id },
      select: { name: true },
    });
    const room = `group:${groupId}`;
    const token = new JwtService({ secret }).sign(
      {
        sub: user.id,
        room,
        group: groupId,
        access,
        name: me?.name ?? 'Member',
        ...(opts.sessionId ? { sid: opts.sessionId } : {}),
      },
      {
        algorithm: 'HS256',
        expiresIn: COLLAB_TICKET_TTL_S,
        audience: 'gals-collab',
        issuer: 'gals-api',
      },
    );
    return { token, room, access, expiresInS: COLLAB_TICKET_TTL_S };
  }

  /** Latest snapshot plus every later update, merged: the read-only fallback when apps/collab is down. */
  async currentState(documentId: string) {
    const snapshot = await this.prisma.collabDocSnapshot.findFirst({
      where: { documentId },
      orderBy: { upToUpdateId: 'desc' },
    });
    const updates = await this.prisma.collabDocUpdate.findMany({
      where: { documentId, ...(snapshot ? { id: { gt: snapshot.upToUpdateId } } : {}) },
      orderBy: { id: 'asc' },
      select: { update: true },
    });
    const parts = [
      ...(snapshot ? [new Uint8Array(snapshot.state)] : []),
      ...updates.map((u) => new Uint8Array(u.update)),
    ];
    const merged = parts.length ? Y.mergeUpdates(parts) : new Uint8Array();
    return { state: Buffer.from(merged).toString('base64'), updatesAfterSnapshot: updates.length };
  }

  listVersions(documentId: string) {
    return this.prisma.collabDocSnapshot
      .findMany({
        where: { documentId },
        orderBy: { upToUpdateId: 'desc' },
        take: 200,
        select: { id: true, createdAt: true, reason: true, upToUpdateId: true, createdBy: true },
      })
      .then((rows) => rows.map((r) => ({ ...r, upToUpdateId: r.upToUpdateId.toString() })));
  }

  async version(documentId: string, snapshotId: string) {
    const s = await this.prisma.collabDocSnapshot.findFirst({
      where: { id: snapshotId, documentId },
    });
    if (!s) throw new NotFoundException();
    return {
      id: s.id,
      createdAt: s.createdAt,
      reason: s.reason,
      state: Buffer.from(s.state).toString('base64'),
    };
  }

  /** Yjs client id to member name, for cursors and the authorship view. */
  async authors(documentId: string) {
    const clients = await this.prisma.collabDocClient.findMany({ where: { documentId } });
    const users = await this.prisma.user.findMany({
      where: { id: { in: [...new Set(clients.map((c) => c.userId))] } },
      select: { id: true, name: true },
    });
    const name = new Map(users.map((u) => [u.id, u.name]));
    return clients.map((c) => ({
      clientId: c.yjsClientId.toString(),
      userId: c.userId,
      name: name.get(c.userId) ?? 'Member',
    }));
  }

  /** Everything the group workspace shows: group, project brief, milestones, resources, access. */
  async workspace(groupId: string, user: CollabUser) {
    const { access, courseId } = await this.groupAccess(groupId, user);
    const group = await this.prisma.collabGroup.findUnique({
      where: { id: groupId },
      include: {
        members: { where: { leftAt: null }, orderBy: { joinedAt: 'asc' } },
        project: {
          include: {
            milestones: {
              where: { archivedAt: null },
              orderBy: [{ position: 'asc' }, { dueAt: 'asc' }],
            },
            resources: {
              where: { archivedAt: null },
              orderBy: { createdAt: 'asc' },
              select: { id: true, kind: true, title: true, mime: true, sizeBytes: true, url: true },
            },
          },
        },
      },
    });
    if (!group) throw new NotFoundException();
    const users = await this.prisma.user.findMany({
      where: { id: { in: group.members.map((m) => m.userId) } },
      select: { id: true, name: true },
    });
    const nameOf = new Map(users.map((u) => [u.id, u.name]));
    const course = await this.prisma.course.findUnique({
      where: { id: courseId },
      select: { id: true, title: true },
    });
    return {
      access,
      course,
      group: {
        id: group.id,
        name: group.name,
        members: group.members.map((m) => ({
          id: m.userId,
          name: nameOf.get(m.userId) ?? 'Member',
          you: m.userId === user.id,
        })),
      },
      project: {
        id: group.project.id,
        title: group.project.title,
        topic: group.project.topic,
        briefHtml: group.project.briefHtml,
        milestones: group.project.milestones.map((m) => ({
          id: m.id,
          title: m.title,
          description: m.description,
          dueAt: m.dueAt,
        })),
        resources: group.project.resources,
      },
    };
  }
}
