# Collaborative project course: staging on lithium

A second, isolated copy of the GALS stack on lithium for trying collab builds before they go near the live site. **Not run yet.** Running it needs the same go-ahead as a deployment (it uses server CPU, memory and disk), and nothing here touches the live project `repo`.

## What is isolated

| Concern | Live stack (`repo`) | Staging (`gals-staging`) |
|---|---|---|
| Compose project | `repo` (directory name) | `gals-staging` (`COMPOSE_PROJECT_NAME` in the staging door env) |
| Networks | `local-dev`, `internal-net` | `gals-staging-local-dev`, `gals-staging-internal-net` (`docker-compose.staging.yml`), so a staging `api` can never answer on the live network |
| Volumes | `repo_postgres_data`, `repo_minio_data`, ... | `gals-staging_postgres_data`, ... (empty database, no live data) |
| Doors | `0.0.0.0:8443` (student), `127.0.0.1:9443` (staff) | `127.0.0.1:18443`, `127.0.0.1:19443`, `127.0.0.1:18089` (loopback only) |
| Collab | off (no overlay) | `GALS_COLLAB=1`, `COLLAB_ENABLED=true`, collab container (1 GB limit) |
| Secrets | root `.env` | the same root `.env` (separate database volume, so the same credentials create a new, empty database) |

Port 18080 is avoided on purpose: the laptop's reverse file channel uses it on lithium.

## Set up (once)

```sh
cd ~/gals/repo
cp deploy/.env.twodoor.staging.example deploy/.env.twodoor.staging   # check ports and paths
```

## Images

Images are built on the laptop as usual (registries are blocked on lithium) and loaded with the staging names, so the live images are never replaced:

```sh
# on lithium, after `docker load` of the release archive (repo-api, repo-nginx, repo-collab)
docker tag repo-api:latest    gals-staging-api:latest
docker tag repo-nginx:latest  gals-staging-nginx:latest
docker tag repo-collab:latest gals-staging-collab:latest
```

Then always use `--no-build`. Note that `docker load` of a new release archive retags `repo-api:latest`; tag the live images `:pre-<commit>` first, as every deploy does.

## Start, migrate, stop

```sh
export DOCKER_HOST=unix:///run/user/1001/docker.sock
S='./deploy/scripts/twodoor.sh staging'
$S up -d --no-build postgres redis minio
$S run --rm --no-deps -T --entrypoint sh api -c 'npx --no-install prisma migrate deploy' </dev/null
$S up -d --no-build
$S ps                      # only nginx has ports, all on 127.0.0.1
$S down                    # stop; add -v ONLY to discard the staging database
```

Reach it from the laptop with `ssh -L 18443:127.0.0.1:18443 -L 19443:127.0.0.1:19443 lithium`, then `https://localhost:18443` (student) and `https://localhost:19443` (staff). Accounts are created in staging only (demo seed from Prompt 3).

## Check the live stack is untouched

```sh
docker ps --format '{{.Names}}' | grep -E '^repo-'        # unchanged, still healthy
docker network ls | grep -E 'local-dev|internal-net'     # live networks still have only live containers
docker network inspect local-dev -f '{{range .Containers}}{{.Name}} {{end}}'
```

## Capacity

Staging adds about 4 GB of memory while running and grows its own volumes. `/home` had 50 GB free on 3 December 2026 (see the To Do List); remove staging volumes (`$S down -v`) when a trial is finished.
