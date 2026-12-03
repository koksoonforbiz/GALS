/**
 * Shared documents: tickets, persistence and live editing (Prompt 4).
 *
 * Unit tests run anywhere. The live tests need the API's test database (with
 * the collab migrations applied) and run only when COLLAB_TEST_DATABASE_URL is
 * set, e.g. the DATABASE_URL from apps/api/.env.test.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import * as Y from 'yjs';
import { WebSocket } from 'ws';
import { HocuspocusProvider, HocuspocusProviderWebsocket } from '@hocuspocus/provider';
import { signTicketForTests, verifyTicket } from './ticket.ts';
import { UpdateWriter, loadDocument, type Db } from './persistence.ts';

const SECRET = 'test-secret-test-secret-test-secret-123';
const nowS = () => Math.floor(Date.now() / 1000);

test('tickets: valid verifies; expired, forged, wrong audience and alg none are refused', () => {
  const claims = {
    sub: 'u1',
    room: 'doc:d1',
    doc: 'd1',
    group: 'g1',
    access: 'write',
    exp: nowS() + 60,
  };
  assert.equal(verifyTicket(signTicketForTests(claims, SECRET), SECRET).sub, 'u1');
  assert.throws(
    () => verifyTicket(signTicketForTests({ ...claims, exp: nowS() - 1 }, SECRET), SECRET),
    /expired/,
  );
  assert.throws(
    () => verifyTicket(signTicketForTests(claims, 'another-secret-another-secret-another'), SECRET),
    /signature/,
  );
  assert.throws(
    () => verifyTicket(signTicketForTests({ ...claims, aud: 'someone-else' }, SECRET), SECRET),
    /audience/,
  );
  const [, p] = signTicketForTests(claims, SECRET).split('.');
  const none = `${Buffer.from(JSON.stringify({ alg: 'none' })).toString('base64url')}.${p}.`;
  assert.throws(() => verifyTicket(none, SECRET), /algorithm/);
});

/** In-memory stand-in for the three collab tables. */
function fakeDb() {
  const updates: Array<{
    id: bigint;
    document_id: string;
    user_id: string;
    yjs_client_id: number;
    update: Buffer;
  }> = [];
  const clients = new Map<string, string>();
  let next = 1n;
  const db: Db = {
    async query(sql, params = []) {
      if (sql.startsWith('INSERT INTO collab_doc_update')) {
        const rows = [];
        for (let i = 0; i < params.length; i += 6) {
          const row = {
            id: next++,
            document_id: params[i] as string,
            user_id: params[i + 1] as string,
            yjs_client_id: params[i + 3] as number,
            update: params[i + 4] as Buffer,
          };
          updates.push(row);
          rows.push({ id: row.id, document_id: row.document_id });
        }
        return { rows };
      }
      if (sql.startsWith('INSERT INTO collab_doc_client')) {
        const key = `${params[0]}:${params[1]}`;
        if (!clients.has(key)) clients.set(key, params[2] as string);
        return { rows: [{ user_id: clients.get(key) }] };
      }
      if (sql.startsWith('SELECT state')) return { rows: [] };
      if (sql.startsWith('SELECT id, update')) {
        return {
          rows: updates
            .filter((u) => u.document_id === params[0])
            .map((u) => ({ id: u.id, update: u.update })),
        };
      }
      return { rows: [] };
    },
  };
  return { db, updates, clients };
}

test('writer: stores each update under the ticket user, maps client ids, flags conflicts, reload matches', async () => {
  const { db, updates, clients } = fakeDb();
  const conflicts: string[] = [];
  const writer = new UpdateWriter(db, {
    onConflict: (d, c, u, o) => conflicts.push(`${c}:${u}:${o}`),
  });
  const a = new Y.Doc();
  const b = new Y.Doc();
  // Only local edits are logged (the server logs what arrives over a connection).
  a.on(
    'update',
    (u: Uint8Array, origin: unknown) =>
      origin !== 'remote' &&
      writer.push({ documentId: 'd1', userId: 'alice', sessionId: null, update: u }),
  );
  b.on(
    'update',
    (u: Uint8Array, origin: unknown) =>
      origin !== 'remote' &&
      writer.push({ documentId: 'd1', userId: 'bob', sessionId: null, update: u }),
  );
  a.getText('t').insert(0, 'Hello ');
  Y.applyUpdate(b, Y.encodeStateAsUpdate(a), 'remote');
  b.getText('t').insert(6, 'world');
  await writer.flush();
  assert.deepEqual(
    updates.map((u) => u.user_id),
    ['alice', 'bob'],
  );
  assert.equal(clients.get(`d1:${a.clientID}`), 'alice');
  assert.equal(clients.get(`d1:${b.clientID}`), 'bob');
  assert.equal(writer.lastId.get('d1'), 2n);

  // A client claiming alice's Yjs client id is stored under the sender, and reported.
  // (Yjs picks a new client id if a remote update carries its own, so the
  // forged id is set after loading, as a malicious client would.)
  const forged = new Y.Doc();
  Y.applyUpdate(forged, Y.encodeStateAsUpdate(b), 'remote');
  forged.clientID = a.clientID;
  const before = Y.encodeStateVector(forged);
  forged.getText('t').insert(0, '!');
  writer.push({
    documentId: 'd1',
    userId: 'mallory',
    sessionId: null,
    update: Y.encodeStateAsUpdate(forged, before),
  });
  await writer.flush();
  assert.equal(updates.at(-1)!.user_id, 'mallory');
  assert.equal(conflicts.length, 1);

  const reloaded = new Y.Doc();
  await loadDocument(db, 'd1', reloaded);
  assert.equal(reloaded.getText('t').toString(), forged.getText('t').toString());
});

test('writer: a failed write keeps the batch and retries (no research data dropped)', async () => {
  let fail = true;
  const stored: unknown[] = [];
  const db: Db = {
    async query(sql, params = []) {
      if (sql.startsWith('INSERT INTO collab_doc_update')) {
        if (fail) throw new Error('db down');
        stored.push(params);
        return { rows: [{ id: 1n, document_id: 'd1' }] };
      }
      return { rows: [{ user_id: 'u' }] };
    },
  };
  const writer = new UpdateWriter(db, { flushMs: 10_000 });
  const d = new Y.Doc();
  d.on('update', (u: Uint8Array) =>
    writer.push({ documentId: 'd1', userId: 'u', sessionId: null, update: u }),
  );
  d.getText('t').insert(0, 'x');
  await assert.rejects(writer.flush());
  assert.equal(writer.pending(), 1);
  fail = false;
  await writer.flush();
  assert.equal(writer.pending(), 0);
  assert.equal(stored.length, 1);
});

const DB_URL = process.env.COLLAB_TEST_DATABASE_URL;

test(
  'live: three editors converge, every update is logged with its author, reload matches; bad tickets are refused',
  { skip: !DB_URL },
  async () => {
    const { makePool } = await import('./persistence.ts');
    const { createDocServer, attachWebSocket } = await import('./docServer.ts');
    const { startServer } = await import('./server.ts');
    const { WebSocketServer } = await import('ws');
    const db = makePool(DB_URL!);
    const courseId = randomUUID();
    const projectId = randomUUID();
    const groupId = randomUUID();
    const documentId = randomUUID();
    await db.query(
      `INSERT INTO collab_project (id, course_id, title, updated_at) VALUES ($1, $2, 'Test', now())`,
      [projectId, courseId],
    );
    await db.query(`INSERT INTO collab_group (id, project_id, name) VALUES ($1, $2, 'G')`, [
      groupId,
      projectId,
    ]);
    await db.query(`INSERT INTO collab_document (id, group_id, title) VALUES ($1, $2, 'Doc')`, [
      documentId,
      groupId,
    ]);

    const docs = createDocServer({ db, ticketSecret: SECRET, enabled: true, log: () => {} });
    const wss = new WebSocketServer({ noServer: true });
    const server = await startServer(0, {
      enabled: true,
      onDocUpgrade: (req, socket, head) =>
        wss.handleUpgrade(req, socket, head, (ws) => {
          attachWebSocket(docs.hocuspocus, ws, new Request(`http://x${req.url}`));
        }),
    });
    const port = (server.address() as AddressInfo).port;
    const users = [randomUUID(), randomUUID(), randomUUID()];
    const ticket = (sub: string, extra: Record<string, unknown> = {}) =>
      signTicketForTests(
        {
          sub,
          room: `doc:${documentId}`,
          doc: documentId,
          group: groupId,
          access: 'write',
          exp: nowS() + 300,
          ...extra,
        },
        SECRET,
      );
    const connect = (token: string, ydoc = new Y.Doc()) => {
      const websocketProvider = new HocuspocusProviderWebsocket({
        url: `ws://127.0.0.1:${port}/collab/doc`,
        WebSocketPolyfill: WebSocket,
      });
      const provider = new HocuspocusProvider({
        websocketProvider,
        name: `doc:${documentId}`,
        document: ydoc,
        token,
      });
      // A provider given its own socket does not attach by itself.
      provider.attach();
      return { provider, ydoc, websocketProvider };
    };
    const synced = (p: HocuspocusProvider) =>
      new Promise<void>((resolve, reject) => {
        p.on('synced', () => resolve());
        p.on('authenticationFailed', () => reject(new Error('auth failed')));
      });
    const clients = users.map((u) => connect(ticket(u)));
    try {
      await Promise.all(clients.map((c) => synced(c.provider)));
      clients.forEach((c, i) => c.ydoc.getText('t').insert(0, `[${i}]`));
      await new Promise((r) => setTimeout(r, 1500));
      const texts = clients.map((c) => c.ydoc.getText('t').toString());
      assert.equal(new Set(texts).size, 1, `documents differ: ${texts.join(' | ')}`);
      assert.equal(texts[0]!.length, 9);
      await docs.writer.flush();
      const logged = await db.query(
        `SELECT user_id FROM collab_doc_update WHERE document_id = $1`,
        [documentId],
      );
      assert.deepEqual([...new Set(logged.rows.map((r) => r.user_id))].sort(), [...users].sort());

      const fresh = new Y.Doc();
      await loadDocument(db, documentId, fresh);
      assert.equal(fresh.getText('t').toString(), texts[0]);

      // Forged ticket and a ticket for another document are refused.
      const forged = connect(
        signTicketForTests(
          {
            sub: users[0],
            room: `doc:${documentId}`,
            doc: documentId,
            access: 'write',
            exp: nowS() + 60,
          },
          'wrong-secret-wrong-secret-wrong-secret',
        ),
      );
      await assert.rejects(synced(forged.provider), /auth failed/);
      forged.provider.destroy();
      forged.websocketProvider.destroy();
      const wrongRoom = connect(ticket(users[0], { room: `doc:${randomUUID()}` }));
      await assert.rejects(synced(wrongRoom.provider), /auth failed/);
      wrongRoom.provider.destroy();
      wrongRoom.websocketProvider.destroy();

      // A read-only ticket can watch but its edits are not stored.
      const reader = connect(ticket(randomUUID(), { access: 'read' }));
      await synced(reader.provider);
      const count = (
        await db.query(`SELECT count(*)::int AS n FROM collab_doc_update WHERE document_id = $1`, [
          documentId,
        ])
      ).rows[0]!.n;
      reader.ydoc.getText('t').insert(0, 'X');
      await new Promise((r) => setTimeout(r, 800));
      await docs.writer.flush();
      const after = (
        await db.query(`SELECT count(*)::int AS n FROM collab_doc_update WHERE document_id = $1`, [
          documentId,
        ])
      ).rows[0]!.n;
      assert.equal(after, count);
      assert.ok(!clients[0]!.ydoc.getText('t').toString().includes('X'));
      reader.provider.destroy();
      reader.websocketProvider.destroy();
    } finally {
      clients.forEach((c) => {
        c.provider.destroy();
        c.websocketProvider.destroy();
      });
      await docs.shutdown();
      server.closeAllConnections?.();
      await new Promise((r) => server.close(r));
      await db.end?.();
    }
  },
);
