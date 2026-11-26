/**
 * Switch a course's study-level knowledge checks to the battery
 * (src/battery/gates.ts; IMPLEMENTATION_PLAN.md §6). Run only after the real
 * item bank is imported: a learner who reaches a battery gate with no items
 * is stopped with "not ready yet".
 *
 *   pnpm run switch:battery-gates -- --course-id <uuid> --staff-email <course owner or admin> \
 *     [--study-key prompting-battery] [--study-version v0.1] [--dry-run]
 */
import { PrismaClient } from '@prisma/client';
import { batteryConfigSchema } from '@ats/shared';
import { switchToBattery } from '../../src/battery/gates';
import { buildItemList, SamplerError, type BankItem } from '../../src/battery/sampler';
import { studyRoles } from '../../src/battery/schedule';

function parseArgs(argv: string[]) {
  const o = {
    courseId: '',
    staffEmail: '',
    studyKey: 'prompting-battery',
    studyVersion: 'v0.1',
    dryRun: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => {
      const v = argv[++i];
      if (!v || v.startsWith('--')) throw new Error(`${a} needs a value`);
      return v;
    };
    if (a === '--course-id') o.courseId = next();
    else if (a === '--staff-email') o.staffEmail = next();
    else if (a === '--study-key') o.studyKey = next();
    else if (a === '--study-version') o.studyVersion = next();
    else if (a === '--dry-run') o.dryRun = true;
    else if (a === '--') continue;
    else throw new Error(`Unknown argument ${a}`);
  }
  if (!o.courseId || !o.staffEmail) throw new Error('--course-id and --staff-email are required');
  return o;
}

async function main() {
  const o = parseArgs(process.argv.slice(2));
  const prisma = new PrismaClient();
  try {
    const staff = await prisma.user.findUnique({
      where: { email: o.staffEmail },
      select: { id: true, role: true },
    });
    const course = await prisma.course.findUnique({
      where: { id: o.courseId },
      select: { title: true, teacherId: true },
    });
    if (!course) throw new Error('course not found');
    if (!staff || !(staff.role === 'admin' || staff.id === course.teacherId))
      throw new Error('--staff-email must be the course owner or an admin');
    const study = await prisma.batteryStudy.findUnique({
      where: { studyKey_studyVersion: { studyKey: o.studyKey, studyVersion: o.studyVersion } },
    });
    if (!study)
      throw new Error(`study ${o.studyKey} ${o.studyVersion} not set up (setup:battery-study)`);

    // Is the bank complete? Check every occasion with a sample assignment of each form order.
    const cfg = batteryConfigSchema.parse(study.config);
    const rows = await prisma.batteryItem.findMany({
      where: { kcMapVersionId: study.kcMapVersionId },
      include: { kcs: { include: { kc: { select: { kcCode: true } } } } },
    });
    const bank: BankItem[] = rows.map((r) => ({
      id: r.id,
      itemId: r.itemId,
      version: r.version,
      form: r.form,
      isomorphSet: r.isomorphSet,
      kcCodes: r.kcs.map((k) => k.kc.kcCode).sort(),
      format: r.format,
      family: r.family,
      tNear: r.tNear,
      status: r.status,
      stem: r.stem,
    }));
    const problems: string[] = [];
    for (const formOrder of ['AB', 'BA'])
      for (const role of studyRoles(cfg)) {
        try {
          buildItemList(
            role,
            {
              studentId: 'check',
              formOrder,
              preHalf: cfg.targetKcs,
              prePrereqs: cfg.prerequisiteKcs,
              seed: 'check',
              source: 'NEW',
            },
            cfg,
            bank,
          );
        } catch (e) {
          if (e instanceof SamplerError) problems.push(`${role} (${formOrder}): ${e.message}`);
          else throw e;
        }
      }
    if (problems.length) {
      console.error('REFUSED: the item bank does not cover every occasion yet:');
      for (const p of problems) console.error(`  - ${p}`);
      process.exit(2);
    }
    if (process.env.NODE_ENV === 'production' && bank.some((b) => b.stem.startsWith('PLACEHOLDER')))
      throw new Error('REFUSED: placeholder items in the bank');

    const report = await switchToBattery(prisma, {
      courseId: o.courseId,
      studyId: study.id,
      staffId: staff.id,
      dryRun: o.dryRun,
    });
    console.log(`${o.dryRun ? '[dry-run, rolled back] ' : ''}${course.title}`);
    console.log(JSON.stringify(report, null, 2));
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
