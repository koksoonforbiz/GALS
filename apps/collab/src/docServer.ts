/**
 * Shared documents over Hocuspocus (DESIGN.md section 4, /collab/doc).
 *
 *  - Authentication: only a collab ticket from the API (DESIGN.md D10). The
 *    document name must be the ticket's room (`doc:<documentId>`). Staff
 *    tickets are read-only.
 *  - Every incoming update is appended to collab_doc_update with the ticket's
 *    user, session id and Yjs client id (UpdateWriter). Rows are never
 *    rewritten or deleted (database trigger).
 *  - Snapshots every SNAPSHOT_EVERY updates or SNAPSHOT_MS of activity, and
 *    when the last client leaves; the full update log is kept.
 *  - Garbage collection is off so deleted text stays in the document history
 *    (authorship and version views need it).
 *  - Limits per connection: update size, update rate, document size.
 */
import {
  Hocuspocus,
  type WebSocketLike,
  type onAuthenticatePayload,
  type onChangePayload,
} from '@hocuspocus/server';
import type { WebSocket as WsSocket, RawData } from 'ws';
import * as Y from 'yjs';
import { verifyTicket, type CollabTicket } from './ticket.ts';
import { UpdateWriter, loadDocument, writeSnapshot, type Db } from './persistence.ts';

export interface DocServerOptions {
  db: Db;
  ticketSecret: string;
  enabled: boolean;
  snapshotEvery?: number;
  snapshotMs?: number;
  maxUpdateBytes?: number;
  maxDocumentBytes?: number;
  maxUpdatesPerMinute?: number;
  log?: (msg: string) => void;
}

export interface DocContext {
  ticket: CollabTicket;
  documentId: string;
  /** Per-connection rate window. */
  window: { start: number; count: number };
}

const CLOSE = {
  forbidden: { code: 4403, reason: 'Forbidden' },
  tooBig: { code: 1009, reason: 'This document is too large to save. Please split it into two.' },
  tooFast: { code: 4429, reason: 'Too many changes too quickly' },
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function createDocServer(opts: DocServerOptions) {
  const log = opts.log ?? ((m: string) => console.log(m));
  const snapshotEvery = opts.snapshotEvery ?? 500;
  const snapshotMs = opts.snapshotMs ?? 10 * 60_000;
  const maxUpdateBytes = opts.maxUpdateBytes ?? 256 * 1024;
  const maxDocumentBytes = opts.maxDocumentBytes ?? 5 * 1024 * 1024;
  const maxPerMinute = opts.maxUpdatesPerMinute ?? 600;
  const lastSnapshotAt = new Map<string, number>();

  const writer = new UpdateWriter(opts.db, {
    onConflict: (doc, client, user, owner) =>
      log(
        `collab: Yjs client ${client} in ${doc} sent by ${user} but owned by ${owner} (kept the owner; update stored under the sender)`,
      ),
  });

  async function snapshot(documentId: string, ydoc: Y.Doc, reason: string): Promise<void> {
    await writer.flush();
    const upTo = writer.lastId.get(documentId);
    if (upTo === undefined) return;
    await writeSnapshot(opts.db, documentId, ydoc, upTo, reason);
    writer.sinceSnapshot.set(documentId, 0);
    lastSnapshotAt.set(documentId, Date.now());
  }

  const hocuspocus = new Hocuspocus<DocContext>({
    name: 'gals-collab',
    quiet: true,
    timeout: 30_000,
    debounce: 5_000,
    maxDebounce: 30_000,
    yDocOptions: { gc: false, gcFilter: () => false },

    async onAuthenticate(data: onAuthenticatePayload<DocContext>) {
      if (!opts.enabled) throw new Error('collab disabled');
      let ticket: CollabTicket;
      try {
        ticket = verifyTicket(data.token, opts.ticketSecret);
      } catch (err) {
        log(`collab: refused ticket for ${data.documentName}: ${(err as Error).message}`);
        throw err;
      }
      const documentId = data.documentName.startsWith('doc:') ? data.documentName.slice(4) : '';
      if (
        ticket.room !== data.documentName ||
        !UUID.test(documentId) ||
        ticket.doc !== documentId
      ) {
        throw new Error('ticket is for another document');
      }
      if (ticket.access === 'read') data.connectionConfig.readOnly = true;
      return { ticket, documentId, window: { start: Date.now(), count: 0 } };
    },

    async onLoadDocument({ document, documentName }) {
      const documentId = documentName.slice(4);
      const { lastId } = await loadDocument(opts.db, documentId, document);
      writer.lastId.set(documentId, lastId);
      writer.sinceSnapshot.set(documentId, 0);
      lastSnapshotAt.set(documentId, Date.now());
      return document;
    },

    async onChange(data: onChangePayload<DocContext>) {
      // Only updates that arrived over a connection are new edits; loading
      // from the database (no connection) must not be stored again.
      const conn = data.connection;
      const ctx = conn?.context;
      if (!conn || !ctx?.ticket) return;
      if (ctx.ticket.access !== 'write') {
        conn.close(CLOSE.forbidden);
        return;
      }
      if (data.update.byteLength > maxUpdateBytes) {
        conn.close(CLOSE.tooBig);
        return;
      }
      const now = Date.now();
      if (now - ctx.window.start > 60_000) ctx.window = { start: now, count: 0 };
      ctx.window.count += 1;
      if (ctx.window.count > maxPerMinute) {
        conn.close(CLOSE.tooFast);
        return;
      }
      writer.push({
        documentId: ctx.documentId,
        userId: ctx.ticket.sub,
        sessionId: ctx.ticket.sid && UUID.test(ctx.ticket.sid) ? ctx.ticket.sid : null,
        update: data.update,
      });
      if (
        ctx.window.count % 50 === 0 &&
        Y.encodeStateAsUpdate(data.document).byteLength > maxDocumentBytes
      ) {
        conn.close(CLOSE.tooBig);
      }
    },

    async onStoreDocument({ document, documentName }) {
      // Called debounced while editing and when the document unloads.
      const documentId = documentName.slice(4);
      const since = writer.sinceSnapshot.get(documentId) ?? 0;
      const age = Date.now() - (lastSnapshotAt.get(documentId) ?? 0);
      if (since >= snapshotEvery || (since > 0 && age >= snapshotMs)) {
        await snapshot(documentId, document, 'auto');
      } else {
        await writer.flush();
      }
    },

    async afterUnloadDocument({ documentName }) {
      lastSnapshotAt.delete(documentName.slice(4));
    },

    async beforeUnloadDocument({ document, documentName }) {
      const documentId = documentName.slice(4);
      if ((writer.sinceSnapshot.get(documentId) ?? 0) > 0)
        await snapshot(documentId, document, 'unload');
    },
  });

  return {
    hocuspocus,
    writer,
    /** Flush pending stores and updates (graceful shutdown). */
    async shutdown(): Promise<void> {
      hocuspocus.flushPendingStores();
      hocuspocus.closeConnections();
      await writer.flush();
    },
  };
}

/**
 * Hand a `ws` socket to Hocuspocus. In Hocuspocus 4 handleConnection does not
 * listen on the socket itself: the server feeds it every message and reports
 * closes and pongs (the same wiring as @hocuspocus/server's own Server).
 */
export function attachWebSocket(
  hocuspocus: Hocuspocus<DocContext>,
  ws: WsSocket,
  request: Request,
) {
  const conn = hocuspocus.handleConnection(ws as unknown as WebSocketLike, request);
  const toBytes = (data: RawData): Uint8Array => {
    if (data instanceof ArrayBuffer) return new Uint8Array(data);
    if (Array.isArray(data)) return new Uint8Array(Buffer.concat(data));
    return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  };
  ws.on('message', (data: RawData) => conn.handleMessage(toBytes(data)));
  ws.on('close', (code: number, reason: Buffer) =>
    conn.handleClose({ code, reason: reason.toString() }),
  );
  ws.on('pong', () => conn.touch());
  ws.on('error', () => {});
  return conn;
}
