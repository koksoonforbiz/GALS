# Collaborative project course: integration points

Every place where collab work touches existing code, with the test that proves it changes nothing for courses that are not collab (docs/collab/CONTEXT.md, isolation contract 4). Planned points from DESIGN.md section 2 are listed with the prompt that will add them; update this file in that prompt.

Status as of Prompt 3 (2026-12-03).

## In place

| # | Existing file | What changed | Why it is a no-op for other courses | Proof |
|---|---|---|---|---|
| I1 | `apps/api/src/app.module.ts` | imports `CollabModule` | Every collab route is behind `CollabEnabledGuard` (404 unless `COLLAB_ENABLED=true`); the module imports nothing and registers no global guard, interceptor, filter, pipe, listener or schedule | `apps/api/src/collab/collab.spec.ts` ("CollabModule isolation"); `collab.integration.spec.ts` ("switch off: every collab route is 404 … existing routes still answer") |
| I2 | `apps/api/prisma/schema.prisma`, migration `20261203120000_collab_course_config` | new model `CollabCourseConfig` only; no relation fields on existing models (DESIGN.md D1) | New table only; the migration has one `CREATE TABLE` and one index, nothing else | the migration file itself; full API suite passes (`docs/collab/BASELINE.md`) |
| I4 | `apps/web/src/routes/studentRoutes.tsx` | one new lazy route `/student/collab/:courseId` | New path only; the component is a separate chunk, fetched only when that path opens, and sends the student back to the normal course page unless the course is collab | `e2e/collab-isolation.e2e.spec.ts` (switch off and on); `apps/web/scripts/check-bundle-size.mjs` (entry chunks +224 bytes) |
| I7 | `deploy/nginx/templates/gals.conf.template` (both servers include `snippets/collab.conf`), `deploy/nginx/snippets/public-api-allowlist.conf` (`/api/collab/` allowed, `/api/collab/admin/` denied), new `snippets/collab.conf` | `/collab/` proxied to the collab container with a variable upstream | nginx starts and serves everything else without the container; `/collab/` answers 404 then | `scripts/two-door/check-collab-paths.mjs` (in `pnpm check:two-door`); container test in PROGRESS.md (nginx -t, 404 without the container, 200 with it, 404 again after stopping it, site unaffected) |
| I7 | `deploy/scripts/twodoor.sh` | adds `docker-compose.collab.yml` only when `GALS_COLLAB=1`, `docker-compose.staging.yml` only when `GALS_STAGING=1` | Without those values the compose command is byte-for-byte the previous one | `docker compose config` comparison in PROGRESS.md (local stack: same 9 services, no `COLLAB_ENABLED` on the api) |
| I7 | `apps/web/vite.config.shared.ts` | dev proxy `/collab` → `GALS_COLLAB_TARGET` (default `http://localhost:4100`) | Dev server only; used only when a collab page connects | n/a (dev only) |
| I11 | `docs/two-door/api-classification.md`, `scripts/two-door/check-student-bundle.mjs`, root `package.json` (`check:two-door`) | collab routes and WebSocket paths documented; one explicit exception so the public string `/collab/health` is not mistaken for the admin `/health` page; the new path check added to `check:two-door` | Documentation and stricter checks | a planted bare `"/health"` is still reported (PROGRESS.md) |
| config | `apps/api/src/env.ts`, `.env.example`, `apps/api/.env.example`, `docs/two-door/config-inventory.md`, `.gitignore`, `.prettierignore` | `COLLAB_ENABLED` (default `false`) documented and validated; staging env file ignored; `docs/collab` not reformatted | Defaults keep today's behaviour | `collab.spec.ts` ("collab switch") |
| I5 | `apps/web/src/pages/student/StudentCourseViewPage.tsx` | `useCollabCourse(courseId)`; for a collab course renders the lazy `CollabCourseHome` instead of the lesson layout | Returns `not-collab` after one cached `/api/collab/health` (404 while off) and, when on, `/api/collab/courses/:id/context` (404 for other courses); the existing render path is unchanged | `e2e/collab-isolation.e2e.spec.ts` (switch off: only the health check; switch on: health and context only; lesson renders) |
| I6 | `apps/web/src/pages/teacher/CoursesPage.tsx`, `CourseBuilderPage.tsx` | "Collaborative project course" checkbox on create (only while on); "Collaborative project" tab (lazy `pages/teacher/collab/CollabAdminPanel`) only for collab courses | Checkbox hidden while off; tab hidden for other courses; ordinary create still POSTs `/courses` | staff-door browser check in PROGRESS.md; bundle-size check |
| I10 | `tools/gals-export/src/cli.ts` (+ `src/demo.ts`) | sessions of `collab_demo_account` users left out unless `--include-demo` | Empty table (or no table on older databases) leaves the selection unchanged | `tools/gals-export/test/demo.test.ts` |
| I11b | `scripts/two-door/check-student-bundle.mjs` | `collab/admin` added to the strings the student bundle must never contain | Stricter check | `pnpm check:two-door` |
| other | `packages/shared/src/user.ts`, `apps/api/src/auth/auth.service.ts`, `apps/api/src/user-management/user-management.service.ts`, `UserManagementPage.tsx` | Password policy fix (not collab; separate commit dfcfdfb, PI decision): 16-character temporary passwords, forced change for a sign-in below the policy, real rule in the reset dialog | Applies to every course on purpose | `temporary-password.spec.ts`, `auth.integration.spec.ts` |

## Planned (from DESIGN.md section 2)

| # | File | Prompt | Proof to add |
|---|---|---|---|
| I3 | Action enums and catalogue (`COLLAB_*` values) | 4 onward | `catalogue.spec.ts` |
| I8 | Export `LlmService` and the grounded-prompt builder | 7 | existing LLM tests unchanged |
| I9 | `useWebcamRecording.ts`, `useSessionReplayRecorder.ts` (collab-only overrides) | 9 | regression test: defaults for an existing course |
