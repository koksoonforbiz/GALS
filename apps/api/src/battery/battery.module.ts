import { Module } from '@nestjs/common';
import { CourseGatesModule } from '../course-gates';
import { ActivityLogModule } from '../activity-log/activity-log.module';
import { BatteryPlayerService } from './player.service';
import { BatteryController } from './battery.controller';
import { BatteryLockGuard } from './lock';
import { BatteryAssignmentService } from './assignment.service';
import { BatteryAdministrationService } from './administration.service';

/**
 * KC-tagged pre/post battery (docs/assessment/IMPLEMENTATION_PLAN.md).
 * Student routes /api/battery (Phase 3); staff routes come in Phases 4-5.
 */
@Module({
  imports: [CourseGatesModule, ActivityLogModule],
  controllers: [BatteryController],
  providers: [
    BatteryAssignmentService,
    BatteryAdministrationService,
    BatteryPlayerService,
    BatteryLockGuard,
  ],
  exports: [BatteryAssignmentService, BatteryAdministrationService, BatteryLockGuard],
})
export class BatteryModule {}
