import { Module } from '@nestjs/common';
import { RagModule } from '../rag/rag.module';
import { CollabAdminController } from './collab-admin.controller';
import { CollabDocsController } from './collab-docs.controller';
import { CollabDocsService } from './collab-docs.service';
import { CollabSubmissionsService } from './collab-submissions.service';
import { CollabPreviewService } from './collab-preview.service';
import { CollabChatController } from './collab-chat.controller';
import { CollabChatService } from './collab-chat.service';
import { CollabAttachmentsService } from './collab-attachments.service';
import { CollabCommentsService } from './collab-comments.service';
import { CollabRealtimeService } from './collab-realtime.service';
import { CollabAiController } from './collab-ai.controller';
import { CollabAiService } from './collab-ai.service';
import { CollabPasteController } from './collab-paste.controller';
import { CollabPasteService } from './collab-paste.service';
import { CollabAdminService } from './collab-admin.service';
import { CollabFlagsService } from './collab-flags.service';
import { CollabHomeService } from './collab-home.service';
import { CollabStaffGuard } from './collab-staff.guard';
import { CollabConfigService } from './collab-config.service';
import { CollabController } from './collab.controller';
import { CollabSensingService } from './collab-sensing.service';
import { CollabProbesController } from './collab-probes.controller';
import { CollabProbesService } from './collab-probes.service';
import { CollabDashboardService } from './collab-dashboard.service';
import { CollabAccessGuard, CollabEnabledGuard } from './collab.guards';

/**
 * Collaborative project course (docs/collab/CONTEXT.md). Self-contained:
 * registers no global guards, interceptors, listeners or schedules, so
 * importing it changes nothing for other courses (collab.spec.ts).
 */
@Module({
  // RagModule for MalwareScanService (uploads) and LlmService (the AI assistant); Prisma and Blob are global.
  imports: [RagModule],
  controllers: [
    CollabController,
    CollabAdminController,
    CollabDocsController,
    CollabChatController,
    CollabAiController,
    CollabPasteController,
    CollabProbesController,
  ],
  providers: [
    CollabConfigService,
    CollabFlagsService,
    CollabAdminService,
    CollabHomeService,
    CollabDocsService,
    CollabSubmissionsService,
    CollabPreviewService,
    CollabRealtimeService,
    CollabProbesService,
    CollabDashboardService,
    CollabChatService,
    CollabAttachmentsService,
    CollabCommentsService,
    CollabAiService,
    CollabPasteService,
    CollabSensingService,
    CollabEnabledGuard,
    CollabAccessGuard,
    CollabStaffGuard,
  ],
  exports: [CollabConfigService, CollabFlagsService],
})
export class CollabModule {}
