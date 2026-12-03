import { Module } from '@nestjs/common';
import { CollabConfigService } from './collab-config.service';
import { CollabController } from './collab.controller';
import { CollabAccessGuard, CollabEnabledGuard } from './collab.guards';

/**
 * Collaborative project course (docs/collab/CONTEXT.md). Self-contained:
 * registers no global guards, interceptors, listeners or schedules, so
 * importing it changes nothing for other courses (collab.module.spec.ts).
 */
@Module({
  controllers: [CollabController],
  providers: [CollabConfigService, CollabEnabledGuard, CollabAccessGuard],
  exports: [CollabConfigService],
})
export class CollabModule {}
