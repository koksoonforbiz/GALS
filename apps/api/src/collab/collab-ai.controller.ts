import {
  Body,
  Controller,
  Get,
  Headers,
  Param,
  ParseUUIDPipe,
  Post,
  Request,
  UseGuards,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { z } from 'zod';
import { JwtAuthGuard, RolesGuard, Roles } from '../auth';
import { ZodValidationPipe } from '../common';
import { CollabEnabledGuard } from './collab.guards';
import { CollabAiService } from './collab-ai.service';

interface Req {
  user: { id: string; role: string };
}

const Ask = z.object({
  question: z.string().trim().min(1).max(4000),
  documentId: z.string().uuid().optional(),
  resourceIds: z.array(z.string().uuid()).max(20).optional(),
});
const Link = z.object({
  aiMessageId: z.string().uuid(),
  method: z.enum(['insert', 'share']),
  documentId: z.string().uuid().optional(),
  positionRel: z.string().max(2000).optional(),
  chatMessageId: z.string().uuid().optional(),
});
const PasteMatch = z.object({
  documentId: z.string().uuid(),
  text: z.string().min(1).max(50_000),
  positionRel: z.string().max(2000).optional(),
});

/**
 * The student's private AI assistant (Prompt 7). PUBLIC door, students only:
 * every route works on the caller's own conversation, so a teammate can never
 * read another member's chat. Staff read conversations on the private door
 * (CollabAdminController).
 */
@Controller('collab')
@UseGuards(CollabEnabledGuard, JwtAuthGuard, RolesGuard)
@Roles('student')
export class CollabAiController {
  constructor(private readonly ai: CollabAiService) {}

  @Get('groups/:groupId/ai')
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  list(@Request() req: Req, @Param('groupId', new ParseUUIDPipe()) groupId: string) {
    return this.ai.list(groupId, req.user);
  }

  @Post('groups/:groupId/ai/messages')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  ask(
    @Request() req: Req,
    @Param('groupId', new ParseUUIDPipe()) groupId: string,
    @Body(new ZodValidationPipe(Ask)) dto: z.infer<typeof Ask>,
    @Headers('x-session-id') sessionId?: string,
  ) {
    const sid = sessionId && /^[0-9a-f-]{36}$/i.test(sessionId) ? sessionId : undefined;
    return this.ai.ask(groupId, req.user, { ...dto, sessionId: sid });
  }

  @Post('ai/links')
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  link(@Request() req: Req, @Body(new ZodValidationPipe(Link)) dto: z.infer<typeof Link>) {
    return this.ai.link(req.user, dto);
  }

  @Post('groups/:groupId/ai/paste-match')
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  pasteMatch(
    @Request() req: Req,
    @Param('groupId', new ParseUUIDPipe()) groupId: string,
    @Body(new ZodValidationPipe(PasteMatch)) dto: z.infer<typeof PasteMatch>,
  ) {
    return this.ai.pasteMatch(groupId, req.user, dto);
  }
}
