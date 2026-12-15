# Operations scripts (lithium)

| File                                                          | What it does                                                                                                                                                                                                                                                                                                                                                       |
| ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `backup.sh`                                                   | Nightly: `pg_dump` (gzip), an **incremental** MinIO snapshot (hard links to the previous snapshot; only new or changed files take space), row counts and checksums into `~/gals/backups/nightly`; optional rsync off the server; deletes only its own `gals-nightly-*` files older than `RETENTION_DAYS` (7) and keeps the newest `MINIO_SNAPSHOTS` (7) snapshots. |
| `restore-to-staging.sh`                                       | Restores a nightly backup into the staging stack (never live), compares exact row counts with the ones recorded at backup time.                                                                                                                                                                                                                                    |
| `disk-monitor.sh`                                             | Every 15 min: `/home` (and the Docker data directory if separate) over 70% or 85%, BullMQ waiting lists over 1000, Redis down. Alerts by webhook and/or email, at most every 6 h per condition.                                                                                                                                                                    |
| `gals-backup.{service,timer}`, `gals-monitor.{service,timer}` | systemd `--user` units (linger is enabled for the service user).                                                                                                                                                                                                                                                                                                   |
| `ops.env.example`                                             | Settings; copy to `ops.env` (not committed).                                                                                                                                                                                                                                                                                                                       |

Install on lithium (once, as the service user; not done by any deploy):

```sh
cd ~/gals/repo/deploy/ops
cp ops.env.example ops.env && chmod 600 ops.env    # fill in OFFSITE_TARGET, ALERT_WEBHOOK_URL
chmod +x backup.sh restore-to-staging.sh disk-monitor.sh
./disk-monitor.sh && ./backup.sh                    # try both by hand first
mkdir -p ~/.config/systemd/user
cp gals-backup.service gals-backup.timer gals-monitor.service gals-monitor.timer ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user enable --now gals-backup.timer gals-monitor.timer
systemctl --user list-timers | grep gals
```

Each successful backup is recorded in the `ops_backup_run` table. The staff portal shows teachers and admins a reminder banner when the newest backup is more than 3 days old (`GET /api/ops/backup-status`). Run `./backup.sh manual` for a backup by hand (for example before a deploy) so it is recorded too.

Disk space (15 Dec 2026: 32 GB free, MinIO 3.3 GB, database dump 1.7 GB gzipped): the first snapshot copies MinIO in full; later ones add only new or changed files. The database dump is a full copy each night, so keep `RETENTION_DAYS=3` on lithium (about 7 GB of dumps) plus about 3.3 GB of snapshots and a week of new uploads. rsync is not installed on lithium, so `OFFSITE_TARGET` needs rsync first.
