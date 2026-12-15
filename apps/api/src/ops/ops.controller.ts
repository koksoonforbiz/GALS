import { Controller, Get, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RolesGuard } from '../auth/roles.guard';
import { Roles } from '../auth/roles.decorator';
import { PrivateDoor } from '../common/door/door.decorator';
import { OpsService } from './ops.service';

/** Operations status for the staff portal. Staff door only. */
@Controller('ops')
@PrivateDoor()
@UseGuards(JwtAuthGuard, RolesGuard)
export class OpsController {
  constructor(private readonly ops: OpsService) {}

  /** When the server was last backed up; drives the staff reminder banner. */
  @Get('backup-status')
  @Roles('teacher', 'admin')
  backupStatus() {
    return this.ops.backupStatus();
  }
}
