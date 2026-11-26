import { INestApplication } from '@nestjs/common';
import { DEFAULT_BATTERY_CONFIG } from '@ats/shared';
import { PrismaService } from '../prisma';
import { createTestApp, cleanDatabase } from '../test/setup';
import { BatteryAssignmentService, BatteryAssignmentError } from './assignment.service';
import { ALLOCATION_VERSION } from './allocation';

/** Study assignment (battery Phase 1): age, strata, blocks, append-only. */
describe('Battery assignment (database)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let svc: BatteryAssignmentService;
  let courseId: string;
  let studyId: string;
  const students: string[] = [];

  const truncate = () =>
    prisma.$executeRawUnsafe(
      'TRUNCATE battery_assignments, battery_allocation_blocks, battery_assessments, battery_studies, battery_item_kcs, battery_items, kc_map_edges, kc_map_kcs, kc_map_versions CASCADE',
    );

  const student = async (n: number, age: number | null) => {
    const u = await prisma.user.create({
      data: { email: `bat-s${n}@test.com`, passwordHash: 'x', name: `S${n}`, role: 'student' },
    });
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
    students.push(u.id);
    return u.id;
  };

  beforeAll(async () => {
    ({ app, prisma } = await createTestApp());
    await cleanDatabase(prisma);
    await truncate();
    svc = new BatteryAssignmentService(prisma);
    const t = await prisma.user.create({
      data: { email: 'bat-t@test.com', passwordHash: 'x', name: 'T', role: 'teacher' },
    });
    courseId = (
      await prisma.course.create({
        data: { title: 'Battery', description: 'x', teacherId: t.id, status: 'PUBLISHED' },
      })
    ).id;
    const v = await prisma.kcMapVersion.create({
      data: {
        studyKey: 'test',
        version: 'v0',
        sourceFile: 'x',
        sourceSha256: 'x',
        kcCount: 0,
        edgeCount: 0,
        report: {},
      },
    });
    studyId = (
      await prisma.batteryStudy.create({
        data: {
          studyKey: 'test',
          studyVersion: 'v0.1',
          courseId,
          kcMapVersionId: v.id,
          config: DEFAULT_BATTERY_CONFIG as object,
          configSha256: 'x',
          allocationVersion: ALLOCATION_VERSION,
          seed: 'fixed-test-seed',
        },
      })
    ).id;
  }, 60_000);

  afterAll(async () => {
    await truncate();
    await prisma.efaOccasion.deleteMany({ where: { studentId: { in: students } } });
    await cleanDatabase(prisma);
    await app.close();
  });

  it('takes the age from EF A1 and fills blocks in order, balanced', async () => {
    const ids: string[] = [];
    for (let i = 0; i < 8; i++) ids.push(await student(i, 30));
    const rows = [];
    for (const id of ids) rows.push(await svc.assign(studyId, id));
    expect(
      rows.every((r) => r.ageSource === 'EF_A1' && r.ageYears === 30 && r.stratum === 'lt40'),
    ).toBe(true);
    // Blocks are claimed in order; every complete block is balanced.
    const blocks = await prisma.batteryAllocationBlock.findMany({
      where: { studyId, stratum: 'lt40' },
      orderBy: { blockNo: 'asc' },
      include: { assignments: true },
    });
    for (const b of blocks) {
      if (b.claimed < b.size) continue;
      expect(b.assignments.filter((a) => a.formOrder === 'AB')).toHaveLength(b.size / 2);
      for (const k of DEFAULT_BATTERY_CONFIG.targetKcs)
        expect(b.assignments.filter((a) => a.preHalf.includes(k))).toHaveLength(b.size / 2);
    }
    expect(rows.every((r) => r.preHalf.length === 5 && r.prePrereqs.length === 7)).toBe(true);
  });

  it('is idempotent', async () => {
    const id = await student(20, 45);
    const a = await svc.assign(studyId, id);
    const b = await svc.assign(studyId, id);
    expect(b.id).toBe(a.id);
    expect(a.stratum).toBe('40to54');
  });

  it('requires an age when EF A1 is missing, and checks it', async () => {
    const id = await student(30, null);
    await expect(svc.assign(studyId, id)).rejects.toMatchObject({ code: 'AGE_REQUIRED' });
    await expect(svc.assign(studyId, id, { age: 12 })).rejects.toBeInstanceOf(
      BatteryAssignmentError,
    );
    const r = await svc.assign(studyId, id, { age: 60 });
    expect(r).toMatchObject({ ageSource: 'BATTERY', ageYears: 60, stratum: '55plus' });
  });

  it('allocates learners who kept the old pre-test apart, with no new pre-test', async () => {
    const id = await student(40, 33);
    const r = await svc.assign(studyId, id, { source: 'LEGACY_PRE' });
    expect(r).toMatchObject({
      source: 'LEGACY_PRE',
      stratum: 'legacy:lt40',
      preHalf: [],
      prePrereqs: [],
    });
  });

  it('gives unique positions under concurrent first calls', async () => {
    const ids: string[] = [];
    for (let i = 0; i < 6; i++) ids.push(await student(50 + i, 70));
    const rows = await Promise.all(ids.map((id) => svc.assign(studyId, id)));
    const keys = rows.map((r) => `${r.blockId}:${r.blockPosition}`);
    expect(new Set(keys).size).toBe(6);
    // Same learner racing itself still gets one row.
    const again = await Promise.all([svc.assign(studyId, ids[0]!), svc.assign(studyId, ids[0]!)]);
    expect(again[0].id).toBe(again[1].id);
  });

  it('refuses UPDATE and DELETE in the database', async () => {
    const id = students[0]!;
    await expect(
      prisma.batteryAssignment.update({
        where: { studyId_studentId: { studyId, studentId: id } },
        data: { formOrder: 'BA' },
      }),
    ).rejects.toThrow(/append-only/);
    await expect(
      prisma.batteryAssignment.delete({ where: { studyId_studentId: { studyId, studentId: id } } }),
    ).rejects.toThrow(/append-only/);
  });
});
