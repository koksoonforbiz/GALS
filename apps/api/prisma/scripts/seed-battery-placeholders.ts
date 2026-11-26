/**
 * Development and test only: load a full PLACEHOLDER item bank (146 items,
 * every blueprint cell; stems start "PLACEHOLDER — not for use") into a KC
 * map version, so the battery flow can be tried end to end.
 *
 * Refuses unless the database is on localhost and NODE_ENV is not
 * production: placeholders are never seeded on a server.
 *
 *   pnpm run seed:battery-placeholders -- [--study-key prompting-battery] [--kc-map-version v0]
 */
import { PrismaClient } from '@prisma/client';
import type { KcLevel } from '../../src/battery/kc-map';
import { parseItems } from '../../src/battery/items';
import { placeholderBank } from '../../src/battery/blueprint';
import { writeItems } from '../../src/battery/persist';

function arg(name: string, fallback: string) {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1]! : fallback;
}

async function main() {
  const url = process.env.DATABASE_URL ?? '';
  const host = (() => {
    try {
      return new URL(url).hostname;
    } catch {
      return '';
    }
  })();
  if (process.env.NODE_ENV === 'production' || !['localhost', '127.0.0.1'].includes(host)) {
    console.error('REFUSED: placeholder items are only seeded into a local development database');
    process.exit(2);
  }
  const studyKey = arg('--study-key', 'prompting-battery');
  const version = arg('--kc-map-version', 'v0');
  const prisma = new PrismaClient();
  try {
    const v = await prisma.kcMapVersion.findUnique({
      where: { studyKey_version: { studyKey, version } },
      include: { kcs: { select: { kcCode: true, level: true } } },
    });
    if (!v) throw new Error(`KC map ${studyKey} ${version} not imported (import:kc-map)`);
    const { items, errors } = parseItems(placeholderBank(), {
      kcLevels: new Map<string, KcLevel>(v.kcs.map((k) => [k.kcCode, k.level])),
    });
    if (errors.length) throw new Error(errors.join('\n'));
    const report = await writeItems(prisma, v.id, items);
    if (report.refused.length) throw new Error(report.refused.join('\n'));
    console.log(`placeholder bank: ${JSON.stringify(report)}`);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
