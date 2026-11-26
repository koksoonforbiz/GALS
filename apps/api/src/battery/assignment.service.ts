/**
 * Study assignment (IMPLEMENTATION_PLAN.md §3.4): written once per learner
 * and study, never updated (a database trigger refuses UPDATE and DELETE).
 *
 * Age is required (decision 2026-11-26): it comes from the EF questionnaire
 * item A1 at T0 for the study's course; when there is none, the caller must
 * pass the age the learner typed at the battery start, else AGE_REQUIRED.
 */
import { Injectable } from '@nestjs/common';
import { Prisma, type BatteryAssignment } from '@prisma/client';
import {
  BATTERY_AGE_MAX,
  BATTERY_AGE_MIN,
  batteryConfigSchema,
  type BatteryConfig,
} from '@ats/shared';
import { PrismaService } from '../prisma';
import {
  ALLOCATION_VERSION,
  blockSeed,
  buildBlock,
  stratumOf,
  type BlockEntry,
} from './allocation';

export class BatteryAssignmentError extends Error {
  constructor(
    readonly code: 'AGE_REQUIRED' | 'AGE_INVALID' | 'STUDY_NOT_FOUND',
    message: string,
  ) {
    super(message);
  }
}

export interface AssignOptions {
  /** LEGACY_PRE: took the old knowledge-test pre-study test, gets no new PRE */
  source?: 'NEW' | 'LEGACY_PRE';
  /** typed at the battery start, used only when there is no EF A1 answer */
  age?: number;
}

@Injectable()
export class BatteryAssignmentService {
  constructor(private readonly prisma: PrismaService) {}

  /** The EF questionnaire age (A1 at T0) for this course, if answered. */
  async efAge(studentId: string, courseId: string): Promise<number | null> {
    const a = await this.prisma.efaAnswer.findFirst({
      where: { itemCode: 'A1', occasion: { studentId, courseId, occasion: 'T0' } },
      select: { value: true },
    });
    const v = a?.value;
    return typeof v === 'number' && Number.isFinite(v) ? v : null;
  }

  async find(studyId: string, studentId: string): Promise<BatteryAssignment | null> {
    return this.prisma.batteryAssignment.findUnique({
      where: { studyId_studentId: { studyId, studentId } },
    });
  }

  /** The learner's assignment, created on first call. Idempotent. */
  async assign(
    studyId: string,
    studentId: string,
    opts: AssignOptions = {},
  ): Promise<BatteryAssignment> {
    const existing = await this.find(studyId, studentId);
    if (existing) return existing;

    const study = await this.prisma.batteryStudy.findUnique({ where: { id: studyId } });
    if (!study) throw new BatteryAssignmentError('STUDY_NOT_FOUND', `study ${studyId} not found`);
    const cfg: BatteryConfig = batteryConfigSchema.parse(study.config);

    let age = await this.efAge(studentId, study.courseId);
    let ageSource = 'EF_A1';
    if (age === null) {
      if (opts.age === undefined)
        throw new BatteryAssignmentError('AGE_REQUIRED', 'the learner must give their age');
      if (!Number.isInteger(opts.age) || opts.age < BATTERY_AGE_MIN || opts.age > BATTERY_AGE_MAX)
        throw new BatteryAssignmentError(
          'AGE_INVALID',
          `age must be a whole number from ${BATTERY_AGE_MIN} to ${BATTERY_AGE_MAX}`,
        );
      age = opts.age;
      ageSource = 'BATTERY';
    }
    const source = opts.source ?? 'NEW';
    const { ageBand, stratum } = stratumOf(age, cfg, source);

    try {
      return await this.prisma.$transaction(async (tx) => {
        // One allocation at a time per study: block positions are claimed in order.
        await tx.$queryRaw`SELECT id FROM battery_studies WHERE id = ${studyId}::uuid FOR UPDATE`;
        const again = await tx.batteryAssignment.findUnique({
          where: { studyId_studentId: { studyId, studentId } },
        });
        if (again) return again;

        let block = await tx.batteryAllocationBlock.findFirst({
          where: { studyId, stratum, claimed: { lt: tx.batteryAllocationBlock.fields.size } },
          orderBy: { blockNo: 'asc' },
        });
        if (!block) {
          const last = await tx.batteryAllocationBlock.findFirst({
            where: { studyId, stratum },
            orderBy: { blockNo: 'desc' },
            select: { blockNo: true },
          });
          const blockNo = (last?.blockNo ?? 0) + 1;
          const built = buildBlock(cfg, blockSeed(study.seed, stratum, blockNo));
          block = await tx.batteryAllocationBlock.create({
            data: {
              studyId,
              stratum,
              blockNo,
              size: built.size,
              sequence: built.entries as unknown as Prisma.InputJsonValue,
            },
          });
        }
        const position = block.claimed;
        const entry = (block.sequence as unknown as BlockEntry[])[position]!;
        const created = await tx.batteryAssignment.create({
          data: {
            studyId,
            studentId,
            studyVersion: study.studyVersion,
            formOrder: entry.formOrder,
            preHalf: source === 'LEGACY_PRE' ? [] : entry.preHalf,
            prePrereqs: source === 'LEGACY_PRE' ? [] : entry.prePrereqs,
            ageYears: age,
            ageSource,
            ageBand,
            stratum,
            blockId: block.id,
            blockPosition: position,
            seed: blockSeed(study.seed, stratum, block.blockNo),
            allocationVersion: study.allocationVersion || ALLOCATION_VERSION,
            source,
          },
        });
        await tx.batteryAllocationBlock.update({
          where: { id: block.id },
          data: { claimed: { increment: 1 } },
        });
        return created;
      });
    } catch (e) {
      // A concurrent first call for the same learner won the race.
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
        const won = await this.find(studyId, studentId);
        if (won) return won;
      }
      throw e;
    }
  }
}
