import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Request,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { Throttle } from '@nestjs/throttler';
import { z } from 'zod';
import { JwtAuthGuard, RolesGuard, Roles } from '../auth';
import { ZodValidationPipe } from '../common';
import { requestDoor } from '../common/door/door.decorator';
import { CollabEnabledGuard } from './collab.guards';
import { CollabDocsService } from './collab-docs.service';
import { CHAT_EMOJIS, CHAT_MAX_BODY, CollabChatService } from './collab-chat.service';
import { CollabAttachmentsService, type UploadedChatFile } from './collab-attachments.service';
import { COMMENT_STARTERS, CollabCommentsService } from './collab-comments.service';

interface Req {
  user: { id: string; role: string };
  headers: Record<string, unknown>;
}

const SendMessage = z.object({
  clientId: z.string().uuid(),
  body: z.string().max(CHAT_MAX_BODY * 2),
  replyToId: z.string().uuid().optional(),
  mentions: z.array(z.string().uuid()).max(20).optional(),
  attachmentIds: z.array(z.string().uuid()).max(10).optional(),
});
const EditMessage = z.object({
  body: z
    .string()
    .min(1)
    .max(CHAT_MAX_BODY * 2),
});
const React = z.object({ emoji: z.enum(CHAT_EMOJIS) });
const MarkRead = z.object({ seq: z.string().regex(/^\d{1,19}$/) });
const Pin = z.object({ pinned: z.boolean() });
const Starter = z.enum(COMMENT_STARTERS).optional();
const CreateThread = z.object({
  anchorStart: z.string().min(1).max(2000),
  anchorEnd: z.string().min(1).max(2000),
  quote: z.string().trim().min(1).max(1000),
  body: z.string().trim().min(1).max(4000),
  starter: Starter,
});
const Reply = z.object({ body: z.string().trim().min(1).max(4000), starter: Starter });
const Resolve = z.object({ resolved: z.boolean() });

/**
 * Group chat, chat attachments and document comments (Prompt 6).
 * Two-door: PUBLIC for students who are members of the group; staff read the
 * same data on the private door (read only). Staff removal lives in
 * CollabAdminController (private door only).
 */
@Controller('collab')
@UseGuards(CollabEnabledGuard, JwtAuthGuard, RolesGuard)
@Roles('student', 'teacher', 'admin')
export class CollabChatController {
  constructor(
    private readonly docs: CollabDocsService,
    private readonly chat: CollabChatService,
    private readonly attachments: CollabAttachmentsService,
    private readonly comments: CollabCommentsService,
  ) {}

  /** Ticket for the group's live room on /collab/rt (chat, typing, presence). */
  @Post('groups/:groupId/rt-ticket')
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  rtTicket(
    @Request() req: Req,
    @Param('groupId', new ParseUUIDPipe()) groupId: string,
    @Headers('x-session-id') sessionId?: string,
  ) {
    const sid = sessionId && /^[0-9a-f-]{36}$/i.test(sessionId) ? sessionId : undefined;
    return this.docs.issueGroupTicket(groupId, req.user, {
      door: requestDoor(req.headers),
      sessionId: sid,
    });
  }

  // ─── Chat ──────────────────────────────────────────────

  // Reads get their own limits: the global default (30 a minute) is too low
  // for a busy chat full of images, reloaded after every reconnect.
  @Get('groups/:groupId/messages')
  @Throttle({ default: { limit: 120, ttl: 60_000 } })
  messages(
    @Request() req: Req,
    @Param('groupId', new ParseUUIDPipe()) groupId: string,
    @Query('before') before?: string,
    @Query('limit') limit?: string,
  ) {
    return this.chat.list(
      groupId,
      req.user,
      before,
      limit ? Number(limit) || undefined : undefined,
    );
  }

  @Post('groups/:groupId/messages')
  @Roles('student')
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  send(
    @Request() req: Req,
    @Param('groupId', new ParseUUIDPipe()) groupId: string,
    @Body(new ZodValidationPipe(SendMessage)) dto: z.infer<typeof SendMessage>,
  ) {
    return this.chat.send(groupId, req.user, dto);
  }

  @Get('messages/:messageId')
  @Throttle({ default: { limit: 240, ttl: 60_000 } })
  message(@Request() req: Req, @Param('messageId', new ParseUUIDPipe()) messageId: string) {
    return this.chat.get(messageId, req.user);
  }

  @Patch('messages/:messageId')
  @Roles('student')
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  edit(
    @Request() req: Req,
    @Param('messageId', new ParseUUIDPipe()) messageId: string,
    @Body(new ZodValidationPipe(EditMessage)) dto: z.infer<typeof EditMessage>,
  ) {
    return this.chat.edit(messageId, req.user, dto.body);
  }

  @Delete('messages/:messageId')
  @Roles('student')
  remove(@Request() req: Req, @Param('messageId', new ParseUUIDPipe()) messageId: string) {
    return this.chat.remove(messageId, req.user);
  }

  @Post('messages/:messageId/reactions')
  @Roles('student')
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  react(
    @Request() req: Req,
    @Param('messageId', new ParseUUIDPipe()) messageId: string,
    @Body(new ZodValidationPipe(React)) dto: z.infer<typeof React>,
  ) {
    return this.chat.react(messageId, req.user, dto.emoji);
  }

  @Post('groups/:groupId/read')
  @Throttle({ default: { limit: 120, ttl: 60_000 } })
  markRead(
    @Request() req: Req,
    @Param('groupId', new ParseUUIDPipe()) groupId: string,
    @Body(new ZodValidationPipe(MarkRead)) dto: z.infer<typeof MarkRead>,
  ) {
    return this.chat.markRead(groupId, req.user, dto.seq);
  }

  // ─── Attachments ───────────────────────────────────────

  @Post('groups/:groupId/attachments')
  @Roles('student')
  @Throttle({ default: { limit: 20, ttl: 600_000 } })
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 100 * 1024 * 1024, files: 1 } }))
  upload(
    @Request() req: Req,
    @Param('groupId', new ParseUUIDPipe()) groupId: string,
    @UploadedFile() file?: UploadedChatFile,
  ) {
    return this.attachments.upload(groupId, req.user, file);
  }

  @Get('groups/:groupId/attachments')
  @Throttle({ default: { limit: 120, ttl: 60_000 } })
  async listAttachments(
    @Request() req: Req,
    @Param('groupId', new ParseUUIDPipe()) groupId: string,
    @Query('pinned') pinned?: string,
  ) {
    return { attachments: await this.attachments.list(groupId, req.user, pinned === 'true') };
  }

  @Get('attachments/:attachmentId/download')
  @Throttle({ default: { limit: 300, ttl: 60_000 } })
  download(@Request() req: Req, @Param('attachmentId', new ParseUUIDPipe()) attachmentId: string) {
    return this.attachments.download(attachmentId, req.user);
  }

  @Post('attachments/:attachmentId/pin')
  @Roles('student')
  pin(
    @Request() req: Req,
    @Param('attachmentId', new ParseUUIDPipe()) attachmentId: string,
    @Body(new ZodValidationPipe(Pin)) dto: z.infer<typeof Pin>,
  ) {
    return this.attachments.pin(attachmentId, req.user, dto.pinned);
  }

  // ─── Document comments ─────────────────────────────────

  @Get('documents/:documentId/comments')
  @Throttle({ default: { limit: 120, ttl: 60_000 } })
  async listComments(
    @Request() req: Req,
    @Param('documentId', new ParseUUIDPipe()) documentId: string,
  ) {
    return { threads: await this.comments.list(documentId, req.user) };
  }

  @Post('documents/:documentId/comments')
  @Roles('student')
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  createThread(
    @Request() req: Req,
    @Param('documentId', new ParseUUIDPipe()) documentId: string,
    @Body(new ZodValidationPipe(CreateThread)) dto: z.infer<typeof CreateThread>,
  ) {
    return this.comments.create(documentId, req.user, dto);
  }

  @Post('comment-threads/:threadId/replies')
  @Roles('student')
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  reply(
    @Request() req: Req,
    @Param('threadId', new ParseUUIDPipe()) threadId: string,
    @Body(new ZodValidationPipe(Reply)) dto: z.infer<typeof Reply>,
  ) {
    return this.comments.reply(threadId, req.user, dto);
  }

  @Post('comment-threads/:threadId/resolve')
  @Roles('student')
  resolve(
    @Request() req: Req,
    @Param('threadId', new ParseUUIDPipe()) threadId: string,
    @Body(new ZodValidationPipe(Resolve)) dto: z.infer<typeof Resolve>,
  ) {
    return this.comments.resolve(threadId, req.user, dto.resolved);
  }
}
