/**
 * Test fixture: a course with Sessions 1–8, the real KC map, a full
 * PLACEHOLDER bank, a study with its occasions, the old knowledge-test study
 * gates, and the switch to the battery. Tests only.
 */
import * as fs from 'fs';
import * as path from 'path';
import { DEFAULT_BATTERY_CONFIG, knowledgeTestOccasion, type BatteryConfig } from '@ats/shared';
import type { PrismaService } from '../prisma';
import { readWorkbook, sheetRows } from './xlsx';
import { parseKcMap, type KcLevel } from './kc-map';
import { parseItems } from './items';
import { placeholderBank } from './blueprint';
import { writeItems, writeKcMap } from './persist';
import { assessmentDefs, SCORING_VERSION } from './study';
import { ALLOCATION_VERSION } from './allocation';
import { switchToBattery } from './gates';

export const WORKBOOK = path.resolve(__dirname, '../../../../docs/assessment/KC_map_v0.xlsx');

export const TRUNCATE_BATTERY =
  'TRUNCATE battery_responses, battery_deliveries, battery_attempts, battery_assignments, battery_allocation_blocks, battery_assessments, battery_studies, battery_item_kcs, battery_items, kc_map_edges, kc_map_kcs, kc_map_versions CASCADE';

export async function batteryCourse(
  prisma: PrismaService,
  opts: { key: string; teacherId: string; config?: BatteryConfig; switch?: boolean },
) {
  const courseId = (
    await prisma.course.create({
      data: {
        title: `Battery ${opts.key}`,
        description: 'x',
        teacherId: opts.teacherId,
        status: 'PUBLISHED',
      },
    })
  ).id;
  const modules: string[] = [];
  for (let n = 1; n <= 8; n++)
    modules.push(
      (
        await prisma.courseModule.create({
          data: { courseId, title: `Session ${n}: topic`, orderIndex: n },
        })
      ).id,
    );
  const wb = await readWorkbook(fs.readFileSync(WORKBOOK));
  const parsed = parseKcMap({
    kcRows: sheetRows(wb, 'KC map'),
    edgeRows: sheetRows(wb, 'Edges'),
    exclusionRows: sheetRows(wb, 'Exclusion list'),
  });
  const versionId = await writeKcMap(
    prisma,
    { studyKey: opts.key, version: 'v0', sourceFile: 'x', sourceSha256: 'x' },
    parsed,
  );
  const levels = new Map<string, KcLevel>(parsed.kcs.map((k) => [k.kcCode, k.level]));
  await writeItems(prisma, versionId, parseItems(placeholderBank(), { kcLevels: levels }).items);
  const config = opts.config ?? DEFAULT_BATTERY_CONFIG;
  const studyId = (
    await prisma.batteryStudy.create({
      data: {
        studyKey: opts.key,
        studyVersion: 'v0.1',
        courseId,
        kcMapVersionId: versionId,
        config: config as object,
        configSha256: 'x',
        allocationVersion: ALLOCATION_VERSION,
        seed: `${opts.key}-seed`,
        assessments: {
          create: assessmentDefs(config).map((d) => ({
            role: d.role,
            formRule: d.formRule,
            scoringVersion: SCORING_VERSION,
            window: d.window ?? undefined,
          })),
        },
      },
    })
  ).id;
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
  if (opts.switch !== false)
    await switchToBattery(prisma, { courseId, studyId, staffId: opts.teacherId });
  return { courseId, studyId, modules, kcMapVersionId: versionId };
}

/** A student enrolled in the course, with an EF age unless null. */
export async function batteryStudent(
  prisma: PrismaService,
  courseId: string,
  userId: string,
  age: number | null,
) {
  await prisma.enrollment.create({ data: { studentId: userId, courseId, status: 'ACTIVE' } });
  if (age !== null) {
    const occ = await prisma.efaOccasion.create({
      data: {
        studentId: userId,
        courseId,
        occasion: 'T0',
        batteryVersion: 't',
        stimuliSha256: 't',
      },
    });
    await prisma.efaAnswer.create({ data: { occasionId: occ.id, itemCode: 'A1', value: age } });
  }
}
