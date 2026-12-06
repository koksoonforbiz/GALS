import {
  Body,
  Controller,
  Delete,
  Get,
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
import { CollabAdminService, type UploadedFile as CollabUpload } from './collab-admin.service';
import { COLLAB_FLAGS, CollabFlagsService, type CollabFlag } from './collab-flags.service';
import { CollabEnabledGuard } from './collab.guards';
import { CollabStaffGuard } from './collab-staff.guard';
import { CollabChatService } from './collab-chat.service';
import { CollabAttachmentsService } from './collab-attachments.service';
import { CollabAiService } from './collab-ai.service';
import { CollabSensingService } from './collab-sensing.service';
import { CollabProbesService } from './collab-probes.service';
import { CollabDashboardService } from './collab-dashboard.service';

interface StaffReq {
  user: { id: string; role: string };
  collabCourseId: string;
}

const title = z.string().trim().min(1).max(200);
const RemoveContent = z.object({ reason: z.string().trim().min(3).max(500) });
const Settings = z
  .object({
    aiDailyCap: z.number().int().min(1).max(1000).nullable().optional(),
    webcamKbps: z
      .union([z.literal(400), z.literal(800)])
      .nullable()
      .optional(),
    snapshotMode: z.enum(['default', 'lean']).nullable().optional(),
  })
  .refine((v) => Object.keys(v).length > 0, 'Nothing to change');
const DashboardRange = z.object({
  from: z.string().datetime().optional(),
  to: z.string().datetime().optional(),
});
const CreateCourse = z.object({ title, description: z.string().max(5000).optional() });
const SetFlag = z.object({
  flag: z.enum(COLLAB_FLAGS as [CollabFlag, ...CollabFlag[]]),
  enabled: z.boolean(),
});
const CreateProject = z.object({ title, topic: z.string().max(200).optional() });
const UpdateProject = z.object({
  title: title.optional(),
  topic: z.string().max(200).nullable().optional(),
  briefHtml: z.string().max(200_000).nullable().optional(),
  archived: z.boolean().optional(),
});
const CreateMilestone = z.object({
  title,
  description: z.string().max(5000).optional(),
  dueAt: z.string().datetime().nullable().optional(),
});
const UpdateMilestone = z.object({
  title: title.optional(),
  description: z.string().max(5000).nullable().optional(),
  dueAt: z.string().datetime().nullable().optional(),
  archived: z.boolean().optional(),
});
const AddLink = z.object({
  title,
  url: z
    .string()
    .url()
    .max(2000)
    .refine((u) => /^https?:\/\//i.test(u), 'http or https only'),
});
const CreateGroup = z.object({ name: title });
const UpdateGroup = z.object({ name: title.optional(), archived: z.boolean().optional() });
const AddMember = z.object({ userId: z.string().uuid() });

/**
 * Collaborative project course, staff routes (/api/collab/admin/*).
 * Two-door: PRIVATE (teacher, admin); nginx answers 404 for /api/collab/admin/
 * on the student door. 404 for every route while COLLAB_ENABLED is off and
 * for courses that are not collab (CollabStaffGuard).
 */
@Controller('collab/admin')
@UseGuards(CollabEnabledGuard, JwtAuthGuard, RolesGuard)
@Roles('teacher', 'admin')
export class CollabAdminController {
  constructor(
    private readonly admin: CollabAdminService,
    private readonly flags: CollabFlagsService,
    private readonly chat: CollabChatService,
    private readonly attachments: CollabAttachmentsService,
    private readonly ai: CollabAiService,
    private readonly sensing: CollabSensingService,
    private readonly probes: CollabProbesService,
    private readonly dashboards: CollabDashboardService,
  ) {}

  @Post('courses')
  createCourse(
    @Request() req: StaffReq,
    @Body(new ZodValidationPipe(CreateCourse)) dto: z.infer<typeof CreateCourse>,
  ) {
    return this.admin.createCourse(req.user, dto);
  }

  @Get('courses/:courseId')
  @UseGuards(CollabStaffGuard)
  overview(@Param('courseId', new ParseUUIDPipe()) courseId: string) {
    return this.admin.overview(courseId);
  }

  @Get('courses/:courseId/groups-overview')
  @UseGuards(CollabStaffGuard)
  groupsOverview(@Param('courseId', new ParseUUIDPipe()) courseId: string) {
    return this.admin.groupsOverview(courseId);
  }

  @Patch('courses/:courseId/flags')
  @UseGuards(CollabStaffGuard)
  async setFlag(
    @Request() req: StaffReq,
    @Param('courseId', new ParseUUIDPipe()) courseId: string,
    @Body(new ZodValidationPipe(SetFlag)) dto: z.infer<typeof SetFlag>,
  ) {
    return { flags: await this.flags.set(courseId, dto.flag, dto.enabled, req.user.id) };
  }

  @Post('courses/:courseId/projects')
  @UseGuards(CollabStaffGuard)
  createProject(
    @Request() req: StaffReq,
    @Param('courseId', new ParseUUIDPipe()) courseId: string,
    @Body(new ZodValidationPipe(CreateProject)) dto: z.infer<typeof CreateProject>,
  ) {
    return this.admin.createProject(courseId, req.user, dto);
  }

  @Patch('projects/:projectId')
  @UseGuards(CollabStaffGuard)
  updateProject(
    @Param('projectId', new ParseUUIDPipe()) projectId: string,
    @Body(new ZodValidationPipe(UpdateProject)) dto: z.infer<typeof UpdateProject>,
  ) {
    return this.admin.updateProject(projectId, dto);
  }

  @Post('projects/:projectId/milestones')
  @UseGuards(CollabStaffGuard)
  createMilestone(
    @Param('projectId', new ParseUUIDPipe()) projectId: string,
    @Body(new ZodValidationPipe(CreateMilestone)) dto: z.infer<typeof CreateMilestone>,
  ) {
    return this.admin.createMilestone(projectId, dto);
  }

  @Patch('milestones/:milestoneId')
  @UseGuards(CollabStaffGuard)
  updateMilestone(
    @Param('milestoneId', new ParseUUIDPipe()) milestoneId: string,
    @Body(new ZodValidationPipe(UpdateMilestone)) dto: z.infer<typeof UpdateMilestone>,
  ) {
    return this.admin.updateMilestone(milestoneId, dto);
  }

  @Post('projects/:projectId/resources')
  @UseGuards(CollabStaffGuard)
  @Throttle({ default: { limit: 20, ttl: 600_000 } })
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 100 * 1024 * 1024 } }))
  uploadResource(
    @Request() req: StaffReq,
    @Param('projectId', new ParseUUIDPipe()) projectId: string,
    @UploadedFile() file: CollabUpload | undefined,
    @Body() body: { title?: string },
  ) {
    return this.admin.uploadResource(req.collabCourseId, projectId, req.user, file, body?.title);
  }

  @Post('projects/:projectId/links')
  @UseGuards(CollabStaffGuard)
  addLink(
    @Request() req: StaffReq,
    @Param('projectId', new ParseUUIDPipe()) projectId: string,
    @Body(new ZodValidationPipe(AddLink)) dto: z.infer<typeof AddLink>,
  ) {
    return this.admin.addLink(projectId, req.user, dto);
  }

  @Delete('resources/:resourceId')
  @UseGuards(CollabStaffGuard)
  archiveResource(@Param('resourceId', new ParseUUIDPipe()) resourceId: string) {
    return this.admin.archiveResource(resourceId);
  }

  @Get('resources/:resourceId/download')
  @UseGuards(CollabStaffGuard)
  download(@Param('resourceId', new ParseUUIDPipe()) resourceId: string) {
    return this.admin.resourceDownloadUrl(resourceId);
  }

  @Post('projects/:projectId/groups')
  @UseGuards(CollabStaffGuard)
  createGroup(
    @Request() req: StaffReq,
    @Param('projectId', new ParseUUIDPipe()) projectId: string,
    @Body(new ZodValidationPipe(CreateGroup)) dto: z.infer<typeof CreateGroup>,
  ) {
    return this.admin.createGroup(projectId, req.user, dto);
  }

  @Patch('groups/:groupId')
  @UseGuards(CollabStaffGuard)
  updateGroup(
    @Param('groupId', new ParseUUIDPipe()) groupId: string,
    @Body(new ZodValidationPipe(UpdateGroup)) dto: z.infer<typeof UpdateGroup>,
  ) {
    return this.admin.updateGroup(groupId, dto);
  }

  @Post('groups/:groupId/members')
  @UseGuards(CollabStaffGuard)
  addMember(
    @Request() req: StaffReq,
    @Param('groupId', new ParseUUIDPipe()) groupId: string,
    @Body(new ZodValidationPipe(AddMember)) dto: z.infer<typeof AddMember>,
  ) {
    return this.admin.addMember(req.collabCourseId, groupId, req.user, dto.userId);
  }

  @Delete('groups/:groupId/members/:userId')
  @UseGuards(CollabStaffGuard)
  removeMember(
    @Request() req: StaffReq,
    @Param('groupId', new ParseUUIDPipe()) groupId: string,
    @Param('userId', new ParseUUIDPipe()) userId: string,
  ) {
    return this.admin.removeMember(groupId, req.user, userId);
  }

  /** On request (for example personal data shared by mistake): the text is erased, the row kept, a security event written. */
  @Post('groups/:groupId/messages/:messageId/remove')
  @UseGuards(CollabStaffGuard)
  removeMessage(
    @Request() req: StaffReq,
    @Param('groupId', new ParseUUIDPipe()) groupId: string,
    @Param('messageId', new ParseUUIDPipe()) messageId: string,
    @Body(new ZodValidationPipe(RemoveContent)) dto: z.infer<typeof RemoveContent>,
  ) {
    return this.chat.staffRemove(groupId, messageId, req.user, dto.reason);
  }

  /** On request: the stored file is deleted, the row kept, a security event written. */
  @Post('groups/:groupId/attachments/:attachmentId/remove')
  @UseGuards(CollabStaffGuard)
  removeAttachment(
    @Request() req: StaffReq,
    @Param('groupId', new ParseUUIDPipe()) groupId: string,
    @Param('attachmentId', new ParseUUIDPipe()) attachmentId: string,
    @Body(new ZodValidationPipe(RemoveContent)) dto: z.infer<typeof RemoveContent>,
  ) {
    return this.attachments.staffRemove(groupId, attachmentId, req.user, dto.reason);
  }

  /** Every member's private AI conversation in the group (staff door only). */
  @Get('groups/:groupId/ai-conversations')
  @UseGuards(CollabStaffGuard)
  async aiConversations(@Param('groupId', new ParseUUIDPipe()) groupId: string) {
    return { conversations: await this.ai.staffConversations(groupId) };
  }

  /** Group goals, meeting logs, reflections and peer ratings of the group (Prompt 10; staff door only). */
  @Get('groups/:groupId/self-reports')
  @UseGuards(CollabStaffGuard)
  selfReports(@Param('groupId', new ParseUUIDPipe()) groupId: string) {
    return this.probes.staffSelfReports(groupId);
  }

  /**
   * The group dashboard (PI request, 6 December 2026): contribution, thinking
   * process, action metrics and action sequences of every member, over an
   * optional time range (ISO dates). Computed on request, so rate limited.
   */
  @Get('groups/:groupId/dashboard')
  @UseGuards(CollabStaffGuard)
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  dashboard(
    @Param('groupId', new ParseUUIDPipe()) groupId: string,
    @Query(new ZodValidationPipe(DashboardRange)) q: z.infer<typeof DashboardRange>,
  ) {
    return this.dashboards.groupDashboard(groupId, {
      from: q.from ? new Date(q.from) : undefined,
      to: q.to ? new Date(q.to) : undefined,
    });
  }

  /**
   * Course settings: AI questions per student per day (null = no extra cap);
   * workspace webcam bitrate and replay snapshot mode (Prompt 9). Fields left
   * out stay as they are.
   */
  @Patch('courses/:courseId/settings')
  @UseGuards(CollabStaffGuard)
  async settings(
    @Param('courseId', new ParseUUIDPipe()) courseId: string,
    @Body(new ZodValidationPipe(Settings)) dto: z.infer<typeof Settings>,
  ) {
    const out: Record<string, unknown> = {};
    if (dto.aiDailyCap !== undefined)
      Object.assign(out, await this.ai.setDailyCap(courseId, dto.aiDailyCap));
    if (dto.webcamKbps !== undefined || dto.snapshotMode !== undefined)
      Object.assign(
        out,
        await this.sensing.setCaptureSettings(courseId, {
          webcamKbps: dto.webcamKbps,
          snapshotMode: dto.snapshotMode,
        }),
      );
    return out;
  }
}
