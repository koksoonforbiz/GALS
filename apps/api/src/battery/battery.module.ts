import { Module } from '@nestjs/common';
import { CourseGatesModule } from '../course-gates';
import { BatteryAssignmentService } from './assignment.service';
import { BatteryAdministrationService } from './administration.service';

/**
 * KC-tagged pre/post battery (docs/assessment/IMPLEMENTATION_PLAN.md).
 * Phase 2: assignment and administration services; routes come in Phase 3.
 */
@Module({
  imports: [CourseGatesModule],
  providers: [BatteryAssignmentService, BatteryAdministrationService],
  exports: [BatteryAssignmentService, BatteryAdministrationService],
})
export class BatteryModule {}
