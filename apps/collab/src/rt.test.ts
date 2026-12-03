/**
 * Group chat room on /collab/rt (Prompt 6): ticket checks, ordered delivery
 * to every member, typing, presence, staff read-only, and the Postgres
 * LISTEN relay (live part only when COLLAB_TEST_DATABASE_URL is set).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import pg from 'pg';
import { io as connectClient, type Socket } from 'socket.io-client';
import { startServer } from './server.ts';
import { createRtServer, RT_PATH } from './rtServer.ts';
import { listenForEvents, RT_CHANNEL } from './listen.ts';
import { signTicketForTests } from './ticket.ts';

const SECRET = 'test-secret-test-secret-test-secret-123';
const nowS = () => Math.floor(Date.now() / 1000);

function ticket(group: string, user: string, access: 'write' | 'read' = 'write', extra = {}) {
  return signTicketForTests(
    {
      sub: user,
      room: `group:${group}`,
      group,
      access,
      name: `User ${user.slice(0, 4)}`,
      exp: nowS() + 300,
      ...extra,
    },
    SECRET,
  );
}

async function withRt(
  fn: (url: string, rt: ReturnType<typeof createRtServer>) => Promise<void>,
  opts = {},
) {
  const server = await startServer(0, { enabled: true, rt: true });
  const rt = createRtServer(server, { ticketSecret: SECRET, log: () => undefined, ...opts });
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    await fn(url, rt);
  } finally {
    await rt.close();
  }
}

type Presence = { members: Array<{ userId: string }> };
const latestPresence = new WeakMap<Socket, Presence>();

function client(url: string, token: string): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const s = connectClient(url, {
      path: RT_PATH,
      auth: { ticket: token },
      transports: ['websocket'],
      reconnection: false,
    });
    // Presence is pushed on connect, possibly before the test listens: keep the latest.
    s.on('presence', (p: Presence) => latestPresence.set(s, p));
    s.on('connect', () => resolve(s));
    s.on('connect_error', (err) => {
      s.close();
      reject(err);
    });
  });
}

async function presenceUntil(s: Socket, pred: (p: Presence) => boolean): Promise<Presence> {
  for (let i = 0; i < 60; i++) {
    const p = latestPresence.get(s);
    if (p && pred(p)) return p;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error('timeout waiting for presence');
}

const waitFor = <T>(s: Socket, ev: string, pred: (x: T) => boolean = () => true, ms = 3000) =>
  new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`timeout waiting for ${ev}`)), ms);
    const h = (x: T) => {
      if (!pred(x)) return;
      clearTimeout(t);
      s.off(ev, h);
      resolve(x);
    };
    s.on(ev, h);
  });

test('rt: forged, expired and document tickets are refused', async () => {
  await withRt(async (url) => {
    const g = randomUUID();
    await assert.rejects(client(url, 'not-a-ticket'), /forbidden/);
    await assert.rejects(
      client(url, ticket(g, randomUUID(), 'write', { exp: nowS() - 5 })),
      /forbidden/,
    );
    const forged = signTicketForTests(
      { sub: 'u', room: `group:${g}`, group: g, access: 'write', exp: nowS() + 60 },
      'another-secret-another-secret-another-1',
    );
    await assert.rejects(client(url, forged), /forbidden/);
    const docTicket = signTicketForTests(
      { sub: 'u', room: `doc:${g}`, doc: g, group: g, access: 'write', exp: nowS() + 60 },
      SECRET,
    );
    await assert.rejects(client(url, docTicket), /forbidden/);
    // A ticket for another group's room cannot be relabelled.
    const mismatch = signTicketForTests(
      { sub: 'u', room: `group:${randomUUID()}`, group: g, access: 'write', exp: nowS() + 60 },
      SECRET,
    );
    await assert.rejects(client(url, mismatch), /forbidden/);
  });
});

test('rt: two members receive chat events in the same order; other groups receive nothing', async () => {
  await withRt(async (url, rt) => {
    const g = randomUUID();
    const a = await client(url, ticket(g, randomUUID()));
    const b = await client(url, ticket(g, randomUUID()));
    const outsider = await client(url, ticket(randomUUID(), randomUUID()));
    const leaked: unknown[] = [];
    outsider.on('chat:new', (x) => leaked.push(x));
    const got = { a: [] as string[], b: [] as string[] };
    a.on('chat:new', (x: { id: string }) => got.a.push(x.id));
    b.on('chat:new', (x: { id: string }) => got.b.push(x.id));
    const ids = Array.from({ length: 20 }, () => randomUUID());
    for (const id of ids)
      assert.equal(rt.deliver(JSON.stringify({ g, t: 'chat:new', id, d: { id } })), true);
    await new Promise((r) => setTimeout(r, 300));
    assert.deepEqual(got.a, ids);
    assert.deepEqual(got.b, ids);
    assert.deepEqual(leaked, []);
    // Unknown events and malformed payloads are dropped.
    assert.equal(rt.deliver(JSON.stringify({ g, t: 'eval', d: {} })), false);
    assert.equal(rt.deliver('{nope'), false);
    assert.equal(rt.deliver(JSON.stringify({ g: 'x', t: 'chat:new' })), false);
    for (const s of [a, b, outsider]) s.close();
  });
});

test('rt: typing reaches others only; presence lists members, not staff; staff cannot type', async () => {
  await withRt(async (url) => {
    const g = randomUUID();
    const [ua, ub, staffId] = [randomUUID(), randomUUID(), randomUUID()];
    const a = await client(url, ticket(g, ua));
    const b = await client(url, ticket(g, ub));
    const p = await presenceUntil(b, (x) => x.members.length === 2);
    assert.deepEqual(p.members.map((m) => m.userId).sort(), [ua, ub].sort());

    const staff = await client(url, ticket(g, staffId, 'read'));
    await new Promise((r) => setTimeout(r, 200));
    const typedByA: unknown[] = [];
    a.on('typing', (x) => typedByA.push(x));
    const typing = waitFor<{ userId: string }>(b, 'typing');
    a.emit('typing');
    assert.equal((await typing).userId, ua);
    await new Promise((r) => setTimeout(r, 200));
    assert.deepEqual(typedByA, []); // not echoed to the sender

    const fromStaff: unknown[] = [];
    b.on('typing', (x) => fromStaff.push(x));
    staff.emit('typing');
    await new Promise((r) => setTimeout(r, 300));
    assert.deepEqual(fromStaff, []);

    a.close();
    assert.equal((await presenceUntil(b, (x) => x.members.length === 1)).members[0]?.userId, ub);
    for (const s of [b, staff]) s.close();
  });
});

test('rt: connections are closed once the ticket is too old', async () => {
  await withRt(
    async (url) => {
      const s = await client(
        url,
        ticket(randomUUID(), randomUUID(), 'write', { iat: nowS() - 10 }),
      );
      const reason = await new Promise<string>((r) => s.on('disconnect', r));
      assert.equal(reason, 'io server disconnect');
    },
    { maxTicketAgeS: 5, sweepMs: 100 },
  );
});

test('rt: /collab/rt is not served while the switch is off', async () => {
  const server = await startServer(0, { enabled: false });
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    assert.equal((await fetch(`${url}${RT_PATH}/?EIO=4&transport=polling`)).status, 404);
  } finally {
    await new Promise((r) => server.close(r));
  }
});

const DB = process.env.COLLAB_TEST_DATABASE_URL;
test('rt live: a pg_notify from the API reaches the group room', { skip: !DB }, async () => {
  await withRt(async (url, rt) => {
    const listener = listenForEvents(DB!, rt.deliver, () => undefined);
    const g = randomUUID();
    const s = await client(url, ticket(g, randomUUID()));
    for (let i = 0; i < 50 && !listener.healthy(); i++)
      await new Promise((r) => setTimeout(r, 100));
    assert.equal(listener.healthy(), true);
    const got = waitFor<{ id: string; data: { body: string } }>(s, 'chat:new');
    const c = new pg.Client({ connectionString: DB });
    await c.connect();
    const id = randomUUID();
    await c.query('SELECT pg_notify($1, $2)', [
      RT_CHANNEL,
      JSON.stringify({ g, t: 'chat:new', id, d: { body: 'hello' } }),
    ]);
    await c.end();
    const msg = await got;
    assert.equal(msg.id, id);
    assert.equal(msg.data.body, 'hello');
    s.close();
    await listener.stop();
  });
});
