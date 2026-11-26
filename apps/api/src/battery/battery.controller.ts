import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Request,
  UseGuards,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import {
  batteryDeclarationSchema,
  batterySaveSchema,
  batteryStartSchema,
  batterySubmitSchema,
  type BatteryDeclarationRequest,
  type BatterySaveRequest,
  type BatteryStartRequest,
  type BatterySubmitRequest,
  type UserRole,
} from '@ats/shared';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RolesGuard } from '../auth/roles.guard';
import { Roles } from '../auth/roles.decorator';
import { SessionId, ZodValidationPipe } from '../common';
import { BatteryAdministrationService } from './administration.service';
import { BatteryPlayerService } from './player.service';

interface RequestUser {
  id: string;
  role: UserRole;
}

// Two-door: student-only (@Roles('student')) → PUBLIC; nginx allowlist
// /api/battery/ (never /api/battery-admin/). Never returns keys, rubrics,
// KC codes, scores or feedback.
@Controller('battery')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('student')
// Autosave on every answer change, per student; per-IP limits are shared
// by a lab behind one NAT address (as KnowledgeTestsController).
@Throttle({ default: { limit: 1200, ttl: 60_000 } })
export class BatteryController {
  constructor(
    private readonly admin: BatteryAdministrationService,
    private readonly player: BatteryPlayerService,
  ) {}

  /** Whether an occasion is open (the web app pauses help and course pages). */
  @Get('lock')
  lock(@Request() req: { user: RequestUser }) {
    return this.player.lock(req.user.id);
  }

  @Get('courses/:courseId/status')
  status(
    @Request() req: { user: RequestUser },
    @Param('courseId', ParseUUIDPipe) courseId: string,
  ) {
    return this.admin.status(req.user.id, courseId);
  }

  @Post('courses/:courseId/attempts')
  start(
    @Request() req: { user: RequestUser },
    @Param('courseId', ParseUUIDPipe) courseId: string,
    @Body(new ZodValidationPipe(batteryStartSchema)) body: BatteryStartRequest,
    @SessionId() sessionId?: string,
  ) {
    return this.admin.start(req.user.id, courseId, body.role, {
      age: body.age,
      studentSessionId: sessionId,
    });
  }

  @Patch('attempts/:attemptId/responses')
  save(
    @Request() req: { user: RequestUser },
    @Param('attemptId', ParseUUIDPipe) attemptId: string,
    @Body(new ZodValidationPipe(batterySaveSchema)) body: BatterySaveRequest,
  ) {
    return this.player.save(req.user.id, attemptId, body.responses);
  }

  @Post('attempts/:attemptId/declaration')
  declare(
    @Request() req: { user: RequestUser },
    @Param('attemptId', ParseUUIDPipe) attemptId: string,
    @Body(new ZodValidationPipe(batteryDeclarationSchema)) body: BatteryDeclarationRequest,
  ) {
    return this.player.declare(req.user.id, attemptId, body.declaration);
  }

  @Post('attempts/:attemptId/submit')
  submit(
    @Request() req: { user: RequestUser },
    @Param('attemptId', ParseUUIDPipe) attemptId: string,
    @Body(new ZodValidationPipe(batterySubmitSchema)) body: BatterySubmitRequest,
    @SessionId() sessionId?: string,
  ) {
    return this.player.submit(req.user.id, attemptId, body, sessionId);
  }
}
