#!/usr/bin/env bash
# Nightly backup of the live GALS stack on lithium (docs/collab/DEPLOY.md, "Backups").
#
#   deploy/ops/backup.sh            run once (also what the systemd timer runs)
#
# Writes, under $BACKUP_DIR (default ~/gals/backups/nightly):
#   gals-nightly-<ts>-db.sql.gz       pg_dump of the app database (gzip)
#   gals-nightly-<ts>-minio.tar.gz    the MinIO data directory (all buckets)
#   gals-nightly-<ts>-counts.tsv      row counts of key tables at backup time
#                                     (restore-to-staging.sh compares against it)
#   gals-nightly-<ts>.sha256          checksums of the three files
# Then, if OFFSITE_TARGET is set, copies them off the server with rsync over
# SSH (for example backup@nas.example:/gals), and finally deletes ONLY its own
# gals-nightly-* files older than RETENTION_DAYS (default 14) in $BACKUP_DIR.
# It never touches pre-deploy backups, exports or anything else.
#
# Settings come from the environment or deploy/ops/ops.env (not committed):
#   BACKUP_DIR, RETENTION_DAYS, OFFSITE_TARGET, OFFSITE_SSH_KEY, ALERT_WEBHOOK_URL
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "$here/../.." && pwd)"
[ -f "$here/ops.env" ] && . "$here/ops.env"
export DOCKER_HOST="${DOCKER_HOST:-unix:///run/user/$(id -u)/docker.sock}"
BACKUP_DIR="${BACKUP_DIR:-$HOME/gals/backups/nightly}"
RETENTION_DAYS="${RETENTION_DAYS:-14}"
ENV_NAME="${GALS_DOOR_ENV:-l40}"
ts="$(date +%Y%m%d-%H%M)"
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
compose exec -T postgres sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -At -F "	" -c "
  SELECT relname, n_live_tup FROM pg_stat_user_tables
  WHERE relname IN (''users'',''courses'',''enrollments'',''student_sessions'',''activity_logs'',
                    ''collab_group'',''collab_document'',''collab_doc_update'',''collab_chat_message'',
                    ''collab_peer_rating'',''collab_meeting_log'')
  ORDER BY relname;"' </dev/null >"$base-counts.tsv"
# Exact counts for the tables restore-to-staging.sh checks (n_live_tup is an estimate).
for t in users courses enrollments collab_document collab_doc_update collab_chat_message; do
  n=$(compose exec -T postgres sh -c "psql -U \"\$POSTGRES_USER\" -d \"\$POSTGRES_DB\" -At -c 'SELECT count(*) FROM $t'" </dev/null 2>/dev/null || echo "")
  [ -n "$n" ] && printf 'exact:%s\t%s\n' "$t" "$n" >>"$base-counts.tsv"
done

echo "== minio"
compose exec -T minio sh -c 'tar -C /data -cf - .' </dev/null | gzip -1 >"$base-minio.tar.gz"
gzip -t "$base-minio.tar.gz"

( cd "$BACKUP_DIR" && sha256sum "$(basename "$base")-db.sql.gz" "$(basename "$base")-minio.tar.gz" \
    "$(basename "$base")-counts.tsv" >"$(basename "$base").sha256" )
ls -la "$base"-* "$base.sha256"

if [ -n "${OFFSITE_TARGET:-}" ]; then
  echo "== off-server copy to $OFFSITE_TARGET"
  ssh_cmd="ssh -o BatchMode=yes"
  [ -n "${OFFSITE_SSH_KEY:-}" ] && ssh_cmd="$ssh_cmd -i $OFFSITE_SSH_KEY"
  rsync -a --partial -e "$ssh_cmd" "$base"-* "$base.sha256" "$OFFSITE_TARGET/"
else
  echo "== OFFSITE_TARGET not set: the backup stays on this server only"
fi

echo "== retention: own gals-nightly-* files older than $RETENTION_DAYS days"
find "$BACKUP_DIR" -maxdepth 1 -type f -name 'gals-nightly-*' -mtime +"$RETENTION_DAYS" -print -delete

echo "backup done: $base"
