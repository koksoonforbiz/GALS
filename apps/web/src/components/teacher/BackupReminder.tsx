import { useEffect, useState } from 'react';
import { api } from '../../lib/api';
import { useAuth } from '../../contexts/AuthContext';

interface BackupStatus {
  lastBackupAt: string | null;
  daysSince: number | null;
  overdue: boolean;
  dueAfterDays: number;
}

const DISMISS_KEY = 'gals:backup-reminder-dismissed';
const today = () => new Date().toISOString().slice(0, 10);

// One request per page load, shared by every staff page.
let pending: Promise<BackupStatus | null> | null = null;

/**
 * Staff portal banner: shown to teachers and admins when the server has not
 * been backed up for more than 3 days (deploy/ops/backup.sh records each
 * backup). "Hide for today" hides it until tomorrow. Own lazy chunk.
 */
export default function BackupReminder() {
  const { user } = useAuth();
  const [status, setStatus] = useState<BackupStatus | null>(null);
  const [hidden, setHidden] = useState(() => localStorage.getItem(DISMISS_KEY) === today());

  useEffect(() => {
    if (hidden) return;
    pending ??= api.get<BackupStatus>('/ops/backup-status').catch(() => null);
    void pending.then(setStatus);
  }, [hidden]);

  if (hidden || !status?.overdue) return null;

  const when =
    status.lastBackupAt === null
      ? 'No server backup has been recorded yet.'
      : `The last server backup was ${status.daysSince} days ago (${new Date(
          status.lastBackupAt,
        ).toLocaleDateString()}).`;
  const ask =
    user?.role === 'admin'
      ? 'Please run a backup now and check that the nightly backup timer is running (deploy/ops/README.md).'
      : 'Please remind the administrator to back up the server. Backups are due every 3 days.';

  return (
    <div
      role="status"
      data-testid="backup-reminder"
      className="mb-4 flex items-start justify-between gap-4 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900"
    >
      <p>
        <strong>Backup reminder.</strong> {when} {ask}
      </p>
      <button
        type="button"
        onClick={() => {
          localStorage.setItem(DISMISS_KEY, today());
          setHidden(true);
        }}
        className="shrink-0 text-amber-800 underline hover:text-amber-950"
      >
        Hide for today
      </button>
    </div>
  );
}
