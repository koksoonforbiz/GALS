#!/usr/bin/env bash
# Restore a nightly backup into the STAGING stack and check row counts
# (docs/collab/DEPLOY.md, "Backups"; staging: docs/collab/STAGING.md).
#
#   deploy/ops/restore-to-staging.sh [<backup base, e.g. ~/gals/backups/nightly/gals-nightly-20261205-0230>]
#
# Default: the newest gals-nightly-* backup. Refuses to run against the live
# project: it uses `twodoor.sh staging` only, whose compose project is
# gals-staging with its own volumes. It replaces the staging database (never
# the live one), restores, then compares the exact row counts recorded at
# backup time with the restored ones. Exit 0 = every count matches.
# MinIO is checked by listing the archive (a full staging MinIO restore is
# optional: pass --with-minio).
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "$here/../.." && pwd)"
[ -f "$here/ops.env" ] && . "$here/ops.env"
export DOCKER_HOST="${DOCKER_HOST:-unix:///run/user/$(id -u)/docker.sock}"
BACKUP_DIR="${BACKUP_DIR:-$HOME/gals/backups/nightly}"
with_minio=0
base=""
for a in "$@"; do
  case "$a" in
    --with-minio) with_minio=1 ;;
    *) base="$a" ;;
  esac
done
if [ -z "$base" ]; then
  latest="$(ls -1 "$BACKUP_DIR"/gals-nightly-*-db.sql.gz 2>/dev/null | sort | tail -1)"
  [ -n "$latest" ] || { echo "no gals-nightly backups in $BACKUP_DIR" >&2; exit 1; }
  base="${latest%-db.sql.gz}"
fi
echo "restoring $base into staging"

door_env="$repo/deploy/.env.twodoor.staging"
grep -q '^GALS_STAGING=1' "$door_env" || { echo "refused: $door_env is not the staging door env" >&2; exit 1; }
S() { "$repo/deploy/scripts/twodoor.sh" staging "$@"; }

( cd "$(dirname "$base")" && sha256sum -c "$(basename "$base").sha256" )

S up -d --no-build postgres </dev/null
for i in $(seq 1 30); do
  S exec -T postgres sh -c 'pg_isready -U "$POSTGRES_USER"' </dev/null >/dev/null 2>&1 && break
  sleep 2
done
echo "== recreate the staging database"
S exec -T postgres sh -c 'psql -U "$POSTGRES_USER" -d postgres -v ON_ERROR_STOP=1 -c "DROP DATABASE IF EXISTS \"$POSTGRES_DB\" WITH (FORCE);" -c "CREATE DATABASE \"$POSTGRES_DB\";"' </dev/null
echo "== load the dump"
gunzip -c "$base-db.sql.gz" | S exec -T postgres sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -q -v ON_ERROR_STOP=1' >/dev/null

echo "== compare row counts"
fail=0
while IFS=$'\t' read -r key want; do
  case "$key" in exact:*) ;; *) continue ;; esac
  t="${key#exact:}"
  got=$(S exec -T postgres sh -c "psql -U \"\$POSTGRES_USER\" -d \"\$POSTGRES_DB\" -At -c 'SELECT count(*) FROM $t'" </dev/null)
  if [ "$got" = "$want" ]; then echo "OK   $t $got"; else echo "DIFF $t backup=$want restored=$got"; fail=1; fi
done <"$base-counts.tsv"

if [ -f "$base-minio.snapshot" ]; then
  # Incremental snapshot (backup.sh since 15 Dec 2026): a full directory tree.
  snap="$(cat "$base-minio.snapshot")"
  echo "== minio snapshot $snap"
  [ -d "$snap" ] || { echo "snapshot missing: $snap" >&2; exit 2; }
  echo "snapshot files: $(find "$snap" -type f | wc -l)"
  if [ "$with_minio" = 1 ]; then
    S up -d --no-build minio </dev/null
    tar -C "$snap" -cf - . | S exec -T minio sh -c 'tar -C /data -xf -'
    echo "minio data restored into staging"
  fi
else
  echo "== minio archive"
  entries=$(gunzip -c "$base-minio.tar.gz" | tar -tf - | wc -l)
  echo "archive entries: $entries"
  if [ "$with_minio" = 1 ]; then
    S up -d --no-build minio </dev/null
    gunzip -c "$base-minio.tar.gz" | S exec -T minio sh -c 'tar -C /data -xf -'
    echo "minio data restored into staging"
  fi
fi

[ "$fail" = 0 ] && echo "restore check passed" || { echo "restore check FAILED" >&2; exit 2; }
