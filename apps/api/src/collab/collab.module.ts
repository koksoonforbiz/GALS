import { Module } from '@nestjs/common';
import { RagModule } from '../rag/rag.module';
import { CollabAdminController } from './collab-admin.controller';
import { CollabAdminService } from './collab-admin.service';
import { CollabFlagsService } from './collab-flags.service';
import { CollabHomeService } from './collab-home.service';
import { CollabStaffGuard } from './collab-staff.guard';
import { CollabConfigService } from './collab-config.service';
import { CollabController } from './collab.controller';
import { CollabAccessGuard, CollabEnabledGuard } from './collab.guards';

/**
 * Collaborative project course (docs/collab/CONTEXT.md). Self-contained:
 * registers no global guards, interceptors, listeners or schedules, so
 * importing it changes nothing for other courses (collab.spec.ts).
 */
@Module({
  // RagModule only for MalwareScanService (resource uploads); Prisma and Blob are global.
  imports: [RagModule],
  controllers: [CollabController, CollabAdminController],
  providers: [
    CollabConfigService,
    CollabFlagsService,
    CollabAdminService,
    CollabHomeService,
    CollabEnabledGuard,
    CollabAccessGuard,
    CollabStaffGuard,
  ],
  exports: [CollabConfigService, CollabFlagsService],
})
export class CollabModule {}
