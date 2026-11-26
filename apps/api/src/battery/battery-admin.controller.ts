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
import { batteryFixScoreSchema, type BatteryFixScoreRequest, type UserRole } from '@ats/shared';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RolesGuard } from '../auth/roles.guard';
import { Roles } from '../auth/roles.decorator';
import { ZodValidationPipe } from '../common';
import { BatteryRatingService } from './rating.service';

interface RequestUser {
  id: string;
  role: UserRole;
}

// Two-door: staff only (@Roles('teacher','admin')) → private; not allowlisted
// (`location ^~ /api/battery-admin/ { return 404; }`), and "battery-admin" is
// a forbidden string in the student bundle. Course owner or admin; staff named
// as raters for the course may rate (not adjudicate or see agreement).
@Controller('battery-admin')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('teacher', 'admin')
export class BatteryAdminController {
  constructor(private readonly rating: BatteryRatingService) {}

  /** The next blinded FIX response for this rater. */
  @Get('courses/:courseId/rating/next')
  next(@Request() req: { user: RequestUser }, @Param('courseId', ParseUUIDPipe) courseId: string) {
    return this.rating.next(req.user, courseId);
  }

  /** One blinded response (to correct a score). */
  @Get('rating/:responseId')
  item(
    @Request() req: { user: RequestUser },
    @Param('responseId', ParseUUIDPipe) responseId: string,
  ) {
    return this.rating.item(req.user, responseId);
  }

  @Post('rating/:responseId')
  rate(
    @Request() req: { user: RequestUser },
    @Param('responseId', ParseUUIDPipe) responseId: string,
    @Body(new ZodValidationPipe(batteryFixScoreSchema)) body: BatteryFixScoreRequest,
  ) {
    return this.rating.rate(req.user, responseId, body);
  }

  @Get('courses/:courseId/adjudication')
  disagreements(
    @Request() req: { user: RequestUser },
    @Param('courseId', ParseUUIDPipe) courseId: string,
  ) {
    return this.rating.disagreements(req.user, courseId);
  }

  @Post('adjudication/:responseId')
  adjudicate(
    @Request() req: { user: RequestUser },
    @Param('responseId', ParseUUIDPipe) responseId: string,
    @Body(new ZodValidationPipe(batteryFixScoreSchema)) body: BatteryFixScoreRequest,
  ) {
    return this.rating.adjudicate(req.user, responseId, body);
  }

  @Get('courses/:courseId/agreement')
  agreement(
    @Request() req: { user: RequestUser },
    @Param('courseId', ParseUUIDPipe) courseId: string,
  ) {
    return this.rating.agreement(req.user, courseId);
  }
}
