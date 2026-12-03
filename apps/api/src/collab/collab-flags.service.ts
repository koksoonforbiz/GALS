import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma';

/**
 * Collab course switches (DESIGN.md D8). Stored as ordinary append-only rows
 * in course_feature_flags with the collab_ prefix; the latest row per flag
 * wins. The existing CourseFlagsService ignores these names, so the learner
 * prompts of every course are unaffected. Unlike the learner prompts, collab
 * flags have their own defaults (contribution view and voice start off).
 */
export const COLLAB_FLAG_DEFAULTS = {
  collab_meeting_log: true,
  collab_group_probes: true,
  collab_peer_rating: true,
  collab_show_contribution: false,
  collab_voice: false,
} as const;

export type CollabFlag = keyof typeof COLLAB_FLAG_DEFAULTS;
export const COLLAB_FLAGS = Object.keys(COLLAB_FLAG_DEFAULTS) as CollabFlag[];

@Injectable()
export class CollabFlagsService {
  constructor(private readonly prisma: PrismaService) {}

  async flags(courseId: string): Promise<Record<CollabFlag, boolean>> {
    const rows = await this.prisma.courseFeatureFlag.findMany({
      where: { courseId, flag: { in: COLLAB_FLAGS } },
      orderBy: { changedAt: 'asc' },
      select: { flag: true, enabled: true },
    });
    const out: Record<CollabFlag, boolean> = { ...COLLAB_FLAG_DEFAULTS };
    for (const r of rows) out[r.flag as CollabFlag] = r.enabled;
    return out;
  }

  async set(courseId: string, flag: CollabFlag, enabled: boolean, by: string) {
    await this.prisma.courseFeatureFlag.create({
      data: { courseId, flag, enabled, changedBy: by },
    });
    return this.flags(courseId);
  }
}
