import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Request,
  UseGuards,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { z } from 'zod';
import { ZodValidationPipe } from '../common';
import { JwtAuthGuard, RolesGuard, Roles } from '../auth';
import { CollabEnabledGuard } from './collab.guards';
import { CollabProbesService, MEETING_HOW } from './collab-probes.service';

type Req = { user: { id: string; role: string } };

const SessionOnly = z.object({ sessionId: z.string().uuid().optional() });
const Goal = z.object({
  goal: z.string().trim().min(1).max(300),
  sessionId: z.string().uuid().optional(),
});
const Meeting = z.object({
  sessionId: z.string().uuid(),
  met: z.boolean(),
  how: z.enum(MEETING_HOW).nullable().optional(),
  minutes: z.number().int().min(0).max(1440).nullable().optional(),
  decided: z.string().max(1000).nullable().optional(),
});
const Reflection = z.object({
  milestoneId: z.string().uuid(),
  wentWell: z.string().max(2000).nullable().optional(),
  change: z.string().max(2000).nullable().optional(),
  sessionId: z.string().uuid().optional(),
});
const Score = z.number().int().min(1).max(5);
const PeerRatings = z.object({
  milestoneId: z.string().uuid(),
  ratings: z
    .array(
      z.object({
        rateeId: z.string().uuid(),
        contribution: Score,
        quality: Score,
        communication: Score,
        reliability: Score,
        comment: z.string().max(1000).nullable().optional(),
      }),
    )
    .min(1)
    .max(12),
});

/**
 * Group pop-ups, meeting log and peer ratings (Prompt 10). Two-door: PUBLIC
 * (students write; staff may read the goal). Staff read everything through
 * /api/collab/admin/groups/:groupId/self-reports (private door).
 */
@Controller('collab')
@UseGuards(CollabEnabledGuard, JwtAuthGuard, RolesGuard)
export class CollabProbesController {
  constructor(private readonly probes: CollabProbesService) {}

  /** This week's group goal and which pop-ups are due for this student and session. */
  @Get('groups/:groupId/prompts')
  @Roles('student', 'teacher', 'admin')
  state(
    @Request() req: Req,
    @Param('groupId', new ParseUUIDPipe()) groupId: string,
    @Query('sessionId') sessionId?: string,
  ) {
    const sid = sessionId && z.string().uuid().safeParse(sessionId).success ? sessionId : undefined;
    return this.probes.state(groupId, req.user, sid);
  }

  @Post('groups/:groupId/goal/ask')
  @Roles('student')
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  claimGoal(
    @Request() req: Req,
    @Param('groupId', new ParseUUIDPipe()) groupId: string,
    @Body(new ZodValidationPipe(SessionOnly)) dto: z.infer<typeof SessionOnly>,
  ) {
    return this.probes.claimGoalAsk(groupId, req.user, dto.sessionId);
  }

  @Post('groups/:groupId/goal')
  @Roles('student')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  setGoal(
    @Request() req: Req,
    @Param('groupId', new ParseUUIDPipe()) groupId: string,
    @Body(new ZodValidationPipe(Goal)) dto: z.infer<typeof Goal>,
  ) {
    return this.probes.setGoal(groupId, req.user, dto.goal, dto.sessionId);
  }

  @Post('groups/:groupId/meeting-log')
  @Roles('student')
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  meeting(
    @Request() req: Req,
    @Param('groupId', new ParseUUIDPipe()) groupId: string,
    @Body(new ZodValidationPipe(Meeting)) dto: z.infer<typeof Meeting>,
  ) {
    return this.probes.logMeeting(groupId, req.user, dto);
  }

  @Post('groups/:groupId/reflection')
  @Roles('student')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  reflection(
    @Request() req: Req,
    @Param('groupId', new ParseUUIDPipe()) groupId: string,
    @Body(new ZodValidationPipe(Reflection)) dto: z.infer<typeof Reflection>,
  ) {
    return this.probes.reflect(groupId, req.user, dto);
  }

  @Post('groups/:groupId/peer-ratings')
  @Roles('student')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  peerRatings(
    @Request() req: Req,
    @Param('groupId', new ParseUUIDPipe()) groupId: string,
    @Body(new ZodValidationPipe(PeerRatings)) dto: z.infer<typeof PeerRatings>,
  ) {
    return this.probes.ratePeers(groupId, req.user, dto.milestoneId, dto.ratings);
  }
}
