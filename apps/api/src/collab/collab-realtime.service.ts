import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../prisma';

/** Postgres channel apps/collab listens on (DESIGN.md D13). */
export const COLLAB_RT_CHANNEL = 'collab_rt';
/** pg_notify payloads must stay under 8000 bytes; above this only ids are sent. */
const MAX_PAYLOAD_BYTES = 7500;

export type RealtimeEvent =
  | { type: 'chat:new' | 'chat:update'; data: unknown; id: string }
  | { type: 'attachments:update'; data?: unknown; id?: string }
  | { type: 'comments:update'; data: { documentId: string }; id?: string }
  | { type: 'pastes:update'; data: { documentId?: string }; id?: string }
  | { type: 'documents:update'; data?: unknown; id?: string }
  | { type: 'probes:update'; data?: unknown; id?: string };

/**
 * Tells apps/collab that something changed in a group (DESIGN.md D13). The
 * API is the only writer of chat, attachments and comments (Prisma, guards,
 * rate limits); after a write it calls pg_notify, and apps/collab broadcasts
 * to the group's /collab/rt room. Best effort: if nobody listens, clients
 * still see the change on their next load or reconnect.
 */
@Injectable()
export class CollabRealtimeService {
  private readonly logger = new Logger(CollabRealtimeService.name);

  constructor(private readonly prisma: PrismaService) {}

  async publish(groupId: string, event: RealtimeEvent): Promise<void> {
    let payload = JSON.stringify({ g: groupId, t: event.type, id: event.id, d: event.data });
    if (Buffer.byteLength(payload) > MAX_PAYLOAD_BYTES) {
      // Too big for NOTIFY: clients fetch the item by id instead.
      payload = JSON.stringify({ g: groupId, t: event.type, id: event.id, fetch: true });
    }
    try {
      await this.prisma.$executeRaw`SELECT pg_notify(${COLLAB_RT_CHANNEL}, ${payload})`;
    } catch (err) {
      this.logger.warn(`collab realtime publish failed: ${(err as Error).message}`);
    }
  }
}
