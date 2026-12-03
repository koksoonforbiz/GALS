import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma';

/**
 * Collaborative project course switch and course check (docs/collab/CONTEXT.md,
 * isolation contract 1 and 2).
 *
 * - COLLAB_ENABLED (default false) turns the whole feature off: every collab
 *   route returns 404 and the web shows no collab UI.
 * - A course is a collab course only if collab_course_config has a row for it
 *   with enabled = true. Nothing on the existing tables marks it.
 */
export function collabEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.COLLAB_ENABLED === 'true';
}

/** How long a course answer is cached in this process (DESIGN.md D3). */
export const COLLAB_COURSE_CACHE_TTL_MS = 30_000;
const CACHE_MAX = 2_000;

@Injectable()
export class CollabConfigService {
  private readonly cache = new Map<string, { value: boolean; at: number }>();

  constructor(private readonly prisma: PrismaService) {}

  isEnabled(): boolean {
    return collabEnabled();
  }

  /** True when the switch is on and the course has an enabled config row. */
  async isCollabCourse(courseId: string, now = Date.now()): Promise<boolean> {
    if (!this.isEnabled()) return false;
    const hit = this.cache.get(courseId);
    if (hit && now - hit.at < COLLAB_COURSE_CACHE_TTL_MS) return hit.value;
    const row = await this.prisma.collabCourseConfig.findUnique({
      where: { courseId },
      select: { enabled: true },
    });
    const value = row?.enabled === true;
    if (this.cache.size >= CACHE_MAX) {
      const oldest = this.cache.keys().next().value;
      if (oldest !== undefined) this.cache.delete(oldest);
    }
    this.cache.set(courseId, { value, at: now });
    return value;
  }

  /** Call after writing a course's config so this process sees it at once. */
  invalidate(courseId: string): void {
    this.cache.delete(courseId);
  }
}
