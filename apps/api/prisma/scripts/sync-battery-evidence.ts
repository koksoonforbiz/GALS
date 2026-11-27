/**
 * Bring the PRE_TEST KC evidence of every submitted pre-test in line with its
 * final scores (src/battery/evidence.ts; IMPLEMENTATION_PLAN.md, Phase 5).
 * Submit and FIX scoring keep it in step on their own; this is for pre-tests
 * submitted before Phase 5 existed. Idempotent; derived data only.
 *
 *   pnpm run sync:battery-evidence -- [--course-id <uuid>] [--dry-run]
 */
import { PrismaClient } from '@prisma/client';
import { syncKcEvidence } from '../../src/battery/evidence';

function parseArgs(argv: string[]) {
  const o = { courseId: '', dryRun: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--course-id') {
      const v = argv[++i];
      if (!v || v.startsWith('--')) throw new Error('--course-id needs a value');
      o.courseId = v;
    } else if (a === '--dry-run') o.dryRun = true;
    else if (a === '--') continue;
    else throw new Error(`Unknown argument ${a}`);
  }
  return o;
}

async function main() {
  const o = parseArgs(process.argv.slice(2));
  const prisma = new PrismaClient();
  try {
    const attempts = await prisma.batteryAttempt.findMany({
      where: {
        status: { in: ['SUBMITTED', 'SCORED'] },
        assessment: { role: 'PRE', ...(o.courseId ? { study: { courseId: o.courseId } } : {}) },
      },
      select: { id: true },
    });
    const before = await prisma.batteryKcEvidence.count();
    let rows = 0;
    await prisma
      .$transaction(
        async (tx) => {
          for (const a of attempts) rows += await syncKcEvidence(tx, a.id);
          if (o.dryRun) throw new DryRun();
        },
        { timeout: 120_000 },
      )
      .catch((e: unknown) => {
        if (!(e instanceof DryRun)) throw e;
      });
    const after = o.dryRun ? before : await prisma.batteryKcEvidence.count();
    console.log(
      `${o.dryRun ? '[dry run, rolled back] ' : ''}${attempts.length} submitted pre-test(s), ` +
        `${rows} evidence row(s) written or refreshed; table ${before} → ${after} rows.`,
    );
  } finally {
    await prisma.$disconnect();
  }
}

class DryRun extends Error {}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
