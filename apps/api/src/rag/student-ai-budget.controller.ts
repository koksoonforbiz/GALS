import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Request,
  UseGuards,
} from '@nestjs/common';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { Roles } from '../auth/roles.decorator';
import { RolesGuard } from '../auth/roles.guard';
import { PrivateDoor } from '../common/door/door.decorator';
import { StudentAiBudgetService } from './student-ai-budget.service';

interface StaffRequest {
  user: { id: string; role: string };
}

/** Students' AI allowances and the alerts staff answer. Staff door only. */
@Controller('ai-spending')
@PrivateDoor()
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('teacher', 'admin')
export class StudentAiBudgetController {
  constructor(private readonly budget: StudentAiBudgetService) {}

  @Get('students')
  overview(@Request() req: StaffRequest) {
    return this.budget.overview(req.user);
  }

  @Get('alerts')
  alerts(@Request() req: StaffRequest) {
    return this.budget.openAlerts(req.user);
  }

  @Put('students/:studentId/limit')
  setLimit(
    @Request() req: StaffRequest,
    @Param('studentId', new ParseUUIDPipe()) studentId: string,
    @Body() body: { limitSgd?: unknown },
  ) {
    return this.budget.setLimit(req.user, studentId, body?.limitSgd);
  }

  @Post('alerts/:alertId/keep')
  keep(@Request() req: StaffRequest, @Param('alertId', new ParseUUIDPipe()) alertId: string) {
    return this.budget.keepLimit(req.user, alertId);
  }
}
