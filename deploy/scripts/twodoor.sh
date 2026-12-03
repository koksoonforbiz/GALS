#!/usr/bin/env sh
# Wrapper for the two-door compose stack.
#
#   ./deploy/scripts/twodoor.sh <local|l40> <docker compose args...>
#
# e.g.  ./deploy/scripts/twodoor.sh local up -d --build
#       ./deploy/scripts/twodoor.sh local logs -f nginx
#       ./deploy/scripts/twodoor.sh local down
#
# Loads the root .env (secrets, DB creds) plus deploy/.env.twodoor.<env>
# (door hostnames/ports) and layers docker-compose.twodoor.yml over the
# base compose file. With GALS_COLLAB=1 it also adds docker-compose.collab.yml
# (collaborative project course, docs/collab/STAGING.md).
set -eu

env_name="${1:-}"
if [ -z "$env_name" ]; then
  echo "usage: $0 <local|l40> <docker compose args...>" >&2
  exit 2
fi
shift

repo_root="$(cd "$(dirname "$0")/../.." && pwd)"
door_env="$repo_root/deploy/.env.twodoor.$env_name"

if [ ! -f "$door_env" ]; then
  echo "missing $door_env — copy deploy/.env.twodoor.$env_name.example and fill it in" >&2
  exit 1
fi
if [ ! -f "$repo_root/.env" ]; then
  echo "missing $repo_root/.env — the base stack needs it (see .env.example)" >&2
  exit 1
fi

# Collaborative project course: its overlay is added only on request
# (GALS_COLLAB=1 in the door env file or the environment); otherwise the
# command below is exactly the existing two-door stack.
if [ "${GALS_COLLAB:-}" = "1" ] || grep -q '^GALS_COLLAB=1[[:space:]]*$' "$door_env"; then
  set -- -f "$repo_root/docker-compose.collab.yml" "$@"
fi
# Staging copy (docs/collab/STAGING.md): separate networks via its overlay;
# the project name and loopback ports come from deploy/.env.twodoor.staging.
if grep -q '^GALS_STAGING=1[[:space:]]*$' "$door_env"; then
  set -- -f "$repo_root/docker-compose.staging.yml" "$@"
fi

exec docker compose \
  --project-directory "$repo_root" \
  --env-file "$repo_root/.env" \
  --env-file "$door_env" \
  -f "$repo_root/docker-compose.yml" \
  -f "$repo_root/docker-compose.twodoor.yml" \
  "$@"
