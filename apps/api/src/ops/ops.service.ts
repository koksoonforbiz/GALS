import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma';

/** Staff are reminded when the newest recorded backup is older than this. */
export const BACKUP_DUE_AFTER_DAYS = 3;

export interface BackupStatus {
  lastBackupAt: string | null;
  kind: string | null;
  offsite: boolean | null;
  daysSince: number | null;
  /** No backup recorded, or the last one is more than BACKUP_DUE_AFTER_DAYS old. */
  overdue: boolean;
  dueAfterDays: number;
}

/**
 * Backup status for the staff portal reminder. deploy/ops/backup.sh writes
 * an `ops_backup_run` row after each successful backup; this only reads the
 * newest one.
 */
@Injectable()
export class OpsService {
  constructor(private readonly prisma: PrismaService) {}

  async backupStatus(now = new Date()): Promise<BackupStatus> {
    const last = await this.prisma.opsBackupRun.findFirst({
      orderBy: { finishedAt: 'desc' },
      select: { finishedAt: true, kind: true, offsite: true },
    });
    if (!last) {
      return {
        lastBackupAt: null,
        kind: null,
        offsite: null,
        daysSince: null,
        overdue: true,
        dueAfterDays: BACKUP_DUE_AFTER_DAYS,
      };
    }
    const days = (now.getTime() - last.finishedAt.getTime()) / 86_400_000;
    return {
      lastBackupAt: last.finishedAt.toISOString(),
      kind: last.kind,
      offsite: last.offsite,
      daysSince: Math.floor(days),
      overdue: days > BACKUP_DUE_AFTER_DAYS,
      dueAfterDays: BACKUP_DUE_AFTER_DAYS,
    };
  }
}
