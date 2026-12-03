import { Controller, Get, Param, ParseUUIDPipe, UseGuards } from '@nestjs/common';
import { JwtAuthGuard, RolesGuard, Roles } from '../auth';
import { PublicDoor } from '../common/door/door.decorator';
import { CollabAccessGuard, CollabEnabledGuard } from './collab.guards';

/**
 * Collaborative project course, student routes (/api/collab/*).
 * Two-door: PUBLIC (students). Staff routes will live under
 * /api/collab/admin/* and are private (denied on the student door by nginx).
 * docs/two-door/api-classification.md, "Collaborative project course".
 */
@Controller('collab')
@UseGuards(CollabEnabledGuard)
export class CollabController {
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
}
