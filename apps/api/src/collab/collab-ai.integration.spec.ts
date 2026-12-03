/**
 * Collaborative project course, Prompt 7: the private AI assistant and AI
 * provenance (through the real app and test database; the model call itself
 * is stubbed).
 */
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import * as Y from 'yjs';
import { randomUUID } from 'node:crypto';
// The app first: importing the LLM service before it creates a module cycle.
import { createTestApp, cleanDatabase } from '../test/setup';
import { PrismaService } from '../prisma';
import { LlmService } from '../rag/llm.service';
import { GROUNDING_CONTRACT } from '../rag/shared/grounded-prompt';
import { wipeCollabTables } from './test-helpers';

const PASSWORD = 'Collab-Test-Pass-1!';
const REPLY =
  'Revenue grew in every quarter of 2025, but net income fell because operating expenses rose faster than sales [Source 3: Resource: Figures]. Your draft should say this in the first paragraph.';

describe('Collab private AI assistant (integration)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let llmCall: jest.SpyInstance;
  let hasKey: jest.SpyInstance;
  const env = { enabled: process.env.COLLAB_ENABLED };
  const http = () => request(app.getHttpServer());
  type Key = 'teacher' | 'member' | 'member2' | 'nonMember';
  const tokens = {} as Record<Key, string>;
  const ids = {} as Record<Key | 'course' | 'project' | 'group' | 'doc' | 'resource', string>;
  const as = (k: Key) => ({ Authorization: `Bearer ${tokens[k]}` });
  const ask = (k: Key, body: Record<string, unknown>) =>
    http().post(`/api/collab/groups/${ids.group}/ai/messages`).set(as(k)).send(body);

  beforeAll(async () => {
    process.env.COLLAB_ENABLED = 'true';
    ({ app, prisma } = await createTestApp());
    const llm = app.get(LlmService);
    hasKey = jest.spyOn(llm, 'hasApiKey').mockResolvedValue(true);
    llmCall = jest.spyOn(llm, 'callLlmStructured').mockResolvedValue({
      content: REPLY,
      promptTokens: 900,
      completionTokens: 60,
      model: 'test-model',
      provider: 'test',
    });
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
        .send({ email: `${k}@ai.test`, password: PASSWORD, termsAccepted: true, name: k, role });
      tokens[k] = r.body.accessToken;
      ids[k] = r.body.user.id;
    }
    ids.course = (
      await http()
        .post('/api/collab/admin/courses')
        .set(as('teacher'))
        .send({ title: 'AI course' })
        .expect(201)
    ).body.id;
    for (const k of ['member', 'member2', 'nonMember'] as const) {
      await prisma.enrollment.create({ data: { studentId: ids[k], courseId: ids.course } });
    }
    ids.project = (
      await http()
        .post(`/api/collab/admin/courses/${ids.course}/projects`)
        .set(as('teacher'))
        .send({ title: 'Retail case' })
        .expect(201)
    ).body.id;
    await http()
      .patch(`/api/collab/admin/projects/${ids.project}`)
      .set(as('teacher'))
      .send({ briefHtml: '<h2>Harbourline</h2><p>Decide whether to open a second store.</p>' })
      .expect(200);
    ids.resource = (
      await http()
        .post(`/api/collab/admin/projects/${ids.project}/resources`)
        .set(as('teacher'))
        .field('title', 'Figures')
        .attach('file', Buffer.from('quarter,revenue\n2025Q1,100\n2025Q2,120\n'), {
          filename: 'figures.csv',
          contentType: 'text/csv',
        })
        .expect(201)
    ).body.id;
    ids.group = (
      await http()
        .post(`/api/collab/admin/projects/${ids.project}/groups`)
        .set(as('teacher'))
        .send({ name: 'G' })
        .expect(201)
    ).body.id;
    for (const k of ['member', 'member2'] as const) {
      await http()
        .post(`/api/collab/admin/groups/${ids.group}/members`)
        .set(as('teacher'))
        .send({ userId: ids[k] })
        .expect(201);
    }
    ids.doc = (
      await http()
        .post(`/api/collab/groups/${ids.group}/documents`)
        .set(as('member'))
        .send({ title: 'Report' })
        .expect(201)
    ).body.id;
    const ydoc = new Y.Doc();
    const para = new Y.XmlElement('paragraph');
    const txt = new Y.XmlText();
    txt.insert(0, 'Our draft says sales are flat.');
    para.insert(0, [txt]);
    ydoc.getXmlFragment('default').insert(0, [para]);
    const upd = Y.encodeStateAsUpdate(ydoc);
    await prisma.collabDocUpdate.create({
      data: {
        documentId: ids.doc,
        userId: ids.member,
        yjsClientId: BigInt(ydoc.clientID),
        update: Buffer.from(upd),
        byteLen: upd.byteLength,
      },
    });
  }, 60_000);

  afterAll(async () => {
    if (env.enabled === undefined) delete process.env.COLLAB_ENABLED;
    else process.env.COLLAB_ENABLED = env.enabled;
    await wipeCollabTables(prisma);
    await cleanDatabase(prisma);
    await app.close();
  });

  let replyId = '';
  let turnId = '';

  it('answers grounded in the brief, the open document and opened resources, on the teacher key; records the turn', async () => {
    llmCall.mockClear();
    const r = await ask('member', {
      question: 'Is our draft right about sales?',
      documentId: ids.doc,
      resourceIds: [ids.resource],
    }).expect(201);
    expect(r.body.reply).toMatchObject({ role: 'assistant', content: REPLY });
    expect(r.body.reply.citations.map((c: { label: string }) => c.label)).toEqual([
      'Source 1: Project brief',
      'Source 2: Document: Report',
      'Source 3: Resource: Figures',
    ]);
    replyId = r.body.reply.id;
    turnId = r.body.reply.llmTurnId;

    const [ownerId, req, usage] = llmCall.mock.calls[0]!;
    expect(ownerId).toBe(ids.teacher); // billed like the lesson assistant: the course teacher's key
    expect(usage).toEqual({
      feature: 'collab_assistant',
      courseId: ids.course,
      triggeredByUserId: ids.member,
    });
    expect(req.systemPrompt).toContain(GROUNDING_CONTRACT);
    const userText = JSON.stringify(req.messages);
    expect(userText).toContain('Decide whether to open a second store.');
    expect(userText).toContain('Our draft says sales are flat.');
    expect(userText).toContain('2025Q2,120');
    expect(userText).toContain('[Source 2: Document: Report]');

    const turn = await prisma.llmTurn.findUniqueOrThrow({ where: { id: turnId } });
    expect(turn).toMatchObject({
      channel: 'collab_assistant',
      userId: ids.member,
      courseId: ids.course,
      model: 'test-model',
    });
    expect(turn.requestMessageId).toBe(r.body.question.id);
  });

  it('privacy: teammates, non-members and staff on the student door cannot read or use a conversation; staff read it on the staff door', async () => {
    const own = await http()
      .get(`/api/collab/groups/${ids.group}/ai`)
      .set(as('member'))
      .expect(200);
    expect(own.body.messages.map((m: { role: string }) => m.role)).toEqual(['user', 'assistant']);
    const mate = await http()
      .get(`/api/collab/groups/${ids.group}/ai`)
      .set(as('member2'))
      .expect(200);
    expect(mate.body.messages).toEqual([]);
    await http().get(`/api/collab/groups/${ids.group}/ai`).set(as('nonMember')).expect(403);
    await http().get(`/api/collab/groups/${ids.group}/ai`).set(as('teacher')).expect(403);
    // A teammate cannot attach the member's reply to anything, and learns nothing about it.
    await http()
      .post('/api/collab/ai/links')
      .set(as('member2'))
      .send({ aiMessageId: replyId, method: 'insert', documentId: ids.doc })
      .expect(404);
    const probe = await http()
      .post(`/api/collab/groups/${ids.group}/ai/paste-match`)
      .set(as('member2'))
      .send({ documentId: ids.doc, text: REPLY })
      .expect(201);
    expect(probe.body).toEqual({ matched: false });
    await http()
      .get(`/api/collab/admin/groups/${ids.group}/ai-conversations`)
      .set(as('member2'))
      .expect(403);
    const staff = await http()
      .get(`/api/collab/admin/groups/${ids.group}/ai-conversations`)
      .set(as('teacher'))
      .expect(200);
    expect(staff.body.conversations).toEqual([
      expect.objectContaining({ userId: ids.member, name: 'member', messages: expect.any(Array) }),
    ]);
    expect(staff.body.conversations[0].messages[1].content).toBe(REPLY);
  });

  it('links: insert into a document, share to the chat, and paste match all record where the AI text went', async () => {
    const ins = await http()
      .post('/api/collab/ai/links')
      .set(as('member'))
      .send({
        aiMessageId: replyId,
        method: 'insert',
        documentId: ids.doc,
        positionRel: Buffer.from([1, 2, 3]).toString('base64'),
      })
      .expect(201);
    expect(ins.body.method).toBe('insert');

    const chat = await http()
      .post(`/api/collab/groups/${ids.group}/messages`)
      .set(as('member'))
      .send({ clientId: randomUUID(), body: `From my AI assistant:\n${REPLY}` })
      .expect(201);
    await http()
      .post('/api/collab/ai/links')
      .set(as('member'))
      .send({ aiMessageId: replyId, method: 'share', chatMessageId: chat.body.id })
      .expect(201);
    const mateChat = await http()
      .post(`/api/collab/groups/${ids.group}/messages`)
      .set(as('member2'))
      .send({ clientId: randomUUID(), body: 'not yours' })
      .expect(201);
    await http()
      .post('/api/collab/ai/links')
      .set(as('member'))
      .send({ aiMessageId: replyId, method: 'share', chatMessageId: mateChat.body.id })
      .expect(400);

    // Pasting part of the reply (citation dropped, case and spacing changed) matches.
    const pasted =
      'revenue grew in every quarter of 2025,  but net income fell because operating expenses rose faster than sales.';
    const pm = await http()
      .post(`/api/collab/groups/${ids.group}/ai/paste-match`)
      .set(as('member'))
      .send({ documentId: ids.doc, text: pasted })
      .expect(201);
    expect(pm.body).toMatchObject({ matched: true, aiMessageId: replyId, llmTurnId: turnId });
    expect(pm.body.similarity).toBeGreaterThanOrEqual(0.6);
    const none = await http()
      .post(`/api/collab/groups/${ids.group}/ai/paste-match`)
      .set(as('member'))
      .send({
        documentId: ids.doc,
        text: 'Our group thinks the second store should open in Jurong next year, with a smaller team.',
      })
      .expect(201);
    expect(none.body).toEqual({ matched: false });

    const links = await prisma.collabAiLink.findMany({
      where: { aiMessageId: replyId },
      orderBy: { createdAt: 'asc' },
    });
    expect(links.map((l) => [l.method, l.target])).toEqual([
      ['insert', 'document'],
      ['share', 'chat'],
      ['paste_match', 'document'],
    ]);
    expect(links.every((l) => l.llmTurnId === turnId && l.userId === ids.member)).toBe(true);
    expect(links[1]!.chatMessageId).toBe(chat.body.id);
    expect(links[2]!.similarity).toBeGreaterThanOrEqual(0.6);
  });

  it('daily cap per student (course setting): refused before any model call once used up', async () => {
    await http()
      .patch(`/api/collab/admin/courses/${ids.course}/settings`)
      .set(as('member'))
      .send({ aiDailyCap: 2 })
      .expect(403);
    await http()
      .patch(`/api/collab/admin/courses/${ids.course}/settings`)
      .set(as('teacher'))
      .send({ aiDailyCap: 2 })
      .expect(200);
    const second = await ask('member', { question: 'And costs?' }).expect(201);
    expect(second.body.cap).toEqual({ limit: 2, usedToday: 2 });
    llmCall.mockClear();
    const third = await ask('member', { question: 'One more?' }).expect(429);
    expect(third.body.message).toContain('You have used all 2 AI questions for today');
    expect(llmCall).not.toHaveBeenCalled();
    // The cap is per student: a teammate still has questions left.
    await ask('member2', { question: 'Hello?' }).expect(201);
    const list = await http()
      .get(`/api/collab/groups/${ids.group}/ai`)
      .set(as('member'))
      .expect(200);
    expect(list.body.cap).toEqual({ limit: 2, usedToday: 2 });
    await http()
      .patch(`/api/collab/admin/courses/${ids.course}/settings`)
      .set(as('teacher'))
      .send({ aiDailyCap: null })
      .expect(200);
  });

  it('no AI key for the course, or a failed model call: a clear message, and the question is kept', async () => {
    hasKey.mockResolvedValueOnce(false);
    const noKey = await ask('member2', { question: 'Anyone there?' }).expect(400);
    expect(noKey.body.message).toContain('not set up for this course');
    llmCall.mockRejectedValueOnce(new Error('provider timeout'));
    const failed = await ask('member2', { question: 'Try again?' }).expect(502);
    expect(failed.body.message).toContain('could not answer just now');
    const kept = await prisma.collabAiMessage.findFirst({ where: { content: 'Try again?' } });
    expect(kept?.role).toBe('user');
  });

  it('only documents and resources of the group are used', async () => {
    const otherProject = (
      await http()
        .post(`/api/collab/admin/courses/${ids.course}/projects`)
        .set(as('teacher'))
        .send({ title: 'Other' })
        .expect(201)
    ).body.id;
    const otherRes = (
      await http()
        .post(`/api/collab/admin/projects/${otherProject}/links`)
        .set(as('teacher'))
        .send({ title: 'Elsewhere', url: 'https://example.org' })
        .expect(201)
    ).body.id;
    llmCall.mockClear();
    const r = await ask('member', { question: 'What about this?', resourceIds: [otherRes] }).expect(
      201,
    );
    expect(r.body.reply.resourceIds).toEqual([]);
    expect(JSON.stringify(llmCall.mock.calls[0]![1].messages)).not.toContain('Elsewhere');
    await ask('member', { question: 'x', documentId: randomUUID() }).expect(400);
  });

  it('local stub (development only): no model call; ignored in production', async () => {
    const before = { stub: process.env.COLLAB_AI_LOCAL_STUB, node: process.env.NODE_ENV };
    process.env.COLLAB_AI_LOCAL_STUB = 'true';
    try {
      llmCall.mockClear();
      hasKey.mockClear();
      const r = await ask('member2', { question: 'Stub?' }).expect(201);
      expect(r.body.reply.content).toContain('local test reply');
      expect(llmCall).not.toHaveBeenCalled();
      expect(hasKey).not.toHaveBeenCalled();
      process.env.NODE_ENV = 'production';
      await ask('member2', { question: 'Real?' }).expect(201);
      expect(hasKey).toHaveBeenCalledTimes(1);
      expect(llmCall).toHaveBeenCalledTimes(1);
    } finally {
      process.env.NODE_ENV = before.node;
      if (before.stub === undefined) delete process.env.COLLAB_AI_LOCAL_STUB;
      else process.env.COLLAB_AI_LOCAL_STUB = before.stub;
    }
  });

  it('switch off: assistant routes are 404', async () => {
    process.env.COLLAB_ENABLED = 'false';
    try {
      await http().get(`/api/collab/groups/${ids.group}/ai`).set(as('member')).expect(404);
    } finally {
      process.env.COLLAB_ENABLED = 'true';
    }
  });
});
