import {
  Body,
  Controller,
  Get,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Request,
  Res,
  UseGuards,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { Response } from 'express';
import { batteryFixScoreSchema, type BatteryFixScoreRequest, type UserRole } from '@ats/shared';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RolesGuard } from '../auth/roles.guard';
import { Roles } from '../auth/roles.decorator';
import { ZodValidationPipe } from '../common';
import { BatteryRatingService } from './rating.service';
import { BATTERY_EXPORTS, BatteryExportsService, type BatteryExport } from './exports.service';

interface RequestUser {
  id: string;
  role: UserRole;
}

// Two-door: staff only (@Roles('teacher','admin')) → private; not allowlisted
// (`location ^~ /api/battery-admin/ { return 404; }`), and "battery-admin" is
// a forbidden string in the student bundle. Course owner or admin; staff named
// as raters for the course may rate (not adjudicate, see agreement or export).
@Controller('battery-admin')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('teacher', 'admin')
export class BatteryAdminController {
  constructor(
    private readonly rating: BatteryRatingService,
    private readonly exports: BatteryExportsService,
  ) {}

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

  /** Research CSVs (pseudonymised): responses, qmatrix, assignments, kcmap, edges, evidence. */
  @Get('courses/:courseId/export/:file')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  async export(
    @Request() req: { user: RequestUser },
    @Param('courseId', ParseUUIDPipe) courseId: string,
    @Param('file') file: string,
    @Res() res: Response,
  ) {
    const kind = file.replace(/\.csv$/, '') as BatteryExport;
    if (!file.endsWith('.csv') || !BATTERY_EXPORTS.includes(kind))
      throw new NotFoundException('Not found');
    const body = await this.exports.csv(req.user, courseId, kind);
    res
      .status(200)
      .setHeader('Content-Type', 'text/csv; charset=utf-8')
      .setHeader('Content-Disposition', `attachment; filename="battery_${kind}.csv"`)
      .send(body);
  }
}
