import { Controller, Get, Post, Patch, Body, Param, UseGuards, Request } from '@nestjs/common';
import { AttemptsService } from './attempts.service';
import { JwtAuthGuard, RolesGuard, Roles } from '../auth';
import { ZodValidationPipe, SessionId, PublicDoor } from '../common';
import {
  CreateAttemptSchema,
  UpdateAttemptSchema,
  SubmitAttemptSchema,
  ManualGradeSchema,
} from '@ats/shared';
import type {
  CreateAttempt,
  UpdateAttempt,
  SubmitAttempt,
  ManualGrade,
  UserRole,
} from '@ats/shared';

interface RequestUser {
  id: string;
  role: UserRole;
}

@Controller('attempts')
@UseGuards(JwtAuthGuard, RolesGuard)
export class AttemptsController {
  constructor(private readonly attemptsService: AttemptsService) {}

  @Post()
  @Roles('student')
  create(
    @Request() req: { user: RequestUser },
    @Body(new ZodValidationPipe(CreateAttemptSchema)) dto: CreateAttempt,
    @SessionId() sessionId?: string,
  ) {
    return this.attemptsService.create(req.user.id, dto, sessionId);
  }

  @Get()
  @Roles('teacher', 'admin')
  findAll() {
    return this.attemptsService.findAll();
  }

  @Get('my')
  @Roles('student')
  findByStudent(@Request() req: { user: RequestUser }) {
    return this.attemptsService.findByStudent(req.user.id);
  }

  @Get('review')
  @Roles('teacher', 'admin')
  findForReview(@Request() req: { user: RequestUser }) {
    return this.attemptsService.findForReview(req.user.id);
  }

  @Get(':id')
  // Two-door: a student reads their own attempt (BOTH) — see docs/two-door/api-classification.md.
  @PublicDoor()
  findOne(@Request() req: { user: RequestUser }, @Param('id') id: string) {
    return this.attemptsService.findOneFor(id, req.user);
  }

  @Patch(':id')
  @Roles('student')
  update(
    @Request() req: { user: RequestUser },
    @Param('id') id: string,
    @Body(new ZodValidationPipe(UpdateAttemptSchema)) dto: UpdateAttempt,
  ) {
    return this.attemptsService.update(id, req.user.id, dto);
  }

  @Post(':id/submit')
  @Roles('student')
  submit(
    @Request() req: { user: RequestUser },
    @Param('id') id: string,
    @Body(new ZodValidationPipe(SubmitAttemptSchema)) dto: SubmitAttempt,
    @SessionId() sessionId?: string,
  ) {
    return this.attemptsService.submit(id, req.user.id, dto, sessionId);
  }

  @Post(':id/grade')
  @Roles('teacher', 'admin')
  manualGrade(
    @Request() req: { user: RequestUser },
    @Param('id') id: string,
    @Body(new ZodValidationPipe(ManualGradeSchema)) dto: ManualGrade,
  ) {
    return this.attemptsService.manualGrade(id, req.user.id, dto);
  }
}
