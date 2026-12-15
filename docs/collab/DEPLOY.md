# Collaborative project course: PoC deployment runbook (lithium)

How to put the collab course on the live GALS stack on lithium for demo students, check it, operate it and take it back out. Everything here was done for real on 3 and 4 December 2026 (see "Deploy history"), except where a step says **not run yet**.

## Definition of done for the PoC demo

Tick every line before demo students are invited.

- [ ] **Regression:** full API suite passes (`pnpm --filter @ats/api test`); `e2e/collab-regression.e2e.spec.ts` and `e2e/interactive-lesson.e2e.spec.ts` pass with `COLLAB_ENABLED=true`; `e2e/collab-isolation.e2e.spec.ts` passes with the switch on and off.
- [ ] **Collab suites:** every `e2e/collab-*.e2e.spec.ts` passes on the local stack, each run on its own (login rate limit), including `collab-group` (four members) and `collab-failure` (service stop and API restart).
- [ ] **Load:** `tools/collab-load` against staging (30 groups of 4 for 15 min): p95 edit latency under 300 ms, no connection failures; collab container under its 1 GB limit (LOAD_TEST.md).
- [ ] **Deployed** with a database backup and rollback tags taken first; `DEPLOYED_COMMIT` on the server matches the commit you meant.
- [ ] **Settings:** `GALS_COLLAB=1`, `COLLAB_ENABLED=true` and a 32+ character `COLLAB_TICKET_SECRET` on the server; `repo-collab-1` healthy.
- [ ] **Course ready:** demo course, groups and student accounts created on the server; the course teacher has AI settings (Bedrock); the AI daily cap per student set or consciously left open; `LLM_DAILY_COST_CAP_USD` set.
- [ ] **WebSockets through Imperva:** `tools/collab-load/ws-check.ts` against `https://gals.foodai.org` reports `doc websocket: ok`. If not, the demo runs through the SSH tunnel (`https://localhost:8443`) until SMU IT enables WebSockets for the site.
- [ ] **Operations:** nightly backup and disk monitor timers enabled, one backup restored into staging with matching row counts, alerts reach someone.
- [ ] **Certificates:** door certificates valid past the demo dates (they expire **10 January 2027**).
- [ ] **Rollback rehearsed** on staging (switch off, collab container stopped, site unaffected).
- [ ] **People:** demo students have their login IDs and temporary passwords, know they must change the password and set up an authenticator app at first sign-in, and use a laptop or desktop (the student site refuses phones).

## What the collab course adds to the live stack

| Piece | Where | Without it |
|---|---|---|
| `repo-collab-1` container (Hocuspocus documents at `/collab/doc`, Socket.IO room at `/collab/rt`, 1 GB memory limit) | `docker-compose.collab.yml`, added by `twodoor.sh` when `GALS_COLLAB=1` | nginx answers `/collab/` with 404; everything else works |
| `COLLAB_ENABLED` on the api | root `.env`, passed by the collab overlay | every `/api/collab` route is 404, no collab UI |
| `COLLAB_TICKET_SECRET` | root `.env` | ticket requests answer 503; the collab container refuses to start with the switch on |
| `collab_*` tables | additive migrations `20261203120000` to `20261204120000` (10) | nothing reads them |
| nginx: `/collab/` proxy with upgrade headers, `/api/collab/` allowed on the student door, `/api/collab/admin/` denied there | in the nginx image (`deploy/nginx/snippets/collab.conf`, `public-api-allowlist.conf`) | nothing to do by hand |

## Before you start

- SMU VPN on; the SSH key loaded in the Windows ssh-agent; an authenticator code from the **SMU server** entry (not the GALS one). One attempt per code; a rejected code means wait for the next one, not retry.
- Laptop: WSL Docker running (`wsl -e docker ps`). Starting WSL Docker revives the local dev stack; stop its nginx if it grabbed 8443/9443 (`Get-NetTCPConnection -LocalPort 8443` should show `ssh` when the tunnel is up).
- The commit to deploy is pushed to `gals` (`git push gals <branch>`).

## 1. Build the images on the laptop

Registries are blocked on lithium, so images are built on the laptop and carried over.

```sh
C=$(git rev-parse --short HEAD)
# LF archive: .gitattributes marks *.ts/*.json as text, and git archive on Windows
# would otherwise write CRLF (broke a hash check once, 26 Nov 2026).
git -c core.autocrlf=false -c core.eol=lf archive --format=tar -o code-$C.tar HEAD
wsl -e bash -c "rm -rf ~/gals-build/$C && mkdir -p ~/gals-build/$C && cd ~/gals-build/$C && tar xf /mnt/c/.../code-$C.tar &&
  grep -rlI \$'\r' apps packages deploy | wc -l &&                       # must print 0
  docker build -q --build-arg APP_BUILD=$C --target production -f apps/api/Dockerfile -t repo-api:latest . &&
  docker build -q --build-arg APP_BUILD=$C --target twodoor   -f apps/web/Dockerfile -t repo-nginx:latest . &&
  docker build -q -f apps/collab/Dockerfile -t repo-collab:latest . &&
  docker save repo-api:latest repo-nginx:latest repo-collab:latest | gzip -1 > /mnt/c/.../images-$C.tar.gz"
sha256sum images-$C.tar.gz code-$C.tar
```

The three images are about 320 MB gzipped. The collab image builds from `node:24-alpine`, already used by the api.

## 2. Carry them to lithium

One SSH connection (one code) does everything, with a reverse file channel for the files: on the laptop serve the folder with `python fileserver.py <dir> 18080`, connect with `ssh -R 18080:127.0.0.1:18080 -L 8443:localhost:8443 -L 9443:localhost:9443 koksoonchong@10.193.102.20`, and on the server fetch with `curl --retry 3 --max-time 3600 http://127.0.0.1:18080/...`. The VPN link is slow (about 250 KB/s to 10 MB/s). Check the two sha256 sums on the server before going on.

## 3. Back up and tag

```sh
export DOCKER_HOST=unix:///run/user/1001/docker.sock
G=~/gals; R=$G/repo; C=<commit>; TS=$(date +%Y%m%d-%H%M)
cd $R
./deploy/scripts/twodoor.sh l40 exec -T postgres sh -c 'pg_dump -U "$POSTGRES_USER" "$POSTGRES_DB"' </dev/null | gzip > $G/backups/pre-$C-$TS.sql.gz
gzip -t $G/backups/pre-$C-$TS.sql.gz
tar czf $G/backups/repo-pre-$C-$TS.tgz -C $G repo
cp -p $R/.env $G/backups/env-pre-$C-$TS; cp -p $R/deploy/.env.twodoor.l40 $G/backups/door-env-pre-$C-$TS
docker tag repo-api:latest repo-api:pre-$C; docker tag repo-nginx:latest repo-nginx:pre-$C
docker tag repo-collab:latest repo-collab:pre-$C 2>/dev/null || true    # not there on the first collab deploy
```

`/home` is only 120 GB (about 50 GB free on 4 Dec 2026) and each database dump is over 1 GB: check `df -h /home` first.

## 4. Code, images and settings

```sh
tar xf ~/gals/incoming/code-$C.tar -C $R; echo $C > $R/DEPLOYED_COMMIT
gunzip -c ~/gals/incoming/images-$C.tar.gz | docker load
# First collab deploy only (the secret is generated here and never printed or copied):
grep -q '^COLLAB_ENABLED=' $R/.env || echo 'COLLAB_ENABLED=true' >> $R/.env
grep -qE '^COLLAB_TICKET_SECRET=.{32,}' $R/.env || echo "COLLAB_TICKET_SECRET=$(openssl rand -hex 32)" >> $R/.env
grep -q '^GALS_COLLAB=1' $R/deploy/.env.twodoor.l40 || echo 'GALS_COLLAB=1' >> $R/deploy/.env.twodoor.l40
```

Optional, only with more than one collab node: `COLLAB_REDIS_URL=redis://redis:6379/2` (DESIGN.md D5).

## 5. Migrations (additive only)

```sh
./deploy/scripts/twodoor.sh l40 run --rm --no-deps -T --entrypoint sh api -c 'npx --no-install prisma migrate deploy' </dev/null
```

`run --rm` works even when the api cannot start. `</dev/null` matters when commands are piped into the SSH session (compose would otherwise eat the next line).

## 6. Start and verify

```sh
./deploy/scripts/twodoor.sh l40 up -d --no-build api nginx collab </dev/null
docker ps --format '{{.Names}} {{.Status}}' | sort      # api, nginx and collab healthy
for u in https://localhost:8443/ https://localhost:9443/api/health https://localhost:8443/api/course-progress/my \
         https://localhost:8443/api/collab/health https://localhost:8443/collab/health \
         https://localhost:8443/api/collab/admin/courses/x https://localhost:9443/api/collab/admin/courses/x; do
  echo "$u $(curl -sk -o /dev/null -w '%{http_code}' "$u")"; done
# expect: 200, 200, 401, 200, 200, 404 (staff route hidden on the student door), 401
docker exec repo-api-1 printenv APP_BUILD                 # the commit
docker logs --tail 3 repo-collab-1                        # "collab listening on 4100 (enabled=true)"
```

Then from the laptop: `https://gals.foodai.org/api/collab/health` and `/collab/health` return 200 through Imperva, and a demo student can sign in.

## 7. Course, accounts and the AI assistant

The api image holds compiled code only (`/app/dist`, no `src`), so one-off scripts are CommonJS files that `require('/app/dist/...')`, run in a throwaway api container that already has the database and Bedrock settings:

```sh
./deploy/scripts/twodoor.sh l40 run --rm --no-deps -T --entrypoint node api - < ~/gals/incoming/<script>.cjs
```

- **Demo course:** `seedCollabDemo` from `/app/dist/collab/demo-seed` (course "Collaborative Project", demo teacher, demo.collab01 to 08, two projects, Groups A and B). Idempotent; prints temporary passwords once.
- **Named students:** `UserManagementService.bulkProvisionUsers` (temporary password, forced change), `collabDemoAccount` (flags them as demo, so research exports leave them out), `CollabAdminService.addMember`. The 4 Dec script created collab_01 to collab_04 in Group C.
- **AI assistant:** the assistant uses the course teacher's AI settings. Give the teacher Bedrock with `LlmService.saveApiKey(teacherId, 'bedrock', '', model, embeddingModel)` (copy the model of the prompting-course teacher), then one tiny `callLlmStructured` test call. Or sign in as the teacher on the staff door and set it in the AI settings page.
- **AI cap per student:** staff page, course "Collaborative project" tab, "AI daily cap" (null = no cap beyond the platform cap).

Passwords go to the person running the demo only, never into the repo or a chat log that is kept.

## 8. Check WebSockets through Imperva

The shared documents and the group room need a WebSocket (or, for the room only, HTTP long-polling) from the browser through Imperva to nginx.

```sh
cd tools/collab-load && npm install
BASE_URL=https://gals.foodai.org ACCESS_TOKEN=<localStorage "token" of a signed-in demo student> \
GROUP_ID=<their group> DOCUMENT_ID=<a test document of that group> IDLE_MINUTES=10 \
node --disable-warning=ExperimentalWarning ws-check.ts
```

It reports the document socket (connect, sync, one acknowledged edit), the room over WebSocket and over long-polling, and whether the idle socket is dropped within 10 minutes (Hocuspocus pings every 30 s, Socket.IO every 25 s; nginx allows 3600 s).

**Status on 4 December 2026:** a raw WebSocket upgrade to `wss://gals.foodai.org/collab/doc` and `/collab/rt` is closed by Imperva (code 1006; a plain upgrade request gets a 200 page), while the same sockets work through the SSH tunnel. Imperva also shows a bot check to scripts, so confirm with a real browser: sign in, open a workspace, type. If the editor stays on "Connecting...", ask SMU IT to enable WebSocket support for gals.foodai.org in Imperva (and to exempt `/collab/` from bot challenges). Until then, demos run through the tunnel at `https://localhost:8443`.

## 9. Certificates

The door certificates in `~/gals/certs` are self-signed and expire on **10 January 2027**. Imperva holds the browser-facing certificate for gals.foodai.org; the origin certificate is what Imperva and the tunnel see. Before that date: generate a new pair with the same names (`openssl req -x509 -newkey rsa:2048 -days 365 -nodes -keyout <door>.key -out <door>.crt -subj "/CN=<host>"`), keep the old pair, then `twodoor.sh l40 up -d --no-build nginx`. Check Imperva still reaches the origin afterwards (it may pin or validate the origin certificate; ask SMU IT).

## 10. Operations

- **Backups:** `deploy/ops/backup.sh` (Postgres dump, MinIO data, row counts, checksums, optional rsync off the server, 14-day retention of its own files only), run nightly at 02:30 by the `gals-backup.timer` systemd user unit. `deploy/ops/restore-to-staging.sh` restores the newest one into staging and compares exact row counts. Install steps: `deploy/ops/README.md`. **Not installed on lithium yet.**
- **Monitoring:** `deploy/ops/disk-monitor.sh` every 15 minutes (`gals-monitor.timer`): `/home` over 70% and 85%, BullMQ waiting lists over 1000, Redis down; alerts by webhook (`ALERT_WEBHOOK_URL`) and/or email. **Not installed yet**; needs a webhook or mail address.
- **LLM spend:** set `LLM_DAILY_COST_CAP_USD` in the server `.env` (suggested 25 for the PoC; unset on 4 Dec 2026) and restart the api. When the day's spend passes it, AI features fall back as for a course without a key (`llm-usage-quota.service.ts`). The collab per-student cap is separate (step 7).
- **Bedrock Guardrail (optional):** create a guardrail in the AWS account (content filters at medium, PII masking for emails and phone numbers, a polite blocked message), then set `BEDROCK_GUARDRAIL_ID` and `BEDROCK_GUARDRAIL_VERSION` in the server `.env` and restart the api; every Converse call then carries it. Before turning it on for students, run the course's own material through it (case briefs about finance and cloud security, the prompting course's examples about jailbreaks and prompt injection): those topics can trip the "prompt attack" and "misconduct" filters. Keep the filters that block course content off, and record the choice in the ethics file. On lithium (Dec 2026) the Bedrock API key cannot create guardrails: an SMU organisation policy denies `bedrock:CreateGuardrail`, so IITS has to create it. `deploy/ops/bedrock-guardrail.py` holds the agreed settings and, once the guardrail exists, `test <id> DRAFT` runs course-like samples through it.

## 11. Rollback

Fastest first:

1. **Switch off the course** (data kept): set `COLLAB_ENABLED=false` in `.env`, `twodoor.sh l40 up -d --no-build api`, then `twodoor.sh l40 stop collab`. Every `/api/collab` route is 404 and nginx answers `/collab/` with 404; lessons are untouched.
2. **Remove the overlay:** delete `GALS_COLLAB=1` from `deploy/.env.twodoor.l40`; later compose commands are exactly the pre-collab stack.
3. **Previous images:** `docker tag repo-api:pre-<commit> repo-api:latest` (same for nginx and collab), restore the repo copy from `~/gals/backups/repo-pre-<commit>-*.tgz`, `up -d --no-build api nginx`. The `collab_*` tables can stay: older code never reads them.
4. **Database restore** only if data was damaged: from `~/gals/backups/pre-<commit>-*.sql.gz` into a fresh database (try on staging first). Never drop the live database to "clean up" collab tables.

## 12. Staging, failure drills and load

- Staging (`docs/collab/STAGING.md`): a second stack on loopback ports with its own database. **Not run yet.**
- Failure drills: `e2e/collab-failure.e2e.spec.ts` with `E2E_COLLAB_STOP_CMD="docker stop gals-staging-collab-1"`, `E2E_COLLAB_START_CMD="docker start gals-staging-collab-1"` and `E2E_API_RESTART_CMD="docker restart gals-staging-api-1"`. Also: `docker restart gals-staging-redis-1` (the workspace keeps working; the API reconnects), and `docker stop gals-staging-clamav-1` then try a chat upload: it must be refused with "Files cannot be checked for viruses right now..." and nothing stored.
- Load: `tools/collab-load/load.ts` with `COLLAB_URL=wss://localhost:18443 NODE_TLS_REJECT_UNAUTHORIZED=0` and the staging database and secret; watch `docker stats gals-staging-collab-1 gals-staging-postgres-1` meanwhile. Results go in `LOAD_TEST.md`.

## Deploy history

| When (SGT) | Commit | What | Backup | Notes |
|---|---|---|---|---|
| 4 Dec 2026 ~09:00 | b8abeeb | Collab Prompts 0 to 9, password policy; collab switched on | `pre-b8abeeb-*.sql.gz` | First collab deploy: settings added, secret generated on the server, `repo-collab-1` started |
| 4 Dec 2026 | (one-off) | Demo seed, collab_01 to 04 in Group C, demo teacher given Bedrock settings | n/a | Temporary passwords given to the PI once |
| 4 Dec 2026 ~09:35 | 22d59af | Viewer "Back to document", live document list | `pre-22d59af-*.sql.gz` | No migrations |
| 4 Dec 2026 ~10:25 | 23faca0 | Prompt 10 group pop-ups, meeting log, peer ratings; goal Edit | `pre-23faca0-*.sql.gz` | Migration `20261204120000_collab_group_probes` |
