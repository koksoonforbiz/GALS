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
import { requestDoor } from '../common/door/door.decorator';
import { CollabEnabledGuard } from './collab.guards';
import { CollabDocsService } from './collab-docs.service';

interface Req {
  user: { id: string; role: string };
  headers: Record<string, unknown>;
}

const CreateDocument = z.object({
  title: z.string().trim().min(1).max(200),
  kind: z.enum(['proposal', 'analysis', 'report', 'other']).optional(),
});

/**
 * Shared documents (/api/collab/groups/:groupId/documents, /api/collab/documents/*).
 * Two-door: PUBLIC (students who are members of the group). Staff read the
 * same data on the private door; their tickets are read-only and refused on
 * the public door.
 */
@Controller('collab')
@UseGuards(CollabEnabledGuard, JwtAuthGuard, RolesGuard)
@Roles('student', 'teacher', 'admin')
export class CollabDocsController {
  constructor(private readonly docs: CollabDocsService) {}

  @Get('groups/:groupId/documents')
  async list(@Request() req: Req, @Param('groupId', new ParseUUIDPipe()) groupId: string) {
    const { access } = await this.docs.groupAccess(groupId, req.user);
    return { access, documents: await this.docs.listDocuments(groupId) };
  }

  @Post('groups/:groupId/documents')
  @Roles('student')
  async create(
    @Request() req: Req,
    @Param('groupId', new ParseUUIDPipe()) groupId: string,
    @Body(new ZodValidationPipe(CreateDocument)) dto: z.infer<typeof CreateDocument>,
  ) {
    await this.docs.groupAccess(groupId, req.user);
    return this.docs.createDocument(groupId, req.user, dto);
  }

  @Post('documents/:documentId/ticket')
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  ticket(
    @Request() req: Req,
    @Param('documentId', new ParseUUIDPipe()) documentId: string,
    @Headers('x-session-id') sessionId?: string,
  ) {
    const sid = sessionId && /^[0-9a-f-]{36}$/i.test(sessionId) ? sessionId : undefined;
    return this.docs.issueTicket(documentId, req.user, {
      door: requestDoor(req.headers),
      sessionId: sid,
    });
  }

  @Get('documents/:documentId/state')
  async state(@Request() req: Req, @Param('documentId', new ParseUUIDPipe()) documentId: string) {
    await this.docs.documentAccess(documentId, req.user);
    return this.docs.currentState(documentId);
  }

  @Get('documents/:documentId/versions')
  async versions(
    @Request() req: Req,
    @Param('documentId', new ParseUUIDPipe()) documentId: string,
  ) {
    await this.docs.documentAccess(documentId, req.user);
    return { versions: await this.docs.listVersions(documentId) };
  }

  @Get('documents/:documentId/versions/:snapshotId')
  async version(
    @Request() req: Req,
    @Param('documentId', new ParseUUIDPipe()) documentId: string,
    @Param('snapshotId', new ParseUUIDPipe()) snapshotId: string,
  ) {
    await this.docs.documentAccess(documentId, req.user);
    return this.docs.version(documentId, snapshotId);
  }

  @Get('documents/:documentId/authors')
  async authors(@Request() req: Req, @Param('documentId', new ParseUUIDPipe()) documentId: string) {
    await this.docs.documentAccess(documentId, req.user);
    return { authors: await this.docs.authors(documentId) };
  }
}
