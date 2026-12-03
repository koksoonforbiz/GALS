import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Request,
  UseGuards,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { z } from 'zod';
import { ZodValidationPipe } from '../common';
import { JwtAuthGuard, RolesGuard, Roles } from '../auth';
import { PublicDoor } from '../common/door/door.decorator';
import { CollabAccessGuard, CollabEnabledGuard } from './collab.guards';
import { CollabHomeService } from './collab-home.service';
import { CollabSensingService } from './collab-sensing.service';

const SessionLink = z.object({ sessionId: z.string().uuid() });

/**
 * Collaborative project course, student routes (/api/collab/*).
 * Two-door: PUBLIC (students). Staff routes will live under
 * /api/collab/admin/* and are private (denied on the student door by nginx).
 * docs/two-door/api-classification.md, "Collaborative project course".
 */
@Controller('collab')
@UseGuards(CollabEnabledGuard)
export class CollabController {
  constructor(
    private readonly home: CollabHomeService,
    private readonly sensing: CollabSensingService,
  ) {}

  /** Only `{ enabled: true }`; 404 while the switch is off (the web reads that as off). */
  @Get('health')
  @PublicDoor()
  health() {
    return { enabled: true };
  }

  /** Whether a course is a collab course for this user; 404 when it is not. */
  @Get('courses/:courseId/context')
  @UseGuards(JwtAuthGuard, RolesGuard, CollabAccessGuard)
  @Roles('student', 'teacher', 'admin')
  context(@Param('courseId', new ParseUUIDPipe()) courseId: string) {
    return { courseId, collab: true };
  }

  /** Course home: brief, milestones, resources and the student's group (null while not in one). */
  @Get('courses/:courseId/home')
  @UseGuards(JwtAuthGuard, RolesGuard, CollabAccessGuard)
  @Roles('student', 'teacher', 'admin')
  courseHome(
    @Request() req: { user: { id: string; role: string } },
    @Param('courseId', new ParseUUIDPipe()) courseId: string,
  ) {
    return this.home.home(courseId, req.user);
  }

  /**
   * Workspace capture settings (Prompt 9): webcam bitrate and replay snapshot
   * mode. Defaults (null, 'default') mean today's values.
   */
  @Get('courses/:courseId/capture')
  @UseGuards(JwtAuthGuard, RolesGuard, CollabAccessGuard)
  @Roles('student', 'teacher', 'admin')
  capture(@Param('courseId', new ParseUUIDPipe()) courseId: string) {
    return this.sensing.captureSettings(courseId);
  }

  /** Joins the student's current session to the group (exports join sessions to group data). */
  @Post('groups/:groupId/session-link')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('student')
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  sessionLink(
    @Request() req: { user: { id: string; role: string } },
    @Param('groupId', new ParseUUIDPipe()) groupId: string,
    @Body(new ZodValidationPipe(SessionLink)) dto: z.infer<typeof SessionLink>,
  ) {
    return this.sensing.linkSession(groupId, req.user, dto.sessionId);
  }

  /** Short-lived download link; students only while in a group of that project. */
  @Get('resources/:resourceId/download')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('student', 'teacher', 'admin')
  resourceDownload(
    @Request() req: { user: { id: string; role: string } },
    @Param('resourceId', new ParseUUIDPipe()) resourceId: string,
  ) {
    return this.home.resourceDownload(resourceId, req.user);
  }
}
