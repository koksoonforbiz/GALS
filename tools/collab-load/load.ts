/**
 * Load test for apps/collab (Prompt 11, docs/collab/LOAD_TEST.md).
 *
 * Simulates LOAD_GROUPS groups of LOAD_CLIENTS members for LOAD_MINUTES minutes
 * (not GROUPS: that name is reserved in bash):
 *  - every member edits the group's shared document (/collab/doc, Hocuspocus)
 *    in bursts at a realistic typing rate (about 4 characters a second for
 *    5 to 15 s, then a pause of 10 to 30 s);
 *  - every member is in the group room (/collab/rt, Socket.IO) and sends
 *    typing signals while "chatting";
 *  - every 2 s each member writes a timestamp into the document; the others
 *    measure how long it takes to arrive (edit latency, same clock because
 *    all clients run in this process).
 * Reports p50, p95 and p99 edit latency, connection failures, this process's
 * CPU and memory, and growth of collab_doc_update / collab_doc_snapshot.
 * Collab container CPU and memory are sampled on the server with
 * `docker stats` (see LOAD_TEST.md).
 *
 * It creates its own rows (a project, groups and documents titled
 * "LOAD TEST <run>") directly in the database and signs tickets with the
 * collab secret, so it needs no student accounts. RUN IT AGAINST STAGING OR A
 * LOCAL STACK ONLY: collab_doc_update is append-only and the rows stay.
 *
 *   DATABASE_URL=postgres://...  COLLAB_TICKET_SECRET=...  \
 *   COLLAB_URL=ws://127.0.0.1:4100  LOAD_GROUPS=30 LOAD_CLIENTS=4 LOAD_MINUTES=15 \
 *   node --disable-warning=ExperimentalWarning load.ts
 *
 * COLLAB_URL is the origin that serves /collab/doc and /collab/rt (for
 * staging behind nginx: wss://localhost:18443, with NODE_TLS_REJECT_UNAUTHORIZED=0
 * for its self-signed certificate).
 */
import { createHmac, randomUUID } from 'node:crypto';
import { cpuUsage, memoryUsage } from 'node:process';
import pg from 'pg';
import WebSocket from 'ws';
import * as Y from 'yjs';
import { HocuspocusProvider, HocuspocusProviderWebsocket } from '@hocuspocus/provider';
import { io, type Socket } from 'socket.io-client';

const env = (k: string, d?: string) => {
  const v = process.env[k] ?? d;
  if (v === undefined) throw new Error(`set ${k}`);
  return v;
};
const DATABASE_URL = env('DATABASE_URL');
const SECRET = env('COLLAB_TICKET_SECRET');
const COLLAB_URL = env('COLLAB_URL', 'ws://127.0.0.1:4100').replace(/\/$/, '');
const GROUPS = Number(env('LOAD_GROUPS', '30'));
const CLIENTS = Number(env('LOAD_CLIENTS', '4'));
const MINUTES = Number(env('LOAD_MINUTES', '15'));
const RAMP_MS = Number(env('LOAD_RAMP_MS', '100')); // between client connections
const RUN = new Date().toISOString().replace(/[:.]/g, '-');

function ticket(claims: Record<string, unknown>): string {
  const enc = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  const h = enc({ alg: 'HS256', typ: 'JWT' });
  const p = enc({ aud: 'gals-collab', iss: 'gals-api', iat: now, exp: now + 3600, ...claims });
  return `${h}.${p}.${createHmac('sha256', SECRET).update(`${h}.${p}`).digest('base64url')}`;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const rand = (a: number, b: number) => a + Math.random() * (b - a);
const pct = (xs: number[], p: number) => {
  if (!xs.length) return NaN;
  const s = [...xs].sort((x, y) => x - y);
  return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))]!;
};

interface Client {
  user: string;
  ydoc: Y.Doc;
  provider: HocuspocusProvider;
  ws: HocuspocusProviderWebsocket;
  rt: Socket;
}

async function main() {
  const db = new pg.Client({ connectionString: DATABASE_URL });
  await db.connect();
  const size = async () =>
    (
      await db.query(
        `SELECT pg_total_relation_size('collab_doc_update')::bigint AS u,
                pg_total_relation_size('collab_doc_snapshot')::bigint AS s,
                (SELECT count(*) FROM collab_doc_update)::bigint AS n`,
      )
    ).rows[0] as { u: string; s: string; n: string };

  // Synthetic project, groups and documents (no foreign keys to existing tables).
  const courseId = randomUUID();
  const projectId = randomUUID();
  await db.query(
    `INSERT INTO collab_project (id, course_id, title, updated_at) VALUES ($1, $2, $3, now())`,
    [projectId, courseId, `LOAD TEST ${RUN}`],
  );
  const groups: Array<{ id: string; doc: string; users: string[] }> = [];
  for (let g = 0; g < GROUPS; g++) {
    const id = randomUUID();
    const doc = randomUUID();
    await db.query(`INSERT INTO collab_group (id, project_id, name) VALUES ($1, $2, $3)`, [
      id,
      projectId,
      `LOAD TEST group ${g + 1}`,
    ]);
    await db.query(`INSERT INTO collab_document (id, group_id, title) VALUES ($1, $2, $3)`, [
      doc,
      id,
      `LOAD TEST ${RUN} doc ${g + 1}`,
    ]);
    groups.push({ id, doc, users: Array.from({ length: CLIENTS }, () => randomUUID()) });
  }
  const before = await size();
  console.log(
    `run ${RUN}: ${GROUPS} groups x ${CLIENTS} clients for ${MINUTES} min against ${COLLAB_URL}`,
  );

  const latencies: number[] = [];
  let failures = 0;
  let editsSent = 0;
  let typingSent = 0;
  let typingReceived = 0;
  const clients: Client[] = [];

  for (const g of groups) {
    for (const [i, user] of g.users.entries()) {
      const ydoc = new Y.Doc();
      const ws = new HocuspocusProviderWebsocket({
        url: `${COLLAB_URL}/collab/doc`,
        WebSocketPolyfill: WebSocket as unknown as typeof globalThis.WebSocket,
      });
      const provider = new HocuspocusProvider({
        websocketProvider: ws,
        name: `doc:${g.doc}`,
        document: ydoc,
        token: ticket({
          sub: user,
          room: `doc:${g.doc}`,
          doc: g.doc,
          group: g.id,
          access: 'write',
        }),
      });
      provider.attach();
      provider.on('authenticationFailed', () => failures++);
      // Latency: other members' timestamps as they arrive.
      const probe = ydoc.getMap<number>('probe');
      probe.observe((ev) => {
        if (ev.transaction.local) return;
        for (const key of ev.keysChanged) {
          const t = probe.get(key);
          if (typeof t === 'number') latencies.push(Date.now() - t);
        }
      });
      const rt = io(COLLAB_URL.replace(/^ws/, 'http'), {
        path: '/collab/rt',
        transports: ['websocket'],
        auth: {
          ticket: ticket({
            sub: user,
            room: `group:${g.id}`,
            doc: '',
            group: g.id,
            access: 'write',
            name: `Load ${i + 1}`,
          }),
        },
        reconnectionDelay: 1000,
      });
      rt.on('connect_error', () => failures++);
      rt.on('typing', () => typingReceived++);
      clients.push({ user, ydoc, provider, ws, rt });
      await sleep(RAMP_MS);
    }
  }
  console.log(`connected ${clients.length} clients; running`);

  const end = Date.now() + MINUTES * 60_000;
  const cpu0 = cpuUsage();
  let peakRss = 0;
  const sampler = setInterval(() => {
    peakRss = Math.max(peakRss, memoryUsage().rss);
  }, 1000);

  const behave = async (c: Client) => {
    const text = c.ydoc.getText('default-text');
    const probe = c.ydoc.getMap<number>('probe');
    let nextProbe = Date.now() + rand(0, 2000);
    while (Date.now() < end) {
      // A typing burst...
      const burstEnd = Date.now() + rand(5_000, 15_000);
      while (Date.now() < burstEnd && Date.now() < end) {
        text.insert(text.length, String.fromCharCode(97 + Math.floor(Math.random() * 26)));
        editsSent++;
        if (Date.now() >= nextProbe) {
          probe.set(c.user, Date.now());
          nextProbe = Date.now() + 2000;
        }
        if (Math.random() < 0.05) {
          c.rt.emit('typing');
          typingSent++;
        }
        await sleep(rand(150, 350));
      }
      // ...then a pause (reading, chatting elsewhere).
      const pauseEnd = Date.now() + rand(10_000, 30_000);
      while (Date.now() < pauseEnd && Date.now() < end) {
        if (Date.now() >= nextProbe) {
          probe.set(c.user, Date.now());
          nextProbe = Date.now() + 2000;
        }
        await sleep(500);
      }
    }
  };
  const progress = setInterval(() => {
    console.log(
      `  ${new Date().toISOString().slice(11, 19)} edits ${editsSent}, latency samples ${latencies.length}, p95 ${pct(latencies, 95)} ms, failures ${failures}`,
    );
  }, 60_000);
  await Promise.all(clients.map(behave));
  clearInterval(progress);
  clearInterval(sampler);
  const cpu = cpuUsage(cpu0);

  await sleep(3000); // let the last batches reach the database
  for (const c of clients) {
    c.provider.destroy();
    c.ws.destroy();
    c.rt.close();
  }
  await sleep(2000);
  const after = await size();
  await db.end();

  const mb = (n: number) => (n / 1048576).toFixed(1);
  const result = {
    run: RUN,
    target: COLLAB_URL,
    groups: GROUPS,
    clientsPerGroup: CLIENTS,
    minutes: MINUTES,
    editsSent,
    latencySamples: latencies.length,
    latencyMs: { p50: pct(latencies, 50), p95: pct(latencies, 95), p99: pct(latencies, 99) },
    connectionFailures: failures,
    typingSignals: { sent: typingSent, received: typingReceived },
    loadGenerator: {
      cpuSeconds: ((cpu.user + cpu.system) / 1e6).toFixed(1),
      peakRssMb: mb(peakRss),
    },
    postgres: {
      docUpdateRowsAdded: Number(after.n) - Number(before.n),
      docUpdateGrowthMb: mb(Number(after.u) - Number(before.u)),
      snapshotGrowthMb: mb(Number(after.s) - Number(before.s)),
    },
  };
  console.log(JSON.stringify(result, null, 2));
  process.exit(result.latencyMs.p95 < 300 && failures === 0 ? 0 : 2);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
