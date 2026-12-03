/**
 * Collaborative project course, Prompt 8: paste sources and the Sources
 * panel, through the real app and test database (the AI model is stubbed).
 */
// The app first: importing the LLM service before it creates a module cycle.
import { createTestApp, cleanDatabase } from '../test/setup';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { randomUUID } from 'node:crypto';
import { PrismaService } from '../prisma';
import { LlmService } from '../rag/llm.service';
import { wipeCollabTables } from './test-helpers';

const PASSWORD = 'Collab-Test-Pass-1!';
const REPLY =
  'Operating expenses grew faster than revenue in 2025, so net income fell even though sales were higher than in 2024.';
const WIKI_HTML = `<meta charset='utf-8'><span>Singapore is an <a href="https://en.wikipedia.org/wiki/Island_country">island country</a> and <a href="https://en.wikipedia.org/wiki/City-state">city-state</a> in Southeast Asia.</span>`;
const WIKI_TEXT = 'Singapore is an island country and city-state in Southeast Asia.';

describe('Collab paste sources (integration)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  const env = { enabled: process.env.COLLAB_ENABLED };
  const http = () => request(app.getHttpServer());
  type Key = 'teacher' | 'member' | 'member2' | 'outsider';
  const tokens = {} as Record<Key, string>;
  const ids = {} as Record<
    Key | 'course' | 'project' | 'group' | 'group2' | 'doc' | 'doc2' | 'otherDoc',
    string
  >;
  const as = (k: Key) => ({ Authorization: `Bearer ${tokens[k]}` });
  const paste = (k: Key, body: Record<string, unknown>, group = ids.group) =>
    http()
      .post(`/api/collab/groups/${group}/pastes`)
      .set(as(k))
      .send({ documentId: ids.doc, ...body });

  beforeAll(async () => {
    process.env.COLLAB_ENABLED = 'true';
    ({ app, prisma } = await createTestApp());
    const llm = app.get(LlmService);
    jest.spyOn(llm, 'hasApiKey').mockResolvedValue(true);
    jest.spyOn(llm, 'callLlmStructured').mockResolvedValue({
      content: REPLY,
      promptTokens: 10,
      completionTokens: 10,
      model: 'test-model',
      provider: 'test',
    });
    await wipeCollabTables(prisma);
    await cleanDatabase(prisma);
    for (const [k, role] of [
      ['teacher', 'teacher'],
      ['member', 'student'],
      ['member2', 'student'],
      ['outsider', 'student'],
    ] as const) {
      const r = await http()
        .post('/api/auth/register')
        .send({ email: `${k}@paste.test`, password: PASSWORD, termsAccepted: true, name: k, role });
      tokens[k] = r.body.accessToken;
      ids[k] = r.body.user.id;
    }
    ids.course = (
      await http()
        .post('/api/collab/admin/courses')
        .set(as('teacher'))
        .send({ title: 'Paste course' })
        .expect(201)
    ).body.id;
    for (const k of ['member', 'member2', 'outsider'] as const) {
      await prisma.enrollment.create({ data: { studentId: ids[k], courseId: ids.course } });
    }
    ids.project = (
      await http()
        .post(`/api/collab/admin/courses/${ids.course}/projects`)
        .set(as('teacher'))
        .send({ title: 'P' })
        .expect(201)
    ).body.id;
    for (const [key, name, members] of [
      ['group', 'G', ['member', 'member2']],
      ['group2', 'G2', ['outsider']],
    ] as const) {
      ids[key] = (
        await http()
          .post(`/api/collab/admin/projects/${ids.project}/groups`)
          .set(as('teacher'))
          .send({ name })
          .expect(201)
      ).body.id;
      for (const m of members) {
        await http()
          .post(`/api/collab/admin/groups/${ids[key]}/members`)
          .set(as('teacher'))
          .send({ userId: ids[m] })
          .expect(201);
      }
    }
    const mkDoc = async (k: Key, group: string, title: string) =>
      (
        await http()
          .post(`/api/collab/groups/${group}/documents`)
          .set(as(k))
          .send({ title })
          .expect(201)
      ).body.id as string;
    ids.doc = await mkDoc('member', ids.group, 'Report');
    ids.doc2 = await mkDoc('member', ids.group, 'Notes');
    ids.otherDoc = await mkDoc('outsider', ids.group2, 'Other group doc');
  }, 60_000);

  afterAll(async () => {
    if (env.enabled === undefined) delete process.env.COLLAB_ENABLED;
    else process.env.COLLAB_ENABLED = env.enabled;
    await wipeCollabTables(prisma);
    await cleanDatabase(prisma);
    await app.close();
  });

  it('own AI reply (beats HTML hints): "My AI assistant", with an AI link', async () => {
    const ask = await http()
      .post(`/api/collab/groups/${ids.group}/ai/messages`)
      .set(as('member'))
      .send({ question: 'Why did income fall?' })
      .expect(201);
    const r = await paste('member', {
      text: REPLY,
      html: `<p>${REPLY}</p>${WIKI_HTML}`,
      startRel: 'AQID',
      endRel: 'BAUG',
    }).expect(201);
    expect(r.body.paste).toMatchObject({
      method: 'own_ai',
      sourceTitle: 'My AI assistant',
      startRel: 'AQID',
      endRel: 'BAUG',
    });
    expect(r.body.ai.aiMessageId).toBe(ask.body.reply.id);
    const row = await prisma.collabPasteProvenance.findUniqueOrThrow({
      where: { id: r.body.paste.id },
    });
    expect(row.aiLinkId).toBeTruthy();
    const link = await prisma.collabAiLink.findUniqueOrThrow({ where: { id: row.aiLinkId! } });
    expect(link.method).toBe('paste_match');
  });

  it('browser extension copy event (beats HTML hints): full address kept in the collab tables', async () => {
    const text =
      'Retail sales in Singapore fell 2.1 per cent in October compared with a year earlier.';
    await http()
      .post('/api/collab/copy-events')
      .set(as('member'))
      .send({
        url: 'https://www.straitstimes.com/business/retail-sales-oct?ref=home',
        title: 'Retail sales dip',
        text,
      })
      .expect(201);
    const stored = await prisma.collabCopyEvent.findFirstOrThrow({ where: { userId: ids.member } });
    expect(JSON.stringify(stored)).not.toContain('per cent'); // only a hash of the text
    const r = await paste('member', { text: text.toUpperCase(), html: WIKI_HTML }).expect(201);
    expect(r.body.paste).toMatchObject({
      method: 'extension',
      sourceUrl: 'https://www.straitstimes.com/business/retail-sales-oct?ref=home',
      sourceDomain: 'straitstimes.com',
      sourceTitle: 'Retail sales dip',
    });
    // Another student's copy events never match.
    const other = await paste('member2', { text }).expect(201);
    expect(other.body.paste.method).not.toBe('extension');
  });

  it('HTML hints: domain with lower confidence; one source per website', async () => {
    const r = await paste('member', { text: WIKI_TEXT, html: WIKI_HTML }).expect(201);
    expect(r.body.paste).toMatchObject({
      method: 'html_hint',
      sourceDomain: 'en.wikipedia.org',
      sourceUrl: null,
      confidence: 0.5,
    });
    await paste('member2', { text: `${WIKI_TEXT} Again.`, html: WIKI_HTML }).expect(201);
    expect(
      await prisma.collabSource.count({
        where: { groupId: ids.group, domain: 'en.wikipedia.org' },
      }),
    ).toBe(1);
    // Links to GALS itself are not a source.
    const own = await paste('member', {
      text: 'See the project page on our course site for details.',
      html: '<a href="https://gals.example.edu/student/x">project page</a><a href="https://gals.example.edu/y">y</a>',
      ownHost: 'gals.example.edu',
    }).expect(201);
    expect(own.body.paste.method).toBe('unknown');
  });

  it('internal: another document of the group or the chat; same document ignored; other groups not trusted', async () => {
    const fromDoc = await paste('member', {
      text: 'Copied from our notes document about the store.',
      marker: { kind: 'document', id: ids.doc2 },
    }).expect(201);
    expect(fromDoc.body.paste).toMatchObject({
      method: 'internal',
      internalRef: `document:${ids.doc2}`,
      sourceTitle: 'Notes',
      confidence: 1,
    });
    const viaHtml = await paste('member', {
      text: 'Copied from our notes document, marker in the HTML.',
      html: `<!--gals-source:{"kind":"document","id":"${ids.doc2}"}--><p>x</p>`,
    }).expect(201);
    expect(viaHtml.body.paste.method).toBe('internal');
    const same = await paste('member', {
      text: 'Moving a sentence inside the report itself.',
      marker: { kind: 'document', id: ids.doc },
    }).expect(201);
    expect(same.body).toEqual({ recorded: false });
    const foreign = await paste('member', {
      text: 'Text from a document of another group.',
      marker: { kind: 'document', id: ids.otherDoc },
    }).expect(201);
    expect(foreign.body.paste.method).toBe('unknown');

    const chatText = 'We agreed to open the second store in Jurong in March.';
    await http()
      .post(`/api/collab/groups/${ids.group}/messages`)
      .set(as('member2'))
      .send({ clientId: randomUUID(), body: chatText })
      .expect(201);
    const fromChat = await paste('member', { text: chatText }).expect(201);
    expect(fromChat.body.paste).toMatchObject({
      method: 'internal',
      internalRef: 'chat',
      confidence: expect.closeTo(0.7, 5),
    });
    const marked = await paste('member', {
      text: 'Anything copied out of the group chat panel.',
      marker: { kind: 'chat', groupId: ids.group },
    }).expect(201);
    expect(marked.body.paste).toMatchObject({
      method: 'internal',
      internalRef: 'chat',
      confidence: 1,
    });
  });

  it('unknown, then "Add source" by the person who pasted it (website or other kinds)', async () => {
    const r = await paste('member', {
      text: 'A sentence typed somewhere else and pasted in.',
    }).expect(201);
    expect(r.body.paste).toMatchObject({ method: 'unknown', confidence: 0 });
    const id = r.body.paste.id;
    await http()
      .patch(`/api/collab/pastes/${id}/source`)
      .set(as('member2'))
      .send({ kind: 'website', url: 'https://x.org' })
      .expect(403);
    await http()
      .patch(`/api/collab/pastes/${id}/source`)
      .set(as('member'))
      .send({ kind: 'website', url: 'not a url' })
      .expect(400);
    const added = await http()
      .patch(`/api/collab/pastes/${id}/source`)
      .set(as('member'))
      .send({ kind: 'website', url: 'https://www.mas.gov.sg/statistics', title: 'MAS statistics' })
      .expect(200);
    expect(added.body.paste).toMatchObject({
      method: 'manual',
      sourceDomain: 'mas.gov.sg',
      sourceTitle: 'MAS statistics',
      confidence: 1,
    });
    const r2 = await paste('member', {
      text: 'Another sentence from my own lecture notes, pasted.',
    }).expect(201);
    const notes = await http()
      .patch(`/api/collab/pastes/${r2.body.paste.id}/source`)
      .set(as('member'))
      .send({ kind: 'notes', title: 'Week 3 lecture notes' })
      .expect(200);
    expect(notes.body.source.kind).toBe('notes');
    expect((await paste('member', { text: 'too short' }).expect(201)).body).toEqual({
      recorded: false,
    });
  });

  it('chips data and the Sources panel: grouped by website, who used it and where; manual sources', async () => {
    await http()
      .post(`/api/collab/groups/${ids.group}/sources`)
      .set(as('member2'))
      .send({ kind: 'textbook', title: 'Corporate Finance, 4th edition' })
      .expect(201);
    await http()
      .post(`/api/collab/groups/${ids.group}/sources`)
      .set(as('member2'))
      .send({ kind: 'website' })
      .expect(400);
    const list = await http()
      .get(`/api/collab/documents/${ids.doc}/pastes`)
      .set(as('member2'))
      .expect(200);
    expect(list.body.pastes.length).toBeGreaterThan(5);
    expect(list.body.pastes[0]).toMatchObject({ author: 'member', documentId: ids.doc });
    await http().get(`/api/collab/documents/${ids.doc}/pastes`).set(as('teacher')).expect(200);
    await http().get(`/api/collab/documents/${ids.doc}/pastes`).set(as('outsider')).expect(403);
    await paste('outsider', { text: WIKI_TEXT }).expect(403);
    await paste('teacher', { text: WIKI_TEXT }).expect(403);

    const s = await http()
      .get(`/api/collab/groups/${ids.group}/sources`)
      .set(as('member'))
      .expect(200);
    const wiki = s.body.groups.find((g: { domain: string }) => g.domain === 'en.wikipedia.org');
    expect(wiki.sources[0]).toMatchObject({
      kind: 'website',
      addedVia: 'paste',
      pasteCount: 2,
      usedIn: ['Report'],
    });
    expect(wiki.sources[0].usedBy.sort()).toEqual(['member', 'member2']);
    expect(s.body.groups.map((g: { label: string }) => g.label)).toEqual(
      expect.arrayContaining(['straitstimes.com', 'mas.gov.sg', 'notes', 'textbook']),
    );
    expect(s.body.other).toMatchObject({ ownAi: 1 });
    expect(s.body.other.internal).toBeGreaterThanOrEqual(4);
    const g2 = await http()
      .get(`/api/collab/groups/${ids.group2}/sources`)
      .set(as('outsider'))
      .expect(200);
    expect(g2.body.groups).toEqual([]);
  });

  it('switch off: paste and source routes are 404', async () => {
    process.env.COLLAB_ENABLED = 'false';
    try {
      await paste('member', { text: WIKI_TEXT }).expect(404);
      await http().get(`/api/collab/groups/${ids.group}/sources`).set(as('member')).expect(404);
    } finally {
      process.env.COLLAB_ENABLED = 'true';
    }
  });
});
