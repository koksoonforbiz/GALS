import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../prisma';
import { CollabDocsService, type CollabUser } from './collab-docs.service';
import { CollabRealtimeService } from './collab-realtime.service';

export const COMMENT_STARTERS = ['propose', 'build', 'disagree', 'question'] as const;
export type CommentStarter = (typeof COMMENT_STARTERS)[number];
const MAX_ANCHOR_BYTES = 1024;

function anchorBytes(b64: string): Uint8Array<ArrayBuffer> {
  const buf = Buffer.from(b64, 'base64');
  if (!buf.length || buf.length > MAX_ANCHOR_BYTES)
    throw new BadRequestException('Invalid comment anchor');
  return new Uint8Array(buf);
}

/**
 * Document comments (Prompt 6). A thread is anchored to the selected text
 * with two Yjs relative positions (encoded by the browser), so the anchor
 * follows the text through later edits by anyone. Threads have replies and
 * can be resolved (and reopened). Students of the group write; staff read.
 */
@Injectable()
export class CollabCommentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly docs: CollabDocsService,
    private readonly realtime: CollabRealtimeService,
  ) {}

  private async writableDoc(documentId: string, user: CollabUser) {
    const r = await this.docs.documentAccess(documentId, user);
    if (r.access !== 'write') throw new ForbiddenException('Read only');
    return r;
  }

  async list(documentId: string, user: CollabUser) {
    await this.docs.documentAccess(documentId, user);
    const threads = await this.prisma.collabCommentThread.findMany({
      where: { documentId },
      orderBy: { createdAt: 'asc' },
      include: { comments: { where: { deletedAt: null }, orderBy: { createdAt: 'asc' } } },
    });
    const ids = new Set<string>();
    for (const t of threads) {
      ids.add(t.createdBy);
      if (t.resolvedBy) ids.add(t.resolvedBy);
      for (const c of t.comments) ids.add(c.userId);
    }
    const users = await this.prisma.user.findMany({
      where: { id: { in: [...ids] } },
      select: { id: true, name: true },
    });
    const nameOf = new Map(users.map((u) => [u.id, u.name]));
    return threads.map((t) => ({
      id: t.id,
      documentId: t.documentId,
      anchorStart: Buffer.from(t.anchorStart).toString('base64'),
      anchorEnd: Buffer.from(t.anchorEnd).toString('base64'),
      quote: t.quote,
      createdBy: t.createdBy,
      author: nameOf.get(t.createdBy) ?? 'Member',
      createdAt: t.createdAt,
      resolvedAt: t.resolvedAt,
      resolvedBy: t.resolvedBy ? (nameOf.get(t.resolvedBy) ?? 'Member') : null,
      comments: t.comments.map((c) => ({
        id: c.id,
        userId: c.userId,
        author: nameOf.get(c.userId) ?? 'Member',
        body: c.body,
        starter: c.starter,
        createdAt: c.createdAt,
      })),
    }));
  }

  private notify(groupId: string, documentId: string) {
    return this.realtime.publish(groupId, { type: 'comments:update', data: { documentId } });
  }

  async create(
    documentId: string,
    user: CollabUser,
    dto: {
      anchorStart: string;
      anchorEnd: string;
      quote: string;
      body: string;
      starter?: CommentStarter;
    },
  ) {
    const { doc } = await this.writableDoc(documentId, user);
    const thread = await this.prisma.collabCommentThread.create({
      data: {
        documentId,
        anchorStart: anchorBytes(dto.anchorStart),
        anchorEnd: anchorBytes(dto.anchorEnd),
        quote: dto.quote,
        createdBy: user.id,
        comments: { create: { userId: user.id, body: dto.body, starter: dto.starter ?? null } },
      },
    });
    await this.notify(doc.groupId, documentId);
    return { id: thread.id };
  }

  private async thread(threadId: string, user: CollabUser) {
    const t = await this.prisma.collabCommentThread.findUnique({ where: { id: threadId } });
    if (!t) throw new NotFoundException();
    const { doc } = await this.writableDoc(t.documentId, user);
    return { t, doc };
  }

  async reply(threadId: string, user: CollabUser, dto: { body: string; starter?: CommentStarter }) {
    const { t, doc } = await this.thread(threadId, user);
    const c = await this.prisma.collabComment.create({
      data: { threadId, userId: user.id, body: dto.body, starter: dto.starter ?? null },
    });
    await this.notify(doc.groupId, t.documentId);
    return { id: c.id, threadId };
  }

  async resolve(threadId: string, user: CollabUser, resolved: boolean) {
    const { t, doc } = await this.thread(threadId, user);
    await this.prisma.collabCommentThread.update({
      where: { id: t.id },
      data: resolved
        ? { resolvedAt: new Date(), resolvedBy: user.id }
        : { resolvedAt: null, resolvedBy: null },
    });
    await this.notify(doc.groupId, t.documentId);
    return { id: t.id, resolved };
  }
}
