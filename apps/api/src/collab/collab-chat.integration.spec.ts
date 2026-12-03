/**
 * Collaborative project course, Prompt 6: group chat, attachments, document
 * comments and staff removal (through the real app, test database, MinIO).
 */
import { INestApplication, Logger } from '@nestjs/common';
import request from 'supertest';
import sharp from 'sharp';
import { randomUUID } from 'node:crypto';
import { JwtService } from '@nestjs/jwt';
import { PrismaService } from '../prisma';
import { BlobService } from '../blob/blob.service';
import { MalwareScanService } from '../rag/shared/malware-scan.service';
import { createTestApp, cleanDatabase } from '../test/setup';
import { wipeCollabTables } from './test-helpers';
import { CollabRealtimeService } from './collab-realtime.service';

const PASSWORD = 'Collab-Test-Pass-1!';
const SECRET = 'collab-ticket-secret-for-tests-0123456789';

describe('Collab chat, attachments and comments (integration)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let scan: jest.SpyInstance;
  let publish: jest.SpyInstance;
  const env = {
    enabled: process.env.COLLAB_ENABLED,
    secret: process.env.COLLAB_TICKET_SECRET,
    unscanned: process.env.COLLAB_ALLOW_UNSCANNED,
  };
  const http = () => request(app.getHttpServer());
  type Key = 'teacher' | 'member' | 'member2' | 'nonMember';
  const tokens = {} as Record<Key, string>;
  const ids = {} as Record<Key | 'course' | 'group' | 'otherGroup' | 'doc', string>;
  const as = (k: Key) => ({ Authorization: `Bearer ${tokens[k]}` });
  const send = (k: Key, body: string, extra: Record<string, unknown> = {}) =>
    http()
      .post(`/api/collab/groups/${ids.group}/messages`)
      .set(as(k))
      .send({ clientId: randomUUID(), body, ...extra });
  const upload = (k: Key, buf: Buffer, filename: string, contentType: string) =>
    http()
      .post(`/api/collab/groups/${ids.group}/attachments`)
      .set(as(k))
      .attach('file', buf, { filename, contentType });

  beforeAll(async () => {
    process.env.COLLAB_ENABLED = 'true';
    process.env.COLLAB_TICKET_SECRET = SECRET;
    delete process.env.COLLAB_ALLOW_UNSCANNED;
    ({ app, prisma } = await createTestApp());
    scan = jest
      .spyOn(app.get(MalwareScanService), 'scanBufferStrict')
      .mockResolvedValue({ status: 'clean' });
    publish = jest.spyOn(app.get(CollabRealtimeService), 'publish');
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
        .send({ email: `${k}@chat.test`, password: PASSWORD, termsAccepted: true, name: k, role });
      tokens[k] = r.body.accessToken;
      ids[k] = r.body.user.id;
    }
    const course = await http()
      .post('/api/collab/admin/courses')
      .set(as('teacher'))
      .send({ title: 'Chat course' })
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
    for (const name of ['G', 'Other']) {
      const g = await http()
        .post(`/api/collab/admin/projects/${project.body.id}/groups`)
        .set(as('teacher'))
        .send({ name })
        .expect(201);
      if (name === 'G') ids.group = g.body.id;
      else ids.otherGroup = g.body.id;
    }
    for (const k of ['member', 'member2'] as const) {
      await http()
        .post(`/api/collab/admin/groups/${ids.group}/members`)
        .set(as('teacher'))
        .send({ userId: ids[k] })
        .expect(201);
    }
    await http()
      .post(`/api/collab/admin/groups/${ids.otherGroup}/members`)
      .set(as('teacher'))
      .send({ userId: ids.nonMember })
      .expect(201);
    const doc = await http()
      .post(`/api/collab/groups/${ids.group}/documents`)
      .set(as('member'))
      .send({ title: 'Report' })
      .expect(201);
    ids.doc = doc.body.id;
  }, 60_000);

  afterAll(async () => {
    for (const [k, v] of [
      ['COLLAB_ENABLED', env.enabled],
      ['COLLAB_TICKET_SECRET', env.secret],
      ['COLLAB_ALLOW_UNSCANNED', env.unscanned],
    ] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    await wipeCollabTables(prisma);
    await cleanDatabase(prisma);
    await app.close();
  });

  it('rt ticket: members get a write ticket for the group room; staff read-only, never on the student door', async () => {
    const t = await http()
      .post(`/api/collab/groups/${ids.group}/rt-ticket`)
      .set(as('member'))
      .expect(201);
    const claims = new JwtService({ secret: SECRET }).verify(t.body.token, {
      audience: 'gals-collab',
      issuer: 'gals-api',
    });
    expect(claims).toMatchObject({
      sub: ids.member,
      room: `group:${ids.group}`,
      group: ids.group,
      access: 'write',
      name: 'member',
    });
    await http().post(`/api/collab/groups/${ids.group}/rt-ticket`).set(as('nonMember')).expect(403);
    await http()
      .post(`/api/collab/groups/${ids.group}/rt-ticket`)
      .set(as('teacher'))
      .set('X-GALS-Door', 'public')
      .expect(403);
    const staff = await http()
      .post(`/api/collab/groups/${ids.group}/rt-ticket`)
      .set(as('teacher'))
      .set('X-GALS-Door', 'private')
      .expect(201);
    expect(staff.body.access).toBe('read');
  });

  it('chat: ordered history for every member, dedupe, replies, mentions, notify; non-members and staff cannot post', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn');
    publish.mockClear();
    const a = await send('member', 'First **plan**').expect(201);
    const b = await send('member2', 'Reply to you', {
      replyToId: a.body.id,
      mentions: [ids.member, ids.nonMember],
    }).expect(201);
    expect(b.body.replyTo).toMatchObject({
      id: a.body.id,
      author: 'member',
      snippet: 'First **plan**',
    });
    expect(b.body.mentions).toEqual([ids.member]); // only current members
    const clientId = randomUUID();
    const c1 = await http()
      .post(`/api/collab/groups/${ids.group}/messages`)
      .set(as('member'))
      .send({ clientId, body: 'Third' })
      .expect(201);
    const c2 = await http()
      .post(`/api/collab/groups/${ids.group}/messages`)
      .set(as('member'))
      .send({ clientId, body: 'Third' })
      .expect(201);
    expect(c2.body.id).toBe(c1.body.id); // resend stored once
    // The real pg_notify ran without errors and carried the new message.
    expect(publish).toHaveBeenCalledWith(
      ids.group,
      expect.objectContaining({ type: 'chat:new', id: a.body.id }),
    );
    expect(warn.mock.calls.filter((c) => String(c[0]).includes('realtime'))).toEqual([]);
    warn.mockRestore();

    const seen = await Promise.all(
      (['member', 'member2', 'teacher'] as const).map((k) =>
        http().get(`/api/collab/groups/${ids.group}/messages`).set(as(k)).expect(200),
      ),
    );
    const order = seen.map((r) => r.body.messages.map((m: { id: string }) => m.id));
    expect(order[0]).toEqual([a.body.id, b.body.id, c1.body.id]);
    expect(order[1]).toEqual(order[0]);
    expect(order[2]).toEqual(order[0]);
    // Paging with `before`.
    const page = await http()
      .get(`/api/collab/groups/${ids.group}/messages?before=${c1.body.seq}&limit=1`)
      .set(as('member'))
      .expect(200);
    expect(page.body.messages.map((m: { id: string }) => m.id)).toEqual([b.body.id]);
    expect(page.body.hasMore).toBe(true);

    await send('nonMember', 'hi').expect(403);
    await send('teacher', 'hi').expect(403);
    await http().get(`/api/collab/groups/${ids.group}/messages`).set(as('nonMember')).expect(403);
    // Replying to another group's message is refused.
    const other = await http()
      .post(`/api/collab/groups/${ids.otherGroup}/messages`)
      .set(as('nonMember'))
      .send({ clientId: randomUUID(), body: 'other group' })
      .expect(201);
    await send('member', 'x', { replyToId: other.body.id }).expect(400);
    await send('member', '   ').expect(400);
    await send('member', 'y'.repeat(4001)).expect(400);
  });

  it('chat: edit keeps the original, delete is soft, only the author can change a message; reactions toggle; unread counts', async () => {
    const m = await send('member', 'Draft idea').expect(201);
    await http()
      .patch(`/api/collab/messages/${m.body.id}`)
      .set(as('member2'))
      .send({ body: 'hack' })
      .expect(403);
    const e = await http()
      .patch(`/api/collab/messages/${m.body.id}`)
      .set(as('member'))
      .send({ body: 'Better idea' })
      .expect(200);
    expect(e.body).toMatchObject({ body: 'Better idea', state: 'ok' });
    expect(e.body.editedAt).toBeTruthy();
    await http()
      .patch(`/api/collab/messages/${m.body.id}`)
      .set(as('member'))
      .send({ body: 'Best idea' })
      .expect(200);
    let row = await prisma.collabChatMessage.findUniqueOrThrow({ where: { id: m.body.id } });
    expect(row.originalBody).toBe('Draft idea');

    const r1 = await http()
      .post(`/api/collab/messages/${m.body.id}/reactions`)
      .set(as('member2'))
      .send({ emoji: '👍' })
      .expect(201);
    expect(r1.body.reactions).toEqual([{ emoji: '👍', userIds: [ids.member2] }]);
    const r2 = await http()
      .post(`/api/collab/messages/${m.body.id}/reactions`)
      .set(as('member2'))
      .send({ emoji: '👍' })
      .expect(201);
    expect(r2.body.reactions).toEqual([]);
    await http()
      .post(`/api/collab/messages/${m.body.id}/reactions`)
      .set(as('member2'))
      .send({ emoji: '💩' })
      .expect(400);

    const d = await http()
      .delete(`/api/collab/messages/${m.body.id}`)
      .set(as('member'))
      .expect(200);
    expect(d.body).toMatchObject({ state: 'deleted', body: null });
    row = await prisma.collabChatMessage.findUniqueOrThrow({ where: { id: m.body.id } });
    expect(row.body).toBe('Best idea'); // kept for research
    expect(row.deletedAt).toBeTruthy();
    await http()
      .patch(`/api/collab/messages/${m.body.id}`)
      .set(as('member'))
      .send({ body: 'again' })
      .expect(400);

    const before = await http()
      .get(`/api/collab/groups/${ids.group}/messages`)
      .set(as('member2'))
      .expect(200);
    expect(before.body.unread).toBeGreaterThan(0);
    const last = before.body.messages[before.body.messages.length - 1];
    await http()
      .post(`/api/collab/groups/${ids.group}/read`)
      .set(as('member2'))
      .send({ seq: last.seq })
      .expect(201);
    const after = await http()
      .get(`/api/collab/groups/${ids.group}/messages`)
      .set(as('member2'))
      .expect(200);
    expect(after.body.unread).toBe(0);
    expect(after.body.lastReadSeq).toBe(last.seq);
  });

  it('attachments: blocked types, fake content, HEIC and oversize files never reach storage', async () => {
    const count = () => prisma.collabAttachment.count();
    const n = await count();
    await upload(
      'member',
      Buffer.from('MZ fake exe'),
      'tool.exe',
      'application/octet-stream',
    ).expect(400);
    await upload('member', Buffer.from('PK\x03\x04zip'), 'files.zip', 'application/zip').expect(
      400,
    );
    await upload('member', Buffer.from('not really an image'), 'photo.png', 'image/png').expect(
      400,
    );
    await upload(
      'member',
      Buffer.from('MZ\x90\x00 exe in disguise'),
      'notes.txt',
      'text/plain',
    ).expect(400);
    const heic = Buffer.concat([
      Buffer.from([0, 0, 0, 0x18]),
      Buffer.from('ftypheic'),
      Buffer.alloc(16),
    ]);
    await upload('member', heic, 'IMG_0001.jpg', 'image/jpeg').expect(400);
    await prisma.collabCourseConfig.update({
      where: { courseId: ids.course },
      data: { attachmentMaxMb: 1 },
    });
    await upload('member', Buffer.alloc(1.5 * 1024 * 1024, 'a'), 'big.txt', 'text/plain').expect(
      400,
    );
    await prisma.collabCourseConfig.update({
      where: { courseId: ids.course },
      data: { attachmentMaxMb: 20 },
    });
    await upload('teacher', Buffer.from('hello'), 'a.txt', 'text/plain').expect(403);
    expect(await count()).toBe(n);
  });

  it('attachments: photo metadata (EXIF, GPS) is removed before storage', async () => {
    const photo = await sharp({
      create: { width: 64, height: 48, channels: 3, background: '#3366aa' },
    })
      .jpeg()
      .withExif({
        IFD0: { Copyright: 'Secret Owner', Artist: 'Jane Student' },
        IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '1/1 17/1 30/1' },
      })
      .toBuffer();
    expect((await sharp(photo).metadata()).exif).toBeDefined();
    const r = await upload('member', photo, 'campus.jpg', 'image/jpeg').expect(201);
    expect(r.body).toMatchObject({ mime: 'image/jpeg', width: 64, height: 48, isImage: true });
    const row = await prisma.collabAttachment.findUniqueOrThrow({ where: { id: r.body.id } });
    expect(row.metadataStripped).toBe(true);
    const stored = await app.get(BlobService).get(row.objectKey!);
    const meta = await sharp(stored.body).metadata();
    expect(meta.exif).toBeUndefined();
    expect(meta.width).toBe(64);
    expect(stored.body.includes('Secret Owner')).toBe(false);
    expect(stored.body.includes('Jane Student')).toBe(false);

    const dl = await http()
      .get(`/api/collab/attachments/${r.body.id}/download`)
      .set(as('member2'))
      .expect(200);
    expect(dl.body.url).toBeTruthy();
    await http()
      .get(`/api/collab/attachments/${r.body.id}/download`)
      .set(as('nonMember'))
      .expect(403);
    // Used in a message, then pinned to the group's resources.
    const msg = await send('member', 'Photo from the site visit', {
      attachmentIds: [r.body.id],
    }).expect(201);
    expect(msg.body.attachments).toEqual([
      expect.objectContaining({ id: r.body.id, originalName: 'campus.jpg' }),
    ]);
    await send('member2', 'not mine', { attachmentIds: [r.body.id] }).expect(400);
    await http()
      .post(`/api/collab/attachments/${r.body.id}/pin`)
      .set(as('member2'))
      .send({ pinned: true })
      .expect(201);
    const pinned = await http()
      .get(`/api/collab/groups/${ids.group}/attachments?pinned=true`)
      .set(as('member'))
      .expect(200);
    expect(pinned.body.attachments.map((a: { id: string }) => a.id)).toEqual([r.body.id]);
  });

  it('attachments: the scan fails closed (scanner error or down = refused, nothing stored)', async () => {
    const n = await prisma.collabAttachment.count();
    scan.mockResolvedValueOnce({ status: 'error', reason: 'Malware scan failed' });
    await upload('member', Buffer.from('%PDF-1.4 test'), 'a.pdf', 'application/pdf').expect(503);
    scan.mockResolvedValueOnce({ status: 'unavailable' });
    await upload('member', Buffer.from('%PDF-1.4 test'), 'a.pdf', 'application/pdf').expect(503);
    scan.mockResolvedValueOnce({ status: 'infected', reason: 'Eicar-Test-Signature' });
    await upload('member', Buffer.from('%PDF-1.4 test'), 'a.pdf', 'application/pdf').expect(400);
    expect(await prisma.collabAttachment.count()).toBe(n);
    // Local development only: no scanner configured and the explicit switch.
    process.env.COLLAB_ALLOW_UNSCANNED = 'true';
    scan.mockResolvedValueOnce({ status: 'unavailable' });
    const ok = await upload(
      'member',
      Buffer.from('%PDF-1.4 test'),
      'a.pdf',
      'application/pdf',
    ).expect(201);
    delete process.env.COLLAB_ALLOW_UNSCANNED;
    expect(
      (await prisma.collabAttachment.findUniqueOrThrow({ where: { id: ok.body.id } })).scanStatus,
    ).toBe('not_scanned');
  });

  it('staff removal on request: file deleted from storage, text erased, rows kept, security events written', async () => {
    const att = await upload(
      'member',
      Buffer.from('%PDF-1.4 private'),
      'id-card.pdf',
      'application/pdf',
    ).expect(201);
    const msg = await send('member', 'My phone number is 9123 4567', {
      attachmentIds: [att.body.id],
    }).expect(201);
    const key = (await prisma.collabAttachment.findUniqueOrThrow({ where: { id: att.body.id } }))
      .objectKey!;
    expect(await app.get(BlobService).exists(key)).toBe(true);

    await http()
      .post(`/api/collab/admin/groups/${ids.group}/attachments/${att.body.id}/remove`)
      .set(as('member'))
      .send({ reason: 'Personal data' })
      .expect(403);
    await http()
      .post(`/api/collab/admin/groups/${ids.otherGroup}/attachments/${att.body.id}/remove`)
      .set(as('teacher'))
      .send({ reason: 'Personal data' })
      .expect(404);
    await http()
      .post(`/api/collab/admin/groups/${ids.group}/attachments/${att.body.id}/remove`)
      .set(as('teacher'))
      .send({ reason: 'Personal data shared by mistake' })
      .expect(201);
    expect(await app.get(BlobService).exists(key)).toBe(false);
    const row = await prisma.collabAttachment.findUniqueOrThrow({ where: { id: att.body.id } });
    expect(row).toMatchObject({
      objectKey: null,
      removalReason: 'Personal data shared by mistake',
      removedBy: ids.teacher,
    });
    await http()
      .get(`/api/collab/attachments/${att.body.id}/download`)
      .set(as('member'))
      .expect(410);

    const removed = await http()
      .post(`/api/collab/admin/groups/${ids.group}/messages/${msg.body.id}/remove`)
      .set(as('teacher'))
      .send({ reason: 'Phone number' })
      .expect(201);
    expect(removed.body).toMatchObject({ state: 'removed', body: null, attachments: [] });
    const m = await prisma.collabChatMessage.findUniqueOrThrow({ where: { id: msg.body.id } });
    expect(m.body).toBe('');
    expect(m.originalBody).toBeNull();
    expect(m.removalReason).toBe('Phone number');
    const events = (
      await prisma.securityEvent.findMany({ where: { type: 'COLLAB_CONTENT_REMOVED' } })
    ).filter((e) => (e.metadata as { groupId?: string }).groupId === ids.group);
    expect(events.map((e) => (e.metadata as { kind: string }).kind).sort()).toEqual([
      'chat_attachment',
      'chat_message',
    ]);
    expect(events.every((e) => e.userId === ids.teacher)).toBe(true);
  });

  it('comments: threads anchored with Yjs positions, replies, resolve and reopen; staff read only; non-members refused', async () => {
    const anchorStart = Buffer.from([1, 2, 3, 4, 5]).toString('base64');
    const anchorEnd = Buffer.from([6, 7, 8]).toString('base64');
    const t = await http()
      .post(`/api/collab/documents/${ids.doc}/comments`)
      .set(as('member'))
      .send({
        anchorStart,
        anchorEnd,
        quote: 'market size',
        body: 'Source for this?',
        starter: 'question',
      })
      .expect(201);
    await http()
      .post(`/api/collab/comment-threads/${t.body.id}/replies`)
      .set(as('member2'))
      .send({ body: 'Adding it now', starter: 'build' })
      .expect(201);
    await http()
      .post(`/api/collab/comment-threads/${t.body.id}/resolve`)
      .set(as('member2'))
      .send({ resolved: true })
      .expect(201);
    const list = await http()
      .get(`/api/collab/documents/${ids.doc}/comments`)
      .set(as('teacher'))
      .expect(200);
    expect(list.body.threads).toEqual([
      expect.objectContaining({
        id: t.body.id,
        anchorStart,
        anchorEnd,
        quote: 'market size',
        author: 'member',
        resolvedBy: 'member2',
        comments: [
          expect.objectContaining({
            author: 'member',
            body: 'Source for this?',
            starter: 'question',
          }),
          expect.objectContaining({ author: 'member2', body: 'Adding it now', starter: 'build' }),
        ],
      }),
    ]);
    await http()
      .post(`/api/collab/comment-threads/${t.body.id}/resolve`)
      .set(as('member'))
      .send({ resolved: false })
      .expect(201);
    expect(
      (await prisma.collabCommentThread.findUniqueOrThrow({ where: { id: t.body.id } })).resolvedAt,
    ).toBeNull();
    await http()
      .post(`/api/collab/documents/${ids.doc}/comments`)
      .set(as('teacher'))
      .send({ anchorStart, anchorEnd, quote: 'x', body: 'y' })
      .expect(403);
    await http().get(`/api/collab/documents/${ids.doc}/comments`).set(as('nonMember')).expect(403);
    await http()
      .post(`/api/collab/comment-threads/${t.body.id}/replies`)
      .set(as('nonMember'))
      .send({ body: 'sneaky' })
      .expect(403);
    await http()
      .post(`/api/collab/documents/${ids.doc}/comments`)
      .set(as('member'))
      .send({ anchorStart, anchorEnd, quote: 'x', body: 'y', starter: 'shout' })
      .expect(400);
  });

  it('switch off: chat, attachment and comment routes are 404', async () => {
    process.env.COLLAB_ENABLED = 'false';
    try {
      await http().get(`/api/collab/groups/${ids.group}/messages`).set(as('member')).expect(404);
      await http().get(`/api/collab/documents/${ids.doc}/comments`).set(as('member')).expect(404);
      await http().post(`/api/collab/groups/${ids.group}/rt-ticket`).set(as('member')).expect(404);
    } finally {
      process.env.COLLAB_ENABLED = 'true';
    }
  });
});
