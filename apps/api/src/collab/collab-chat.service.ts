import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, type CollabAttachment, type CollabChatMessage } from '@prisma/client';
import { PrismaService } from '../prisma';
import { CollabDocsService, type CollabUser } from './collab-docs.service';
import { CollabRealtimeService } from './collab-realtime.service';
import { attachmentDto } from './collab-attachments.service';

/** Reactions offered in the chat (a fixed set keeps the data comparable). */
export const CHAT_EMOJIS = ['👍', '❤️', '😂', '🎉', '🤔', '👀'] as const;
export const CHAT_MAX_BODY = 4000;
const PAGE = 50;

type MessageRow = CollabChatMessage & {
  reactions: Array<{ emoji: string; userId: string }>;
};

/**
 * Group chat (Prompt 6). The API stores every message (Prisma, membership
 * checks, rate limits) and then notifies apps/collab, which pushes it to the
 * group's /collab/rt room (DESIGN.md D13). Text is research data under the
 * course's consent: edits keep the first version, deletes are soft.
 */
@Injectable()
export class CollabChatService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly docs: CollabDocsService,
    private readonly realtime: CollabRealtimeService,
  ) {}

  private async names(ids: string[]): Promise<Map<string, string>> {
    const users = await this.prisma.user.findMany({
      where: { id: { in: [...new Set(ids)] } },
      select: { id: true, name: true },
    });
    return new Map(users.map((u) => [u.id, u.name]));
  }

  /** Messages in the shape the browser shows (text hidden once deleted or removed). */
  private async toDtos(rows: MessageRow[]) {
    const replyIds = [...new Set(rows.map((r) => r.replyToId).filter((x): x is string => !!x))];
    const replies = replyIds.length
      ? await this.prisma.collabChatMessage.findMany({ where: { id: { in: replyIds } } })
      : [];
    const attIds = [...new Set(rows.flatMap((r) => r.attachmentIds))];
    const atts = attIds.length
      ? await this.prisma.collabAttachment.findMany({ where: { id: { in: attIds } } })
      : [];
    const attById = new Map<string, CollabAttachment>(atts.map((a) => [a.id, a]));
    const replyById = new Map(replies.map((r) => [r.id, r]));
    const nameOf = await this.names([
      ...rows.map((r) => r.userId),
      ...replies.map((r) => r.userId),
    ]);
    const state = (m: CollabChatMessage) =>
      m.removedByStaffAt ? 'removed' : m.deletedAt ? 'deleted' : 'ok';
    return rows.map((m) => {
      const reply = m.replyToId ? replyById.get(m.replyToId) : undefined;
      const reactions = new Map<string, string[]>();
      for (const r of m.reactions)
        reactions.set(r.emoji, [...(reactions.get(r.emoji) ?? []), r.userId]);
      return {
        id: m.id,
        seq: m.seq.toString(),
        clientId: m.clientId,
        userId: m.userId,
        author: nameOf.get(m.userId) ?? 'Member',
        state: state(m),
        body: state(m) === 'ok' ? m.body : null,
        bodyFormat: m.bodyFormat,
        mentions: state(m) === 'ok' ? m.mentions : [],
        replyTo: reply
          ? {
              id: reply.id,
              author: nameOf.get(reply.userId) ?? 'Member',
              snippet: state(reply) === 'ok' ? reply.body.slice(0, 140) : null,
            }
          : null,
        attachments:
          state(m) === 'ok'
            ? m.attachmentIds
                .map((id) => attById.get(id))
                .filter((a): a is CollabAttachment => !!a)
                .map(attachmentDto)
            : [],
        reactions: [...reactions.entries()].map(([emoji, userIds]) => ({ emoji, userIds })),
        createdAt: m.createdAt,
        editedAt: m.editedAt,
      };
    });
  }

  private async one(id: string) {
    const row = await this.prisma.collabChatMessage.findUnique({
      where: { id },
      include: { reactions: { select: { emoji: true, userId: true } } },
    });
    if (!row) throw new NotFoundException();
    return (await this.toDtos([row]))[0]!;
  }

  /** History, newest page first (`before` = a message seq), plus unread count. */
  async list(groupId: string, user: CollabUser, before?: string, limit = PAGE) {
    await this.docs.groupAccess(groupId, user);
    const take = Math.min(Math.max(limit, 1), 100);
    let beforeSeq: bigint | undefined;
    try {
      beforeSeq = before ? BigInt(before) : undefined;
    } catch {
      throw new BadRequestException('before must be a message number');
    }
    const rows = await this.prisma.collabChatMessage.findMany({
      where: { groupId, ...(beforeSeq !== undefined ? { seq: { lt: beforeSeq } } : {}) },
      orderBy: { seq: 'desc' },
      take: take + 1,
      include: { reactions: { select: { emoji: true, userId: true } } },
    });
    const hasMore = rows.length > take;
    const page = rows.slice(0, take).reverse();
    const read = await this.prisma.collabChatRead.findUnique({
      where: { groupId_userId: { groupId, userId: user.id } },
    });
    const lastReadSeq = read?.lastReadSeq ?? 0n;
    const unread = await this.prisma.collabChatMessage.count({
      where: { groupId, seq: { gt: lastReadSeq }, userId: { not: user.id }, deletedAt: null },
    });
    return {
      messages: await this.toDtos(page),
      hasMore,
      lastReadSeq: lastReadSeq.toString(),
      unread,
    };
  }

  async get(messageId: string, user: CollabUser) {
    const m = await this.prisma.collabChatMessage.findUnique({ where: { id: messageId } });
    if (!m) throw new NotFoundException();
    await this.docs.groupAccess(m.groupId, user);
    return this.one(messageId);
  }

  private async writable(groupId: string, user: CollabUser) {
    const a = await this.docs.groupAccess(groupId, user);
    if (a.access !== 'write') throw new ForbiddenException('Read only');
    return a;
  }

  async send(
    groupId: string,
    user: CollabUser,
    dto: {
      clientId: string;
      body: string;
      replyToId?: string;
      mentions?: string[];
      attachmentIds?: string[];
    },
  ) {
    await this.writable(groupId, user);
    const body = dto.body.trim();
    const attachmentIds = [...new Set(dto.attachmentIds ?? [])];
    if (!body && !attachmentIds.length)
      throw new BadRequestException('Write a message or attach a file.');
    if (body.length > CHAT_MAX_BODY)
      throw new BadRequestException(`Messages can be at most ${CHAT_MAX_BODY} characters.`);
    // A resent message (same client id) is stored once.
    const existing = await this.prisma.collabChatMessage.findUnique({
      where: { groupId_clientId: { groupId, clientId: dto.clientId } },
    });
    if (existing) return this.one(existing.id);
    if (dto.replyToId) {
      const parent = await this.prisma.collabChatMessage.findUnique({
        where: { id: dto.replyToId },
      });
      if (!parent || parent.groupId !== groupId)
        throw new BadRequestException('Unknown message to reply to.');
    }
    if (attachmentIds.length) {
      const owned = await this.prisma.collabAttachment.count({
        where: { id: { in: attachmentIds }, groupId, uploadedBy: user.id, removedAt: null },
      });
      if (owned !== attachmentIds.length) throw new BadRequestException('Unknown attachment.');
    }
    const members = await this.prisma.collabGroupMember.findMany({
      where: { groupId, leftAt: null },
      select: { userId: true },
    });
    const memberIds = new Set(members.map((m) => m.userId));
    const mentions = [...new Set(dto.mentions ?? [])].filter(
      (id) => memberIds.has(id) && id !== user.id,
    );
    let row: CollabChatMessage;
    try {
      row = await this.prisma.collabChatMessage.create({
        data: {
          groupId,
          userId: user.id,
          clientId: dto.clientId,
          body,
          replyToId: dto.replyToId ?? null,
          mentions,
          attachmentIds,
        },
      });
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        const again = await this.prisma.collabChatMessage.findUnique({
          where: { groupId_clientId: { groupId, clientId: dto.clientId } },
        });
        if (again) return this.one(again.id);
      }
      throw err;
    }
    const out = await this.one(row.id);
    await this.realtime.publish(groupId, { type: 'chat:new', id: row.id, data: out });
    return out;
  }

  private async ownMessage(messageId: string, user: CollabUser) {
    const m = await this.prisma.collabChatMessage.findUnique({ where: { id: messageId } });
    if (!m) throw new NotFoundException();
    await this.writable(m.groupId, user);
    if (m.userId !== user.id)
      throw new ForbiddenException('You can only change your own messages.');
    if (m.deletedAt || m.removedByStaffAt)
      throw new BadRequestException('This message was deleted.');
    return m;
  }

  private async publishUpdate(groupId: string, messageId: string) {
    const out = await this.one(messageId);
    await this.realtime.publish(groupId, { type: 'chat:update', id: messageId, data: out });
    return out;
  }

  async edit(messageId: string, user: CollabUser, body: string) {
    const m = await this.ownMessage(messageId, user);
    const text = body.trim();
    if (!text) throw new BadRequestException('A message cannot be empty. Delete it instead.');
    if (text.length > CHAT_MAX_BODY)
      throw new BadRequestException(`Messages can be at most ${CHAT_MAX_BODY} characters.`);
    await this.prisma.collabChatMessage.update({
      where: { id: m.id },
      data: { body: text, editedAt: new Date(), originalBody: m.originalBody ?? m.body },
    });
    return this.publishUpdate(m.groupId, m.id);
  }

  /** Soft delete: the text stays for research and the chat shows "message deleted". */
  async remove(messageId: string, user: CollabUser) {
    const m = await this.ownMessage(messageId, user);
    await this.prisma.collabChatMessage.update({
      where: { id: m.id },
      data: { deletedAt: new Date() },
    });
    return this.publishUpdate(m.groupId, m.id);
  }

  async react(messageId: string, user: CollabUser, emoji: string) {
    if (!(CHAT_EMOJIS as readonly string[]).includes(emoji))
      throw new BadRequestException('Unknown reaction');
    const m = await this.prisma.collabChatMessage.findUnique({ where: { id: messageId } });
    if (!m) throw new NotFoundException();
    await this.writable(m.groupId, user);
    const key = { messageId_userId_emoji: { messageId, userId: user.id, emoji } };
    const had = await this.prisma.collabChatReaction.findUnique({ where: key });
    if (had) await this.prisma.collabChatReaction.delete({ where: key });
    else
      await this.prisma.collabChatReaction.create({ data: { messageId, userId: user.id, emoji } });
    return this.publishUpdate(m.groupId, m.id);
  }

  /** Unread counts: remember the newest message this member has seen. */
  async markRead(groupId: string, user: CollabUser, seq: string) {
    await this.docs.groupAccess(groupId, user);
    let n: bigint;
    try {
      n = BigInt(seq);
    } catch {
      throw new BadRequestException('seq must be a message number');
    }
    const cur = await this.prisma.collabChatRead.findUnique({
      where: { groupId_userId: { groupId, userId: user.id } },
    });
    if (cur && cur.lastReadSeq >= n) return { lastReadSeq: cur.lastReadSeq.toString() };
    const row = await this.prisma.collabChatRead.upsert({
      where: { groupId_userId: { groupId, userId: user.id } },
      create: { groupId, userId: user.id, lastReadSeq: n },
      update: { lastReadSeq: n },
    });
    return { lastReadSeq: row.lastReadSeq.toString() };
  }

  /** Staff, on request: the text is erased (not kept), the row stays, a security event is written. */
  async staffRemove(groupId: string, messageId: string, staff: CollabUser, reason: string) {
    const m = await this.prisma.collabChatMessage.findUnique({ where: { id: messageId } });
    if (!m || m.groupId !== groupId) throw new NotFoundException();
    await this.prisma.$transaction([
      this.prisma.collabChatMessage.update({
        where: { id: m.id },
        data: {
          body: '',
          originalBody: null,
          mentions: [],
          removedByStaffAt: new Date(),
          removedBy: staff.id,
          removalReason: reason,
        },
      }),
      this.prisma.securityEvent.create({
        data: {
          type: 'COLLAB_CONTENT_REMOVED',
          userId: staff.id,
          metadata: { kind: 'chat_message', groupId, messageId, authorId: m.userId, reason },
        },
      }),
    ]);
    return this.publishUpdate(groupId, m.id);
  }
}
