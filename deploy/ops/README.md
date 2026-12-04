# Operations scripts (lithium)

| File                                                          | What it does                                                                                                                                                                                                                  |
| ------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `backup.sh`                                                   | Nightly: `pg_dump` (gzip), the MinIO data directory (tar.gz), row counts and checksums into `~/gals/backups/nightly`; optional rsync off the server; deletes only its own `gals-nightly-*` files older than `RETENTION_DAYS`. |
| `restore-to-staging.sh`                                       | Restores a nightly backup into the staging stack (never live), compares exact row counts with the ones recorded at backup time.                                                                                               |
| `disk-monitor.sh`                                             | Every 15 min: `/home` (and the Docker data directory if separate) over 70% or 85%, BullMQ waiting lists over 1000, Redis down. Alerts by webhook and/or email, at most every 6 h per condition.                               |
| `gals-backup.{service,timer}`, `gals-monitor.{service,timer}` | systemd `--user` units (linger is enabled for the service user).                                                                                                                                                              |
| `ops.env.example`                                             | Settings; copy to `ops.env` (not committed).                                                                                                                                                                                  |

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

Disk space: a nightly backup is about the size of the database dump plus MinIO (about 1.2 GB and several GB on 3 Dec 2026); with 14 days of retention, check `/home` headroom first (52 GB free on 3 Dec) or set `RETENTION_DAYS` lower and use `OFFSITE_TARGET`.
