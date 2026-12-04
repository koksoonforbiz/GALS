import {
  Body,
  Controller,
  Get,
  Headers,
  Param,
  ParseUUIDPipe,
  Post,
  Request,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Response } from 'express';
import { Throttle } from '@nestjs/throttler';
import { z } from 'zod';
import { JwtAuthGuard, RolesGuard, Roles } from '../auth';
import { ZodValidationPipe } from '../common';
import { requestDoor } from '../common/door/door.decorator';
import { CollabEnabledGuard } from './collab.guards';
import { CollabDocsService } from './collab-docs.service';
import { CollabSubmissionsService } from './collab-submissions.service';
import { CollabPreviewService, TABLE_ROWS } from './collab-preview.service';
import { CollabRealtimeService } from './collab-realtime.service';

interface Req {
  user: { id: string; role: string };
  headers: Record<string, unknown>;
}

const Submit = z.object({ milestoneId: z.string().uuid(), documentId: z.string().uuid() });

const CreateDocument = z.object({
  title: z.string().trim().min(1).max(200),
  kind: z.enum(['proposal', 'analysis', 'report', 'other', 'sheet']).optional(),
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
  constructor(
    private readonly docs: CollabDocsService,
    private readonly submissions: CollabSubmissionsService,
    private readonly previews: CollabPreviewService,
    private readonly realtime: CollabRealtimeService,
  ) {}

  @Post('groups/:groupId/submissions')
  @Roles('student')
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  async submit(
    @Request() req: Req,
    @Param('groupId', new ParseUUIDPipe()) groupId: string,
    @Body(new ZodValidationPipe(Submit)) dto: z.infer<typeof Submit>,
  ) {
    const out = await this.submissions.submit(groupId, req.user, dto);
    // A submission can open peer ratings (Prompt 10): teammates' reminders update live.
    await this.realtime.publish(groupId, { type: 'probes:update', id: dto.milestoneId });
    return out;
  }

  @Get('groups/:groupId/submissions')
  async listSubmissions(
    @Request() req: Req,
    @Param('groupId', new ParseUUIDPipe()) groupId: string,
  ) {
    return { submissions: await this.submissions.list(groupId, req.user) };
  }

  /** The submission as an HTML file (download; no scripts can run). */
  @Get('submissions/:submissionId/html')
  async submissionHtml(
    @Request() req: Req,
    @Param('submissionId', new ParseUUIDPipe()) submissionId: string,
    @Res({ passthrough: true }) res: Response,
  ) {
    const { html, filename } = await this.submissions.html(submissionId, req.user);
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'");
    res.setHeader('X-Content-Type-Options', 'nosniff');
    return html;
  }

  /** A CSV or XLSX resource as a table to import into a group spreadsheet (up to 5,000 rows). */
  @Get('resources/:resourceId/table')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  table(@Request() req: Req, @Param('resourceId', new ParseUUIDPipe()) resourceId: string) {
    return this.previews.preview(resourceId, req.user, TABLE_ROWS);
  }

  /** First rows of a CSV or XLSX resource as a table. */
  @Get('resources/:resourceId/preview')
  preview(@Request() req: Req, @Param('resourceId', new ParseUUIDPipe()) resourceId: string) {
    return this.previews.preview(resourceId, req.user);
  }

  @Get('groups/:groupId/workspace')
  workspace(@Request() req: Req, @Param('groupId', new ParseUUIDPipe()) groupId: string) {
    return this.docs.workspace(groupId, req.user);
  }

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
    const doc = await this.docs.createDocument(groupId, req.user, dto);
    // Teammates' document tabs update without a page reload (best effort).
    await this.realtime.publish(groupId, { type: 'documents:update', id: doc.id });
    return doc;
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
