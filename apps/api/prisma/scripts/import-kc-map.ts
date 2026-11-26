/**
 * Import the KC map workbook (docs/assessment/KC_map_v0.xlsx) as one KC map
 * version: 84 KCs with their attributes, 131 prerequisite edges with SME
 * ratings when filled, and the exclusion list (in the version report).
 *
 * Validates first and writes nothing if anything is wrong (unique ids, edges
 * to existing KCs, KC map and Edges sheets agree, acyclic, necessary chain
 * ≤ --max-depth edges). A version is immutable: the same (study key,
 * version) with a different file is refused; import it as a new version.
 *
 *   pnpm run import:kc-map -- [--file ../../docs/assessment/KC_map_v0.xlsx] \
 *     [--study-key prompting-battery] [--version v0] [--max-depth 4] [--dry-run]
 *
 * On a production image: npx --no-install ts-node --transpile-only -P tsconfig.json \
 *   prisma/scripts/import-kc-map.ts --file /battery/KC_map_v0.xlsx
 */
import { PrismaClient, Prisma } from '@prisma/client';
import { createHash } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { readWorkbook, sheetRows } from '../../src/battery/xlsx';
import { parseKcMap } from '../../src/battery/kc-map';

interface Options {
  file: string;
  studyKey: string;
  version: string;
  maxDepth: number;
  dryRun: boolean;
}

function parseArgs(argv: string[]): Options {
  const opts: Options = {
    file: path.resolve(__dirname, '../../../../docs/assessment/KC_map_v0.xlsx'),
    studyKey: 'prompting-battery',
    version: 'v0',
    maxDepth: 4,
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
    else if (a === '--study-key') opts.studyKey = next();
    else if (a === '--version') opts.version = next();
    else if (a === '--max-depth') opts.maxDepth = Number(next());
    else if (a === '--dry-run') opts.dryRun = true;
    else if (a === '--') continue;
    else throw new Error(`Unknown argument ${a}`);
  }
  if (!Number.isInteger(opts.maxDepth) || opts.maxDepth < 1)
    throw new Error('--max-depth must be a whole number ≥ 1');
  return opts;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const buf = fs.readFileSync(opts.file);
  const sha = createHash('sha256').update(buf).digest('hex');
  const wb = await readWorkbook(buf);
  const result = parseKcMap({
    kcRows: sheetRows(wb, 'KC map'),
    edgeRows: sheetRows(wb, 'Edges'),
    exclusionRows: sheetRows(wb, 'Exclusion list'),
    maxDepth: opts.maxDepth,
  });
  const r = result.report;
  console.log(`KC map ${path.basename(opts.file)} (sha256 ${sha.slice(0, 12)}…)`);
  console.log(
    `  KCs ${r.kcs} (${r.targets} target, ${r.prerequisites} prerequisite; Core ${r.byPriority.CORE}, Standard ${r.byPriority.STANDARD}, Supporting ${r.byPriority.SUPPORTING})`,
  );
  console.log(
    `  edges ${r.edges} (${r.necessary} necessary, ${r.helpful} helpful; SME ratings filled ${r.smeRatingsFilled})`,
  );
  console.log(
    `  acyclic ${r.acyclic}; longest necessary chain ${r.longestNecessaryChain.edges} edges (limit ${r.maxDepth})`,
  );
  for (const c of r.longestNecessaryChain.chains) console.log(`    ${c.join(' ← ')}`);
  console.log(`  exclusion list ${r.exclusions} rows`);
  for (const w of r.warnings) console.log(`  warning: ${w}`);
  if (result.errors.length) {
    console.error(`REFUSED: ${result.errors.length} error(s)`);
    for (const e of result.errors) console.error(`  - ${e}`);
    process.exit(2);
  }

  const prisma = new PrismaClient();
  try {
    const existing = await prisma.kcMapVersion.findUnique({
      where: { studyKey_version: { studyKey: opts.studyKey, version: opts.version } },
    });
    if (existing) {
      if (existing.sourceSha256 === sha) {
        console.log(`${opts.studyKey} ${opts.version}: already imported, unchanged`);
        return;
      }
      console.error(
        `REFUSED: ${opts.studyKey} ${opts.version} was imported from a different file (sha256 ${existing.sourceSha256.slice(0, 12)}…). Import it as a new --version.`,
      );
      process.exit(2);
    }
    if (opts.dryRun) {
      console.log(`[dry-run] would create ${opts.studyKey} ${opts.version}`);
      return;
    }
    await prisma.$transaction(
      async (tx) => {
        const v = await tx.kcMapVersion.create({
          data: {
            studyKey: opts.studyKey,
            version: opts.version,
            sourceFile: path.basename(opts.file),
            sourceSha256: sha,
            kcCount: r.kcs,
            edgeCount: r.edges,
            report: { ...r, exclusionList: result.exclusions } as unknown as Prisma.InputJsonValue,
          },
        });
        await tx.kcMapKc.createMany({
          data: result.kcs.map((k) => ({
            versionId: v.id,
            ...k,
            misconceptions: k.misconceptions as unknown as Prisma.InputJsonValue,
          })),
        });
        const ids = new Map(
          (
            await tx.kcMapKc.findMany({
              where: { versionId: v.id },
              select: { id: true, kcCode: true },
            })
          ).map((k) => [k.kcCode, k.id]),
        );
        await tx.kcMapEdge.createMany({
          data: result.edges.map((e) => ({
            versionId: v.id,
            kcId: ids.get(e.kc)!,
            prerequisiteKcId: ids.get(e.prerequisite)!,
            strength: e.strength,
            sme1Rating: e.sme1Rating,
            sme2Rating: e.sme2Rating,
            notes: e.notes,
          })),
        });
        console.log(
          `created ${opts.studyKey} ${opts.version}: ${r.kcs} KCs, ${r.edges} edges (${v.id})`,
        );
      },
      { timeout: 60_000 },
    );
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
