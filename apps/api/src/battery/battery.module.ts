import { Module } from '@nestjs/common';
import { CourseGatesModule } from '../course-gates';
import { ActivityLogModule } from '../activity-log/activity-log.module';
import { BatteryPlayerService } from './player.service';
import { BatteryController } from './battery.controller';
import { BatteryAdminController } from './battery-admin.controller';
import { BatteryRatingService } from './rating.service';
import { BatteryLockGuard } from './lock';
import { BatteryAssignmentService } from './assignment.service';
import { BatteryAdministrationService } from './administration.service';

/**
 * KC-tagged pre/post battery (docs/assessment/IMPLEMENTATION_PLAN.md).
 * Student routes /api/battery (Phase 3); staff routes /api/battery-admin
 * (Phase 4: FIX rating, adjudication, agreement; Phase 5: exports).
 */
@Module({
  imports: [CourseGatesModule, ActivityLogModule],
  controllers: [BatteryController, BatteryAdminController],
  providers: [
    BatteryAssignmentService,
    BatteryAdministrationService,
    BatteryPlayerService,
    BatteryRatingService,
    BatteryLockGuard,
  ],
  exports: [BatteryAssignmentService, BatteryAdministrationService, BatteryLockGuard],
})
export class BatteryModule {}
