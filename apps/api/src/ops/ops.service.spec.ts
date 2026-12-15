import { OpsService } from './ops.service';

function make(row: { finishedAt: Date; kind: string; offsite: boolean } | null) {
  const prisma = { opsBackupRun: { findFirst: jest.fn(async () => row) } };
  return new OpsService(prisma as any);
}

describe('OpsService.backupStatus', () => {
  const now = new Date('2026-12-15T12:00:00Z');

  it('is overdue when no backup was ever recorded', async () => {
    const s = await make(null).backupStatus(now);
    expect(s).toMatchObject({ lastBackupAt: null, overdue: true, dueAfterDays: 3 });
  });

  it('is not overdue within 3 days of the last backup', async () => {
    const s = await make({
      finishedAt: new Date('2026-12-13T02:30:00Z'),
      kind: 'nightly',
      offsite: false,
    }).backupStatus(now);
    expect(s).toMatchObject({ daysSince: 2, overdue: false, kind: 'nightly' });
  });

  it('is overdue more than 3 days after the last backup', async () => {
    const s = await make({
      finishedAt: new Date('2026-12-11T02:30:00Z'),
      kind: 'manual',
      offsite: false,
    }).backupStatus(now);
    expect(s).toMatchObject({ daysSince: 4, overdue: true });
  });
});
