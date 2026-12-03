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
- **2026-12-03, PI review of DESIGN.md.**
  - Decisions:
    - 1: keep the consent form setting.
    - 2, 3, 4 and 7: proceed (no effect on the prompting course, good enough for the demo).
    - 5: all logins must follow the 12-character rule.
    - 6: DESIGN.md approved.
  - WebSockets through Imperva remain unverified. A demo through the staging copy or an SSH tunnel does not depend on them.
- **2026-12-03, password policy fix (commit dfcfdfb; not collab, applies to every course).**
  - Temporary passwords are now 16 characters and meet the policy (the old generator made 8).
  - Signing in with a correct password below the policy forces a change.
  - The teacher reset dialog shows the real rule.
  - To reach the live site it must be cherry-picked onto the deployed branch (To Do List).
- **2026-12-03, Prompt 3 (course, groups, enrolment, demo accounts).**
  - What changed:
    - Staff:
      - "Collaborative project course" option when creating a course (only while `COLLAB_ENABLED` is on).
      - "Collaborative project" tab in the course builder for collab courses (lazy chunk), with project title, topic and rich-text brief; milestones with due dates; resources (file upload with type check, ClamAV and MinIO, or a link) and datasets; groups with add, move and remove (history kept, never deleted); and the course switches.
    - Student:
      - A collab course opens a course home (lazy chunk) with the brief (read-only Tiptap, schema-filtered), milestones, the group and resources with 5-minute download links.
      - Students not in a group see "You are not in a group yet...".
    - Demo seed `collab:seed-demo` (`apps/api/prisma/scripts/collab-seed-demo.ts`, logic in `src/collab/demo-seed.ts`):
      - Content: the "Collaborative Project (Demo)" course (published, private), a demo teacher and 8 demo students (demo.collab01 to 08) provisioned through `bulkProvisionUsers` with 16-character temporary passwords, two case projects with synthetic material (Harbourline Outfitters quarterly figures CSV; Pelican Cloud Kitchens storage inventory CSV, both fictional), three milestones each, and Group A and Group B with 4 students each.
      - Rules and safeguards: forced password change and the server's MFA policy apply exactly as for real students. All 9 accounts are in `collab_demo_account`. It is idempotent: a second run creates nothing and never resets a password. Passwords are printed once and stored nowhere.
    - `gals-export` leaves out demo-account sessions unless `--include-demo`. The API's CSV research exports are per course, and demo accounts are only enrolled in the demo course, so they cannot appear there.
    - Consent: none in the app (PI decision, D9).
  - New tables and migrations: migration `20261203130000_collab_projects_groups` creates `collab_project`, `collab_resource`, `collab_group`, `collab_group_member`, `collab_milestone` and `collab_demo_account`. Foreign keys only between collab tables.
  - New routes:
    - PUBLIC: `GET /api/collab/courses/:courseId/home`, `GET /api/collab/resources/:resourceId/download`.
    - PRIVATE: 15 routes under `/api/collab/admin/*` (list in `docs/two-door/api-classification.md`).
  - New flags (rows in `course_feature_flags`, read by `CollabFlagsService`):
    - On by default: `collab_meeting_log`, `collab_group_probes`, `collab_peer_rating`.
    - Off by default: `collab_show_contribution`, `collab_voice`.
    - The learner-prompt flags of every course are unaffected (tested).
  - Verified:
    - API tests: 962 passed (952 plus 4 password tests and 6 collab integration tests).
      - Guards: signed out 401; another course's student or an enrolled non-member 403; another teacher 403; a student on admin routes 403; a course that is not collab 404.
      - Membership history on moves.
      - Blocked file type (`.exe`) and `javascript:` links refused.
      - Collab flag defaults.
      - Seed idempotency, with unchanged password hashes.
      - A demo login must change its password.
    - `gals-export` tests: 12 passed. `apps/collab` tests: 3 passed.
    - Browser:
      - `e2e/collab-demo.e2e.spec.ts` passed: demo.collab01 changes its temporary password, enrols TOTP with a code computed from the server-issued secret, signs in again with the code, and sees Group A (4 members), the brief and the dataset, which downloads.
      - `e2e/collab-isolation.e2e.spec.ts` passed with the switch off (course page makes only the health check) and on (health and context only).
      - Staff door: the builder tab shows 2 projects and 2 groups, and the create option appears while the switch is on.
    - Bundle check: student entry +1,003 bytes, staff entry +1,965 (limit +5,120). Two-door checks pass. The student bundle now must not contain `collab/admin`.
  - How to test by hand:
    1. Run the API with `COLLAB_ENABLED=true`.
    2. Run `pnpm --filter @ats/api collab:seed-demo -- --actor-email <an admin's email>` and note the printed passwords.
    3. On the student door, sign in as demo.collab01: change the password, then open "Collaborative Project (Demo)".
    4. On the staff door, open the course and its "Collaborative project" tab.
    5. With `COLLAB_ENABLED` off, the demo course shows an empty normal course page and every collab route returns 404.
  - Open questions:
    - Teacher-uploaded images are not yet stripped of metadata (sharp arrives with chat attachments in Prompt 6).
    - Only one open group per student per project is enforced, in the service rather than by a database index (Prisma cannot express a partial unique index).
