/**
 * Collaborative project course, Prompt 10: weekly group goal, meeting log,
 * milestone reflection and peer ratings, through the real app and test
 * database. Covers the course switches, the one-member and once-per-session
 * limits, and the privacy of peer ratings (staff door only).
 */
import { createTestApp, cleanDatabase } from '../test/setup';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { PrismaService } from '../prisma';
import { wipeCollabTables } from './test-helpers';
import { weekStartSgt } from './collab-probes.service';

const PASSWORD = 'Collab-Test-Pass-1!';

describe('Collab group pop-ups (integration)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  const env = { enabled: process.env.COLLAB_ENABLED };
  const http = () => request(app.getHttpServer());
  type Key = 'teacher' | 'member' | 'member2' | 'outsider';
  const tokens = {} as Record<Key, string>;
  const ids = {} as Record<
    Key | 'course' | 'project' | 'group' | 'group2' | 'mOpen' | 'mPast' | 'mClosed',
    string
  >;
  const as = (k: Key) => ({ Authorization: `Bearer ${tokens[k]}` });
  const openSession = async (k: Key) =>
    (await http().post('/api/activity-log/session/open').set(as(k))).body.sessionId as string;
  const flag = (f: string, enabled: boolean) =>
    http()
      .patch(`/api/collab/admin/courses/${ids.course}/flags`)
      .set(as('teacher'))
      .send({ flag: f, enabled })
      .expect(200);
  const state = (k: Key, sessionId?: string) =>
    http()
      .get(`/api/collab/groups/${ids.group}/prompts${sessionId ? `?sessionId=${sessionId}` : ''}`)
      .set(as(k));

  beforeAll(async () => {
    process.env.COLLAB_ENABLED = 'true';
    ({ app, prisma } = await createTestApp());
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
        .send({
          email: `${k}@probes.test`,
          password: PASSWORD,
          termsAccepted: true,
          name: k,
          role,
        });
      tokens[k] = r.body.accessToken;
      ids[k] = r.body.user.id;
    }
    ids.course = (
      await http()
        .post('/api/collab/admin/courses')
        .set(as('teacher'))
        .send({ title: 'Probes course' })
        .expect(201)
    ).body.id;
    for (const k of ['member', 'member2', 'outsider'] as const)
      await prisma.enrollment.create({ data: { studentId: ids[k], courseId: ids.course } });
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
      for (const m of members)
        await http()
          .post(`/api/collab/admin/groups/${ids[key]}/members`)
          .set(as('teacher'))
          .send({ userId: ids[m] })
          .expect(201);
    }
    const milestone = async (title: string, dueAt: string | null) =>
      (
        await http()
          .post(`/api/collab/admin/projects/${ids.project}/milestones`)
          .set(as('teacher'))
          .send({ title, dueAt })
          .expect(201)
      ).body.id as string;
    ids.mOpen = await milestone('Proposal', null); // opens with a submission
    ids.mPast = await milestone('Data check', new Date(Date.now() - 86_400_000).toISOString());
    ids.mClosed = await milestone(
      'Final report',
      new Date(Date.now() + 7 * 86_400_000).toISOString(),
    );
  }, 60_000);

  afterAll(async () => {
    if (env.enabled === undefined) delete process.env.COLLAB_ENABLED;
    else process.env.COLLAB_ENABLED = env.enabled;
    await wipeCollabTables(prisma);
    await cleanDatabase(prisma);
    await app.close();
  });

  it('weekly goal: one member is asked, everyone sees the answer, the switch hides it', async () => {
    const s = await openSession('member');
    expect(
      (
        await http()
          .post(`/api/collab/groups/${ids.group}/goal/ask`)
          .set(as('member'))
          .send({ sessionId: s })
          .expect(201)
      ).body,
    ).toEqual({ ask: true });
    // Held by the first member: the teammate is not asked as well.
    expect(
      (
        await http()
          .post(`/api/collab/groups/${ids.group}/goal/ask`)
          .set(as('member2'))
          .send({})
          .expect(201)
      ).body,
    ).toEqual({ ask: false });
    // ...but the first member still is (for example after a reload).
    expect(
      (
        await http()
          .post(`/api/collab/groups/${ids.group}/goal/ask`)
          .set(as('member'))
          .send({})
          .expect(201)
      ).body,
    ).toEqual({ ask: true });
    // Outsiders and staff cannot claim or set it.
    await http()
      .post(`/api/collab/groups/${ids.group}/goal/ask`)
      .set(as('outsider'))
      .send({})
      .expect(403);
    await http()
      .post(`/api/collab/groups/${ids.group}/goal`)
      .set(as('teacher'))
      .send({ goal: 'x' })
      .expect(403);
    await http()
      .post(`/api/collab/groups/${ids.group}/goal`)
      .set(as('member'))
      .send({ goal: '  ' })
      .expect(400);

    const set = await http()
      .post(`/api/collab/groups/${ids.group}/goal`)
      .set(as('member'))
      .send({ goal: 'Finish the data section', sessionId: s })
      .expect(201);
    expect(set.body).toMatchObject({ goal: 'Finish the data section', setBy: 'member' });
    for (const k of ['member2', 'teacher'] as const) {
      expect((await state(k).expect(200)).body.goal).toMatchObject({
        goal: 'Finish the data section',
      });
    }
    // A goal for the week exists: nobody is asked any more.
    expect(
      (
        await http()
          .post(`/api/collab/groups/${ids.group}/goal/ask`)
          .set(as('member2'))
          .send({})
          .expect(201)
      ).body,
    ).toEqual({ ask: false });
    // Any member can change it later in the week; the latest is shown, staff keep every version.
    await http()
      .post(`/api/collab/groups/${ids.group}/goal`)
      .set(as('member2'))
      .send({ goal: 'Finish the data section and the charts' })
      .expect(201);
    expect((await state('member').expect(200)).body.goal).toMatchObject({
      goal: 'Finish the data section and the charts',
      setBy: 'member2',
    });
    expect(await prisma.collabProbeResponse.count({ where: { kind: 'group_goal' } })).toBe(2);
    await http()
      .post(`/api/collab/groups/${ids.group}/goal`)
      .set(as('member'))
      .send({ goal: 'Finish the data section' })
      .expect(201);
    const row = await prisma.collabProbeResponse.findFirst({
      where: { kind: 'group_goal' },
      orderBy: { createdAt: 'desc' },
    });
    expect(row?.weekStart?.toISOString()).toBe(weekStartSgt().toISOString());
    await state('outsider').expect(403);

    await flag('collab_group_probes', false);
    try {
      const r = (await state('member2').expect(200)).body;
      expect(r.goal).toBeNull();
      expect(r.flags).toMatchObject({ groupGoal: false, reflection: false });
      await http()
        .post(`/api/collab/groups/${ids.group}/goal`)
        .set(as('member'))
        .send({ goal: 'y' })
        .expect(404);
      expect(
        (
          await http()
            .post(`/api/collab/groups/${ids.group}/goal/ask`)
            .set(as('member'))
            .send({})
            .expect(201)
        ).body,
      ).toEqual({ ask: false });
    } finally {
      await flag('collab_group_probes', true);
    }
  });

  it('weekly goal: Monday 00:00 Singapore time starts a new week', () => {
    // Sunday 23:59 SGT is still the week that began on Monday the 23rd.
    expect(weekStartSgt(new Date('2026-11-29T15:59:00Z')).toISOString()).toBe(
      '2026-11-23T00:00:00.000Z',
    );
    // Monday 00:00 SGT starts the next one.
    expect(weekStartSgt(new Date('2026-11-29T16:00:00Z')).toISOString()).toBe(
      '2026-11-30T00:00:00.000Z',
    );
  });

  it('meeting log: only after an earlier visit, once per session, details optional', async () => {
    const first = await openSession('member2');
    await http()
      .post(`/api/collab/groups/${ids.group}/session-link`)
      .set(as('member2'))
      .send({ sessionId: first })
      .expect(201);
    // First visit ever: nothing to compare with, so no question.
    expect((await state('member2', first).expect(200)).body.askMeeting).toBe(false);

    await prisma.studentSession.update({ where: { id: first }, data: { endedAt: new Date() } });
    const second = await openSession('member2');
    expect(second).not.toBe(first);
    expect((await state('member2', second).expect(200)).body.askMeeting).toBe(true);

    const url = `/api/collab/groups/${ids.group}/meeting-log`;
    await http()
      .post(url)
      .set(as('member2'))
      .send({ sessionId: second, met: true, how: 'phone' })
      .expect(400);
    // One tap is enough...
    await http().post(url).set(as('member2')).send({ sessionId: second, met: true }).expect(201);
    expect((await state('member2', second).expect(200)).body.askMeeting).toBe(false);
    // ...and the optional details update the same row.
    const d = await http()
      .post(url)
      .set(as('member2'))
      .send({
        sessionId: second,
        met: true,
        how: 'video_call',
        minutes: 30,
        decided: 'Split the charts',
      })
      .expect(201);
    expect(d.body).toMatchObject({
      met: true,
      how: 'video_call',
      minutes: 30,
      decided: 'Split the charts',
    });
    expect(await prisma.collabMeetingLog.count({ where: { userId: ids.member2 } })).toBe(1);
    await http().post(url).set(as('outsider')).send({ sessionId: second, met: false }).expect(403);

    await flag('collab_meeting_log', false);
    try {
      const third = await openSession('member');
      await http()
        .post(`/api/collab/groups/${ids.group}/session-link`)
        .set(as('member'))
        .send({ sessionId: third })
        .expect(201);
      await prisma.studentSession.update({ where: { id: third }, data: { endedAt: new Date() } });
      const fourth = await openSession('member');
      expect((await state('member', fourth).expect(200)).body.askMeeting).toBe(false);
      await http().post(url).set(as('member')).send({ sessionId: fourth, met: false }).expect(404);
    } finally {
      await flag('collab_meeting_log', true);
    }
  });

  it('milestone reflection: only after the group submitted; a second answer replaces the first', async () => {
    const url = `/api/collab/groups/${ids.group}/reflection`;
    await http()
      .post(url)
      .set(as('member'))
      .send({ milestoneId: ids.mOpen, wentWell: 'Good split' })
      .expect(400);
    const doc = (
      await http()
        .post(`/api/collab/groups/${ids.group}/documents`)
        .set(as('member'))
        .send({ title: 'Proposal' })
        .expect(201)
    ).body.id;
    await http()
      .post(`/api/collab/groups/${ids.group}/submissions`)
      .set(as('member'))
      .send({ milestoneId: ids.mOpen, documentId: doc })
      .expect(201);
    await http().post(url).set(as('member')).send({ milestoneId: ids.mOpen }).expect(400);
    expect(
      (
        await http()
          .post(url)
          .set(as('member'))
          .send({ milestoneId: ids.mOpen, wentWell: 'Good split' })
          .expect(201)
      ).body,
    ).toMatchObject({ updated: false });
    expect(
      (
        await http()
          .post(url)
          .set(as('member'))
          .send({ milestoneId: ids.mOpen, change: 'Start earlier' })
          .expect(201)
      ).body,
    ).toMatchObject({ updated: true });
    const rows = await prisma.collabProbeResponse.findMany({
      where: { kind: 'milestone_reflection' },
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.answers).toEqual({ wentWell: null, change: 'Start earlier' });
  });

  it('peer ratings: open after a submission or the due date, everyone rated once, private to staff', async () => {
    const pending = (await state('member').expect(200)).body.peerRatings as Array<{
      milestoneId: string;
      members: Array<{ id: string; name: string; self: boolean }>;
    }>;
    // Submitted (Proposal) and past due (Data check); not the future Final report.
    expect(pending.map((p) => p.milestoneId).sort()).toEqual([ids.mOpen, ids.mPast].sort());
    expect(pending[0]!.members.map((m) => [m.name, m.self])).toEqual([
      ['member', true],
      ['member2', false],
    ]);

    const url = `/api/collab/groups/${ids.group}/peer-ratings`;
    const r = (rateeId: string, n = 4) => ({
      rateeId,
      contribution: n,
      quality: n,
      communication: n,
      reliability: n,
    });
    // Everyone, the rater included, exactly once.
    await http()
      .post(url)
      .set(as('member'))
      .send({ milestoneId: ids.mOpen, ratings: [r(ids.member2)] })
      .expect(400);
    await http()
      .post(url)
      .set(as('member'))
      .send({ milestoneId: ids.mOpen, ratings: [r(ids.member), r(ids.member2), r(ids.member2)] })
      .expect(400);
    await http()
      .post(url)
      .set(as('member'))
      .send({ milestoneId: ids.mOpen, ratings: [r(ids.member), r(ids.outsider)] })
      .expect(400);
    await http()
      .post(url)
      .set(as('member'))
      .send({ milestoneId: ids.mOpen, ratings: [r(ids.member, 6), r(ids.member2)] })
      .expect(400);
    // Not open yet.
    await http()
      .post(url)
      .set(as('member'))
      .send({ milestoneId: ids.mClosed, ratings: [r(ids.member), r(ids.member2)] })
      .expect(400);
    await http()
      .post(url)
      .set(as('outsider'))
      .send({ milestoneId: ids.mOpen, ratings: [r(ids.member), r(ids.member2)] })
      .expect(403);

    await http()
      .post(url)
      .set(as('member'))
      .send({
        milestoneId: ids.mOpen,
        ratings: [r(ids.member, 5), { ...r(ids.member2, 3), comment: 'Quiet in chat' }],
      })
      .expect(201);
    // Done for this member and milestone; still open for the teammate.
    expect(
      ((await state('member').expect(200)).body.peerRatings as unknown[]).map(
        (p: any) => p.milestoneId,
      ),
    ).toEqual([ids.mPast]);
    expect((await state('member2').expect(200)).body.peerRatings).toHaveLength(2);
    // Students never see scores: not in their state, and the staff route is refused.
    expect(JSON.stringify((await state('member2').expect(200)).body)).not.toContain(
      'Quiet in chat',
    );
    await http()
      .get(`/api/collab/admin/groups/${ids.group}/self-reports`)
      .set(as('member'))
      .expect(403);

    const staff = (
      await http()
        .get(`/api/collab/admin/groups/${ids.group}/self-reports`)
        .set(as('teacher'))
        .expect(200)
    ).body;
    expect(staff.peerRatings).toHaveLength(2);
    expect(staff.peerRatings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ rater: 'member', ratee: 'member', self: true, contribution: 5 }),
        expect.objectContaining({
          rater: 'member',
          ratee: 'member2',
          self: false,
          comment: 'Quiet in chat',
        }),
      ]),
    );
    expect(staff.goals[0]).toMatchObject({ goal: 'Finish the data section', by: 'member' });
    expect(staff.goals).toHaveLength(3); // every version of the goal
    expect(staff.meetingLogs[0]).toMatchObject({ by: 'member2', met: true, how: 'video_call' });
    expect(staff.reflections[0]).toMatchObject({
      milestone: 'Proposal',
      by: 'member',
      change: 'Start earlier',
    });

    await flag('collab_peer_rating', false);
    try {
      expect((await state('member2').expect(200)).body.peerRatings).toEqual([]);
      await http()
        .post(url)
        .set(as('member2'))
        .send({ milestoneId: ids.mPast, ratings: [r(ids.member), r(ids.member2)] })
        .expect(404);
    } finally {
      await flag('collab_peer_rating', true);
    }
  });

  it('every route is 404 while the switch is off', async () => {
    process.env.COLLAB_ENABLED = 'false';
    try {
      await state('member').expect(404);
      await http()
        .post(`/api/collab/groups/${ids.group}/goal/ask`)
        .set(as('member'))
        .send({})
        .expect(404);
      await http()
        .get(`/api/collab/admin/groups/${ids.group}/self-reports`)
        .set(as('teacher'))
        .expect(404);
    } finally {
      process.env.COLLAB_ENABLED = 'true';
    }
  });
});
