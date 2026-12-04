import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import * as Y from 'yjs';
import { PrismaService } from '../prisma';
import { CollabDocsService, type CollabUser } from './collab-docs.service';
import { fragmentToJson, submissionHtml } from './doc-export';

/**
 * Milestone submissions (Prompt 5). The server makes the copy from its own
 * stored state (latest snapshot merged with every later update), stores it as
 * a snapshot plus ProseMirror JSON and HTML, and never changes it again
 * (database trigger). All group members and the course's staff can see it.
 */
@Injectable()
export class CollabSubmissionsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly docs: CollabDocsService,
  ) {}

  async submit(
    groupId: string,
    user: CollabUser,
    dto: { milestoneId: string; documentId: string },
  ) {
    const { access } = await this.docs.groupAccess(groupId, user);
    if (access !== 'write') throw new ForbiddenException('Only group members can submit.');
    const group = await this.prisma.collabGroup.findUnique({ where: { id: groupId } });
    const [milestone, document] = await Promise.all([
      this.prisma.collabMilestone.findUnique({ where: { id: dto.milestoneId } }),
      this.prisma.collabDocument.findUnique({ where: { id: dto.documentId } }),
    ]);
    if (!group || !milestone || milestone.archivedAt || milestone.projectId !== group.projectId) {
      throw new BadRequestException('That milestone is not part of your project.');
    }
    if (!document || document.archivedAt || document.groupId !== groupId) {
      throw new BadRequestException('That document is not one of your group documents.');
    }
    // Group spreadsheets have no server-side export yet (PI request 4 Dec 2026, open question).
    if (document.kind === 'sheet') {
      throw new BadRequestException(
        'Spreadsheets cannot be submitted yet. Submit a document instead, or download the sheet as CSV and share it in the group chat.',
      );
    }

    const latest = await this.prisma.collabDocUpdate.findFirst({
      where: { documentId: document.id },
      orderBy: { id: 'desc' },
      select: { id: true },
    });
    const { state } = await this.docs.currentState(document.id);
    const bytes = new Uint8Array(Buffer.from(state, 'base64'));
    const ydoc = new Y.Doc({ gc: false });
    if (bytes.length) Y.applyUpdate(ydoc, bytes);
    const json = fragmentToJson(ydoc.getXmlFragment('default'));
    const submitter = await this.prisma.user.findUnique({
      where: { id: user.id },
      select: { name: true },
    });
    const submittedAt = new Date();
    const html = submissionHtml({
      title: document.title,
      milestone: milestone.title,
      group: group.name,
      submittedBy: submitter?.name ?? 'Group member',
      submittedAt,
      body: json,
    });

    return this.prisma.$transaction(async (tx) => {
      const snapshot = await tx.collabDocSnapshot.create({
        data: {
          documentId: document.id,
          state: Buffer.from(Y.encodeStateAsUpdate(ydoc)),
          upToUpdateId: latest?.id ?? 0n,
          reason: 'submission',
          createdBy: user.id,
        },
      });
      const submission = await tx.collabSubmission.create({
        data: {
          milestoneId: milestone.id,
          groupId,
          documentId: document.id,
          snapshotId: snapshot.id,
          submittedBy: user.id,
          submittedAt,
          html,
          json: json as unknown as object,
        },
        select: {
          id: true,
          milestoneId: true,
          documentId: true,
          submittedBy: true,
          submittedAt: true,
        },
      });
      return submission;
    });
  }

  async list(groupId: string, user: CollabUser) {
    await this.docs.groupAccess(groupId, user);
    const rows = await this.prisma.collabSubmission.findMany({
      where: { groupId },
      orderBy: { submittedAt: 'desc' },
      select: {
        id: true,
        milestoneId: true,
        submittedAt: true,
        submittedBy: true,
        document: { select: { id: true, title: true } },
        milestone: { select: { title: true } },
      },
    });
    const names = await this.prisma.user.findMany({
      where: { id: { in: [...new Set(rows.map((r) => r.submittedBy))] } },
      select: { id: true, name: true },
    });
    const nameOf = new Map(names.map((n) => [n.id, n.name]));
    return rows.map((r) => ({
      id: r.id,
      milestoneId: r.milestoneId,
      milestoneTitle: r.milestone.title,
      documentId: r.document.id,
      documentTitle: r.document.title,
      submittedAt: r.submittedAt,
      submittedBy: nameOf.get(r.submittedBy) ?? 'Group member',
    }));
  }

  /** The submission's HTML file, for members of the group and the course's staff. */
  async html(submissionId: string, user: CollabUser) {
    const s = await this.prisma.collabSubmission.findUnique({
      where: { id: submissionId },
      select: {
        groupId: true,
        html: true,
        document: { select: { title: true } },
        milestone: { select: { title: true } },
      },
    });
    if (!s) throw new NotFoundException();
    await this.docs.groupAccess(s.groupId, user);
    const name = `${s.document.title} - ${s.milestone.title}`
      .replace(/[^A-Za-z0-9 ._-]+/g, '_')
      .slice(0, 100);
    return { html: s.html, filename: `${name}.html` };
  }
}
