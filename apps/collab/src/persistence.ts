/**
 * Postgres persistence for shared documents (DESIGN.md section 4). Writes only
 * collab_ tables created by the API's Prisma migrations:
 *   - collab_doc_update: every incoming update, append-only, with the user from
 *     the verified ticket (never from the client), session id and Yjs client id;
 *   - collab_doc_client: Yjs client id to user, first seen wins;
 *   - collab_doc_snapshot: compacted state for fast loading.
 * Uses the plain `pg` driver (DESIGN.md D11), not Prisma, to keep this
 * service small.
 */
import pg from 'pg';
import * as Y from 'yjs';

export interface PendingUpdate {
  documentId: string;
  userId: string;
  sessionId: string | null;
  update: Uint8Array;
}

export interface Db {
  query: (sql: string, params?: unknown[]) => Promise<{ rows: Array<Record<string, unknown>> }>;
  end?: () => Promise<void>;
}

export function makePool(url: string): Db {
  return new pg.Pool({ connectionString: url, max: 10, idleTimeoutMillis: 30_000 });
}

/** Client ids that created content in an update (empty for delete-only updates). */
export function updateClientIds(update: Uint8Array): number[] {
  const { structs } = Y.decodeUpdate(update);
  return [...new Set(structs.map((s) => s.id.client))];
}

type ConflictHandler = (
  documentId: string,
  clientId: number,
  userId: string,
  owner: string,
) => void;

export class UpdateWriter {
  private queue: PendingUpdate[] = [];
  private timer: NodeJS.Timeout | null = null;
  private flushing: Promise<void> = Promise.resolve();
  /** Highest stored update id per document (for snapshots). */
  readonly lastId = new Map<string, bigint>();
  /** Updates stored per document since its last snapshot. */
  readonly sinceSnapshot = new Map<string, number>();
  private readonly db: Db;
  private readonly flushMs: number;
  private readonly maxBatch: number;
  private readonly onConflict: ConflictHandler;

  constructor(
    db: Db,
    opts: { flushMs?: number; maxBatch?: number; onConflict?: ConflictHandler } = {},
  ) {
    this.db = db;
    this.flushMs = opts.flushMs ?? 500;
    this.maxBatch = opts.maxBatch ?? 200;
    this.onConflict = opts.onConflict ?? (() => {});
  }

  push(u: PendingUpdate): void {
    this.queue.push(u);
    if (this.queue.length >= this.maxBatch) {
      void this.flush().catch(() => {});
    } else if (!this.timer) {
      this.timer = setTimeout(() => void this.flush().catch(() => {}), this.flushMs);
    }
  }

  pending(): number {
    return this.queue.length;
  }

  /** Write everything queued; calls are serialised so ids stay in order. */
  flush(): Promise<void> {
    const next = this.flushing.then(() => this.flushOnce());
    this.flushing = next.catch(() => {});
    return next;
  }

  private async flushOnce(): Promise<void> {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    const batch = this.queue.splice(0, this.queue.length);
    if (!batch.length) return;
    try {
      const values: unknown[] = [];
      const tuples: string[] = [];
      batch.forEach((u, i) => {
        const clients = updateClientIds(u.update);
        values.push(
          u.documentId,
          u.userId,
          u.sessionId,
          clients[0] ?? 0,
          Buffer.from(u.update),
          u.update.byteLength,
        );
        const b = i * 6;
        tuples.push('(' + [1, 2, 3, 4, 5, 6].map((k) => '$' + (b + k)).join(', ') + ')');
      });
      const res = await this.db.query(
        'INSERT INTO collab_doc_update (document_id, user_id, session_id, yjs_client_id, update, byte_len) VALUES ' +
          tuples.join(', ') +
          ' RETURNING id, document_id',
        values,
      );
      for (const r of res.rows) {
        const id = BigInt(String(r.id));
        const doc = String(r.document_id);
        const prev = this.lastId.get(doc);
        if (prev === undefined || prev < id) this.lastId.set(doc, id);
        this.sinceSnapshot.set(doc, (this.sinceSnapshot.get(doc) ?? 0) + 1);
      }
      const touched = [...new Set(batch.map((u) => u.documentId))];
      await this.db.query(
        'UPDATE collab_document SET last_update_at = now() WHERE id = ANY($1::uuid[])',
        [touched],
      );
      await this.recordClients(batch);
    } catch (err) {
      // Never drop research data silently: put the batch back and retry.
      this.queue.unshift(...batch);
      if (!this.timer) this.timer = setTimeout(() => void this.flush().catch(() => {}), 2_000);
      throw err;
    }
  }

  private async recordClients(batch: PendingUpdate[]): Promise<void> {
    const seen = new Map<string, { documentId: string; clientId: number; userId: string }>();
    for (const u of batch) {
      for (const c of updateClientIds(u.update)) {
        seen.set(u.documentId + ':' + c, {
          documentId: u.documentId,
          clientId: c,
          userId: u.userId,
        });
      }
    }
    for (const { documentId, clientId, userId } of seen.values()) {
      const res = await this.db.query(
        'INSERT INTO collab_doc_client (id, document_id, yjs_client_id, user_id) ' +
          'VALUES (gen_random_uuid(), $1, $2, $3) ' +
          'ON CONFLICT (document_id, yjs_client_id) DO UPDATE SET document_id = EXCLUDED.document_id ' +
          'RETURNING user_id',
        [documentId, clientId, userId],
      );
      const owner = String(res.rows[0]?.user_id ?? userId);
      if (owner !== userId) this.onConflict(documentId, clientId, userId, owner);
    }
  }
}

/** Latest snapshot plus later updates, applied to the document. */
export async function loadDocument(
  db: Db,
  documentId: string,
  ydoc: Y.Doc,
): Promise<{ lastId: bigint; updates: number }> {
  const snap = await db.query(
    'SELECT state, up_to_update_id FROM collab_doc_snapshot WHERE document_id = $1 ' +
      'ORDER BY up_to_update_id DESC LIMIT 1',
    [documentId],
  );
  let lastId = 0n;
  const first = snap.rows[0];
  if (first) {
    Y.applyUpdate(ydoc, new Uint8Array(first.state as Buffer));
    lastId = BigInt(String(first.up_to_update_id));
  }
  const ups = await db.query(
    'SELECT id, update FROM collab_doc_update WHERE document_id = $1 AND id > $2 ORDER BY id',
    [documentId, lastId.toString()],
  );
  for (const r of ups.rows) {
    Y.applyUpdate(ydoc, new Uint8Array(r.update as Buffer));
    lastId = BigInt(String(r.id));
  }
  return { lastId, updates: ups.rows.length };
}

export async function writeSnapshot(
  db: Db,
  documentId: string,
  ydoc: Y.Doc,
  upTo: bigint,
  reason: string,
): Promise<void> {
  await db.query(
    'INSERT INTO collab_doc_snapshot (id, document_id, state, up_to_update_id, reason) ' +
      'VALUES (gen_random_uuid(), $1, $2, $3, $4)',
    [documentId, Buffer.from(Y.encodeStateAsUpdate(ydoc)), upTo.toString(), reason],
  );
}
