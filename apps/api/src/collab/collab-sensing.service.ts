import { ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma';
import { CollabDocsService } from './collab-docs.service';

type CollabUser = { id: string; role: string };

/** Webcam bitrates a course may choose for the workspace (kbit/s); 800 is today's default. */
export const COLLAB_WEBCAM_KBPS = [400, 800] as const;
export type SnapshotMode = 'default' | 'lean';

export interface CaptureSettings {
  /** null = today's default (800 kbit/s, useWebcamRecording.ts). */
  webcamKbps: number | null;
  /** 'default' = today's replay cadence; 'lean' = one every 10 s plus panel switches, editor masked. */
  snapshotMode: SnapshotMode;
}

/**
 * Sensing in the group workspace (Prompt 9, DESIGN.md section 6 and I9).
 *
 * - Capture settings: per-course overrides read by the workspace only. A
 *   course without a value keeps today's behaviour, and nothing here is read
 *   outside the collab workspace.
 * - Session link: joins the learner's current session to the group, so
 *   research exports can join individual sessions to group data without a
 *   column on the existing session table.
 */
@Injectable()
export class CollabSensingService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly docs: CollabDocsService,
  ) {}

  async captureSettings(courseId: string): Promise<CaptureSettings> {
    const row = await this.prisma.collabCourseConfig.findUnique({
      where: { courseId },
      select: { webcamKbps: true, snapshotMode: true },
    });
    return toSettings(row);
  }

  /** Staff: change one or both settings; undefined leaves a value as it is, null restores the default. */
  async setCaptureSettings(
    courseId: string,
    dto: { webcamKbps?: number | null; snapshotMode?: SnapshotMode | null },
  ): Promise<CaptureSettings> {
    const data: { webcamKbps?: number | null; snapshotMode?: string | null } = {};
    if (dto.webcamKbps !== undefined)
      data.webcamKbps = dto.webcamKbps === 800 ? null : dto.webcamKbps;
    if (dto.snapshotMode !== undefined)
      data.snapshotMode = dto.snapshotMode === 'lean' ? 'lean' : null;
    const row = await this.prisma.collabCourseConfig.update({
      where: { courseId },
      data,
      select: { webcamKbps: true, snapshotMode: true },
    });
    return toSettings(row);
  }

  /**
   * Records that this session worked in this group. Students only, members of
   * the group, and only for a session of their own. Called when the workspace
   * opens and again when the session changes while it is open.
   */
  async linkSession(groupId: string, user: CollabUser, sessionId: string) {
    if (user.role !== 'student') throw new ForbiddenException();
    const { courseId } = await this.docs.groupAccess(groupId, user);
    const [session, group] = await Promise.all([
      this.prisma.studentSession.findUnique({
        where: { id: sessionId },
        select: { userId: true },
      }),
      this.prisma.collabGroup.findUnique({ where: { id: groupId }, select: { projectId: true } }),
    ]);
    if (!session || session.userId !== user.id || !group) throw new NotFoundException();
    const now = new Date();
    const link = await this.prisma.collabSessionLink.upsert({
      where: { sessionId_groupId: { sessionId, groupId } },
      create: { sessionId, userId: user.id, courseId, projectId: group.projectId, groupId },
      update: { lastSeenAt: now, openedCount: { increment: 1 } },
    });
    return { linked: true, openedCount: link.openedCount };
  }
}

function toSettings(
  row: { webcamKbps: number | null; snapshotMode: string | null } | null,
): CaptureSettings {
  const kbps = row?.webcamKbps ?? null;
  return {
    webcamKbps:
      kbps !== null && (COLLAB_WEBCAM_KBPS as readonly number[]).includes(kbps) ? kbps : null,
    snapshotMode: row?.snapshotMode === 'lean' ? 'lean' : 'default',
  };
}
