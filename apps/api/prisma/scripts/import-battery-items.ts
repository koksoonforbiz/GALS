/**
 * Import battery items from a spreadsheet (columns in src/battery/items.ts;
 * template: docs/assessment/battery_item_bank_template.xlsx) into a KC map
 * version, with the item × KC Q-matrix.
 *
 * Every row is validated first; nothing is written if any row is invalid.
 * Idempotent on (item_id, version): an identical row is left alone, a
 * status-only change is applied (DRAFT → SME_REVIEWED → PILOTED → RETIRED),
 * and any other change is refused: give the item a new version.
 * Rows whose stem starts "PLACEHOLDER — not for use" are refused when
 * NODE_ENV=production.
 *
 *   pnpm run import:battery-items -- --file items.xlsx [--sheet Items] \
 *     [--study-key prompting-battery] [--kc-map-version v0] [--dry-run]
 */
import { PrismaClient, type Prisma } from '@prisma/client';
import * as fs from 'fs';
import * as path from 'path';
import { readWorkbook, sheetRows } from '../../src/battery/xlsx';
import type { ExclusionRow, KcLevel } from '../../src/battery/kc-map';
import { parseItems, PLACEHOLDER_PREFIX } from '../../src/battery/items';

interface Options {
  file: string;
  sheet: string;
  studyKey: string;
  kcMapVersion: string;
  dryRun: boolean;
}

function parseArgs(argv: string[]): Options {
  const opts: Options = {
    file: '',
    sheet: 'Items',
    studyKey: 'prompting-battery',
    kcMapVersion: 'v0',
    dryRun: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => {
      const v = argv[++i];
      if (!v || v.startsWith('--')) throw new Error(`${a} needs a value`);
      return v;
    };
    if (a === '--file') opts.file = path.resolve(next());
    else if (a === '--sheet') opts.sheet = next();
    else if (a === '--study-key') opts.studyKey = next();
    else if (a === '--kc-map-version') opts.kcMapVersion = next();
    else if (a === '--dry-run') opts.dryRun = true;
    else if (a === '--') continue;
    else throw new Error(`Unknown argument ${a}`);
  }
  if (!opts.file) throw new Error('--file is required');
  return opts;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const prisma = new PrismaClient();
  try {
    const version = await prisma.kcMapVersion.findUnique({
      where: { studyKey_version: { studyKey: opts.studyKey, version: opts.kcMapVersion } },
      include: { kcs: { select: { id: true, kcCode: true, level: true } } },
    });
    if (!version) throw new Error(`KC map ${opts.studyKey} ${opts.kcMapVersion} not imported yet`);
    const kcLevels = new Map<string, KcLevel>(version.kcs.map((k) => [k.kcCode, k.level]));
    const kcIds = new Map(version.kcs.map((k) => [k.kcCode, k.id]));
    const exclusions = ((version.report as { exclusionList?: ExclusionRow[] }).exclusionList ??
      []) as ExclusionRow[];

    const wb = await readWorkbook(fs.readFileSync(opts.file));
    const rows = sheetRows(wb, opts.sheet);
    const { items, errors, warnings } = parseItems(rows, { kcLevels, exclusions });
    if (process.env.NODE_ENV === 'production')
      for (const it of items)
        if (it.stem.startsWith(PLACEHOLDER_PREFIX))
          errors.push(`${it.itemId}: placeholder items are never imported in production`);
    console.log(
      `${path.basename(opts.file)} [${opts.sheet}]: ${rows.length} rows, ${items.length} parsed`,
    );
    for (const w of warnings) console.log(`  warning: ${w}`);
    if (errors.length) {
      console.error(`REFUSED: ${errors.length} error(s), nothing written`);
      for (const e of errors) console.error(`  - ${e}`);
      process.exit(2);
    }

    const report = { created: 0, unchanged: 0, statusUpdated: 0, refused: [] as string[] };
    const plan: Array<(tx: Prisma.TransactionClient) => Promise<unknown>> = [];
    for (const it of items) {
      const existing = await prisma.batteryItem.findUnique({
        where: { itemId_version: { itemId: it.itemId, version: it.version } },
      });
      if (existing) {
        if (existing.kcMapVersionId !== version.id) {
          report.refused.push(`${it.itemId}@${it.version}: belongs to another KC map version`);
        } else if (existing.contentSha256 !== it.contentSha256) {
          report.refused.push(
            `${it.itemId}@${it.version}: content differs from the stored version; import it as version ${it.version + 1}`,
          );
        } else if (existing.status !== it.status) {
          report.statusUpdated++;
          plan.push((tx) =>
            tx.batteryItem.update({ where: { id: existing.id }, data: { status: it.status } }),
          );
        } else report.unchanged++;
        continue;
      }
      report.created++;
      plan.push((tx) =>
        tx.batteryItem.create({
          data: {
            itemId: it.itemId,
            version: it.version,
            kcMapVersionId: version.id,
            form: it.form,
            isomorphSet: it.isomorphSet,
            kcRole: it.kcRole,
            soloLevel: it.soloLevel,
            format: it.format,
            family: it.family,
            stem: it.stem,
            options: it.options as object,
            answerKey: it.answerKey ?? undefined,
            distractorRationale: it.distractorRationale ?? undefined,
            scenarioDomain: it.scenarioDomain,
            tNear: it.tNear,
            modelDependent: it.modelDependent,
            estDifficulty: it.estDifficulty,
            estSeconds: it.estSeconds,
            rubric: it.rubric ?? undefined,
            status: it.status,
            contentSha256: it.contentSha256,
            kcs: { create: it.kcCodes.map((c) => ({ kcId: kcIds.get(c)! })) },
          },
        }),
      );
    }
    if (report.refused.length) {
      console.error(`REFUSED: ${report.refused.length} item(s), nothing written`);
      for (const e of report.refused) console.error(`  - ${e}`);
      process.exit(2);
    }
    if (!opts.dryRun)
      await prisma.$transaction(
        async (tx) => {
          for (const p of plan) await p(tx);
        },
        { timeout: 120_000 },
      );
    console.log(`${opts.dryRun ? '[dry-run] ' : ''}${JSON.stringify(report)}`);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
