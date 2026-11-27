/**
 * Seed: LOCAL fixture for the battery browser test (e2e/battery.e2e.spec.ts).
 *
 * OPT-IN ONLY, localhost only. Makes sure the KC map (prompting-battery v0)
 * and the PLACEHOLDER bank exist, (re)uses a course "Battery e2e course"
 * with Sessions 1–8 and a battery study switched on, and creates a FRESH
 * student each run (battery assignments and deliveries are append-only, so
 * a learner cannot be reset). No EF answers: the player asks for the age.
 * Writes apps/api/.env.battery-e2e.local.
 *
 *   pnpm run seed:battery-e2e-local
 */
import { PrismaClient } from '@prisma/client';
import * as bcrypt from 'bcryptjs';
import { createHash, randomBytes } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { DEFAULT_BATTERY_CONFIG } from '@ats/shared';
import { readWorkbook, sheetRows } from '../../src/battery/xlsx';
import { parseKcMap, type KcLevel } from '../../src/battery/kc-map';
import { parseItems } from '../../src/battery/items';
import { placeholderBank } from '../../src/battery/blueprint';
import { writeItems, writeKcMap } from '../../src/battery/persist';
import { assessmentDefs, configSha256, SCORING_VERSION } from '../../src/battery/study';
import { ALLOCATION_VERSION } from '../../src/battery/allocation';
import { switchToBattery } from '../../src/battery/gates';

const host = (() => {
  try {
    return new URL(process.env.DATABASE_URL ?? '').hostname;
  } catch {
    return '';
  }
})();
if (process.env.NODE_ENV === 'production' || !['localhost', '127.0.0.1'].includes(host)) {
  console.error('seed-battery-e2e-local runs only against a local development database');
  process.exit(1);
}

const prisma = new PrismaClient();
const OUT = path.resolve(__dirname, '../../.env.battery-e2e.local');
const WORKBOOK = path.resolve(__dirname, '../../../../docs/assessment/KC_map_v0.xlsx');
const TITLE = 'Battery e2e course';
const password = () => `Bt${randomBytes(9).toString('base64url')}7!`;

async function user(
  email: string,
  name: string,
  role: 'teacher' | 'student',
  pw: string,
  loginId?: string,
) {
  const data = {
    passwordHash: await bcrypt.hash(pw, 10),
    name,
    role,
    isActive: true,
    isTemporaryPassword: false,
    termsAcceptedAt: new Date(),
    passwordChangedAt: new Date(),
    ...(loginId ? { loginId } : {}),
  };
  return prisma.user.upsert({ where: { email }, create: { email, ...data }, update: data });
}

async function main() {
  // KC map and placeholder bank (shared with the dev course).
  let kcMap = await prisma.kcMapVersion.findUnique({
    where: { studyKey_version: { studyKey: 'prompting-battery', version: 'v0' } },
  });
  if (!kcMap) {
    const buf = fs.readFileSync(WORKBOOK);
    const wb = await readWorkbook(buf);
    const parsed = parseKcMap({
      kcRows: sheetRows(wb, 'KC map'),
      edgeRows: sheetRows(wb, 'Edges'),
      exclusionRows: sheetRows(wb, 'Exclusion list'),
    });
    if (parsed.errors.length) throw new Error(parsed.errors.join('\n'));
    const id = await writeKcMap(
      prisma,
      {
        studyKey: 'prompting-battery',
        version: 'v0',
        sourceFile: 'KC_map_v0.xlsx',
        sourceSha256: createHash('sha256').update(buf).digest('hex'),
      },
      parsed,
    );
    kcMap = await prisma.kcMapVersion.findUniqueOrThrow({ where: { id } });
  }
  const kcs = await prisma.kcMapKc.findMany({
    where: { versionId: kcMap.id },
    select: { kcCode: true, level: true },
  });
  const items = parseItems(placeholderBank(), {
    kcLevels: new Map<string, KcLevel>(kcs.map((k) => [k.kcCode, k.level])),
  });
  const rep = await writeItems(prisma, kcMap.id, items.items);
  if (rep.refused.length) throw new Error(rep.refused.join('\n'));

  const tpw = password();
  const spw = password();
  const teacher = await user('battery-teacher@gals.test', 'Battery Teacher', 'teacher', tpw);
  // Two raters for the FIX queue (staff named as raters for the course).
  const rpw = [password(), password()];
  const raters = [
    await user('battery-rater-1@gals.test', 'Battery Rater 1', 'teacher', rpw[0]!),
    await user('battery-rater-2@gals.test', 'Battery Rater 2', 'teacher', rpw[1]!),
  ];
  const tag = randomBytes(3).toString('hex');
  const login = `battery-student-${tag}`;
  const student = await user(`${login}@gals.test`, `Battery Student ${tag}`, 'student', spw, login);

  let course = await prisma.course.findFirst({ where: { teacherId: teacher.id, title: TITLE } });
  if (!course) {
    course = await prisma.course.create({
      data: {
        title: TITLE,
        description: 'Local browser-test fixture',
        teacherId: teacher.id,
        status: 'PUBLISHED',
      },
    });
    for (let n = 1; n <= 8; n++)
      await prisma.courseModule.create({
        data: { courseId: course.id, title: `Session ${n}: battery fixture`, orderIndex: n },
      });
  }
  const sha = configSha256(DEFAULT_BATTERY_CONFIG);
  let study = await prisma.batteryStudy.findUnique({
    where: { studyKey_studyVersion: { studyKey: 'battery-e2e', studyVersion: 'v0.1' } },
  });
  if (!study)
    study = await prisma.batteryStudy.create({
      data: {
        studyKey: 'battery-e2e',
        studyVersion: 'v0.1',
        courseId: course.id,
        kcMapVersionId: kcMap.id,
        config: DEFAULT_BATTERY_CONFIG as object,
        configSha256: sha,
        allocationVersion: ALLOCATION_VERSION,
        seed: randomBytes(16).toString('hex'),
        assessments: {
          create: assessmentDefs(DEFAULT_BATTERY_CONFIG).map((d) => ({
            role: d.role,
            formRule: d.formRule,
            scoringVersion: SCORING_VERSION,
            window: d.window ?? undefined,
          })),
        },
      },
    });
  await switchToBattery(prisma, { courseId: course.id, studyId: study.id, staffId: teacher.id });
  for (const r of raters)
    await prisma.efaRaterAssignment.upsert({
      where: {
        courseId_taskCode_raterId: { courseId: course.id, taskCode: 'battery', raterId: r.id },
      },
      create: { courseId: course.id, taskCode: 'battery', raterId: r.id },
      update: {},
    });
  await prisma.enrollment.upsert({
    where: { studentId_courseId: { studentId: student.id, courseId: course.id } },
    create: { studentId: student.id, courseId: course.id, status: 'ACTIVE' },
    update: { status: 'ACTIVE' },
  });
  fs.writeFileSync(
    OUT,
    [
      '# Local battery e2e fixture (seed-battery-e2e-local.ts). Do not commit.',
      `E2E_COURSE_ID=${course.id}`,
      `E2E_STUDENT_LOGIN=${login}`,
      `E2E_STUDENT_PASSWORD=${spw}`,
      `E2E_STUDENT_ID=${student.id}`,
      `E2E_TEACHER_EMAIL=battery-teacher@gals.test`,
      `E2E_TEACHER_PASSWORD=${tpw}`,
      `E2E_RATER1_EMAIL=battery-rater-1@gals.test`,
      `E2E_RATER1_PASSWORD=${rpw[0]}`,
      `E2E_RATER2_EMAIL=battery-rater-2@gals.test`,
      `E2E_RATER2_PASSWORD=${rpw[1]}`,
      '',
    ].join('\n'),
  );
  console.log(
    `Battery fixture ready: course ${course.id}, student ${login}; credentials in ${OUT}`,
  );
}

main()
  .then(() => prisma.$disconnect())
  .catch(async (e) => {
    console.error(e instanceof Error ? e.message : e);
    await prisma.$disconnect();
    process.exit(1);
  });
