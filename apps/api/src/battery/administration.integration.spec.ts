import * as fs from 'fs';
import * as path from 'path';
import { INestApplication } from '@nestjs/common';
import { DEFAULT_BATTERY_CONFIG, knowledgeTestOccasion } from '@ats/shared';
import { PrismaService } from '../prisma';
import { createTestApp, cleanDatabase } from '../test/setup';
import { CourseGateService } from '../course-gates/course-gate.service';
import { readWorkbook, sheetRows } from './xlsx';
import { parseKcMap, type KcLevel } from './kc-map';
import { parseItems } from './items';
import { placeholderBank } from './blueprint';
import { writeItems, writeKcMap } from './persist';
import { assessmentDefs, SCORING_VERSION } from './study';
import { ALLOCATION_VERSION } from './allocation';
import { switchToBattery } from './gates';
import { BatteryAdministrationService } from './administration.service';

const WORKBOOK = path.resolve(__dirname, '../../../../docs/assessment/KC_map_v0.xlsx');
const DAY = 24 * 3600 * 1000;

/** Battery Phase 2: switch-over, status, start/resume, delivery stored first, windows. */
describe('Battery administration (database)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let svc: BatteryAdministrationService;
  let gates: CourseGateService;
  let courseId: string;
  let studyId: string;
  let teacherId: string;
  const modules: string[] = [];
  const users: string[] = [];

  const truncate = () =>
    prisma.$executeRawUnsafe(
      'TRUNCATE battery_responses, battery_deliveries, battery_attempts, battery_assignments, battery_allocation_blocks, battery_assessments, battery_studies, battery_item_kcs, battery_items, kc_map_edges, kc_map_kcs, kc_map_versions CASCADE',
    );

  const student = async (name: string, age: number | null) => {
    const u = await prisma.user.create({
      data: { email: `adm-${name}@test.com`, passwordHash: 'x', name, role: 'student' },
    });
    users.push(u.id);
    await prisma.enrollment.create({ data: { studentId: u.id, courseId, status: 'ACTIVE' } });
    if (age !== null) {
      const occ = await prisma.efaOccasion.create({
        data: {
          studentId: u.id,
          courseId,
          occasion: 'T0',
          batteryVersion: 't',
          stimuliSha256: 't',
        },
      });
      await prisma.efaAnswer.create({ data: { occasionId: occ.id, itemCode: 'A1', value: age } });
    }
    return u.id;
  };
  const gateId = async (kind: 'BATTERY' | 'KNOWLEDGE_TEST', occasion: string) =>
    (await prisma.courseGate.findUnique({
      where: { courseId_kind_occasion: { courseId, kind, occasion } },
    }))!.id;

  let legacy: string;
  let a: string;
  let b: string;

  beforeAll(async () => {
    ({ app, prisma } = await createTestApp());
    await cleanDatabase(prisma);
    await truncate();
    svc = app.get(BatteryAdministrationService);
    gates = app.get(CourseGateService);
    teacherId = (
      await prisma.user.create({
        data: { email: 'adm-t@test.com', passwordHash: 'x', name: 'T', role: 'teacher' },
      })
    ).id;
    courseId = (
      await prisma.course.create({
        data: { title: 'Battery course', description: 'x', teacherId, status: 'PUBLISHED' },
      })
    ).id;
    for (let n = 1; n <= 8; n++)
      modules.push(
        (
          await prisma.courseModule.create({
            data: { courseId, title: `Session ${n}: topic`, orderIndex: n },
          })
        ).id,
      );

    // KC map (real workbook) and a full PLACEHOLDER bank.
    const wb = await readWorkbook(fs.readFileSync(WORKBOOK));
    const parsed = parseKcMap({
      kcRows: sheetRows(wb, 'KC map'),
      edgeRows: sheetRows(wb, 'Edges'),
      exclusionRows: sheetRows(wb, 'Exclusion list'),
    });
    const versionId = await writeKcMap(
      prisma,
      { studyKey: 'adm', version: 'v0', sourceFile: 'x', sourceSha256: 'x' },
      parsed,
    );
    const levels = new Map<string, KcLevel>(parsed.kcs.map((k) => [k.kcCode, k.level]));
    const items = parseItems(placeholderBank(), { kcLevels: levels });
    expect(items.errors).toEqual([]);
    const rep = await writeItems(prisma, versionId, items.items);
    expect(rep.created).toBe(146);

    studyId = (
      await prisma.batteryStudy.create({
        data: {
          studyKey: 'adm',
          studyVersion: 'v0.1',
          courseId,
          kcMapVersionId: versionId,
          config: DEFAULT_BATTERY_CONFIG as object,
          configSha256: 'x',
          allocationVersion: ALLOCATION_VERSION,
          seed: 'adm-seed',
          assessments: {
            create: assessmentDefs(DEFAULT_BATTERY_CONFIG).map((d) => ({
              role: d.role,
              formRule: d.formRule,
              scoringVersion: SCORING_VERSION,
              window: d.window ?? undefined,
            })),
          },
        },
      })
    ).id;

    // The old knowledge-test study checks, plus a session check, as on lithium.
    const kt = (
      occasion: string,
      position: 'BEFORE_MODULE' | 'AFTER_MODULE',
      moduleId: string,
      sequence: number,
    ) =>
      prisma.courseGate.create({
        data: { courseId, kind: 'KNOWLEDGE_TEST', occasion, position, moduleId, sequence },
      });
    await kt('PRE_STUDY', 'BEFORE_MODULE', modules[0]!, 30);
    await kt(knowledgeTestOccasion('PRE_SESSION', 1), 'BEFORE_MODULE', modules[0]!, 40);
    await kt('POST_STUDY', 'AFTER_MODULE', modules[7]!, 900);

    legacy = await student('legacy', 30);
    a = await student('a', 30);
    b = await student('b', null);
    await gates.complete(await gateId('KNOWLEDGE_TEST', 'PRE_STUDY'), legacy, 'auto');
  }, 120_000);

  afterAll(async () => {
    await truncate();
    await prisma.courseGate.deleteMany({ where: { courseId } });
    await prisma.efaOccasion.deleteMany({ where: { studentId: { in: users } } });
    await cleanDatabase(prisma);
    await app.close();
  });

  it('switches the study checks to the battery (dry run first)', async () => {
    const dry = await switchToBattery(prisma, {
      courseId,
      studyId,
      staffId: teacherId,
      dryRun: true,
    });
    expect(dry.legacyLearners).toBe(1);
    expect(await prisma.courseGate.count({ where: { courseId, kind: 'BATTERY' } })).toBe(0);

    const r = await switchToBattery(prisma, { courseId, studyId, staffId: teacherId });
    expect(r.oldGates).toEqual([
      { occasion: 'PRE_STUDY', completions: 1, action: 'not required' },
      { occasion: 'POST_STUDY', completions: 0, action: 'removed' },
    ]);
    expect(r.batteryGates.map((g) => `${g.occasion}:${g.sequence}:${g.action}`)).toEqual([
      'PRE:30:created',
      'POST_IMMEDIATE:900:created',
    ]);
    expect(r.legacyCompletionsAdded).toBe(1);
    // Running it again changes nothing.
    expect(
      (await switchToBattery(prisma, { courseId, studyId, staffId: teacherId }))
        .legacyCompletionsAdded,
    ).toBe(0);
  });

  it('shows the old pre-study check only to the learner who did it', async () => {
    const stepsA = await gates.studentSteps(a, courseId);
    expect(stepsA.map((s) => s.occasion)).toEqual(['PRE', 'S1_PRE', 'POST_IMMEDIATE']);
    expect(stepsA[0]).toMatchObject({
      step: 'battery',
      label: 'Knowledge check: start of the course',
      next: true,
    });
    const stepsL = await gates.studentSteps(legacy, courseId);
    expect(stepsL.map((s) => `${s.occasion}:${s.done}`)).toEqual([
      'PRE_STUDY:true',
      'PRE:true',
      'S1_PRE:false',
      'POST_IMMEDIATE:false',
    ]);
  });

  it('reports each occasion', async () => {
    const st = await svc.status(a, courseId);
    expect(st).toMatchObject({ enabled: true, needsAge: false });
    expect(st.occasions.map((o) => `${o.role}:${o.state}`)).toEqual([
      'PRE:available',
      'POST_IMMEDIATE:locked',
      'R_DELAYED:locked',
      'T_NEAR:locked',
    ]);
    expect((await svc.status(b, courseId)).needsAge).toBe(true);
    const l = await svc.status(legacy, courseId);
    expect(l.occasions[0]).toMatchObject({
      state: 'not_applicable',
      reasonCode: 'KEPT_OLD_PRE_TEST',
    });
  });

  it('asks for the age when EF has none', async () => {
    await expect(svc.start(b, courseId, 'PRE')).rejects.toMatchObject({
      response: { code: 'AGE_REQUIRED' },
    });
    const s = await svc.start(b, courseId, 'PRE', { age: 45 });
    expect(s.items).toHaveLength(19);
    const asg = await prisma.batteryAssignment.findFirst({ where: { studentId: b } });
    expect(asg).toMatchObject({ ageSource: 'BATTERY', ageYears: 45, stratum: '40to54' });
  });

  let preItems: string[] = [];
  let preForm = '';
  it('stores the delivery before sending items, without keys, and resumes it exactly', async () => {
    const s = await svc.start(a, courseId, 'PRE');
    expect(s).toMatchObject({ role: 'PRE', resumed: false, practiceItem: true });
    expect(s.items).toHaveLength(19);
    expect(s.items.map((i) => i.position)).toEqual([...Array(19).keys()].map((i) => i + 1));
    const json = JSON.stringify(s);
    for (const secret of [
      'answerKey',
      'rubric',
      'kcCodes',
      'distractor',
      'estDifficulty',
      'isomorph',
      '"key"',
    ])
      expect(json).not.toContain(secret);
    const attempt = await prisma.batteryAttempt.findUniqueOrThrow({
      where: { id: s.attemptId },
      include: { deliveries: { orderBy: { position: 'asc' } } },
    });
    expect(attempt).toMatchObject({
      status: 'IN_PROGRESS',
      itemCount: 19,
      orderMode: 'FIXED',
      form: s.form,
    });
    expect(attempt.deliveries.map((d) => d.id)).toEqual(s.items.map((i) => i.deliveryId));
    preItems = attempt.deliveries.map((d) => d.itemPk);
    preForm = attempt.form;

    const again = await svc.start(a, courseId, 'PRE');
    expect(again.resumed).toBe(true);
    expect(again.items.map((i) => i.deliveryId)).toEqual(s.items.map((i) => i.deliveryId));
    expect((await svc.status(a, courseId)).occasions[0]!.state).toBe('in_progress');
  });

  it('never changes a delivery', async () => {
    const d = await prisma.batteryDelivery.findFirstOrThrow({ where: { itemPk: preItems[0] } });
    await expect(
      prisma.batteryDelivery.update({ where: { id: d.id }, data: { position: 99 } }),
    ).rejects.toThrow(/append-only/);
  });

  it('gives one attempt to concurrent first starts', async () => {
    const c = await student('c', 60);
    const [x, y] = await Promise.all([
      svc.start(c, courseId, 'PRE'),
      svc.start(c, courseId, 'PRE'),
    ]);
    expect(x.attemptId).toBe(y.attemptId);
    expect(await prisma.batteryDelivery.count({ where: { attemptId: x.attemptId } })).toBe(19);
  });

  it('refuses the new pre-test to a learner who kept the old one', async () => {
    await expect(svc.start(legacy, courseId, 'PRE')).rejects.toMatchObject({
      response: { code: 'KEPT_OLD_PRE_TEST' },
    });
  });

  it('opens the post-test in gate order, on the other form, with no shared item', async () => {
    // Submit PRE (Phase 3 will do this through the player) and complete its gate.
    await prisma.batteryAttempt.updateMany({
      where: { studentId: a, assessment: { role: 'PRE' } },
      data: { status: 'SUBMITTED', submittedAt: new Date() },
    });
    await gates.complete(await gateId('BATTERY', 'PRE'), a, 'auto');
    const locked = (await svc.status(a, courseId)).occasions[1]!;
    expect(locked).toMatchObject({
      role: 'POST_IMMEDIATE',
      state: 'locked',
      reasonCode: 'PREVIOUS_STEP',
    });
    await expect(svc.start(a, courseId, 'POST_IMMEDIATE')).rejects.toMatchObject({
      response: { code: 'PREVIOUS_STEP' },
    });

    await gates.complete(await gateId('KNOWLEDGE_TEST', 'S1_PRE'), a, 'auto');
    const post = await svc.start(a, courseId, 'POST_IMMEDIATE');
    expect(post.items).toHaveLength(20);
    expect(post.form).not.toBe(preForm);
    const postItems = await prisma.batteryDelivery.findMany({
      where: { attemptId: post.attemptId },
      select: { itemPk: true },
    });
    expect(postItems.some((d) => preItems.includes(d.itemPk))).toBe(false);
  });

  it('opens the delayed form and the T-near block on day 7 to 14 after the post-test', async () => {
    expect((await svc.status(a, courseId)).occasions[2]).toMatchObject({
      role: 'R_DELAYED',
      state: 'locked',
    });
    const submittedAt = new Date();
    await prisma.batteryAttempt.updateMany({
      where: { studentId: a, assessment: { role: 'POST_IMMEDIATE' } },
      data: { status: 'SUBMITTED', submittedAt },
    });
    const at = (days: number) => new Date(submittedAt.getTime() + days * DAY);
    expect((await svc.status(a, courseId, at(3))).occasions[2]).toMatchObject({
      state: 'not_yet_open',
    });
    await expect(svc.start(a, courseId, 'R_DELAYED', { now: at(3) })).rejects.toMatchObject({
      response: { code: 'WINDOW_NOT_OPEN' },
    });
    expect((await svc.status(a, courseId, at(15))).occasions[3]).toMatchObject({ state: 'closed' });
    const delayed = await svc.start(a, courseId, 'R_DELAYED', { now: at(8) });
    expect(delayed).toMatchObject({ form: 'C' });
    expect(delayed.items).toHaveLength(13);
    const tnear = await svc.start(a, courseId, 'T_NEAR', { now: at(8) });
    expect(tnear.form).toBe('T1');
    expect(tnear.items).toHaveLength(6);
    expect(
      tnear.items.every((i) => i.format === 'SCENARIO' && i.tier1 && i.tier2 && i.selectedResponse),
    ).toBe(true);
  });
});
