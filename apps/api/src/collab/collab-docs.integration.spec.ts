/**
 * Collaborative project course, Prompt 4: shared documents and collab tickets
 * (through the real app, test database).
 */
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import * as Y from 'yjs';
import { JwtService } from '@nestjs/jwt';
import { PrismaService } from '../prisma';
import { createTestApp, cleanDatabase } from '../test/setup';
import { wipeCollabTables } from './test-helpers';

const PASSWORD = 'Collab-Test-Pass-1!';
const SECRET = 'collab-ticket-secret-for-tests-0123456789';

describe('Collab documents and tickets (integration)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  const env = { enabled: process.env.COLLAB_ENABLED, secret: process.env.COLLAB_TICKET_SECRET };
  const http = () => request(app.getHttpServer());
  type Key = 'teacher' | 'member' | 'member2' | 'nonMember';
  const tokens = {} as Record<Key, string>;
  const ids = {} as Record<Key | 'course' | 'group' | 'doc', string>;
  const as = (k: Key) => ({ Authorization: `Bearer ${tokens[k]}` });

  beforeAll(async () => {
    process.env.COLLAB_ENABLED = 'true';
    process.env.COLLAB_TICKET_SECRET = SECRET;
    ({ app, prisma } = await createTestApp());
    await wipeCollabTables(prisma);
    await cleanDatabase(prisma);
    for (const [k, role] of [
      ['teacher', 'teacher'],
      ['member', 'student'],
      ['member2', 'student'],
      ['nonMember', 'student'],
    ] as const) {
      const r = await http()
        .post('/api/auth/register')
        .send({ email: `${k}@docs.test`, password: PASSWORD, termsAccepted: true, name: k, role });
      tokens[k] = r.body.accessToken;
      ids[k] = r.body.user.id;
    }
    const course = await http()
      .post('/api/collab/admin/courses')
      .set(as('teacher'))
      .send({ title: 'Docs course' })
      .expect(201);
    ids.course = course.body.id;
    for (const k of ['member', 'member2', 'nonMember'] as const) {
      await prisma.enrollment.create({ data: { studentId: ids[k], courseId: ids.course } });
    }
    const project = await http()
      .post(`/api/collab/admin/courses/${ids.course}/projects`)
      .set(as('teacher'))
      .send({ title: 'P' })
      .expect(201);
    const group = await http()
      .post(`/api/collab/admin/projects/${project.body.id}/groups`)
      .set(as('teacher'))
      .send({ name: 'G' })
      .expect(201);
    ids.group = group.body.id;
    for (const k of ['member', 'member2'] as const) {
      await http()
        .post(`/api/collab/admin/groups/${ids.group}/members`)
        .set(as('teacher'))
        .send({ userId: ids[k] })
        .expect(201);
    }
  }, 60_000);

  afterAll(async () => {
    process.env.COLLAB_ENABLED = env.enabled;
    process.env.COLLAB_TICKET_SECRET = env.secret;
    if (env.enabled === undefined) delete process.env.COLLAB_ENABLED;
    if (env.secret === undefined) delete process.env.COLLAB_TICKET_SECRET;
    await wipeCollabTables(prisma);
    await cleanDatabase(prisma);
    await app.close();
  });

  it('members create and list documents; non-members and the student door for staff are refused', async () => {
    const doc = await http()
      .post(`/api/collab/groups/${ids.group}/documents`)
      .set(as('member'))
      .send({ title: 'Proposal', kind: 'proposal' })
      .expect(201);
    ids.doc = doc.body.id;
    const list = await http()
      .get(`/api/collab/groups/${ids.group}/documents`)
      .set(as('member2'))
      .expect(200);
    expect(list.body).toMatchObject({
      access: 'write',
      documents: [{ id: ids.doc, title: 'Proposal' }],
    });
    await http().get(`/api/collab/groups/${ids.group}/documents`).set(as('nonMember')).expect(403);
    await http()
      .post(`/api/collab/groups/${ids.group}/documents`)
      .set(as('nonMember'))
      .send({ title: 'x' })
      .expect(403);
    await http()
      .post(`/api/collab/groups/${ids.group}/documents`)
      .set(as('teacher'))
      .send({ title: 'x' })
      .expect(403);
    const staff = await http()
      .get(`/api/collab/groups/${ids.group}/documents`)
      .set(as('teacher'))
      .expect(200);
    expect(staff.body.access).toBe('read');
  });

  it('tickets: members get a 5-minute write ticket for that room; staff read-only and never on the student door', async () => {
    const t = await http()
      .post(`/api/collab/documents/${ids.doc}/ticket`)
      .set(as('member'))
      .expect(201);
    expect(t.body).toMatchObject({ room: `doc:${ids.doc}`, access: 'write', expiresInS: 300 });
    const claims = new JwtService({ secret: SECRET }).verify(t.body.token, {
      audience: 'gals-collab',
      issuer: 'gals-api',
    });
    expect(claims).toMatchObject({
      sub: ids.member,
      room: `doc:${ids.doc}`,
      doc: ids.doc,
      group: ids.group,
      access: 'write',
    });
    expect(claims.exp - claims.iat).toBe(300);
    await http().post(`/api/collab/documents/${ids.doc}/ticket`).set(as('nonMember')).expect(403);
    await http()
      .post(`/api/collab/documents/${ids.doc}/ticket`)
      .set(as('teacher'))
      .set('X-GALS-Door', 'public')
      .expect(403);
    const staff = await http()
      .post(`/api/collab/documents/${ids.doc}/ticket`)
      .set(as('teacher'))
      .set('X-GALS-Door', 'private')
      .expect(201);
    expect(staff.body.access).toBe('read');
  });

  it('no ticket secret on the server: a clear 503, not a broken ticket', async () => {
    delete process.env.COLLAB_TICKET_SECRET;
    const r = await http()
      .post(`/api/collab/documents/${ids.doc}/ticket`)
      .set(as('member'))
      .expect(503);
    expect(r.body.message).toMatch(/not set up/);
    process.env.COLLAB_TICKET_SECRET = SECRET;
  });

  it('read-only fallback: latest snapshot merged with later updates; versions listed; the update log is append-only', async () => {
    const a = new Y.Doc();
    const updates: Uint8Array[] = [];
    a.on('update', (u: Uint8Array) => updates.push(u));
    a.getText('t').insert(0, 'Hello');
    a.getText('t').insert(5, ' group');
    const first = await prisma.collabDocUpdate.create({
      data: {
        documentId: ids.doc,
        userId: ids.member,
        yjsClientId: BigInt(a.clientID),
        update: Buffer.from(updates[0]!),
        byteLen: updates[0]!.byteLength,
      },
    });
    const snapDoc = new Y.Doc();
    Y.applyUpdate(snapDoc, updates[0]!);
    await prisma.collabDocSnapshot.create({
      data: {
        documentId: ids.doc,
        state: Buffer.from(Y.encodeStateAsUpdate(snapDoc)),
        upToUpdateId: first.id,
      },
    });
    await prisma.collabDocUpdate.create({
      data: {
        documentId: ids.doc,
        userId: ids.member2,
        yjsClientId: BigInt(a.clientID),
        update: Buffer.from(updates[1]!),
        byteLen: updates[1]!.byteLength,
      },
    });
    const state = await http()
      .get(`/api/collab/documents/${ids.doc}/state`)
      .set(as('member2'))
      .expect(200);
    const merged = new Y.Doc();
    Y.applyUpdate(merged, new Uint8Array(Buffer.from(state.body.state, 'base64')));
    expect(merged.getText('t').toString()).toBe('Hello group');
    expect(state.body.updatesAfterSnapshot).toBe(1);
    const versions = await http()
      .get(`/api/collab/documents/${ids.doc}/versions`)
      .set(as('member'))
      .expect(200);
    expect(versions.body.versions).toHaveLength(1);
    await http().get(`/api/collab/documents/${ids.doc}/state`).set(as('nonMember')).expect(403);

    await expect(
      prisma.collabDocUpdate.update({ where: { id: first.id }, data: { byteLen: 1 } }),
    ).rejects.toThrow(/append-only/);
    await expect(prisma.collabDocUpdate.delete({ where: { id: first.id } })).rejects.toThrow(
      /append-only/,
    );
  });

  it('switch off: every document route is 404', async () => {
    delete process.env.COLLAB_ENABLED;
    await http().get(`/api/collab/groups/${ids.group}/documents`).set(as('member')).expect(404);
    await http().post(`/api/collab/documents/${ids.doc}/ticket`).set(as('member')).expect(404);
    process.env.COLLAB_ENABLED = 'true';
  });
});
