# Collaborative project course: progress log

- **2026-12-03, Prompt 0.** Saved `docs/collab/CONTEXT.md` (verbatim) and the CLAUDE.md pointer. Added `docs/collab` to `.prettierignore`: the pre-commit Prettier run rewrote `/api/collab/*` to `/api/collab/_` and escaped `collab_*`, changing the meaning; this is the one file outside the brief that changed.
- **2026-12-03, Prompt 1 (design, no code).** Wrote `docs/collab/DESIGN.md`: code map, 11 integration points, 27 `collab_` tables, apps/collab architecture, authorship computation, front end, capture plan, security, risks, test plan.
  - Deviations from CONTEXT.md, each with the smallest alternative (DESIGN.md section 0): D1 no foreign keys or Prisma relations to existing tables; D2 web learns the switch from `GET /api/collab/health`; D3 30 s in-process cache; D4 own Socket.IO path `/collab/rt`; D5 Redis logical db 2 with `collab:` prefix; D6 add `sharp` for metadata stripping; D7 `/api/collab/admin/` denied on the student door; D8 collab flags as `collab_*` rows in `course_feature_flags`, read by a CollabFlagsService with collab defaults; D9 separate `collab_consent` table (the global in-app consent switch stays off); D10 API-issued 5-minute collab tickets for the real-time service.
  - New tables, routes, flags: none yet (design only).
  - Open questions for the reviewer: WebSockets through Imperva (blocking for Prompt 4); who may create documents; staff read-only or editing; attachment retention; collab consent wording (ethics); pre-existing findings outside collab scope (gals-export not pseudonymised, 8-character temporary passwords, WebSocket paths not covered by `check:two-door`).
- **2026-12-03, Prompt 2 (safety rails and skeleton).**
  - What changed:
    - `COLLAB_ENABLED` switch (default `false`) in `env.ts`, both `.env.example` files and `docs/two-door/config-inventory.md`.
    - Empty `CollabModule` (`apps/api/src/collab`): `isCollabCourse` with a 30 s cache, `CollabEnabledGuard` (404 when off), `CollabAccessGuard` (enabled collab course; ACTIVE enrolment, own course for teachers, any for admins; group membership and consent come with their tables in Prompt 3).
    - `apps/collab`: a Node 24 TypeScript service with `/collab/health` and `/collab/ready`; refuses WebSocket upgrades with 404 for now. It runs on Node's type stripping, so it has no dependencies and no build step. Dockerfile on `node:24-alpine`.
    - `docker-compose.collab.yml` (collab container, 1 GB memory limit, `restart: unless-stopped`, `COLLAB_ENABLED` passed to the api), added by `twodoor.sh` only when `GALS_COLLAB=1`.
    - nginx `snippets/collab.conf` on both doors (WebSocket upgrade headers, 3600 s timeouts, variable upstream, 404 when the container is absent); allowlist `/api/collab/` allowed and `/api/collab/admin/` denied on the student door.
    - Lazy student route `/student/collab/:courseId` (stub, own chunk) that renders only for collab courses.
    - `apps/web/scripts/check-bundle-size.mjs` with `bundle-baseline.json` (fails over +5 KB).
    - `scripts/two-door/check-collab-paths.mjs` added to `pnpm check:two-door`.
    - Staging project for lithium: `docker-compose.staging.yml` and `deploy/.env.twodoor.staging.example`, with instructions in `docs/collab/STAGING.md`. Not run.
    - `docs/collab/BASELINE.md`, `docs/collab/INTEGRATION_POINTS.md`.
  - New tables and migrations: `collab_course_config` (migration `20261203120000_collab_course_config`; one CREATE TABLE plus a unique index on `course_id`; no foreign key to `courses`).
  - New routes:
    - `GET /api/collab/health` (PUBLIC, `{ enabled: true }`, 404 when off).
    - `GET /api/collab/courses/:courseId/context` (PUBLIC; student, teacher, admin; 404 for a course that is not collab).
    - WebSocket path `/collab/` (both doors) to apps/collab.
    - All classified in `docs/two-door/api-classification.md`.
  - New flags: none yet.
  - Verified:
    - API suite 952 passed, which is 938 existing plus 14 collab tests (unit and integration through the real app).
    - Playwright committed specs: 32 passed, 12 skipped, and 2 environmental failures, the same as before collab code (see BASELINE.md).
    - `apps/collab` tests 3 passed. Two-door checks pass. Entry chunks grew 224 bytes each.
    - `collab-isolation.e2e.spec.ts` passed with the switch off and with it on (prompting course unchanged, no collab request from the course page).
    - Positive check: a collab-enabled course shows the stub. This used a local database row only, removed afterwards.
    - nginx container test (rendered template, real image): `nginx -t` ok; without the collab container `/collab/*` returns 404 and the site serves normally; with it `/collab/health` returns 200 through nginx and WebSocket upgrades reach the service; after stopping it `/collab/` returns 404 again.
    - `docker compose config`: the local stack without `GALS_COLLAB` is unchanged (9 services, no `COLLAB_ENABLED` on the api). Staging is project `gals-staging` with its own networks and volumes, loopback ports, and the collab container.
    - One explicit exception in the student-bundle check (`/collab/health` is public, unlike the admin `/health` page); a planted bare `"/health"` is still reported.
  - How to test by hand:
    1. Run the API without `COLLAB_ENABLED` and open any course: nothing changes, and `/api/collab/health` returns 404.
    2. Run it with `COLLAB_ENABLED=true`: health returns `{ enabled: true }`, and `/student/collab/<course>` sends you back to the course page.
    3. Insert a `collab_course_config` row with `enabled = true` for a test course: the stub appears (allow 30 s for the cache).
  - Rollback: `COLLAB_ENABLED=false` (or drop `GALS_COLLAB=1`) and stop the collab container; the migration only added an unused table.
  - Open questions: as in Prompt 1, plus whether staging may be started on lithium (needs the same go-ahead as a deploy; disk is tight).
- **2026-12-03, decision (PI): keep the consent form setting as it is.** Collab courses use the study consent form like the prompting course (`TEXT_CONSENT_IN_APP` stays off). DESIGN.md D9 updated: no in-app collab consent screen and no `collab_consent` table (26 tables now); `CollabAccessGuard` has no consent check. The study consent form must cover collab data; wording to be confirmed with the ethics committee. CONTEXT.md ("Data protection", first bullet) is superseded on this point by D9.
