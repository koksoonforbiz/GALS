# Collaborative project course: design (Prompt 1)

Status: draft for review, 3 December 2026. Branch `collab-course-poc` (from `assessment-battery-v0` at 0c1e9fa, the commit running on lithium). Read with `docs/collab/CONTEXT.md`. Nothing here changes code; every later prompt builds on it, so corrections belong here first.

Contents: 0 Summary and deviations · 1 Map of existing code · 2 Integration points · 3 Data model · 4 apps/collab architecture · 5 Authorship and contribution · 6 Front end · 7 Capture plan · 8 Security · 9 Risks and open questions · 10 Test plan

---

## 0. Summary and deviations from CONTEXT.md

The collab course is a new vertical slice: one NestJS module (`apps/api/src/collab`), one real-time container (`apps/collab`), new `collab_` tables, and lazily loaded web pages. Existing code is touched at **11 integration points** (Section 2), each a no-op unless a course has an enabled `collab_course_config` row and `COLLAB_ENABLED=true`.

Where CONTEXT.md is not workable as written, the smallest alternative:

| # | CONTEXT.md says | Problem in this codebase | Proposal |
|---|---|---|---|
| D1 | New tables reference courses and users | Prisma requires a back-relation field on the other model for every relation, so relations to `User` or `Course` would edit existing models | Collab tables keep `course_id` and `user_id` as plain indexed `uuid` columns, with **no foreign keys to existing tables** and no Prisma relations to them. Foreign keys only between `collab_` tables. Integrity is checked in the service layer. This also guarantees "no cascading deletes into existing tables", and deleting a user never erases research history (pseudonymised at export). |
| D2 | `COLLAB_ENABLED` hides every collab route | The web bundles are built once and serve every course | The API exposes `GET /api/collab/health` → `{ enabled }`; the web reads it once (cached) before rendering any collab entry point. With `enabled: false` no collab UI renders, and the lazy chunk is never fetched. |
| D3 | `isCollabCourse` with a short cache | The API may run more than one process later | In-process LRU cache, 30 s TTL, invalidated locally on config writes. Staleness of up to 30 s on another process is acceptable for a switch that changes rarely. |
| D4 | Group chat over Socket.IO in apps/collab | The API already runs Socket.IO (dialogue) under `/socket.io` | apps/collab runs its own Socket.IO server on path `/collab/rt` (separate path, separate process), so nginx routes it independently and the API's sockets are untouched. |
| D5 | Hocuspocus Redis extension | Redis is shared with rate limits and the face-worker queues | Use the same Redis with a `collab:` key prefix and a separate logical database index (`/2`), so a flood of collab pub/sub traffic cannot evict API keys; memory limit on the collab container caps damage. |
| D6 | Photos have metadata removed | `sharp` is not a dependency today | Add `sharp` (Apache-2.0, prebuilt binaries) to the API image only; images are re-encoded with metadata stripped before MinIO. Built off-server like every image. |
| D7 | Staff routes "private-door only" under `/api/collab/admin/*` | The nginx allowlist works by prefix | Student door: `/api/collab/` proxied **except** `/api/collab/admin/` (404), mirroring the existing `/api/battery/` vs `/api/battery-admin/` pattern. |
| D8 | Course flags `collab_*` with defaults (contribution and voice off) | `CourseFlagsService.flags()` defaults every flag to **on** and accepts only the closed `LEARNER_PROMPTS` list (Zod enum on PATCH) | Store collab flags as ordinary append-only rows in the existing `course_feature_flags` table with the `collab_` prefix (no schema change). The existing service already ignores flags outside its list, so it is untouched. A `CollabFlagsService` reads them with collab defaults (meeting log, group probes, peer rating on; show contribution, voice off); staff set them through `/api/collab/admin/courses/:id/flags`. |
| D9 | Collab courses require the in-app text-capture consent | On lithium `TEXT_CONSENT_IN_APP` is unset: consent comes from the study form, and switching the global variable on would change the prompting course | **Decision 2026-12-03 (PI): keep the consent form setting as it is.** Collab courses use the study consent form like the prompting course: no in-app consent screen, no `collab_consent` table, and the workspace is not gated on an in-app decision. The study consent form must cover collab data (shared documents, chat, attachments, own AI chats, paste sources, sensing); confirm the wording with the ethics committee. An in-app collab consent can be added later as its own table without touching the global switch. |
| D10 | apps/collab authenticates with the existing JWT and checks membership | The API's socket auth (`WsAuthService`) also re-checks account state (active, no forced password change, MFA enrolment) and the door; duplicating those rules in a second service invites drift | The browser asks the API for a **collab ticket** (`POST /api/collab/tickets`, behind the full guard chain: JWT, account state, enrolment, membership, consent). The ticket is a JWT signed with a separate `COLLAB_TICKET_SECRET`, 5-minute expiry, claims `{ userId, courseId, groupId, room, access: 'write' or 'read' }`. apps/collab only verifies the ticket; the provider fetches a fresh one on every reconnect, and apps/collab closes connections whose ticket is older than 15 minutes, so a removed member is out within minutes. All access rules stay in one place (the API). |
| D11 | apps/collab uses the generated Prisma client | A second Prisma client (and engine binaries) in a small service couples its image to the API schema build | apps/collab talks to Postgres with the plain `pg` driver and writes only `collab_doc_update`, `collab_doc_client`, `collab_doc_snapshot` (and `collab_document.last_update_at`). Tables stay owned by the API's Prisma migrations. (Prompt 4) |
| D12 | Hocuspocus handles WebSocket connections itself | In Hocuspocus 4, `handleConnection` does not listen on the socket; the server must feed it each message and report closes and pongs (`@hocuspocus/server`'s own Server does this through crossws) | `attachWebSocket()` in `apps/collab/src/docServer.ts` does the same wiring for a `ws` socket, so the existing single HTTP server keeps `/collab/health` and adds `/collab/doc`. Authorship in research data comes from `collab_doc_update.user_id` (the verified ticket), not from Yjs client ids, which a client could forge; `collab_doc_client` is first-seen-wins and conflicts are logged. (Prompt 4) |
| D13 | Chat messages are persisted by apps/collab before broadcast (section 4) | Writing chat from apps/collab would duplicate the API's membership checks, rate limits and validation in a second service, and apps/collab has no Prisma (D11) | **Implementation decision 2026-12-03 (Prompt 6).** The browser sends chat messages, reactions, edits, attachments and comments to the API (REST, Prisma, the existing guards and Throttler). After each write the API runs `pg_notify('collab_rt', ...)`; apps/collab LISTENs and pushes the event to the group's `/collab/rt` room (`io.local`, so every node delivers once even with the Redis adapter). Payloads over 7.5 KB carry only the id and browsers fetch the item. `/collab/rt` itself carries only typing and presence. If apps/collab is down, chat still works through REST (no live push). |
| D14 | HEIC photos converted to JPEG (section 8) | sharp's prebuilt binaries cannot decode HEIC (HEVC is not included for licensing reasons) | HEIC and HEIF uploads are refused with "please share the photo as JPEG". Phones usually convert to JPEG when uploading from a browser. |
| D15 | Pin to resources creates a project resource (`pinned_resource_id`) | Project resources are shared by every group of the project, so a pinned chat file would leak to other groups | Pinning sets `pinned_at` and `pinned_by` on `collab_attachment`; the group's left panel lists "Pinned from chat" under Resources. Unread counts use `collab_chat_read.last_read_seq` (messages carry a `seq` bigserial so everyone sees one order) instead of `last_read_message_id`. Staff connected to `/collab/rt` are not shown in presence and cannot send typing signals. |
| D16 | Assistant turns live in `llm_turns` and `chatbot_messages` with `channel = 'collab_assistant'` (section 2) | `chatbot_messages` feeds the lesson chatbot's history and review screens and has lesson fields (module item, page, selection); collab text there would appear in those screens | **Implementation decision 2026-12-03 (Prompt 7).** Questions and replies are stored in `collab_ai_message` (per-student `collab_ai_conversation`); each reply still writes an `llm_turns` row with `channel = 'collab_assistant'` (same id as `collab_ai_message.llm_turn_id`), so the shared turn ledger and exports see every collab AI turn. Billing and limits are the lesson assistant's: `LlmService.callLlmStructured` on the course teacher's key, with that key's quota and the usage log (`feature = 'collab_assistant'`). `ai_daily_cap` counts questions per student per day (Singapore time) across the course. The lesson assistant's strategy suggestions and intention tag are left out: they point to slide-based learning-strategy activities the workspace does not have. `COLLAB_AI_LOCAL_STUB=true` (ignored in production) answers with a fixed reply for local testing without a key. |
| D17 | Paste source order: own AI, extension, HTML hints, internal, unknown (Prompt 8) | A copy from another GALS document or the chat carries a marker GALS itself put there, so it is certain; HTML hints are guesses, and a GALS paragraph that contains a web link would otherwise be credited to that website | **Implementation decision 2026-12-03 (Prompt 8).** Order: own AI reply, extension copy event, GALS marker (custom clipboard type `application/x-gals-source` plus an HTML comment), HTML hints, a match with a recent chat message, unknown. Moving text within the same document is not recorded. Sources found only by links or image hosts are stored as a website with a domain and no address. Chips and the Sources panel are visible to the whole group (and staff); only the person who pasted can add a source to an unknown paste. Chips are editor decorations anchored with Yjs relative positions (not stored in the document), so they disappear when the pasted text is deleted. Browsers do not give the page address (`docs/collab/CLIPBOARD_FINDINGS.md`): the real address needs the optional extension (Prompt 14). |
| D18 | Collab context in event metadata only, as `metadata.collab = { courseId, projectId, groupId }` (section 7); workspace route "inside the same layout wrapper as lessons" (section 6) | Events already carry `courseId` on the event and `groupId`, `projectId` flat in metadata since Prompt 4; a nested copy would duplicate them. The session table cannot get a group column (isolation contract 6). Settings must be in place before the first webcam segment, and React starts child effects before parent ones | **Implementation decision 2026-12-04 (Prompt 9).** Every COLLAB_ event keeps `courseId` on the event and `groupId`, `projectId` in metadata (no nested copy). Sessions are joined to groups in a new `collab_session_link` table (one row per session and group, `opened_count`, first and last seen), written when the workspace opens and again when the session changes. The student workspace route is a lazy `StudentWorkspaceRoute`: it loads `GET /api/collab/courses/:id/capture`, sets the overrides (I9), then renders the unchanged `BiometricsWrapper` (webcam, camera guard, eye tracking and calibration, pupil size, banner) around the workspace; sensing never waits more than 5 s for the settings. Lean snapshots: one periodic snapshot every 10 s, one after each panel or document switch, no scroll-end snapshots, and the editor masked (grey in the screenshot, emptied in the DOM copy, AOI `collab-editor:<id>#masked`) because the document is rebuilt from `collab_doc_update`; masking comes with lean mode, not on its own. `COLLAB_DOC_VIEWPORT` is sent every 5 s only while the tab is visible and focused and the learner gave input in the last 120 s (the lesson idle rule), so an untouched tab still closes its session after 30 minutes; authors are counted per block on screen from the Yjs items (a block partly in view counts whole). |

---

## 1. Map of existing code

Paths relative to the repository root. Line numbers as of 0c1e9fa.

| Area | Where | How it works today | What collab needs from it |
|---|---|---|---|
| Courses | `schema.prisma` `Course` (598), `CourseModule` (850), `ModuleItem` (870, types PAGE, PDF, LINK, ASSESSMENT, INTERACTIVE_LESSON); `CoursesService.create` (courses.service.ts:30, always DRAFT), `findOne` (168, students need an ACTIVE enrolment; adds gate steps) | Teachers create a course on `CoursesPage` (POST `/courses`), build it on `CourseBuilderPage` | A collab course is an ordinary course plus a `collab_course_config` row; no new item type |
| Enrolments | `Enrollment` (673, unique student+course, ACTIVE or DROPPED); `enrollments.controller.ts` | Teacher enrols, bulk enrol, self-enrol if allowed | `CollabAccessGuard` reads it (read-only) |
| Student course page | `StudentCourseViewPage.tsx` `CourseView` (183): loads `GET /courses/:id`, redirects DIALOGUE courses (706), renders items (970-1083) | One page for every course | Integration point I5: render the collab home for collab courses |
| Routing | `routes/studentRoutes.tsx` (`student()`, `studentBiometric()`, `studentWebcam()` wrappers), `routes/teacherRoutes.tsx` (`staff()`); all imports eager | `studentBiometric` wraps lesson pages in `BiometricsWrapper` | New lazy routes (I4) |
| Course flags | `CourseFeatureFlag` (1898, append-only, latest wins); `course-flags.service.ts` (`LEARNER_PROMPTS` closed list, default on, unknown flags ignored); web `usePromptFlags` (learnerPrompts.ts:51) | Six learner prompts switchable per course | `collab_*` rows in the same table, read by `CollabFlagsService` (D8) |
| Per-course sensing settings | `RecordingConfig` (2040; created with `isEnabled: true` on first read), `WebgazerConfig` (2129), `PupilSizeConfig`, `PyfeatConfig` | Toggles per course; webcam bitrate is a constant | Collab-only overrides in `collab_course_config` (Prompt 9) |
| Permission gate | `AuthenticatedLoggingWrapper.tsx` mounts `PermissionGate` (tab share + webcam, single display, camera picture) for **every** signed-in student page (82); `DeviceGate` blocks phones before login | Global | Nothing: the workspace is gated automatically |
| Sensing hooks | `BiometricsWrapper.tsx` (264; full or webcam mode; courseId from the URL), `useEyeTracking.ts` (55), `CalibrationModal`, `CameraGuard.tsx`, `BiometricsActiveBanner`; webcam `useWebcamRecording.ts` (`VIDEO_BITS_PER_SECOND = 800_000` line 25, 10 MB segments line 24) | Wraps lesson routes | Workspace route uses `studentBiometric`; bitrate override only for collab (I9, Prompt 9) |
| Replay snapshots | `useSessionReplayRecorder.ts` (927; 1 s periodic, 3 s gentle, 1280 px JPEG 0.6, AOIs from `[data-replay-region]`) mounted by `LoggingProvider` | Global for students | AOIs via `data-replay-region`; lean interval only for collab (I9) |
| Consent | `TextCaptureConsent` (3256); `text-consent.service.ts` (`TEXT_CONSENT_IN_APP` off ⇒ study-form decision, nothing stored); `ConsentPanel` only in `InteractiveLesson`; EF notice `efa/consent-notice.ts` | Study form covers text on lithium | Separate `collab_consent` (D9) |
| Event capture | Web `ActivityLogContext.tsx` (`track` 288, `send` 210, DurableQueue `gals.capture.activity.v1`), `captureIds.ts`; API `activity-log.controller.ts batchLog` (88; per-event Zod, ingest_issues, consent strip), `activity-log.service.ts recordBatch` (150) | One envelope for every client event | New `COLLAB_*` actions through the same path |
| Action catalogue | `packages/shared/src/action-catalogue.ts`; enums in `schema.prisma` (176), `tools/gals-export/prisma/schema.prisma` (167), `activity-action.enum.ts`, web `types.ts`; `catalogue.spec.ts` checks all agree and every action has an emitter | Adding an action touches 6 files plus a migration | Additive values only (I3) |
| Sessions | `session.service.ts openSession` (88), `closeSession` (163), sweeper every 2 min, `SESSION_PARAMS` (T2 = 30 min idle), course attached via `PATCH /activity-log/session/course` from `BiometricsSyncContext` | Last input across activity and interaction logs | Workspace activity keeps sessions alive unchanged; collab context goes in event metadata |
| Learner prompts and ledger | `LearnerPrompts.tsx` (goal card, progress check, resume), `Layout.tsx` (emotion survey 15 min, session reflection, `quietPage`), `shownThisSession/markShown`, `intervention-ledger.ts writeLedger`, nudges (`nudge.service.ts`) | Pop-ups everywhere a student is | Collab pop-ups live in the collab chunk and reuse `AFFORDANCE_SHOWN/DISMISSED` and `markShown` |
| Chatbot and LLM | `ChatbotPanel.tsx`; `learning-interventions.service.ts chat()` (4179), `lessonContext` (4692), `buildGroundedMessages` + `GROUNDING_CONTRACT` (`rag/shared/grounded-prompt.ts`), `rag/llm.service.ts callLlmStructured` (919: quota, key, provider, `llm_usage_logs`), `llm/model-registry.ts`, `llm-usage-quota.service.ts` (opt-in daily cap), `LlmTurn` (1857), `ChatbotMessage` | Billed to the teacher's key or the platform Bedrock credential | Collab assistant calls `LlmService.callLlmStructured` and `buildGroundedMessages` from the CollabModule (exports needed, I8); writes `llm_turns` with `channel = 'collab_assistant'` |
| Copy provenance | `prompt-lab/aiOutputs.ts` (`rememberOutput`, `provenanceOf`, `matchPaste`), `useInteractionLogger.ts` (393-424), `data-gals-ai-output` attributes | Paste matched against recent AI outputs in the tab | Reused in the collab editor for "paste match" |
| Uploads | `MalwareScanService.scanBuffer` (`rag/shared/malware-scan.service.ts`; fail closed only with `NODE_ENV=production`), `BlobService` (`blob/blob.service.ts`, bucket `ats-blobs`, presigned `/s3/...`), multer limits per module, JSON body cap 12 MB; no image library | Teacher documents, student materials, webcam segments (unscanned presigned PUT) | Attachments go through the API (multer + scan + sharp) into MinIO under `collab/{course}/{group}/` |
| Accounts | JWT (`auth.module.ts`, 24 h, `{sub,email,role}`), `jwt.strategy.ts` reloads the user; `RolesGuard` enforces password lifecycle and MFA enrolment; `bulkProvisionUsers` (user-management.service.ts:936); password policy 12+ chars (`PASSWORD_COMPLEXITY`); `MFA_REQUIRED_ROLES`; TOTP (`totp.service.ts`) | `generateTemporaryPassword()` makes **8-character** passwords, below the policy (pre-existing bug, noted in Section 9) | Demo seed uses `bulkProvisionUsers` with its own 16-character passwords |
| Socket.IO | `WsAuthService` (ws-auth.service.ts; token from handshake, account re-checks, public door students only); gateways `dialogue`, default (grading), `text-mining`; single node, no Redis adapter; nginx `snippets/socket-io.conf` | All on `/socket.io` in the API | Not reused: apps/collab has its own path and ticket auth (D4, D10) |
| Two doors | `docs/two-door/api-classification.md`; `deploy/nginx/templates/gals.conf.template`; `snippets/public-api-allowlist.conf` (default 404 on `/api/`); global `DoorGuard`; `pnpm check:two-door` (HTTP routes and student-bundle strings; **no WebSocket check**) | Public door allowlist by prefix | `/api/collab/` allowed except `/api/collab/admin/`; new `snippets/collab.conf` for `/collab/`; Prompt 2 extends the check to the `/collab/` location |
| Compose and deploy | `docker-compose.yml`, `docker-compose.twodoor.yml` (`ports: !reset`, restart policies, nginx), `deploy/scripts/twodoor.sh` (fixed `-f` list), memory limits via `deploy.resources.limits.memory`; base images `node:24-alpine`, `nginx:1.30.7-alpine` | One project on lithium | New `docker-compose.collab.yml` overlay, included by `twodoor.sh` only when `GALS_COLLAB=1` (I7) |
| Web build | `entry-student.tsx` / `entry-admin.tsx`; `vite.config.shared.ts createDoorConfig`; no manual chunks, no lazy routes, no size check; dependency-cruiser keeps teacher code out of the student bundle | Student entry chunk 2.86 MB | Collab pages via `React.lazy`; new size check (Prompt 2) |
| Research export | `tools/gals-export` (bundle v2, manifest with sha256; **raw userId, no pseudonymisation, no demo exclusion**); API CSV exports use `RESEARCH_EXPORT_SALT`; Studio `importBundle` (versions 1 and 2) | Per-session bundles | Group bundles pseudonymised (Prompt 13); demo exclusion added to gals-export and API exports (I10) |
| Tests | `playwright.config.ts` (chromium, baseURL 5173, env-gated specs, `*.unit.spec.ts` without a browser); API jest (`.env.test`, `ats_db_test`, `createTestApp` refuses non-test DBs); husky pre-commit: lint-staged + `turbo typecheck`; CI runs lint, tests, e2e on compose, two-door checks | | Baseline and isolation tests (Section 10) |

---

## 2. Integration points

Each point is a no-op for any course without an enabled `collab_course_config` row, and for every course when `COLLAB_ENABLED=false`. Each gets a test in the prompt that introduces it; `docs/collab/INTEGRATION_POINTS.md` (Prompt 2) keeps the live list with the test names.

| # | File | Change | Why it is a no-op elsewhere | Prompt |
|---|---|---|---|---|
| I1 | `apps/api/src/app.module.ts` | import `CollabModule` | Every collab route sits behind `CollabEnabledGuard` (404 when off); the module registers no global guards, interceptors or listeners | 2 |
| I2 | `apps/api/prisma/schema.prisma` (+ migrations) | new `collab_*` models only; no relation fields added to existing models (D1) | New tables only; existing models byte-identical | 2 onward |
| I3 | Action enums (`schema.prisma` enum, `tools/gals-export/prisma/schema.prisma`, `activity-action.enum.ts`, web `types.ts`) and `action-catalogue.ts` | add `COLLAB_*` values | `ALTER TYPE ADD VALUE` is additive; no existing value changes; catalogue spec proves agreement | 4 onward |
| I4 | `apps/web/src/routes/studentRoutes.tsx`, `teacherRoutes.tsx` | add lazy routes `/student/collab/*`, `/teacher/collab/*` | New paths only; components load lazily and render nothing unless the course is collab | 2 |
| I5 | `apps/web/src/pages/student/StudentCourseViewPage.tsx` | if `useCollabCourse(courseId)` says collab, render the lazy `CollabCourseHome` | Hook returns `false` without a network call when `/api/collab/health` is disabled, and `false` for non-collab courses; the existing render path is unchanged | 3 |
| I6 | `apps/web/src/pages/teacher/CourseBuilderPage.tsx`, `CoursesPage.tsx` | "Collaborative project" option on create; tab only for collab courses | Option hidden when disabled; tab hidden for non-collab courses | 3 |
| I7 | `deploy/nginx/templates/gals.conf.template`, `snippets/public-api-allowlist.conf`, new `snippets/collab.conf`; `docker-compose.collab.yml` (new); `deploy/scripts/twodoor.sh` | `/collab/` location; allow `/api/collab/`, deny `/api/collab/admin/` on the student door; overlay included only when `GALS_COLLAB=1` | `/collab/` returns 404 when the container is absent; nothing else in the template changes; without `GALS_COLLAB=1` the compose command is identical | 2 |
| I8 | `apps/api/src/rag/rag.module.ts` (or the module that owns `LlmService`), `learning-interventions` grounding helper | export `LlmService` and the grounded-prompt builder for the CollabModule | Export lists only; no behaviour change | 7 |
| I9 | `apps/web/src/lib/recording/useWebcamRecording.ts`, `useSessionReplayRecorder.ts` | optional bitrate and snapshot-interval overrides read from a collab context | Overrides are `undefined` outside the collab workspace, so the existing constants apply | 9 |
| I10 | `tools/gals-export` (session selection), API research exports | exclude users in `collab_demo_account` | Empty table outside collab, so the query result is unchanged | 3 (seed), 13 |
| I11 | `docs/two-door/api-classification.md`, `scripts/two-door/check-route-coverage.mjs` | classify collab routes; check the `/collab/` location | Documentation and a stricter check | 2 |

Not touched: lesson components, the existing chatbot, text-consent service, course-flags service, auth, sessions, the API's Socket.IO gateways, workers.

---

## 3. Data model

All tables are new, prefixed `collab_`, created by additive migrations. Conventions: `id uuid` primary keys (except the high-volume update log, which uses `bigserial`), `created_at timestamptz default now()`, snake_case columns mapped from camelCase Prisma fields (the convention of the newer models). `course_id`, `user_id` and similar references to existing tables are plain `uuid` columns with indexes and **no foreign key** (D1). Foreign keys between collab tables use `ON DELETE RESTRICT` unless stated.

Retention: all collab rows are research data, kept for the life of the study and then handled by the study's data-retention decision (still pending legal input, `docs/DATA_INVENTORY.md` item 37). Nothing is deleted automatically except: snapshots superseded by a newer snapshot older than 30 days (the update log is kept), and attachment content removed by staff on request (row kept, content and storage object deleted, `removed_at`, `removed_by`, `removal_reason` set).

| Table | Purpose | Key columns | Keys and indexes |
|---|---|---|---|
| `collab_course_config` | Marks a course as collab; course-level settings | `course_id` (unique), `enabled bool`, `consent_text_version text`, `attachment_max_mb int default 20`, `ai_daily_cap int null`, `webcam_kbps int null`, `snapshot_mode text null` ('default' or 'lean'), `created_by`, `updated_at` | PK id; unique (course_id) |
| `collab_project` | A case project in the course | `course_id`, `title`, `topic`, `brief_json jsonb` (Tiptap JSON), `brief_html text`, `position int`, `archived_at` | idx (course_id) |
| `collab_resource` | Resources and datasets of a project (added: needed for the left panel) | `project_id` FK, `kind` ('file','link','dataset'), `title`, `object_key`, `mime`, `size_bytes`, `url`, `uploaded_by`, `scan_status` | idx (project_id) |
| `collab_group` | A group in a project | `project_id` FK, `name`, `created_by`, `archived_at` | idx (project_id) |
| `collab_group_member` | Membership with history | `group_id` FK, `user_id`, `role` ('member'), `joined_at`, `left_at null`, `added_by`, `removed_by` | idx (group_id), idx (user_id); partial unique (group_id, user_id) where left_at is null. Rows are never deleted; moving a student closes one row and opens another. |
| `collab_milestone` | Milestones per project | `project_id` FK, `title`, `description`, `due_at`, `position`, `peer_rating bool default true` | idx (project_id) |
| `collab_document` | A shared document of a group | `group_id` FK, `title`, `kind` ('proposal','analysis','report','other'), `created_by`, `archived_at`, `last_update_at`, `update_count int` | idx (group_id) |
| `collab_doc_update` | **Append-only** Yjs update log | `id bigserial`, `document_id` FK, `user_id`, `session_id uuid null`, `yjs_client_id bigint`, `update bytea`, `byte_len int`, `server_ts timestamptz` | idx (document_id, id); idx (user_id, server_ts). DB trigger rejects UPDATE and DELETE (same mechanism as `battery_assignments`). |
| `collab_doc_snapshot` | Compacted state for fast load | `document_id` FK, `state bytea` (Y.encodeStateAsUpdate), `up_to_update_id bigint`, `html text`, `json jsonb`, `reason` ('auto','restore','submission'), `created_by null` | idx (document_id, up_to_update_id desc) |
| `collab_doc_client` | Yjs client id to user | `document_id` FK, `yjs_client_id bigint`, `user_id`, `first_seen_at` | unique (document_id, yjs_client_id) |
| `collab_submission` | Immutable milestone submission | `milestone_id` FK, `group_id` FK, `document_id` FK, `snapshot_id` FK, `submitted_by`, `submitted_at`, `html text`, `json jsonb` | idx (group_id, milestone_id). Append-only trigger. |
| `collab_chat_message` | Group chat | `group_id` FK, `user_id`, `body text`, `body_format` ('plain','md'), `reply_to_id` FK self null, `mentions uuid[]`, `attachment_ids uuid[]`, `edited_at`, `deleted_at`, `original_body text null` (kept on edit/delete), `removed_by_staff_at` | idx (group_id, created_at) |
| `collab_chat_reaction` | Reactions (added: needed for chat) | `message_id` FK, `user_id`, `emoji text` | unique (message_id, user_id, emoji) |
| `collab_chat_read` | Unread counts (added) | `group_id` FK, `user_id`, `last_read_message_id` | unique (group_id, user_id) |
| `collab_attachment` | Uploaded files | `group_id` FK, `uploaded_by`, `object_key`, `original_name`, `mime`, `size_bytes`, `sha256`, `scan_status` ('clean','infected','error'), `metadata_stripped bool`, `width`, `height`, `pinned_resource_id null`, `removed_at`, `removed_by`, `removal_reason` | idx (group_id, created_at) |
| `collab_comment_thread` | Comment anchored in a document | `document_id` FK, `anchor_start bytea`, `anchor_end bytea` (Yjs relative positions), `quote text`, `created_by`, `resolved_at`, `resolved_by` | idx (document_id) |
| `collab_comment` | Messages in a thread | `thread_id` FK, `user_id`, `body text`, `starter text null` ('propose','build','disagree','question'), `edited_at`, `deleted_at` | idx (thread_id, created_at) |
| `collab_paste_provenance` | Source of each paste | `document_id` FK, `user_id`, `session_id`, `position_rel bytea`, `length int`, `text_hash text`, `method` ('own_ai','extension','html_hint','internal','manual','unknown'), `source_url text`, `source_title text`, `source_domain text`, `confidence real`, `ai_link_id null`, `source_id null` | idx (document_id), idx (user_id, created_at) |
| `collab_source` | Sources used by the group | `group_id` FK, `kind` ('website','ai_outside','notes','textbook','other'), `url`, `domain`, `title`, `added_by`, `added_via` ('paste','manual') | idx (group_id, domain) |
| `collab_ai_link` | AI output moved into group work | `user_id`, `llm_turn_id uuid` (existing `llm_turns.id`, no FK), `target` ('document','chat'), `document_id null`, `position_rel bytea null`, `chat_message_id null`, `method` ('insert','share','paste_match'), `similarity real null` | idx (user_id), idx (llm_turn_id) |
| `collab_ai_conversation` | A student's private AI chat in a course (added) | `course_id`, `user_id`, `group_id` | idx (user_id, course_id). Turns live in the existing `llm_turns` and `chatbot_messages` tables with `channel = 'collab_assistant'` (Section 2). |
| `collab_probe_response` | Weekly group goal (and who was asked), milestone reflection (Prompt 10). The individual progress check stays the existing learner prompt (activity log only) | `group_id` FK, `user_id`, `course_id`, `kind` (`group_goal_ask`, `group_goal`, `milestone_reflection`), `milestone_id null`, `session_id null`, `week_start date null` (Monday, Singapore time), `answers jsonb`, `affordance_id null` | idx (group_id, kind, created_at), (user_id, kind) |
| `collab_meeting_log` | "Has your group talked outside GALS since your last visit?" (Prompt 10) | `group_id` FK, `user_id`, `course_id`, `session_id`, `met bool`, `how text null` (in_person, video_call, messaging, other), `minutes int null` (0 to 1440), `decided text null`, `updated_at` | unique (user_id, session_id, group_id); idx (group_id, created_at) |
| `collab_peer_rating` | Peer and self ratings at milestones (Prompt 10), staff only | `milestone_id` FK, `group_id` FK, `course_id`, `rater_id`, `ratee_id`, `contribution`, `quality`, `communication`, `reliability` (smallint, check 1 to 5), `comment text null`, `updated_at` | unique (milestone_id, rater_id, ratee_id); idx (group_id, milestone_id) |
| `collab_session_link` | A learner session joined to the group it worked in (added in Prompt 9, D18) | `session_id`, `user_id`, `course_id`, `project_id`, `group_id`, `opened_count`, `first_seen_at`, `last_seen_at` (no FKs) | unique (session_id, group_id); idx (group_id, first_seen_at), (user_id, first_seen_at) |
| `collab_demo_account` | Demo accounts, excluded from exports | `user_id` (unique), `label`, `created_at` | unique (user_id) |
| `collab_ext_copy_event` | Copy events from the optional extension (stub table in Prompt 8, used in Prompt 14) | `user_id`, `page_url`, `page_title`, `text_len`, `text_hash`, `shingles bigint[]`, `copied_at` | idx (user_id, copied_at) |

Size estimate (for Section 9): a Yjs update while typing is typically 20 to 60 bytes plus row overhead (about 100 bytes per row). Hocuspocus debounces, so a student typing steadily produces roughly 1 to 2 updates per second, about 0.5 MB of update log per active editing hour per student, before snapshots. Chat and comments are negligible. Attachments dominate if groups share many photos (20 MB cap each).

---

## 4. apps/collab architecture

```
browser ── wss /collab/doc ──▶ nginx (student door) ──▶ collab:4100  Hocuspocus (documents)
        ── wss /collab/rt  ──▶ nginx (student door) ──▶ collab:4100  Socket.IO (chat, presence)
        ── https /api/collab/* ─▶ nginx ──────────────▶ api:3000     NestJS CollabModule (REST)
collab ──▶ postgres (Prisma, same schema, collab_ tables only)
collab ──▶ redis db 2, prefix collab: (Hocuspocus Redis extension, Socket.IO Redis adapter)
```

- **Process.** Node 24 (base image `node:24-alpine`, already used by `apps/api`), TypeScript, one HTTP server on port 4100 with two upgrade handlers: Hocuspocus on `/collab/doc`, Socket.IO on `/collab/rt`. Health: `GET /collab/health` (liveness) and `/collab/ready` (Postgres and Redis reachable). Compose: `mem_limit 1g`, `restart: unless-stopped`, internal networks only, no host port; behind a compose profile `collab` so it is not started unless asked.
- **Prisma.** apps/collab uses the generated Prisma client from `apps/api/prisma/schema.prisma` (built in the image), reads and writes only `collab_` tables plus read-only checks on `enrollments` and `users` (role). It never runs migrations; the API image does.
- **Authentication.** On connect the browser sends the existing JWT (Hocuspocus `token`, Socket.IO `auth.token`). apps/collab verifies it with the same `JWT_SECRET` and claims as the API's JWT strategy, then checks: `COLLAB_ENABLED`, the course is collab-enabled, the user is enrolled (ACTIVE) and an active member of the document's group. Staff (teacher of the course, admin) may connect **read-only** when the connection carries the private-door header `X-GALS-Door: private` set by nginx on the staff door only. Each connection re-checks membership every 5 minutes and on every reconnect.
- **Persistence (documents).** `onStoreDocument` is not the source of truth for authorship. Instead an `onChange` hook appends every incoming update to `collab_doc_update` with the connection's user, session id and Yjs client id, batched in a write queue (flush every 500 ms or 200 updates; graceful shutdown flushes). Loading a document: latest snapshot + updates after `up_to_update_id`. A snapshot is written every 500 updates or 10 minutes of activity. `collab_doc_client` rows are inserted on first sight of a client id; `Y.PermanentUserData` inside the doc mirrors the mapping for the browser.
- **Limits.** Max document size 5 MB (encoded state); max update 256 KB; per-connection rate limit 50 updates per second (burst) and 600 per minute; max 8 connections per user. Exceeding a limit closes the connection with a reason the client shows ("This document is too large to save. Please split it.").
- **Chat.** Socket.IO namespace `/` on path `/collab/rt`, one room per group. Messages are persisted through Prisma before being broadcast (at-least-once with client-generated ids to deduplicate). History by paging through REST in the API (`GET /api/collab/groups/:id/messages?before=`), so the real-time service stays small.
- **nginx and Imperva.** Location `/collab/` on the student door: `proxy_http_version 1.1`, `Upgrade` and `Connection: upgrade` headers, `proxy_read_timeout 3600s`, `proxy_send_timeout 3600s`, `proxy_buffering off`. Hocuspocus and Socket.IO both send pings every 25 to 30 s, below common idle timeouts. If the upstream is absent nginx returns 404 (resolver plus a variable upstream, so nginx starts even when the collab container is not running). Imperva must allow WebSocket upgrades on `/collab/`; unverified (Section 9).
- **When apps/collab is down.** The REST API keeps working. The workspace shows the last snapshot read-only (served by the API from `collab_doc_snapshot`) with "Live editing is paused. Your group's latest saved version is shown. We will reconnect automatically." Chat shows history from REST and disables sending. y-indexeddb keeps any edits made just before the drop and merges them on reconnect.

---

## 5. Authorship and contribution

The update log is the instrument. For any document and any moment `t`:

1. **Replay.** Apply updates in `id` order up to `t` into a fresh `Y.Doc`. Each Yjs item carries its creator's client id; `collab_doc_client` maps it to a user. This gives the author of every character present at `t`.
2. **Inserted.** For each update, the items it creates (decoded with `Y.decodeUpdate`), summed by text length per user.
3. **Deleted.** The delete set of each update, attributed to the update's user; each deleted item's creator tells whether the deletion was of **own** or **others'** text.
4. **Edits on others' text (integration).** Insertions whose left or right origin item belongs to another user, plus deletions of others' items, per user.
5. **Surviving text.** Characters per author present in the final (or milestone) state.
6. **AI-inserted text.** Characters inside ranges recorded by `collab_ai_link` (relative positions resolved at insert time) and how many of them were later deleted or had insertions inside them.
7. **Pasted text.** Same, from `collab_paste_provenance`, by method and domain.

Replays run in the analytics worker (Prompt 12), never in the request path. Fixture logs with known answers (Section 10) define correctness.

---

## 6. Front end

- **Routes (student door).** `/student/courses/:courseId` stays the entry. If the course is collab (from `GET /api/collab/courses/:id/context`, only called when `/api/collab/health` reports enabled), the course page renders `<CollabCourseHome>` from a lazy chunk instead of the lesson layout. Workspace: `/student/collab/:courseId/groups/:groupId` (lazy).
- **Staff door.** Course builder gains a "Collaborative project" tab only when the course is collab; pages under `/teacher/collab/:courseId/...` (lazy).
- **Chunks.** `collab-workspace` (Tiptap collaboration extensions, Yjs, y-indexeddb, Hocuspocus provider, socket.io-client for /collab/rt) and `collab-admin`. The existing entry chunks only gain the lazy import stubs and the health probe (target under 2 KB each; CI check fails over 5 KB).
- **Workspace layout.** Three panes like the lesson page: left (brief, milestones, resources, Sources), centre (document tabs and editor), right tabs (Group chat, My AI assistant, Comments); collapsible; works at 1280 px.
- **Sensing.** The workspace route sits inside the same layout wrapper as lessons (permission gate, camera guard, calibration, sensing banner). AOIs via `data-replay-region`: `collab-brief`, `collab-milestones`, `collab-resources`, `collab-sources`, `collab-editor:<documentId>`, `collab-chat`, `collab-ai`, `collab-comments`. The editor region can be masked in replay snapshots (the document is rebuilt from the update log), recorded as an AOI.

---

## 7. Capture plan

Every collab action goes through the existing event envelope and DurableQueue, into the activity log of the learner's current session, with `metadata.collab = { courseId, projectId, groupId }` so exports can join sessions to group data. Text never goes into the event stream (it lives in collab tables under the course's consent); events carry ids, lengths, counts and hashes.

| Action | When | Payload (metadata) |
|---|---|---|
| `COLLAB_WORKSPACE_OPENED` | workspace mounted | groupId, projectId |
| `COLLAB_DOC_OPENED` | document tab shown | documentId |
| `COLLAB_DOC_EDIT_BATCH` | every 10 s of editing | documentId, charsInserted, charsDeleted, ownCharsEdited, othersCharsEdited, blocksTouched |
| `COLLAB_DOC_VIEWPORT` | every 5 s while reading (visible, focused, input in the last 120 s) | documentId, authorsInView {userId: chars}, ownCharsInView, othersCharsInView, blocksInView |
| `COLLAB_DOC_VERSION_VIEWED`, `COLLAB_DOC_RESTORED` | version history | documentId, snapshotId |
| `COLLAB_RESOURCE_OPENED`, `COLLAB_RESOURCE_DOWNLOADED` | left panel | resourceId, kind |
| `COLLAB_SUBMISSION_CREATED` | milestone submit | milestoneId, documentId, submissionId |
| `COLLAB_CHAT_MESSAGE_SENT`, `COLLAB_CHAT_EDITED`, `COLLAB_CHAT_DELETED` | chat | messageId, length, hasMention, replyTo, attachmentIds |
| `COLLAB_ATTACHMENT_UPLOADED`, `_DOWNLOADED`, `_PINNED`, `_INSERTED` | attachments | attachmentId, mime, sizeBytes |
| `COLLAB_COMMENT_CREATED`, `_REPLIED`, `_RESOLVED` | comments | threadId, documentId, starter |
| `COLLAB_AI_MESSAGE_SENT`, `COLLAB_AI_REPLY_RECEIVED`, `COLLAB_AI_INSERTED`, `COLLAB_AI_SHARED`, `COLLAB_AI_PASTE_MATCHED` | private assistant | turnId, length, linkId |
| `COLLAB_PASTE_WITH_SOURCE`, `COLLAB_SOURCE_ADDED` | paste sources | method, confidence, length, domain |
| `COLLAB_GROUP_GOAL_SET`, `COLLAB_MEETING_LOG_ANSWERED`, `COLLAB_PEER_RATING_SUBMITTED`, `COLLAB_REFLECTION_SUBMITTED` | pop-ups | ids, met, counts |

Each is added end to end (Prisma `ActivityAction` enum via `ALTER TYPE ADD VALUE`, API enum, web types, catalogue entry with payload types, regenerated ACTION_CATALOGUE.md), in the prompt that first emits it. Session keep-alive: workspace interaction is ordinary activity, so the existing heartbeat and 30-minute idle rule apply unchanged.

---

## 8. Security

| Route or path | Door | Guard |
|---|---|---|
| `GET /api/collab/health` | public | none (returns only `{ enabled }`) |
| `/api/collab/*` (student) | public | `CollabEnabledGuard` (404 when off) → JWT → `CollabAccessGuard` (enrolled ACTIVE in an enabled collab course; group member for group resources) |
| `/api/collab/admin/*` | private only (404 on the student door) | JWT → teacher of the course or admin |
| `wss /collab/doc`, `wss /collab/rt` | public | JWT + membership in apps/collab; staff read-only only with the private-door header |
| `POST /api/collab/ext/copy-events` (Prompt 14) | public | extension token scoped to copy events, rate-limited |

- **Attachments.** Allowed: image/png, jpeg, gif, webp, heic (converted to jpeg); pdf; docx, xlsx, pptx (and legacy doc, xls, ppt); csv; txt. Blocked: everything else, checked by extension, declared MIME and magic bytes. Size limit from `collab_course_config.attachment_max_mb` (default 20). ClamAV scan through the existing scanner, **fail closed**. Images re-encoded with metadata stripped (D6). Downloads through short-lived presigned URLs after a membership check.
- **Rate limits** (existing Throttler): chat 30 messages per minute per user, uploads 20 per 10 minutes, AI turns per the existing limits plus `ai_daily_cap`.
- **Privacy.** AI conversations readable only by their owner and staff; peer ratings readable only by staff; group resources only by members.

---

## 9. Risks and open questions

1. **WebSockets through Imperva (blocking for Prompt 4).** Not verified. The nginx logs could not answer it today (the container was recreated in the 3 Dec deploy). Socket.IO falls back to long polling, but Hocuspocus needs WebSockets. Ask SMU IT, then test with the script planned in Prompt 11.
2. **Disk.** `/home` had 50 GB free on 3 Dec and holds Docker data, exports and backups. The update log is small (about 0.5 MB per editing hour per student), but attachments and webcam video are not; a collab course with sensing adds about 0.57 GB per learner-hour like lessons do. Extend `/home` before a real study (To Do List).
3. **Bundle growth.** The student entry chunk is 2.86 MB and monolithic. Collab code must stay behind `React.lazy`; the size check guards it.
4. **Shared Redis.** Mitigated with a separate logical database and prefix (D5); still one Redis process.
5. **Prisma client in two services.** apps/collab must use the same schema version as the API image; both images are built from the same commit (deploy rule).
6. **Text consent.** Decision 2026-12-03: collab courses keep the study consent form, like the prompting course (D9). The form's wording must cover collab data; confirm with the ethics committee.
7. **Demo accounts and MFA.** Demo students follow the real policy; with `MFA_REQUIRED_ROLES` including student on the server, each demo student must enrol TOTP on first sign-in. Fine for the demo; the Playwright test uses a test secret only in the test environment.
8. **Tiptap licences.** Collaboration and collaboration-cursor extensions are MIT; Pro extensions (comments, history) are not used; comments and version history are built in-house.
9. **Load.** 30 groups × 4 students is modest for one Hocuspocus process; the load test in Prompt 11 confirms.
10. **Research exports today.** `gals-export` bundles carry the raw `userId` and no export excludes demo accounts. Collab group bundles will be pseudonymised with the study salt (Prompt 13) and demo accounts excluded everywhere (I10); pseudonymising the existing session bundles is out of scope here and noted for the team.
11. **Temporary passwords.** Fixed 2026-12-03 (PI: all logins must follow the 12-character rule): `generateTemporaryPassword()` now makes 16-character passwords that meet the policy, sign-in with a correct but non-compliant password forces a change, and the teacher reset dialog shows the real rule. Separate commit so it can be cherry-picked to the deployed branch.
12. **WebSocket paths are not checked by `check:two-door`.** Prompt 2 extends the check to the `/collab/` location.
13. Open: who can create documents (teacher only, or groups too: proposed both); whether staff can edit (proposed read-only); retention for attachments after the course.

---

## 10. Test plan

- **Baseline** (Prompt 2): full API jest suite, Playwright unit specs, e2e specs with a local stack, recorded in `docs/collab/BASELINE.md`; every prompt compares against it.
- **Isolation tests** (one per integration point): with `COLLAB_ENABLED=false`, and with it true but the course not configured, the touched code path returns exactly what it returned before (snapshot or behaviour assertion).
- **Guards:** signed out, student of another course, enrolled non-member, staff on the student door: each refused with the right status.
- **Bundle-size check:** fails if the student or staff entry chunk grows more than 5 KB over the recorded baseline.
- **Real-time:** three browser contexts editing at once converge; offline edits merge; non-member cannot connect; collab container stopped mid-edit (no loss after restart).
- **Authorship:** fixture update logs with known per-user inserted, deleted, integration and surviving counts.
- **Regression:** a slide lesson in the existing interactive course completed with `COLLAB_ENABLED=true` (Prompt 11).
