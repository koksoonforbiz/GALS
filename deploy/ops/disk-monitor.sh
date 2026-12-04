#!/usr/bin/env bash
# Disk and queue monitor for lithium (docs/collab/DEPLOY.md, "Monitoring").
#
#   deploy/ops/disk-monitor.sh     run every 15 minutes by gals-monitor.timer
#
# Alerts (webhook and/or email) when:
#   - /home, or the Docker data directory if it is on another file system,
#     passes WARN_PCT (default 70) or CRIT_PCT (default 85) percent used;
#   - any BullMQ waiting list in Redis is longer than QUEUE_MAX (default 1000).
# An alert is sent once per level and repeated at most every REPEAT_HOURS
# (default 6) while the condition lasts, so a full disk does not flood anyone.
#
# Settings (environment or deploy/ops/ops.env): WARN_PCT, CRIT_PCT, QUEUE_MAX,
# REPEAT_HOURS, ALERT_WEBHOOK_URL (JSON {"text": ...}), ALERT_EMAIL (needs a
# working `mail` command on the host).
set -uo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "$here/../.." && pwd)"
[ -f "$here/ops.env" ] && . "$here/ops.env"
export DOCKER_HOST="${DOCKER_HOST:-unix:///run/user/$(id -u)/docker.sock}"
WARN_PCT="${WARN_PCT:-70}"
CRIT_PCT="${CRIT_PCT:-85}"
QUEUE_MAX="${QUEUE_MAX:-1000}"
REPEAT_HOURS="${REPEAT_HOURS:-6}"
state="${XDG_STATE_HOME:-$HOME/.local/state}/gals-monitor"
mkdir -p "$state"

send() { # key, message
  local key="$1" msg="$2" stamp="$state/$1"
  if [ -f "$stamp" ] && [ $(( $(date +%s) - $(stat -c %Y "$stamp") )) -lt $(( REPEAT_HOURS * 3600 )) ]; then
    return 0
  fi
  touch "$stamp"
  echo "ALERT: $msg"
  if [ -n "${ALERT_WEBHOOK_URL:-}" ]; then
    curl -fsS -m 10 -H 'Content-Type: application/json' \
      -d "{\"text\":\"GALS on $(hostname): $msg\"}" "$ALERT_WEBHOOK_URL" >/dev/null || echo "webhook failed" >&2
  fi
  if [ -n "${ALERT_EMAIL:-}" ] && command -v mail >/dev/null 2>&1; then
    echo "$msg" | mail -s "GALS alert on $(hostname)" "$ALERT_EMAIL" || echo "mail failed" >&2
  fi
}
clear() { rm -f "$state/$1"; }

check_fs() { # path, label
  local pct
  pct=$(df -P "$1" 2>/dev/null | awk 'NR==2 {gsub("%","",$5); print $5}')
  [ -n "$pct" ] || return 0
  echo "$2 ($1): ${pct}% used"
  if [ "$pct" -ge "$CRIT_PCT" ]; then
    send "disk-$2-crit" "$2 is ${pct}% full (critical, over ${CRIT_PCT}%). Free space now: exports, old backups, docker image prune."
  elif [ "$pct" -ge "$WARN_PCT" ]; then
    clear "disk-$2-crit"
    send "disk-$2-warn" "$2 is ${pct}% full (over ${WARN_PCT}%)."
  else
    clear "disk-$2-crit"; clear "disk-$2-warn"
  fi
}

check_fs "$HOME" home
docker_root=$(docker info --format '{{.DockerRootDir}}' 2>/dev/null || true)
if [ -n "$docker_root" ] && [ "$(df -P "$docker_root" | awk 'NR==2{print $1}')" != "$(df -P "$HOME" | awk 'NR==2{print $1}')" ]; then
  check_fs "$docker_root" docker
fi

# Redis: BullMQ waiting lists (bull:<queue>:wait).
redis="$(docker ps --format '{{.Names}}' | grep -E '^repo-redis-1$' || true)"
if [ -n "$redis" ]; then
  over=""
  for key in $(docker exec "$redis" redis-cli --scan --pattern 'bull:*:wait' 2>/dev/null); do
    len=$(docker exec "$redis" redis-cli LLEN "$key" 2>/dev/null || echo 0)
    echo "queue $key: $len"
    [ "${len:-0}" -gt "$QUEUE_MAX" ] && over="$over $key=$len"
  done
  if [ -n "$over" ]; then send queue "Redis queues over $QUEUE_MAX waiting jobs:$over"; else clear queue; fi
else
  send redis-down "the Redis container repo-redis-1 is not running"
fi
exit 0
