/**
 * Database writes for the KC map and item imports, shared by the import
 * scripts, the tests and the development seed. Validation happens before
 * (kc-map.ts, items.ts); these only write.
 */
import { Prisma, type PrismaClient } from '@prisma/client';
import type { KcMapResult } from './kc-map';
import type { ParsedItem } from './items';
import type { PrismaService } from '../prisma';

type Db = PrismaClient | PrismaService;

export async function writeKcMap(
  prisma: Db,
  meta: { studyKey: string; version: string; sourceFile: string; sourceSha256: string },
  r: KcMapResult,
): Promise<string> {
  return (prisma as PrismaClient).$transaction(
    async (tx) => {
      const v = await tx.kcMapVersion.create({
        data: {
          ...meta,
          kcCount: r.report.kcs,
          edgeCount: r.report.edges,
          report: { ...r.report, exclusionList: r.exclusions } as unknown as Prisma.InputJsonValue,
        },
      });
      await tx.kcMapKc.createMany({
        data: r.kcs.map((k) => ({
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
        data: r.edges.map((e) => ({
          versionId: v.id,
          kcId: ids.get(e.kc)!,
          prerequisiteKcId: ids.get(e.prerequisite)!,
          strength: e.strength,
          sme1Rating: e.sme1Rating,
          sme2Rating: e.sme2Rating,
          notes: e.notes,
        })),
      });
      return v.id;
    },
    { timeout: 60_000 },
  );
}

export interface ItemImportReport {
  created: number;
  unchanged: number;
  statusUpdated: number;
  refused: string[];
}

/**
 * Write parsed items into a KC map version. Identical rows are left alone,
 * a status-only change is applied, any other change is refused (new
 * version needed). Nothing is written when anything is refused.
 */
export async function writeItems(
  prisma: Db,
  kcMapVersionId: string,
  items: ParsedItem[],
  opts: { dryRun?: boolean } = {},
): Promise<ItemImportReport> {
  const kcs = await prisma.kcMapKc.findMany({
    where: { versionId: kcMapVersionId },
    select: { id: true, kcCode: true },
  });
  const kcIds = new Map(kcs.map((k) => [k.kcCode, k.id]));
  const report: ItemImportReport = { created: 0, unchanged: 0, statusUpdated: 0, refused: [] };
  const plan: Array<(tx: Prisma.TransactionClient) => Promise<unknown>> = [];
  for (const it of items) {
    const existing = await prisma.batteryItem.findUnique({
      where: { itemId_version: { itemId: it.itemId, version: it.version } },
    });
    if (existing) {
      if (existing.kcMapVersionId !== kcMapVersionId)
        report.refused.push(`${it.itemId}@${it.version}: belongs to another KC map version`);
      else if (existing.contentSha256 !== it.contentSha256)
        report.refused.push(
          `${it.itemId}@${it.version}: content differs from the stored version; import it as version ${it.version + 1}`,
        );
      else if (existing.status !== it.status) {
        report.statusUpdated++;
        plan.push((tx) =>
          tx.batteryItem.update({ where: { id: existing.id }, data: { status: it.status } }),
        );
      } else report.unchanged++;
      continue;
    }
    const missing = it.kcCodes.filter((c) => !kcIds.has(c));
    if (missing.length) {
      report.refused.push(`${it.itemId}@${it.version}: unknown KC ${missing.join(', ')}`);
      continue;
    }
    report.created++;
    plan.push((tx) =>
      tx.batteryItem.create({
        data: {
          itemId: it.itemId,
          version: it.version,
          kcMapVersionId,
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
  if (report.refused.length || opts.dryRun) return report;
  await (prisma as PrismaClient).$transaction(
    async (tx) => {
      for (const p of plan) await p(tx);
    },
    { timeout: 120_000 },
  );
  return report;
}
