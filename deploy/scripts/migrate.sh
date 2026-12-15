#!/usr/bin/env sh
# Runs `prisma migrate deploy` as the database OWNER (POSTGRES_USER), in a
# one-off api container. The running app connects as the least-privilege
# APP_DB_USER, which cannot change tables, so migrations must not use it.
#
#   ./deploy/scripts/migrate.sh <local|l40>
#
# The owner URL is passed only to this one-off container, never stored in
# the long-running ones.
set -eu
env_name="${1:?usage: $0 <local|l40>}"
repo_root="$(cd "$(dirname "$0")/../.." && pwd)"
val() { grep -E "^$1=" "$repo_root/.env" | tail -1 | cut -d= -f2- | sed -e 's/^"//' -e 's/"$//'; }
owner_url="postgresql://$(val POSTGRES_USER):$(val POSTGRES_PASSWORD)@postgres:5432/$(val POSTGRES_DB)"
exec "$repo_root/deploy/scripts/twodoor.sh" "$env_name" run --rm --no-deps -T \
  -e DATABASE_URL="$owner_url" --entrypoint sh api -c 'npx --no-install prisma migrate deploy' </dev/null
