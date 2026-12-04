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

  it('submissions: an immutable server-made copy; members and staff see it; rules enforced', async () => {
    const project = await prisma.collabGroup.findUnique({
      where: { id: ids.group },
      select: { projectId: true },
    });
    const ms = await http()
      .post(`/api/collab/admin/projects/${project!.projectId}/milestones`)
      .set(as('teacher'))
      .send({ title: 'Proposal' })
      .expect(201);
    // Editor content lives in the 'default' XML fragment (Tiptap Collaboration).
    const editorDoc = new Y.Doc();
    const para = new Y.XmlElement('paragraph');
    const txt = new Y.XmlText();
    txt.insert(0, 'Hello group, our plan');
    para.insert(0, [txt]);
    editorDoc.getXmlFragment('default').insert(0, [para]);
    const upd = Y.encodeStateAsUpdate(editorDoc);
    await prisma.collabDocUpdate.create({
      data: {
        documentId: ids.doc,
        userId: ids.member,
        yjsClientId: BigInt(editorDoc.clientID),
        update: Buffer.from(upd),
        byteLen: upd.byteLength,
      },
    });
    const sub = await http()
      .post(`/api/collab/groups/${ids.group}/submissions`)
      .set(as('member'))
      .send({ milestoneId: ms.body.id, documentId: ids.doc })
      .expect(201);
    const row = await prisma.collabSubmission.findUnique({
      where: { id: sub.body.id },
      include: { snapshot: true },
    });
    expect(row?.snapshot.reason).toBe('submission');
    expect(row?.html).toContain('Hello group');
    expect(row?.html).toContain('Milestone: Proposal');
    await expect(
      prisma.collabSubmission.update({ where: { id: sub.body.id }, data: { html: 'x' } }),
    ).rejects.toThrow(/append-only/);
    await expect(prisma.collabSubmission.delete({ where: { id: sub.body.id } })).rejects.toThrow(
      /append-only/,
    );

    const list = await http()
      .get(`/api/collab/groups/${ids.group}/submissions`)
      .set(as('member2'))
      .expect(200);
    expect(list.body.submissions).toEqual([
      expect.objectContaining({
        id: sub.body.id,
        milestoneTitle: 'Proposal',
        documentTitle: 'Proposal',
        submittedBy: 'member',
      }),
    ]);
    const file = await http()
      .get(`/api/collab/submissions/${sub.body.id}/html`)
      .set(as('teacher'))
      .expect(200);
    expect(file.headers['content-type']).toMatch(/text\/html/);
    expect(file.headers['content-disposition']).toMatch(/attachment; filename=/);
    expect(file.headers['content-security-policy']).toContain("default-src 'none'");
    await http()
      .get(`/api/collab/submissions/${sub.body.id}/html`)
      .set(as('nonMember'))
      .expect(403);

    await http()
      .post(`/api/collab/groups/${ids.group}/submissions`)
      .set(as('nonMember'))
      .send({ milestoneId: ms.body.id, documentId: ids.doc })
      .expect(403);
    await http()
      .post(`/api/collab/groups/${ids.group}/submissions`)
      .set(as('teacher'))
      .send({ milestoneId: ms.body.id, documentId: ids.doc })
      .expect(403);
    const otherProject = await http()
      .post(`/api/collab/admin/courses/${ids.course}/projects`)
      .set(as('teacher'))
      .send({ title: 'Other' })
      .expect(201);
    const otherMs = await http()
      .post(`/api/collab/admin/projects/${otherProject.body.id}/milestones`)
      .set(as('teacher'))
      .send({ title: 'X' })
      .expect(201);
    await http()
      .post(`/api/collab/groups/${ids.group}/submissions`)
      .set(as('member'))
      .send({ milestoneId: otherMs.body.id, documentId: ids.doc })
      .expect(400);

    const overview = await http()
      .get(`/api/collab/admin/courses/${ids.course}/groups-overview`)
      .set(as('teacher'))
      .expect(200);
    expect(overview.body[0]).toMatchObject({
      id: ids.group,
      name: 'G',
      submissions: [expect.objectContaining({ milestoneTitle: 'Proposal' })],
    });
    expect(overview.body[0].members.map((m: { name: string }) => m.name).sort()).toEqual([
      'member',
      'member2',
    ]);
  });

  it('workspace data: members write, staff read; dataset previews for CSV and XLSX', async () => {
    const w = await http()
      .get(`/api/collab/groups/${ids.group}/workspace`)
      .set(as('member'))
      .expect(200);
    expect(w.body).toMatchObject({
      access: 'write',
      group: { id: ids.group },
      project: { title: 'P' },
    });
    const staff = await http()
      .get(`/api/collab/groups/${ids.group}/workspace`)
      .set(as('teacher'))
      .expect(200);
    expect(staff.body.access).toBe('read');
    await http().get(`/api/collab/groups/${ids.group}/workspace`).set(as('nonMember')).expect(403);

    const project = await prisma.collabGroup.findUnique({
      where: { id: ids.group },
      select: { projectId: true },
    });
    const csv = await http()
      .post(`/api/collab/admin/projects/${project!.projectId}/resources`)
      .set(as('teacher'))
      .attach('file', Buffer.from('quarter,revenue\n2026-Q1,100\n2026-Q2,"1,250"\n'), {
        filename: 'figures.csv',
        contentType: 'text/csv',
      })
      .expect(201);
    expect(csv.body.kind).toBe('dataset');
    const pv = await http()
      .get(`/api/collab/resources/${csv.body.id}/preview`)
      .set(as('member'))
      .expect(200);
    expect(pv.body).toMatchObject({
      columns: ['quarter', 'revenue'],
      rows: [
        ['2026-Q1', '100'],
        ['2026-Q2', '1,250'],
      ],
      totalRows: 2,
      truncated: false,
    });
    await http()
      .get(`/api/collab/resources/${csv.body.id}/preview`)
      .set(as('nonMember'))
      .expect(403);

    const ExcelJS = (await import('exceljs')).default;
    const wb = new ExcelJS.Workbook();
    const sheet = wb.addWorksheet('Data');
    sheet.addRow(['bucket', 'public']);
    sheet.addRow(['orders', 'yes']);
    const xlsx = Buffer.from(await wb.xlsx.writeBuffer());
    const xr = await http()
      .post(`/api/collab/admin/projects/${project!.projectId}/resources`)
      .set(as('teacher'))
      .attach('file', xlsx, {
        filename: 'inventory.xlsx',
        contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      })
      .expect(201);
    const xp = await http()
      .get(`/api/collab/resources/${xr.body.id}/preview`)
      .set(as('member2'))
      .expect(200);
    expect(xp.body).toMatchObject({
      columns: ['bucket', 'public'],
      rows: [['orders', 'yes']],
      sheet: 'Data',
    });

    // "Open as a group spreadsheet": the whole table (up to 5,000 rows), members only.
    const many = ['n,value', ...Array.from({ length: 120 }, (_, i) => `${i},${i * 2}`)].join(
      String.fromCharCode(10),
    );
    const big = await http()
      .post(`/api/collab/admin/projects/${project!.projectId}/resources`)
      .set(as('teacher'))
      .attach('file', Buffer.from(many), { filename: 'many.csv', contentType: 'text/csv' })
      .expect(201);
    const preview = await http()
      .get(`/api/collab/resources/${big.body.id}/preview`)
      .set(as('member'))
      .expect(200);
    expect(preview.body.rows).toHaveLength(50);
    const table = await http()
      .get(`/api/collab/resources/${big.body.id}/table`)
      .set(as('member'))
      .expect(200);
    expect(table.body).toMatchObject({ columns: ['n', 'value'], totalRows: 120, truncated: false });
    expect(table.body.rows).toHaveLength(120);
    await http().get(`/api/collab/resources/${big.body.id}/table`).set(as('nonMember')).expect(403);
  });

  it('spreadsheets: a document kind of their own, not offered as a submission', async () => {
    const sheet = await http()
      .post(`/api/collab/groups/${ids.group}/documents`)
      .set(as('member'))
      .send({ title: 'Budget', kind: 'sheet' })
      .expect(201);
    expect(sheet.body.kind).toBe('sheet');
    const list = await http()
      .get(`/api/collab/groups/${ids.group}/documents`)
      .set(as('member2'))
      .expect(200);
    expect(list.body.documents.find((d: { id: string }) => d.id === sheet.body.id)).toMatchObject({
      kind: 'sheet',
    });
    await http()
      .post(`/api/collab/groups/${ids.group}/documents`)
      .set(as('member'))
      .send({ title: 'Bad', kind: 'presentation' })
      .expect(400);
    const project = await prisma.collabGroup.findUnique({
      where: { id: ids.group },
      select: { projectId: true },
    });
    const ms = await http()
      .post(`/api/collab/admin/projects/${project!.projectId}/milestones`)
      .set(as('teacher'))
      .send({ title: 'Data' })
      .expect(201);
    const refused = await http()
      .post(`/api/collab/groups/${ids.group}/submissions`)
      .set(as('member'))
      .send({ milestoneId: ms.body.id, documentId: sheet.body.id })
      .expect(400);
    expect(refused.body.message).toContain('Spreadsheets cannot be submitted yet');
  });

  it('switch off: every document route is 404', async () => {
    delete process.env.COLLAB_ENABLED;
    await http().get(`/api/collab/groups/${ids.group}/documents`).set(as('member')).expect(404);
    await http().post(`/api/collab/documents/${ids.doc}/ticket`).set(as('member')).expect(404);
    process.env.COLLAB_ENABLED = 'true';
  });
});
