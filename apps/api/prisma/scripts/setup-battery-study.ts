/**
 * Create one battery study version for a course: the configuration (the
 * defaults in packages/shared/src/battery.ts, overridden by --config JSON),
 * a fresh allocation seed, and its occasions (PRE, POST_IMMEDIATE,
 * R_DELAYED, T_NEAR). A study version is immutable: an existing one with a
 * different configuration is refused; create a new --study-version.
 * Course gates are placed separately (Phase 2).
 *
 *   pnpm run setup:battery-study -- --course-id <uuid> [--study-key prompting-battery] \
 *     [--study-version v0.1] [--kc-map-version v0] [--config overrides.json] [--dry-run]
 */
import { PrismaClient, Prisma } from '@prisma/client';
import { randomBytes } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { DEFAULT_BATTERY_CONFIG } from '@ats/shared';
import type { KcLevel } from '../../src/battery/kc-map';
import { ALLOCATION_VERSION } from '../../src/battery/allocation';
import {
  assessmentDefs,
  checkConfig,
  configSha256,
  SCORING_VERSION,
} from '../../src/battery/study';

interface Options {
  courseId: string;
  studyKey: string;
  studyVersion: string;
  kcMapVersion: string;
  config: string | null;
  dryRun: boolean;
}

function parseArgs(argv: string[]): Options {
  const opts: Options = {
    courseId: '',
    studyKey: 'prompting-battery',
    studyVersion: 'v0.1',
    kcMapVersion: 'v0',
    config: null,
    dryRun: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => {
      const v = argv[++i];
      if (!v || v.startsWith('--')) throw new Error(`${a} needs a value`);
      return v;
    };
    if (a === '--course-id') opts.courseId = next();
    else if (a === '--study-key') opts.studyKey = next();
    else if (a === '--study-version') opts.studyVersion = next();
    else if (a === '--kc-map-version') opts.kcMapVersion = next();
    else if (a === '--config') opts.config = path.resolve(next());
    else if (a === '--dry-run') opts.dryRun = true;
    else if (a === '--') continue;
    else throw new Error(`Unknown argument ${a}`);
  }
  if (!opts.courseId) throw new Error('--course-id is required');
  return opts;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const overrides = opts.config ? (JSON.parse(fs.readFileSync(opts.config, 'utf8')) as object) : {};
  const raw = { ...DEFAULT_BATTERY_CONFIG, ...overrides };
  const prisma = new PrismaClient();
  try {
    const course = await prisma.course.findUnique({
      where: { id: opts.courseId },
      select: { title: true },
    });
    if (!course) throw new Error(`Course ${opts.courseId} not found`);
    const kcMap = await prisma.kcMapVersion.findUnique({
      where: { studyKey_version: { studyKey: opts.studyKey, version: opts.kcMapVersion } },
      include: { kcs: { select: { kcCode: true, level: true } } },
    });
    if (!kcMap) throw new Error(`KC map ${opts.studyKey} ${opts.kcMapVersion} not imported yet`);
    const { config, errors } = checkConfig(
      raw,
      new Map<string, KcLevel>(kcMap.kcs.map((k) => [k.kcCode, k.level])),
    );
    if (!config) {
      console.error(`REFUSED: configuration is invalid`);
      for (const e of errors) console.error(`  - ${e}`);
      process.exit(2);
    }
    const sha = configSha256(config);
    const defs = assessmentDefs(config);
    console.log(`Course: ${course.title}`);
    console.log(
      `Study ${opts.studyKey} ${opts.studyVersion} on KC map ${opts.kcMapVersion} (config ${sha.slice(0, 12)}…)`,
    );
    console.log(
      `  pre-test design ${config.preDesign}, ${config.targetKcs.length} targets, ${config.prerequisiteKcs.length} prerequisites`,
    );
    for (const d of defs)
      console.log(
        `  ${d.role}: form ${d.formRule}${d.window ? `, day ${d.window.fromDays}–${d.window.toDays} after ${d.window.after}` : ''}`,
      );

    const existing = await prisma.batteryStudy.findUnique({
      where: {
        studyKey_studyVersion: { studyKey: opts.studyKey, studyVersion: opts.studyVersion },
      },
    });
    if (existing) {
      if (existing.configSha256 === sha && existing.courseId === opts.courseId) {
        console.log('already set up, unchanged');
        return;
      }
      console.error(
        `REFUSED: ${opts.studyKey} ${opts.studyVersion} exists with a different configuration or course; use a new --study-version`,
      );
      process.exit(2);
    }
    if (opts.dryRun) {
      console.log('[dry-run] nothing written');
      return;
    }
    const study = await prisma.batteryStudy.create({
      data: {
        studyKey: opts.studyKey,
        studyVersion: opts.studyVersion,
        courseId: opts.courseId,
        kcMapVersionId: kcMap.id,
        config: config as unknown as Prisma.InputJsonValue,
        configSha256: sha,
        allocationVersion: ALLOCATION_VERSION,
        seed: randomBytes(16).toString('hex'),
        assessments: {
          create: defs.map((d) => ({
            role: d.role,
            formRule: d.formRule,
            scoringVersion: SCORING_VERSION,
            aiLock: true,
            window: d.window ?? undefined,
          })),
        },
      },
    });
    console.log(`created study ${study.id}`);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
