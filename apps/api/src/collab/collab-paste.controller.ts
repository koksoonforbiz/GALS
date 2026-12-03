import {
  Body,
  Controller,
  Get,
  Headers,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Request,
  UseGuards,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { z } from 'zod';
import { JwtAuthGuard, RolesGuard, Roles } from '../auth';
import { ZodValidationPipe } from '../common';
import { CollabEnabledGuard } from './collab.guards';
import { CollabPasteService, SOURCE_KINDS } from './collab-paste.service';

interface Req {
  user: { id: string; role: string };
}

const RecordPaste = z.object({
  documentId: z.string().uuid(),
  text: z.string().min(1).max(100_000),
  html: z.string().max(300_000).optional(),
  marker: z.unknown().optional(),
  startRel: z.string().max(2000).optional(),
  endRel: z.string().max(2000).optional(),
  ownHost: z.string().max(255).optional(),
});
const SourceBody = z.object({
  kind: z.enum(SOURCE_KINDS),
  url: z.string().trim().max(2000).optional(),
  title: z.string().trim().max(300).optional(),
});
const CopyEvent = z.object({
  url: z.string().max(2000),
  title: z.string().max(300).optional(),
  text: z.string().min(1).max(100_000),
});

/**
 * Paste sources and the group's Sources panel (Prompt 8). PUBLIC door;
 * writes are students of the group, reads also staff (read only).
 */
@Controller('collab')
@UseGuards(CollabEnabledGuard, JwtAuthGuard, RolesGuard)
@Roles('student', 'teacher', 'admin')
export class CollabPasteController {
  constructor(private readonly pastes: CollabPasteService) {}

  @Post('groups/:groupId/pastes')
  @Roles('student')
  @Throttle({ default: { limit: 120, ttl: 60_000 } })
  record(
    @Request() req: Req,
    @Param('groupId', new ParseUUIDPipe()) groupId: string,
    @Body(new ZodValidationPipe(RecordPaste)) dto: z.infer<typeof RecordPaste>,
    @Headers('x-session-id') sessionId?: string,
  ) {
    const sid = sessionId && /^[0-9a-f-]{36}$/i.test(sessionId) ? sessionId : undefined;
    return this.pastes.record(groupId, req.user, { ...dto, sessionId: sid });
  }

  @Get('documents/:documentId/pastes')
  @Throttle({ default: { limit: 120, ttl: 60_000 } })
  async list(@Request() req: Req, @Param('documentId', new ParseUUIDPipe()) documentId: string) {
    return { pastes: await this.pastes.list(documentId, req.user) };
  }

  @Patch('pastes/:pasteId/source')
  @Roles('student')
  addSource(
    @Request() req: Req,
    @Param('pasteId', new ParseUUIDPipe()) pasteId: string,
    @Body(new ZodValidationPipe(SourceBody)) dto: z.infer<typeof SourceBody>,
  ) {
    return this.pastes.addSource(pasteId, req.user, dto);
  }

  @Get('groups/:groupId/sources')
  @Throttle({ default: { limit: 120, ttl: 60_000 } })
  sources(@Request() req: Req, @Param('groupId', new ParseUUIDPipe()) groupId: string) {
    return this.pastes.sources(groupId, req.user);
  }

  @Post('groups/:groupId/sources')
  @Roles('student')
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  createSource(
    @Request() req: Req,
    @Param('groupId', new ParseUUIDPipe()) groupId: string,
    @Body(new ZodValidationPipe(SourceBody)) dto: z.infer<typeof SourceBody>,
  ) {
    return this.pastes.createSource(groupId, req.user, dto);
  }

  /** Stub for the optional browser extension (Prompt 14): a copy on a web page. */
  @Post('copy-events')
  @Roles('student')
  @Throttle({ default: { limit: 120, ttl: 60_000 } })
  copyEvent(
    @Request() req: Req,
    @Body(new ZodValidationPipe(CopyEvent)) dto: z.infer<typeof CopyEvent>,
  ) {
    return this.pastes.copyEvent(req.user, dto);
  }
}
