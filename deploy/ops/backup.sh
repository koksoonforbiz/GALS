#!/usr/bin/env bash
# Nightly backup of the live GALS stack on lithium (docs/collab/DEPLOY.md, "Backups").
#
#   deploy/ops/backup.sh            run once (also what the systemd timer runs)
#   deploy/ops/backup.sh manual     the same, recorded as a manual backup
#
# Writes, under $BACKUP_DIR (default ~/gals/backups/nightly):
#   gals-nightly-<ts>-db.sql.gz       pg_dump of the app database (gzip, ~1.7 GB in Dec 2026)
#   minio-snapshots/<ts>/             the MinIO data (all buckets) as an
#                                     INCREMENTAL snapshot: files unchanged since
#                                     the previous snapshot are hard links to it
#                                     and take no extra space; only new or
#                                     changed files are copied (15 Dec 2026)
#   gals-nightly-<ts>-minio.snapshot  the path of that snapshot
#   gals-nightly-<ts>-counts.tsv      row counts of key tables at backup time
#                                     (restore-to-staging.sh compares against it)
#   gals-nightly-<ts>.sha256          checksums of the db dump and counts
# If the MinIO volume cannot be read from the host, it falls back to a full
# gals-nightly-<ts>-minio.tar.gz as before.
# Then, if OFFSITE_TARGET is set, copies them off the server with rsync over
# SSH (for example backup@nas.example:/gals), and finally deletes ONLY its own
# gals-nightly-* files older than RETENTION_DAYS (default 14) in $BACKUP_DIR.
# It never touches pre-deploy backups, exports or anything else.
#
# Settings come from the environment or deploy/ops/ops.env (not committed):
#   BACKUP_DIR, RETENTION_DAYS (db dumps, default 7), MINIO_SNAPSHOTS (default 7),
#   MINIO_VOLUME (default repo_minio_data), OFFSITE_TARGET, OFFSITE_SSH_KEY,
#   ALERT_WEBHOOK_URL
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "$here/../.." && pwd)"
[ -f "$here/ops.env" ] && . "$here/ops.env"
export DOCKER_HOST="${DOCKER_HOST:-unix:///run/user/$(id -u)/docker.sock}"
BACKUP_DIR="${BACKUP_DIR:-$HOME/gals/backups/nightly}"
RETENTION_DAYS="${RETENTION_DAYS:-7}"
MINIO_SNAPSHOTS="${MINIO_SNAPSHOTS:-7}"
MINIO_VOLUME="${MINIO_VOLUME:-repo_minio_data}"
SNAP_DIR="$BACKUP_DIR/minio-snapshots"
ENV_NAME="${GALS_DOOR_ENV:-l40}"
ts="$(date +%Y%m%d-%H%M)"
BACKUP_KIND="nightly"
[ "${1:-}" = "manual" ] && BACKUP_KIND="manual"
base="$BACKUP_DIR/gals-nightly-$ts"
mkdir -p "$BACKUP_DIR"

alert() {
  echo "backup: $*" >&2
  if [ -n "${ALERT_WEBHOOK_URL:-}" ]; then
    curl -fsS -m 10 -H 'Content-Type: application/json' \
      -d "{\"text\":\"GALS backup on $(hostname): $*\"}" "$ALERT_WEBHOOK_URL" >/dev/null || true
  fi
}
trap 'alert "FAILED at line $LINENO"' ERR

compose() { "$repo/deploy/scripts/twodoor.sh" "$ENV_NAME" "$@"; }

echo "== database"
compose exec -T postgres sh -c 'pg_dump -U "$POSTGRES_USER" "$POSTGRES_DB"' </dev/null | gzip >"$base-db.sql.gz"
gzip -t "$base-db.sql.gz"

echo "== row counts"
# The SQL goes in on stdin: quotes inside a single-quoted sh -c string get lost.
compose exec -T postgres sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -At -F "	"' >"$base-counts.tsv" <<'SQL'
SELECT relname, n_live_tup FROM pg_stat_user_tables
WHERE relname IN ('users','courses','enrollments','student_sessions','activity_logs',
                  'collab_group','collab_document','collab_doc_update','collab_chat_message',
                  'collab_peer_rating','collab_meeting_log')
ORDER BY relname;
SQL
# Exact counts for the tables restore-to-staging.sh checks (n_live_tup is an estimate).
for t in users courses enrollments collab_document collab_doc_update collab_chat_message; do
  n=$(compose exec -T postgres sh -c "psql -U \"\$POSTGRES_USER\" -d \"\$POSTGRES_DB\" -At -c 'SELECT count(*) FROM $t'" </dev/null 2>/dev/null || echo "")
  [ -n "$n" ] && printf 'exact:%s\t%s\n' "$t" "$n" >>"$base-counts.tsv"
done

echo "== minio (incremental snapshot)"
minio_src="$(docker volume inspect "$MINIO_VOLUME" -f '{{.Mountpoint}}' 2>/dev/null || true)"
minio_bytes=0
if [ -n "$minio_src" ] && [ -r "$minio_src" ] && [ -x "$minio_src" ]; then
  mkdir -p "$SNAP_DIR"
  prev="$(ls -1d "$SNAP_DIR"/2* 2>/dev/null | sort | tail -1 || true)"
  new="$SNAP_DIR/$ts"
  rm -rf "$new.partial"
  if [ -n "$prev" ]; then
    cp -al "$prev" "$new.partial"            # every file: a hard link, no space
  else
    mkdir -p "$new.partial"
  fi
  # New or changed files replace their link (the older snapshot keeps its copy).
  cp -a -u --remove-destination "$minio_src/." "$new.partial/"
  # Files deleted from MinIO since the last snapshot leave this one.
  ( cd "$new.partial" && find . -type f -print0 ) | while IFS= read -r -d '' f; do
    [ -e "$minio_src/$f" ] || rm -f "$new.partial/$f"
  done
  find "$new.partial" -depth -mindepth 1 -type d -empty -delete
  mv "$new.partial" "$new"
  echo "$new" >"$base-minio.snapshot"
  minio_files=$(find "$new" -type f | wc -l)
  if [ -n "$prev" ]; then
    # du counts a hard-linked file once: the second figure is the new data only.
    minio_bytes=$(du -sb "$prev" "$new" | tail -1 | cut -f1)
  else
    minio_bytes=$(du -sb "$new" | cut -f1)
  fi
  printf 'minio_files\t%s\nminio_new_bytes\t%s\n' "$minio_files" "$minio_bytes" >>"$base-counts.tsv"
  echo "snapshot $new: $minio_files files, $minio_bytes bytes new since the last one"
else
  echo "MinIO volume $MINIO_VOLUME not readable from the host: full archive instead"
  compose exec -T minio sh -c 'tar -C /data -cf - .' </dev/null | gzip -1 >"$base-minio.tar.gz"
  gzip -t "$base-minio.tar.gz"
  minio_bytes=$(stat -c %s "$base-minio.tar.gz")
fi

( cd "$BACKUP_DIR" && sha256sum "$(basename "$base")-db.sql.gz" \
    "$(basename "$base")-counts.tsv" >"$(basename "$base").sha256" )
ls -la "$base"-* "$base.sha256"

if [ -n "${OFFSITE_TARGET:-}" ]; then
  echo "== off-server copy to $OFFSITE_TARGET"
  ssh_cmd="ssh -o BatchMode=yes"
  [ -n "${OFFSITE_SSH_KEY:-}" ] && ssh_cmd="$ssh_cmd -i $OFFSITE_SSH_KEY"
  rsync -a --partial -e "$ssh_cmd" "$base"-* "$base.sha256" "$OFFSITE_TARGET/"
  if [ -f "$base-minio.snapshot" ]; then
    rsync -a --partial -H -e "$ssh_cmd" "$SNAP_DIR/" "$OFFSITE_TARGET/minio-snapshots/"
  fi
else
  echo "== OFFSITE_TARGET not set: the backup stays on this server only"
fi

# Record the backup in ops_backup_run: the staff portal reminds teachers and
# admins when the newest row is more than 3 days old. A failure here (for
# example before the 20261215100000 migration is deployed) is only a warning.
echo "== record the backup for the staff portal"
db_bytes=$(stat -c %s "$base-db.sql.gz")
offsite=false
[ -n "${OFFSITE_TARGET:-}" ] && offsite=true
host="$(hostname | tr -cd 'A-Za-z0-9._-')"
compose exec -T postgres sh -c "psql -U \"\$POSTGRES_USER\" -d \"\$POSTGRES_DB\" -v ON_ERROR_STOP=1 -qc \"INSERT INTO ops_backup_run (id, kind, db_bytes, minio_bytes, offsite, host) VALUES (gen_random_uuid(), '$BACKUP_KIND', $db_bytes, $minio_bytes, $offsite, '$host')\"" </dev/null   || echo "warning: could not record the backup in ops_backup_run"

echo "== retention: own gals-nightly-* files older than $RETENTION_DAYS days"
find "$BACKUP_DIR" -maxdepth 1 -type f -name 'gals-nightly-*' -mtime +"$RETENTION_DAYS" -print -delete
echo "== retention: newest $MINIO_SNAPSHOTS MinIO snapshots kept"
# Deleting an old snapshot frees only the files no newer snapshot links to.
{ ls -1d "$SNAP_DIR"/2* 2>/dev/null || true; } | sort | head -n -"$MINIO_SNAPSHOTS" | while read -r old; do
  echo "removing $old"
  rm -rf "$old"
done

echo "backup done: $base"
