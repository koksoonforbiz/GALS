# Two-Door — API & Socket Classification (Phase 0 artifact 2 of 3)

**Source of truth:** every `*.controller.ts` under `apps/api/src` (39 controllers) parsed for `@Controller`, HTTP-method decorators, `@Roles`, and `@UseGuards`, plus `apps/api/src/main.ts` for the global prefix and the three `@WebSocketGateway` classes. Branch `splitting_builds` at `ca30e33`. The extractor treats guards as **cumulative** (class + method), as NestJS does.

**Status:** READ-ONLY discovery. This file is the artifact the public nginx allowlist and the Phase 4 door-guard are generated from. **Human review of every PUBLIC/BOTH row is the critical security review of this whole effort.**

**Totals:** 332 HTTP routes — **88 PUBLIC**, **47 BOTH**, **197 PRIVATE**, 0 unclassified. Public door must therefore carry 135 routes. Plus 3 Socket.IO gateways.

Global prefix: `app.setGlobalPrefix('api')` (`main.ts:98`), no versioning. Every path below is the full path as served.

## Classification rules applied

1. **`@Roles` present** (260 of 332 routes): `student`-only → PUBLIC; `teacher`/`admin`-only → PRIVATE; any mix containing `student` and a staff role → BOTH.
2. **No `@Roles`** (72 routes, "any authenticated"): classified by which frontend audience actually calls the route (verified by grepping the web client), per the map in the table notes.
3. **Overrides** for the security-relevant special cases (dev seed, health, the two unguarded export routes) — each called out inline.

Door meaning: **PUBLIC** = student door allowlist; **PRIVATE** = admin door only, 404 on the public door; **BOTH** = allowlisted on the public door, also served on the admin door.

## Unguarded routes (no JWT at all) — exactly six

| Route                                                                            | Classification        | Why it matters                                                                                                                                                                                                                                                           |
| -------------------------------------------------------------------------------- | --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `POST /api/auth/login`, `POST /api/auth/2fa/verify`, `POST /api/auth/2fa/resend` | BOTH                  | Pre-authentication by nature. Rate-limited per route.                                                                                                                                                                                                                    |
| `POST /api/auth/register`                                                        | BOTH                  | **[HUMAN DECISION]** Public self-registration on the student door. Linked from `/login`. Accounts are otherwise teacher-provisioned.                                                                                                                                     |
| `POST /api/dev/seed`                                                             | PRIVATE               | Hard-gated `NODE_ENV === 'development'` (`seed.controller.ts:21–24`, fails closed if unset). Creates a teacher+student with password `password123`. **[HUMAN DECISION]** exclude the controller from the production build/compose entirely rather than rely on the gate. |
| `GET /api/health`                                                                | PRIVATE (recommended) | Frontend `/health` page calls it. **[HUMAN DECISION]** if external monitoring needs it on the public door — a minimal `200` from nginx itself would be the safer alternative.                                                                                            |

## Socket.IO gateways — the mounting facts (decides Phase 4)

| Gateway             | File                                    | Namespace              | Path                  | Audience                                                                | Client in `apps/web`?                                                                                                                                     |
| ------------------- | --------------------------------------- | ---------------------- | --------------------- | ----------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DialogueGateway`   | `dialogue/dialogue.gateway.ts:13`       | `dialogue`             | default `/socket.io/` | **student**                                                             | Yes — `pages/student/DialogueLearning.tsx:213–224`, sends `auth: { token }`                                                                               |
| `GradingGateway`    | `grading/grading.gateway.ts:12`         | _(none → default `/`)_ | default `/socket.io/` | **student** (grade push to `student:<id>` rooms)                        | Yes — `lib/socket.ts:8–13`, **no auth sent**                                                                                                              |
| `TextMiningGateway` | `text-mining/text-mining.gateway.ts:10` | `text-mining`          | default `/socket.io/` | **teacher** (server emits `ef.detection.*` from `detection.service.ts`) | **No.** No `io(` call anywhere in teacher/feature code; the text-mining dashboard is HTTP fetch + refetch (`features/text-mining/hooks/useDashboard.ts`). |

Consequences:

- All three multiplex over **one path**, so nginx cannot separate them by URL — exactly the spec's §4.4 trap. `/socket.io/` must be allowlisted on the public door (dialogue + grading need it) and the teacher namespace must be refused **at the handshake** (spec option 1). Option 2 (custom `path` for text-mining) is unnecessary: there is no browser client to move.
- The **admin build needs no socket client at all.** The student build needs exactly two (grading default namespace, dialogue namespace). Both currently connect to an **absolute** `VITE_API_URL || 'http://localhost:3000'` — must become same-origin in production builds (Phase 2).
- All three gateways set `cors: true` (any origin) — becomes moot once same-origin, but note it.

### ★ Finding: the gateways have no authentication at all

`handleConnection` only logs (`dialogue.gateway.ts:20–22`); `GradingGateway` and `TextMiningGateway` have no connection handler. Every `join*` handler puts the client into whatever room id it names, with no ownership check:

- `/dialogue` → `join_session { sessionId }` → receives another student's streamed AI replies (`message_chunk`, `message_complete`) — chat transcripts are personal data.
- default `/` → `join { studentId }` → receives any student's `grade_completed` events.
- `/text-mining` → `join_session { sessionId }` → receives any student's `ef.detection.*` events.

The spec's premise that "auth guards on the gateways remain the primary control" is **not true in the current code**. The Phase 4 door-header check closes the _teacher-namespace-via-public-door_ case only; the _student-eavesdrops-on-student_ cases need JWT verification at the handshake plus ownership checks in `join*`. The dialogue client already sends the token; the grading client would need to. **[HUMAN DECISION]**: this touches the "no JWT logic changes" boundary. Strong recommendation to include it in Phase 4 — it is additive (no existing guard is modified) and the two-door work makes `/socket.io/` deliberately internet-reachable.

## Mixed modules — per-method resolution (the spec's "trap")

All resolved at method+path granularity; no route is ambiguous. Modules the spec named that **no longer exist** (deleted in `ca30e33`, migration `20260907000000_drop_kc_systems`): `mastery`, `kc`, `kc-evaluation`, `knowledge-version`, `curriculum-coverage`, `publish-gate` — do not carry them into the allowlist.

| Module                                                                | PUBLIC / BOTH                                              | PRIVATE                                                                                 | nginx-expressible?                                                            |
| --------------------------------------------------------------------- | ---------------------------------------------------------- | --------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- | ----------------------------------------------------------- | ---------------- |
| `courses`                                                             | `GET /api/courses`, `/catalog`, `/:id` (BOTH)              | all mutations, `/dialogue-settings`, `/enrollment-policy`, publish/unpublish, duplicate | Yes — `limit_except GET` on `^/api/courses(/[^/]+)?$`, deny the sub-resources |
| `modules` / `items`                                                   | `GET /api/items/:id/download-url` (BOTH) ★ PDF path        | every module/item mutation, `upload-url`, versions                                      | Yes — only that one GET suffix is allowlisted                                 |
| `assessments`                                                         | `GET /api/assessments`, `/available`, `/:id` (BOTH/PUBLIC) | POST/PATCH/DELETE, `/questions`, `/reorder`                                             | Yes — `limit_except GET`                                                      |
| `attempts`                                                            | student create/list/submit/read                            | teacher review reads                                                                    | Yes (distinct paths)                                                          |
| `enrollments`                                                         | `/self`, `/my`, `/:courseId/drop`                          | teacher enrol/list/delete/`drop-student`                                                | Yes (distinct paths)                                                          |
| `recording`                                                           | `segments/initiate`, `segments/:id/complete                | fail`, `consent/:courseId`, `GET config/:courseId`                                      | `PATCH config`, `segments/:id/download`, `segments/:studentId/:courseId`      | Yes — method limit on `config`, distinct suffixes elsewhere |
| `webgazer` / `pupil-size`                                             | `POST logs`, `POST calibration`, `GET config/:courseId`    | `PATCH config`, teacher log reads, `.../export`                                         | Yes — but see the export bug below                                            |
| `activity-log`                                                        | `session/open                                              | close                                                                                   | course`, `batch`                                                              | everything under `/api/activity-log/teacher/`               | Yes — one prefix |
| `logs` (11 ingest routes)                                             | all BOTH (`student,teacher`) — sensing ingest              | —                                                                                       | Yes — whole prefix                                                            |
| `learning-interventions`                                              | 25 student routes                                          | 6 `prompt-config/*` teacher routes                                                      | Yes — one sub-prefix is private                                               |
| `student-rag`                                                         | all 11 student-facing                                      | —                                                                                       | Yes — whole prefix                                                            |
| `dialogue` / `dialogue-notes` / `chat-history` / `code-decomposition` | all student-facing                                         | —                                                                                       | Yes — whole prefixes                                                          |
| `pre-generation`                                                      | `POST match-document`, `GET ready` (student)               | 8 config/admin routes                                                                   | Yes                                                                           |
| `vlm`                                                                 | `GET config/course/:id`, `POST describe-page` (student)    | 2 teacher config                                                                        | Yes                                                                           |
| `pyfeat` / `openface3`                                                | `GET pyfeat/config/:courseId` (BOTH)                       | all orchestration/retry/backfill/stats                                                  | Yes                                                                           |
| `jobs`                                                                | —                                                          | **both routes PRIVATE, always**                                                         | Yes — whole prefix denied                                                     |
| `blobs`                                                               | all 5 BOTH                                                 | —                                                                                       | Yes — whole prefix                                                            |

Because no PRIVATE route shares a (method, path) with a PUBLIC one, **nginx can express the entire allowlist** with prefix/regex `location`s plus `limit_except`. The Phase 4 door-guard is therefore genuine defence-in-depth, not a workaround for an inexpressible rule.

### ★ Finding: two biometric export routes are missing `@Roles`

`GET /api/pupil-size/logs/:studentId/:sessionId/export` (`pupil-size.controller.ts:78–80`) and `GET /api/webgazer/logs/:studentId/:sessionId/export` (`webgazer.controller.ts:98–100`) have `RolesGuard` from the class but **no `@Roles`** — and `RolesGuard` passes any authenticated user when no roles are required. Their sibling routes (`logs/:studentId/:courseId`) are `@Roles('teacher')`. Net effect today: **any logged-in student can export any other student's gaze/pupil CSV** by supplying ids. Classified PRIVATE here; the one-line `@Roles('teacher')` fix is proposed for Phase 4 (applying the existing decorator, not changing RBAC logic — **[HUMAN DECISION]** to confirm it's in scope). This also corrects an over-claim in `docs/OWASP_API_TOP10_MAPPING.md` (API1 "no route found…").

### Already fixed (spec is stale)

- **`jobs.controller.ts` command injection** — already resolved: `execFile` with an argument array (no shell) and `assertValidSessionId` UUID validation (`jobs.controller.ts:24–32, 48, 62`). Phase 4.3 is a verification-only step.

## Derived public allowlist — distinct path patterns (135 routes)

`:x` = a path parameter. Generated from the PUBLIC + BOTH rows; nginx templates in Phase 3 are built from this list, with `limit_except` where the same pattern has private methods (marked ⓜ).

```
/api/auth/{login,logout,register,me,change-password,2fa/*}
/api/courses            GET only ⓜ      /api/courses/catalog     /api/courses/:x   GET only ⓜ
/api/topics  /api/topics/:x   GET only ⓜ
/api/assessments  GET only ⓜ   /api/assessments/available   /api/assessments/:x  GET only ⓜ
/api/attempts  /api/attempts/my  /api/attempts/:x  /api/attempts/:x/submit
/api/enrollments/self  /api/enrollments/my  /api/enrollments/:x/drop
/api/items/:x/download-url   GET only
/api/blobs/**
/api/recording/config/:x  GET only ⓜ   /api/recording/consent/:x
/api/recording/segments/initiate   /api/recording/segments/:x/{complete,fail}
/api/webgazer/config/:x GET only ⓜ  /api/webgazer/logs POST  /api/webgazer/calibration POST
/api/pupil-size/config/:x GET only ⓜ  /api/pupil-size/logs POST
/api/pyfeat/config/:x  GET only ⓜ
/api/activity-log/session/{open,close,course}   /api/activity-log/batch
/api/logs/**   (11 POST ingest routes incl. replay-snapshots, sync-anchor)
/api/dialogue/**   /api/dialogue-notes/**   /api/chat-history/**   /api/code-decomposition/**
/api/learning-interventions/**  EXCEPT  /api/learning-interventions/prompt-config/**  (PRIVATE)
/api/student-rag/**
/api/interactive-lessons/**   (prompting course — added 2026-10-07)
/api/prompt-lab/**  EXCEPT  /api/prompt-lab/courses/**  (PRIVATE)   (prompting course — added 2026-10-07)
/api/puzzles/**   (EF assessment, student-only — added 2026-10-22)
/api/study-notes  /api/study-notes/:x   /api/course-progress/my   (student-only — added 2026-11-24)
/api/pre-generation/{match-document,ready}
/api/vlm/config/course/:x  GET     /api/vlm/describe-page  POST
/socket.io/            (dialogue + default namespaces; text-mining refused at handshake)
/s3/**                 (MinIO presigned proxy — see config-inventory.md)
/.well-known/acme-challenge/   (Let's Encrypt HTTP-01)
```

Everything else under `/api/` → **404** on the public door. Notably denied: `/api/user-management/**`, `/api/question-generation/**`, `/api/questions/**`, `/api/rag/**`, `/api/llm/**`, `/api/llm-settings`, `/api/analytics/**`, `/api/affective-mapping/**`, `/api/text-mining/**`, `/api/replay-annotations/**`, `/api/jobs/**`, `/api/openface3/**`, `/api/evaluation/**`, `/api/course-structure/**`, `/api/page-content/**`, `/api/admin/**`, `/api/activity-log/teacher/**`, `/api/course-gates/**`, `/api/efa-admin/**`, `/api/knowledge-tests-admin/**`, `/api/dev/**`, `/api/health`, and every teacher-only method on the mixed prefixes.

## Full route table (generated)

Columns: `@Roles` as declared (`(none)` = any authenticated), effective guards (cumulative), assigned door, and the rule/reason.

### ActivityLogController (`activity-log/activity-log.controller.ts`)

| Method | Path                                                                         | @Roles          | Guards                  | Door        | Note                            |
| ------ | ---------------------------------------------------------------------------- | --------------- | ----------------------- | ----------- | ------------------------------- |
| POST   | `/api/activity-log/session/open`                                             | student         | JwtAuthGuard,RolesGuard | **PUBLIC**  | Explicit @Roles(student).       |
| POST   | `/api/activity-log/batch`                                                    | student,teacher | JwtAuthGuard,RolesGuard | **BOTH**    | Explicit shared @Roles.         |
| PATCH  | `/api/activity-log/session/course`                                           | student         | JwtAuthGuard,RolesGuard | **PUBLIC**  | Explicit @Roles(student).       |
| POST   | `/api/activity-log/session/close`                                            | student,teacher | JwtAuthGuard,RolesGuard | **BOTH**    | Explicit shared @Roles.         |
| GET    | `/api/activity-log/teacher/students/:studentId/sessions`                     | teacher         | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin). |
| GET    | `/api/activity-log/teacher/sessions/:sessionId`                              | teacher         | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin). |
| DELETE | `/api/activity-log/teacher/sessions/:sessionId`                              | teacher         | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin). |
| GET    | `/api/activity-log/teacher/sessions/:sessionId/summary`                      | teacher         | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin). |
| GET    | `/api/activity-log/teacher/sessions/:sessionId/timeline-data`                | teacher         | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin). |
| GET    | `/api/activity-log/teacher/sessions/:sessionId/replay`                       | teacher         | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin). |
| GET    | `/api/activity-log/teacher/sessions/:sessionId/replay/snapshots`             | teacher         | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin). |
| GET    | `/api/activity-log/teacher/sessions/:sessionId/replay/snapshots/:snapshotId` | teacher         | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin). |
| GET    | `/api/activity-log/teacher/sessions/:sessionId/export`                       | teacher         | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin). |
| GET    | `/api/activity-log/teacher/sessions/:sessionId/export/dom-snapshots`         | teacher         | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin). |
| GET    | `/api/activity-log/teacher/sessions/:sessionId/export/screenshots`           | teacher         | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin). |
| GET    | `/api/activity-log/teacher/sessions/:sessionId/export-url`                   | teacher         | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin). |
| GET    | `/api/activity-log/teacher/students/:studentId/all-sessions-export`          | teacher         | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin). |

### AffectiveMappingController (`affective-mapping/affective-mapping.controller.ts`)

| Method | Path                                                        | @Roles        | Guards                  | Door        | Note                            |
| ------ | ----------------------------------------------------------- | ------------- | ----------------------- | ----------- | ------------------------------- |
| GET    | `/api/affective-mapping/config/:courseId`                   | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin). |
| PUT    | `/api/affective-mapping/config/:courseId`                   | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin). |
| POST   | `/api/affective-mapping/config/:courseId/reset-defaults`    | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin). |
| GET    | `/api/affective-mapping/config/:courseId/history`           | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin). |
| POST   | `/api/affective-mapping/config/:courseId/preview`           | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin). |
| GET    | `/api/affective-mapping/windows`                            | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin). |
| GET    | `/api/affective-mapping/windows/session/:sessionId/summary` | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin). |
| GET    | `/api/affective-mapping/course/:courseId/overview`          | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin). |
| GET    | `/api/affective-mapping/export/windows.csv`                 | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin). |

### AnalyticsController (`analytics/analytics.controller.ts`)

| Method | Path                                | @Roles        | Guards                  | Door        | Note                            |
| ------ | ----------------------------------- | ------------- | ----------------------- | ----------- | ------------------------------- |
| POST   | `/api/analytics/compute`            | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin). |
| GET    | `/api/analytics/:sessionId/summary` | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin). |

### AssessmentsController (`assessments/assessments.controller.ts`)

| Method | Path                                         | @Roles        | Guards                  | Door        | Note                                                                        |
| ------ | -------------------------------------------- | ------------- | ----------------------- | ----------- | --------------------------------------------------------------------------- |
| POST   | `/api/assessments`                           | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin).                                             |
| GET    | `/api/assessments`                           | (none)        | JwtAuthGuard,RolesGuard | **BOTH**    | Students list/read assessments; teacher assembly routes are @Roles teacher. |
| GET    | `/api/assessments/available`                 | student       | JwtAuthGuard,RolesGuard | **PUBLIC**  | Explicit @Roles(student).                                                   |
| GET    | `/api/assessments/:id`                       | (none)        | JwtAuthGuard,RolesGuard | **BOTH**    | Students list/read assessments; teacher assembly routes are @Roles teacher. |
| PATCH  | `/api/assessments/:id`                       | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin).                                             |
| DELETE | `/api/assessments/:id`                       | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin).                                             |
| POST   | `/api/assessments/:id/questions`             | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin).                                             |
| DELETE | `/api/assessments/:id/questions/:questionId` | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin).                                             |
| POST   | `/api/assessments/:id/reorder`               | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin).                                             |
| PATCH  | `/api/assessments/:id/questions/:questionId` | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin).                                             |

### AttemptsController (`attempts/attempts.controller.ts`)

| Method | Path                       | @Roles        | Guards                  | Door        | Note                                                                     |
| ------ | -------------------------- | ------------- | ----------------------- | ----------- | ------------------------------------------------------------------------ |
| POST   | `/api/attempts`            | student       | JwtAuthGuard,RolesGuard | **PUBLIC**  | Explicit @Roles(student).                                                |
| GET    | `/api/attempts`            | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin).                                          |
| GET    | `/api/attempts/my`         | student       | JwtAuthGuard,RolesGuard | **PUBLIC**  | Explicit @Roles(student).                                                |
| GET    | `/api/attempts/review`     | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin).                                          |
| GET    | `/api/attempts/:id`        | (none)        | JwtAuthGuard,RolesGuard | **BOTH**    | Student reads own attempt; teacher reads for review (AttemptDetailPage). |
| PATCH  | `/api/attempts/:id`        | student       | JwtAuthGuard,RolesGuard | **PUBLIC**  | Explicit @Roles(student).                                                |
| POST   | `/api/attempts/:id/submit` | student       | JwtAuthGuard,RolesGuard | **PUBLIC**  | Explicit @Roles(student).                                                |
| POST   | `/api/attempts/:id/grade`  | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin).                                          |

### AuthController (`auth/auth.controller.ts`)

| Method | Path                               | @Roles | Guards       | Door     | Note                                                                             |
| ------ | ---------------------------------- | ------ | ------------ | -------- | -------------------------------------------------------------------------------- |
| POST   | `/api/auth/register`               | (none) | (none)       | **BOTH** | Login/2FA/me/change-password needed on both doors (each door has its own login). |
| POST   | `/api/auth/login`                  | (none) | (none)       | **BOTH** | Login/2FA/me/change-password needed on both doors (each door has its own login). |
| POST   | `/api/auth/logout`                 | (none) | JwtAuthGuard | **BOTH** | Login/2FA/me/change-password needed on both doors (each door has its own login). |
| POST   | `/api/auth/2fa/verify`             | (none) | (none)       | **BOTH** | Login/2FA/me/change-password needed on both doors (each door has its own login). |
| POST   | `/api/auth/2fa/resend`             | (none) | (none)       | **BOTH** | Login/2FA/me/change-password needed on both doors (each door has its own login). |
| POST   | `/api/auth/2fa/enable`             | (none) | JwtAuthGuard | **BOTH** | Login/2FA/me/change-password needed on both doors (each door has its own login). |
| POST   | `/api/auth/2fa/enable/confirm`     | (none) | JwtAuthGuard | **BOTH** | Login/2FA/me/change-password needed on both doors (each door has its own login). |
| POST   | `/api/auth/2fa/disable`            | (none) | JwtAuthGuard | **BOTH** | Login/2FA/me/change-password needed on both doors (each door has its own login). |
| POST   | `/api/auth/2fa/totp/setup`         | (none) | JwtAuthGuard | **BOTH** | Login/2FA/me/change-password needed on both doors (each door has its own login). |
| POST   | `/api/auth/2fa/totp/setup/confirm` | (none) | JwtAuthGuard | **BOTH** | Login/2FA/me/change-password needed on both doors (each door has its own login). |
| POST   | `/api/auth/change-password`        | (none) | JwtAuthGuard | **BOTH** | Login/2FA/me/change-password needed on both doors (each door has its own login). |
| GET    | `/api/auth/me`                     | (none) | JwtAuthGuard | **BOTH** | Login/2FA/me/change-password needed on both doors (each door has its own login). |

### BlobController (`blob/blob.controller.ts`)

| Method | Path                          | @Roles | Guards       | Door     | Note                                                                                      |
| ------ | ----------------------------- | ------ | ------------ | -------- | ----------------------------------------------------------------------------------------- |
| GET    | `/api/blobs/presign/upload`   | (none) | JwtAuthGuard | **BOTH** | Attempt blobs + presign: StudentCourseViewPage (student) and CourseBuilderPage (teacher). |
| GET    | `/api/blobs/presign/download` | (none) | JwtAuthGuard | **BOTH** | Attempt blobs + presign: StudentCourseViewPage (student) and CourseBuilderPage (teacher). |
| PUT    | `/api/blobs/:attemptId/:type` | (none) | JwtAuthGuard | **BOTH** | Attempt blobs + presign: StudentCourseViewPage (student) and CourseBuilderPage (teacher). |
| GET    | `/api/blobs/:attemptId/:type` | (none) | JwtAuthGuard | **BOTH** | Attempt blobs + presign: StudentCourseViewPage (student) and CourseBuilderPage (teacher). |
| DELETE | `/api/blobs/:attemptId/:type` | (none) | JwtAuthGuard | **BOTH** | Attempt blobs + presign: StudentCourseViewPage (student) and CourseBuilderPage (teacher). |

### ChatHistoryController (`chat-history/chat-history.controller.ts`)

| Method | Path                                | @Roles | Guards       | Door       | Note                          |
| ------ | ----------------------------------- | ------ | ------------ | ---------- | ----------------------------- |
| GET    | `/api/chat-history/me`              | (none) | JwtAuthGuard | **PUBLIC** | Student chat history (`/me`). |
| GET    | `/api/chat-history/me/:surface/:id` | (none) | JwtAuthGuard | **PUBLIC** | Student chat history (`/me`). |

### CodeDecompositionController (`code-decomposition/code-decomposition.controller.ts`)

| Method | Path                                                           | @Roles | Guards       | Door       | Note                           |
| ------ | -------------------------------------------------------------- | ------ | ------------ | ---------- | ------------------------------ |
| POST   | `/api/code-decomposition/generate`                             | (none) | JwtAuthGuard | **PUBLIC** | Student learning intervention. |
| GET    | `/api/code-decomposition/:sessionId`                           | (none) | JwtAuthGuard | **PUBLIC** | Student learning intervention. |
| POST   | `/api/code-decomposition/:sessionId/infer-tree`                | (none) | JwtAuthGuard | **PUBLIC** | Student learning intervention. |
| POST   | `/api/code-decomposition/:sessionId/check-tree`                | (none) | JwtAuthGuard | **PUBLIC** | Student learning intervention. |
| PATCH  | `/api/code-decomposition/:sessionId/nodes`                     | (none) | JwtAuthGuard | **PUBLIC** | Student learning intervention. |
| POST   | `/api/code-decomposition/:sessionId/nodes/:nodeId/hint`        | (none) | JwtAuthGuard | **PUBLIC** | Student learning intervention. |
| POST   | `/api/code-decomposition/:sessionId/nodes/:nodeId/reveal`      | (none) | JwtAuthGuard | **PUBLIC** | Student learning intervention. |
| POST   | `/api/code-decomposition/:sessionId/nodes/:nodeId/show-answer` | (none) | JwtAuthGuard | **PUBLIC** | Student learning intervention. |
| POST   | `/api/code-decomposition/:sessionId/reveal-solution`           | (none) | JwtAuthGuard | **PUBLIC** | Student learning intervention. |
| PATCH  | `/api/code-decomposition/:sessionId/adopt-solution`            | (none) | JwtAuthGuard | **PUBLIC** | Student learning intervention. |
| PATCH  | `/api/code-decomposition/:sessionId/advance-stage`             | (none) | JwtAuthGuard | **PUBLIC** | Student learning intervention. |
| POST   | `/api/code-decomposition/:sessionId/copy-to-comments`          | (none) | JwtAuthGuard | **PUBLIC** | Student learning intervention. |
| PATCH  | `/api/code-decomposition/:sessionId/code`                      | (none) | JwtAuthGuard | **PUBLIC** | Student learning intervention. |
| POST   | `/api/code-decomposition/:sessionId/check-match`               | (none) | JwtAuthGuard | **PUBLIC** | Student learning intervention. |
| POST   | `/api/code-decomposition/:sessionId/complete`                  | (none) | JwtAuthGuard | **PUBLIC** | Student learning intervention. |

### CourseStructureController (`course-structure/course-structure.controller.ts`)

| Method | Path                                                 | @Roles        | Guards                  | Door        | Note                            |
| ------ | ---------------------------------------------------- | ------------- | ----------------------- | ----------- | ------------------------------- |
| GET    | `/api/admin/courses/:courseId/structure-jobs`        | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin). |
| GET    | `/api/admin/courses/:courseId/structure-jobs/:jobId` | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin). |

### CoursesController (`courses/courses.controller.ts`)

| Method | Path                                 | @Roles        | Guards                  | Door        | Note                                                                                    |
| ------ | ------------------------------------ | ------------- | ----------------------- | ----------- | --------------------------------------------------------------------------------------- |
| POST   | `/api/courses`                       | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin).                                                         |
| GET    | `/api/courses`                       | (none)        | JwtAuthGuard,RolesGuard | **BOTH**    | Students read published courses; teachers read all. Mutations are @Roles teacher/admin. |
| GET    | `/api/courses/catalog`               | (none)        | JwtAuthGuard,RolesGuard | **BOTH**    | Students read published courses; teachers read all. Mutations are @Roles teacher/admin. |
| GET    | `/api/courses/:id`                   | (none)        | JwtAuthGuard,RolesGuard | **BOTH**    | Students read published courses; teachers read all. Mutations are @Roles teacher/admin. |
| PATCH  | `/api/courses/:id`                   | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin).                                                         |
| POST   | `/api/courses/:id/duplicate`         | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin).                                                         |
| POST   | `/api/courses/:id/publish`           | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin).                                                         |
| POST   | `/api/courses/:id/unpublish`         | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin).                                                         |
| DELETE | `/api/courses/:id`                   | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin).                                                         |
| PATCH  | `/api/courses/:id/enrollment-policy` | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin).                                                         |
| GET    | `/api/courses/:id/dialogue-settings` | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin).                                                         |
| PUT    | `/api/courses/:id/dialogue-settings` | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin).                                                         |

### PromptLabController (`prompt-lab/prompt-lab.controller.ts`)

Added 2026-10-07 for the prompting-course Prompt Lab (`docs/process-mining/`).

| Method | Path                                                    | @Roles         | Guards                  | Door        | Note                                                         |
| ------ | ------------------------------------------------------- | -------------- | ----------------------- | ----------- | ------------------------------------------------------------ |
| GET    | `/api/prompt-lab/me`                                    | student        | JwtAuthGuard,RolesGuard | **PUBLIC**  | Own runs/versions/test cases for one lab slide.              |
| POST   | `/api/prompt-lab/run`                                   | student        | JwtAuthGuard,RolesGuard | **PUBLIC**  | Calls the LLM funnel; @Throttle 20/min + per-student limits. |
| POST   | `/api/prompt-lab/versions`                              | student        | JwtAuthGuard,RolesGuard | **PUBLIC**  |                                                              |
| PATCH  | `/api/prompt-lab/versions/:id/tags`                     | student        | JwtAuthGuard,RolesGuard | **PUBLIC**  |                                                              |
| POST   | `/api/prompt-lab/test-cases`                            | student        | JwtAuthGuard,RolesGuard | **PUBLIC**  |                                                              |
| POST   | `/api/prompt-lab/test-results`                          | student        | JwtAuthGuard,RolesGuard | **PUBLIC**  |                                                              |
| POST   | `/api/prompt-lab/ratings`                               | student        | JwtAuthGuard,RolesGuard | **PUBLIC**  |                                                              |
| GET    | `/api/prompt-lab/courses/:courseId/students/:studentId` | teacher, admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit 404 in the public allowlist.                        |

### TextConsentController (`governance/text-consent.controller.ts`)

Added 2026-10-07 (prompting course, Phase 6.2).

| Method | Path                                  | @Roles  | Guards                  | Door       | Note                                       |
| ------ | ------------------------------------- | ------- | ----------------------- | ---------- | ------------------------------------------ |
| GET    | `/api/text-consent/courses/:courseId` | student | JwtAuthGuard,RolesGuard | **PUBLIC** | Own latest decision.                       |
| PUT    | `/api/text-consent/courses/:courseId` | student | JwtAuthGuard,RolesGuard | **PUBLIC** | Append a decision; ACTIVE enrollment only. |

### NudgeController (`learning-events/nudges/nudge.controller.ts`)

Added 2026-10-07 (prompting course, Phase 6.1).

| Method | Path                                             | @Roles         | Guards                  | Door        | Note                                  |
| ------ | ------------------------------------------------ | -------------- | ----------------------- | ----------- | ------------------------------------- |
| POST   | `/api/nudges/evaluate`                           | student        | JwtAuthGuard,RolesGuard | **PUBLIC**  | Own session only; @Throttle 30/min.   |
| POST   | `/api/nudges/:id/respond`                        | student        | JwtAuthGuard,RolesGuard | **PUBLIC**  | Own nudge only.                       |
| GET    | `/api/nudges/policies/courses/:courseId`         | teacher, admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Not in the public allowlist.          |
| PATCH  | `/api/nudges/policies/courses/:courseId/:ruleId` | teacher, admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Refuses unvalidated rules by default. |
| GET    | `/api/nudges/courses/:courseId/log`              | teacher, admin | JwtAuthGuard,RolesGuard | **PRIVATE** |                                       |

### InteractiveLessonController (`interactive-lesson/interactive-lesson.controller.ts`)

Added 2026-10-07 for the prompting-course integration (`docs/process-mining/`).

| Method | Path                                                               | @Roles                  | Guards                  | Door       | Note                                                                   |
| ------ | ------------------------------------------------------------------ | ----------------------- | ----------------------- | ---------- | ---------------------------------------------------------------------- |
| GET    | `/api/interactive-lessons/items/:itemId`                           | student, teacher, admin | JwtAuthGuard,RolesGuard | **BOTH**   | Enrollment / ownership checked in service.                             |
| PUT    | `/api/interactive-lessons/items/:itemId/slides/:slideKey/state`    | student                 | JwtAuthGuard,RolesGuard | **PUBLIC** | Student's own working state only.                                      |
| POST   | `/api/interactive-lessons/items/:itemId/slides/:slideKey/feedback` | student                 | JwtAuthGuard,RolesGuard | **PUBLIC** | AI feedback on the student's own Checkpoint answer (added 2026-11-24). |

### StudyNotesController (`study-notes/study-notes.controller.ts`) and CourseProgressController (`course-progress/course-progress.controller.ts`)

Added 2026-11-24: the student's own highlights and notes (course page Notes tab) and the home-page progress summary. No staff route reads notes.

| Method | Path                         | @Roles  | Guards                  | Door       | Note                                                  |
| ------ | ---------------------------- | ------- | ----------------------- | ---------- | ----------------------------------------------------- |
| GET    | `/api/study-notes?courseId=` | student | JwtAuthGuard,RolesGuard | **PUBLIC** | Own notes in one enrolled course.                     |
| POST   | `/api/study-notes`           | student | JwtAuthGuard,RolesGuard | **PUBLIC** | Enrollment + item gate checked in service.            |
| PATCH  | `/api/study-notes/:id`       | student | JwtAuthGuard,RolesGuard | **PUBLIC** | Own note only (404 otherwise).                        |
| DELETE | `/api/study-notes/:id`       | student | JwtAuthGuard,RolesGuard | **PUBLIC** | Own note only (404 otherwise).                        |
| GET    | `/api/course-progress/my`    | student | JwtAuthGuard,RolesGuard | **PUBLIC** | Neutral checklist labels only, as on the course page. |

### KnowledgeTestsController (`knowledge-tests/knowledge-tests.controller.ts`)

Added 2026-10-23 (knowledge tests, `docs/assessments/README.md`). Student only; enrolment-checked; course order enforced server-side through course gates (403 with a reason code, logged as `KNOWLEDGE_TEST_GATE_BLOCKED`). Never returns keys, rubrics, objectives or scores.

| Method | Path                                               | @Roles  | Guards                  | Door       | Note                                                            |
| ------ | -------------------------------------------------- | ------- | ----------------------- | ---------- | --------------------------------------------------------------- |
| GET    | `/api/knowledge-tests/courses/:courseId/status`    | student | JwtAuthGuard,RolesGuard | **PUBLIC** | Which tests are available / locked (with reason) / submitted.   |
| POST   | `/api/knowledge-tests/courses/:courseId/assign-me` | student | JwtAuthGuard,RolesGuard | **PUBLIC** | Create the student's counterbalanced assignments.               |
| POST   | `/api/knowledge-tests/courses/:courseId/attempts`  | student | JwtAuthGuard,RolesGuard | **PUBLIC** | Start/resume an attempt if the gate allows; items without keys. |
| PATCH  | `/api/knowledge-tests/attempts/:attemptId`         | student | JwtAuthGuard,RolesGuard | **PUBLIC** | Autosave (≤ 32 KB).                                             |
| POST   | `/api/knowledge-tests/attempts/:attemptId/submit`  | student | JwtAuthGuard,RolesGuard | **PUBLIC** | Final submit; returns only `{ submitted: true }`.               |

### KnowledgeTestsAdminController (`knowledge-tests/knowledge-tests-admin.controller.ts`)

Staff only; never in the student bundle (`knowledge-tests-admin` is a forbidden string). Course owner or admin; staff named in `efa_rater_assignments` for the course may score written answers (not adjudicate, export or set up).

| Method | Path                                                                 | @Roles         | Guards                  | Door        | Note                                                   |
| ------ | -------------------------------------------------------------------- | -------------- | ----------------------- | ----------- | ------------------------------------------------------ |
| GET    | `/api/knowledge-tests-admin/courses/:courseId/setup`                 | teacher, admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Sessions found, gates, definitions.                    |
| PUT    | `/api/knowledge-tests-admin/courses/:courseId/setup`                 | teacher, admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Turn the tests on/off (places/removes 18 gates).       |
| GET    | `/api/knowledge-tests-admin/courses/:courseId/definitions`           | teacher, admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Definitions with keys and rubrics.                     |
| GET    | `/api/knowledge-tests-admin/courses/:courseId/written/next`          | teacher, admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Next blinded open answer for this rater.               |
| GET    | `/api/knowledge-tests-admin/courses/:courseId/written/disagreements` | teacher, admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Answers waiting for adjudication.                      |
| GET    | `/api/knowledge-tests-admin/courses/:courseId/inter-rater`           | teacher, admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Agreement and Cohen's κ per rubric dimension.          |
| GET    | `/api/knowledge-tests-admin/attempts/:attemptId/written`             | teacher, admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Open answers of one attempt, blinded.                  |
| GET    | `/api/knowledge-tests-admin/attempts/:attemptId/written/:slot`       | teacher, admin | JwtAuthGuard,RolesGuard | **PRIVATE** | One open answer, blinded.                              |
| POST   | `/api/knowledge-tests-admin/attempts/:attemptId/written/:slot/score` | teacher, admin | JwtAuthGuard,RolesGuard | **PRIVATE** | One rater's or the adjudicator's score.                |
| GET    | `/api/knowledge-tests-admin/courses/:courseId/:file.csv`             | teacher, admin | JwtAuthGuard,RolesGuard | **PRIVATE** | `assignments`, `attempts`, `responses`; pseudonymised. |

### PuzzlesController (`efa/puzzles.controller.ts`)

Added 2026-10-22 (EF assessment, `docs/EF_battery_v2/`). Student-only, neutral path and payloads: no construct names, scores or answer keys (blinding).

| Method | Path                                                       | @Roles  | Guards                  | Door       | Note                                            |
| ------ | ---------------------------------------------------------- | ------- | ----------------------- | ---------- | ----------------------------------------------- |
| GET    | `/api/puzzles/courses/:courseId/occasions/:occasion`       | student | JwtAuthGuard,RolesGuard | **PUBLIC** | Next step (+ notice text before consent).       |
| POST   | `/api/puzzles/courses/:courseId/occasions/:occasion/start` | student | JwtAuthGuard,RolesGuard | **PUBLIC** | Accept notice, device record, form allocation.  |
| GET    | `/api/puzzles/occasions/:occasionId/questionnaire?part=`   | student | JwtAuthGuard,RolesGuard | **PUBLIC** | Items + own saved answers.                      |
| PUT    | `/api/puzzles/occasions/:occasionId/answers/:itemCode`     | student | JwtAuthGuard,RolesGuard | **PUBLIC** | Autosave one answer.                            |
| POST   | `/api/puzzles/occasions/:occasionId/questionnaire/submit`  | student | JwtAuthGuard,RolesGuard | **PUBLIC** | Completes the questionnaire gate (before part). |
| POST   | `/api/puzzles/occasions/:occasionId/colour-check`          | student | JwtAuthGuard,RolesGuard | **PUBLIC** | Recorded once; failure skips the colour puzzle. |

### CourseGateController (`course-gates/course-gate.controller.ts`)

Added 2026-10-22 for generic course gates (EF assessment, `docs/EF_battery_v2/`). Students never call this controller: their checklist arrives with `GET /api/courses/:id` (neutral labels only). Course gates are also enforced, for students, inside `GET /api/courses/:id`, `GET /api/items/:id/download-url`, `/api/interactive-lessons/**`, `/api/prompt-lab/**`, `/api/learning-interventions/**` (content grounding) and `POST /api/nudges/evaluate` (403 `MODULE_LOCKED`).

| Method | Path                                                      | @Roles         | Guards                  | Door        | Note                                             |
| ------ | --------------------------------------------------------- | -------------- | ----------------------- | ----------- | ------------------------------------------------ |
| GET    | `/api/course-gates/courses/:courseId`                     | teacher, admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Gates of a course with completion counts.        |
| GET    | `/api/course-gates/courses/:courseId/students/:studentId` | teacher, admin | JwtAuthGuard,RolesGuard | **PRIVATE** | One student's lock state.                        |
| POST   | `/api/course-gates/:gateId/students/:studentId/unlock`    | teacher, admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Override with reason; audited (`GATE_OVERRIDE`). |

### EfaAdminController (`efa/efa-admin.controller.ts`)

Added 2026-10-22 (EF assessment Phases 6–7). Staff only; never in the student bundle (`efa-admin` is a forbidden string). Course owner or admin; staff named in `efa_rater_assignments` for the course may use the coding queue only (not disagreements, adjudication, re-score or exports).

| Method | Path                                                           | @Roles         | Guards                  | Door        | Note                                                                               |
| ------ | -------------------------------------------------------------- | -------------- | ----------------------- | ----------- | ---------------------------------------------------------------------------------- |
| GET    | `/api/efa-admin/courses/:courseId/settings`                    | teacher, admin | JwtAuthGuard,RolesGuard | **PRIVATE** | EF settings, gate placement, modules.                                              |
| PUT    | `/api/efa-admin/courses/:courseId/settings`                    | teacher, admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Save settings; creates/moves/removes the EF gates.                                 |
| GET    | `/api/efa-admin/courses/:courseId/progress`                    | teacher, admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Dashboard + administration log (names: staff door only).                           |
| POST   | `/api/efa-admin/runs/:runId/reset`                             | teacher, admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Reset one puzzle with reason; audited (`EF_TASK_RESET`).                           |
| POST   | `/api/efa-admin/occasions/:occasionId/reopen`                  | teacher, admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Reopen an expired occasion with reason; audited (`EF_TASK_RESET`, scope occasion). |
| GET    | `/api/efa-admin/courses/:courseId/raters`                      | teacher, admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Staff list + W4/W5 rater assignments.                                              |
| PUT    | `/api/efa-admin/courses/:courseId/raters`                      | teacher, admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Replace rater assignments.                                                         |
| POST   | `/api/efa-admin/courses/:courseId/rescore`                     | teacher, admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Recompute task scores for the current scoring version.                             |
| GET    | `/api/efa-admin/courses/:courseId/coding/summary`              | teacher, admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Per-task coding progress and Cohen's κ.                                            |
| GET    | `/api/efa-admin/courses/:courseId/coding/:task/queue`          | teacher, admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Blind rater queue (W4/W5).                                                         |
| GET    | `/api/efa-admin/courses/:courseId/coding/:task/disagreements`  | teacher, admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Both raters' codes; owner/admin only.                                              |
| POST   | `/api/efa-admin/courses/:courseId/coding/items/:trialId`       | teacher, admin | JwtAuthGuard,RolesGuard | **PRIVATE** | One rater's codes.                                                                 |
| POST   | `/api/efa-admin/courses/:courseId/coding/items/:trialId/final` | teacher, admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Adjudicated final codes; owner/admin only.                                         |
| GET    | `/api/efa-admin/courses/:courseId/export/:file.csv`            | teacher, admin | JwtAuthGuard,RolesGuard | **PRIVATE** | `trials`, `task-scores`, `questionnaire`, `occasions`, `coding`; pseudonymised.    |

### DialogueNotesController (`dialogue-notes/dialogue-notes.controller.ts`)

| Method | Path                                    | @Roles  | Guards                  | Door       | Note                      |
| ------ | --------------------------------------- | ------- | ----------------------- | ---------- | ------------------------- |
| POST   | `/api/dialogue-notes`                   | student | JwtAuthGuard,RolesGuard | **PUBLIC** | Explicit @Roles(student). |
| GET    | `/api/dialogue-notes`                   | student | JwtAuthGuard,RolesGuard | **PUBLIC** | Explicit @Roles(student). |
| PATCH  | `/api/dialogue-notes/:id`               | student | JwtAuthGuard,RolesGuard | **PUBLIC** | Explicit @Roles(student). |
| DELETE | `/api/dialogue-notes/:id`               | student | JwtAuthGuard,RolesGuard | **PUBLIC** | Explicit @Roles(student). |
| GET    | `/api/dialogue-notes/export/:sessionId` | student | JwtAuthGuard,RolesGuard | **PUBLIC** | Explicit @Roles(student). |

### DialogueController (`dialogue/dialogue.controller.ts`)

| Method | Path                                              | @Roles        | Guards                  | Door        | Note                            |
| ------ | ------------------------------------------------- | ------------- | ----------------------- | ----------- | ------------------------------- |
| GET    | `/api/dialogue/courses/:courseId/activity`        | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin). |
| POST   | `/api/dialogue/courses/:courseId/sessions`        | student       | JwtAuthGuard,RolesGuard | **PUBLIC**  | Explicit @Roles(student).       |
| GET    | `/api/dialogue/courses/:courseId/sessions`        | student       | JwtAuthGuard,RolesGuard | **PUBLIC**  | Explicit @Roles(student).       |
| GET    | `/api/dialogue/sessions/:sessionId`               | student       | JwtAuthGuard,RolesGuard | **PUBLIC**  | Explicit @Roles(student).       |
| PATCH  | `/api/dialogue/sessions/:sessionId`               | student       | JwtAuthGuard,RolesGuard | **PUBLIC**  | Explicit @Roles(student).       |
| DELETE | `/api/dialogue/sessions/:sessionId`               | student       | JwtAuthGuard,RolesGuard | **PUBLIC**  | Explicit @Roles(student).       |
| POST   | `/api/dialogue/sessions/:sessionId/messages`      | student       | JwtAuthGuard,RolesGuard | **PUBLIC**  | Explicit @Roles(student).       |
| GET    | `/api/dialogue/sessions/:sessionId/messages`      | student       | JwtAuthGuard,RolesGuard | **PUBLIC**  | Explicit @Roles(student).       |
| POST   | `/api/dialogue/courses/:courseId/studio`          | student       | JwtAuthGuard,RolesGuard | **PUBLIC**  | Explicit @Roles(student).       |
| GET    | `/api/dialogue/sessions/:sessionId/studio`        | student       | JwtAuthGuard,RolesGuard | **PUBLIC**  | Explicit @Roles(student).       |
| DELETE | `/api/dialogue/studio/:outputId`                  | student       | JwtAuthGuard,RolesGuard | **PUBLIC**  | Explicit @Roles(student).       |
| POST   | `/api/dialogue/sessions/:sessionId/interventions` | student       | JwtAuthGuard,RolesGuard | **PUBLIC**  | Explicit @Roles(student).       |
| GET    | `/api/dialogue/sessions/:sessionId/interventions` | student       | JwtAuthGuard,RolesGuard | **PUBLIC**  | Explicit @Roles(student).       |

### EnrollmentsController (`enrollments/enrollments.controller.ts`)

| Method | Path                                      | @Roles        | Guards                  | Door        | Note                            |
| ------ | ----------------------------------------- | ------------- | ----------------------- | ----------- | ------------------------------- |
| POST   | `/api/enrollments`                        | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin). |
| POST   | `/api/enrollments/self`                   | student       | JwtAuthGuard,RolesGuard | **PUBLIC**  | Explicit @Roles(student).       |
| POST   | `/api/enrollments/:courseId/drop`         | student       | JwtAuthGuard,RolesGuard | **PUBLIC**  | Explicit @Roles(student).       |
| GET    | `/api/enrollments`                        | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin). |
| GET    | `/api/enrollments/my`                     | student       | JwtAuthGuard,RolesGuard | **PUBLIC**  | Explicit @Roles(student).       |
| DELETE | `/api/enrollments/:id`                    | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin). |
| POST   | `/api/enrollments/:courseId/drop-student` | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin). |

### EvaluationController (`evaluation/evaluation.controller.ts`)

| Method | Path                                            | @Roles        | Guards                  | Door        | Note                            |
| ------ | ----------------------------------------------- | ------------- | ----------------------- | ----------- | ------------------------------- |
| GET    | `/api/courses/:courseId/evaluation/tree`        | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin). |
| POST   | `/api/courses/:courseId/evaluation/run`         | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin). |
| GET    | `/api/courses/:courseId/evaluation/runs`        | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin). |
| GET    | `/api/courses/:courseId/evaluation/runs/:runId` | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin). |
| POST   | `/api/courses/:courseId/evaluation/apply-fixes` | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin). |

### SeedController (`grading/seed.controller.ts`)

| Method | Path            | @Roles | Guards | Door        | Note                                                                                                   |
| ------ | --------------- | ------ | ------ | ----------- | ------------------------------------------------------------------------------------------------------ |
| POST   | `/api/dev/seed` | (none) | (none) | **PRIVATE** | Dev-only (NODE_ENV=development gate, fails closed). [HUMAN DECISION] exclude from production entirely. |

### HealthController (`health.controller.ts`)

| Method | Path          | @Roles | Guards | Door        | Note                                                                                         |
| ------ | ------------- | ------ | ------ | ----------- | -------------------------------------------------------------------------------------------- |
| GET    | `/api/health` | (none) | (none) | **PRIVATE** | [HUMAN DECISION] recommend PRIVATE (or public-but-minimal) — frontend /health page calls it. |

### JobsController (`jobs/jobs.controller.ts`)

| Method | Path                              | @Roles        | Guards                  | Door        | Note                            |
| ------ | --------------------------------- | ------------- | ----------------------- | ----------- | ------------------------------- |
| POST   | `/api/jobs/export-session`        | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin). |
| GET    | `/api/jobs/export-session/status` | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin). |

### LearningInterventionsController (`learning-interventions/learning-interventions.controller.ts`)

| Method | Path                                                                            | @Roles        | Guards                  | Door        | Note                                                                                                          |
| ------ | ------------------------------------------------------------------------------- | ------------- | ----------------------- | ----------- | ------------------------------------------------------------------------------------------------------------- |
| GET    | `/api/learning-interventions/prompt-config/:courseId`                           | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin).                                                                               |
| GET    | `/api/learning-interventions/prompt-config/:courseId/:interventionType`         | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin).                                                                               |
| PUT    | `/api/learning-interventions/prompt-config/:courseId/:interventionType`         | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin).                                                                               |
| DELETE | `/api/learning-interventions/prompt-config/:courseId/:interventionType`         | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin).                                                                               |
| PATCH  | `/api/learning-interventions/prompt-config/:courseId/PRACTICE_TESTING/defaults` | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin).                                                                               |
| POST   | `/api/learning-interventions/prompt-config/preview`                             | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin).                                                                               |
| POST   | `/api/learning-interventions/practice-testing/generate`                         | (none)        | JwtAuthGuard            | **PUBLIC**  | Student-facing intervention/chatbot routes (prompt-config ones are @Roles teacher and classified separately). |
| POST   | `/api/learning-interventions/practice-testing/:interventionId/submit`           | (none)        | JwtAuthGuard            | **PUBLIC**  | Student-facing intervention/chatbot routes (prompt-config ones are @Roles teacher and classified separately). |
| GET    | `/api/learning-interventions/practice-testing/:interventionId`                  | (none)        | JwtAuthGuard            | **PUBLIC**  | Student-facing intervention/chatbot routes (prompt-config ones are @Roles teacher and classified separately). |
| POST   | `/api/learning-interventions/interrogative-elaboration/generate`                | (none)        | JwtAuthGuard            | **PUBLIC**  | Student-facing intervention/chatbot routes (prompt-config ones are @Roles teacher and classified separately). |
| POST   | `/api/learning-interventions/interrogative-elaboration/:sessionId/ask`          | (none)        | JwtAuthGuard            | **PUBLIC**  | Student-facing intervention/chatbot routes (prompt-config ones are @Roles teacher and classified separately). |
| POST   | `/api/learning-interventions/interrogative-elaboration/:sessionId/complete`     | (none)        | JwtAuthGuard            | **PUBLIC**  | Student-facing intervention/chatbot routes (prompt-config ones are @Roles teacher and classified separately). |
| GET    | `/api/learning-interventions/interrogative-elaboration/:sessionId`              | (none)        | JwtAuthGuard            | **PUBLIC**  | Student-facing intervention/chatbot routes (prompt-config ones are @Roles teacher and classified separately). |
| POST   | `/api/learning-interventions/stepwise-learning/course-check`                    | (none)        | JwtAuthGuard            | **PUBLIC**  | Student-facing intervention/chatbot routes (prompt-config ones are @Roles teacher and classified separately). |
| POST   | `/api/learning-interventions/stepwise-learning/generate-code-question`          | (none)        | JwtAuthGuard            | **PUBLIC**  | Student-facing intervention/chatbot routes (prompt-config ones are @Roles teacher and classified separately). |
| POST   | `/api/learning-interventions/stepwise-learning/generate`                        | (none)        | JwtAuthGuard            | **PUBLIC**  | Student-facing intervention/chatbot routes (prompt-config ones are @Roles teacher and classified separately). |
| POST   | `/api/learning-interventions/stepwise-learning/:sessionId/check`                | (none)        | JwtAuthGuard            | **PUBLIC**  | Student-facing intervention/chatbot routes (prompt-config ones are @Roles teacher and classified separately). |
| PATCH  | `/api/learning-interventions/stepwise-learning/:sessionId/advance`              | (none)        | JwtAuthGuard            | **PUBLIC**  | Student-facing intervention/chatbot routes (prompt-config ones are @Roles teacher and classified separately). |
| GET    | `/api/learning-interventions/stepwise-learning/:sessionId`                      | (none)        | JwtAuthGuard            | **PUBLIC**  | Student-facing intervention/chatbot routes (prompt-config ones are @Roles teacher and classified separately). |
| POST   | `/api/learning-interventions/stepwise-learning/:sessionId/complete`             | (none)        | JwtAuthGuard            | **PUBLIC**  | Student-facing intervention/chatbot routes (prompt-config ones are @Roles teacher and classified separately). |
| POST   | `/api/learning-interventions/distributed-practice/generate`                     | (none)        | JwtAuthGuard            | **PUBLIC**  | Student-facing intervention/chatbot routes (prompt-config ones are @Roles teacher and classified separately). |
| GET    | `/api/learning-interventions/distributed-practice/due`                          | (none)        | JwtAuthGuard            | **PUBLIC**  | Student-facing intervention/chatbot routes (prompt-config ones are @Roles teacher and classified separately). |
| PATCH  | `/api/learning-interventions/distributed-practice/cards/:cardId/review`         | (none)        | JwtAuthGuard            | **PUBLIC**  | Student-facing intervention/chatbot routes (prompt-config ones are @Roles teacher and classified separately). |
| GET    | `/api/learning-interventions/distributed-practice/stats`                        | (none)        | JwtAuthGuard            | **PUBLIC**  | Student-facing intervention/chatbot routes (prompt-config ones are @Roles teacher and classified separately). |
| GET    | `/api/learning-interventions/distributed-practice/cards/:cardId/preview`        | (none)        | JwtAuthGuard            | **PUBLIC**  | Student-facing intervention/chatbot routes (prompt-config ones are @Roles teacher and classified separately). |
| DELETE | `/api/learning-interventions/distributed-practice/cards/:cardId`                | (none)        | JwtAuthGuard            | **PUBLIC**  | Student-facing intervention/chatbot routes (prompt-config ones are @Roles teacher and classified separately). |
| POST   | `/api/learning-interventions/saved-reviews`                                     | (none)        | JwtAuthGuard            | **PUBLIC**  | Student-facing intervention/chatbot routes (prompt-config ones are @Roles teacher and classified separately). |
| GET    | `/api/learning-interventions/saved-reviews`                                     | (none)        | JwtAuthGuard            | **PUBLIC**  | Student-facing intervention/chatbot routes (prompt-config ones are @Roles teacher and classified separately). |
| GET    | `/api/learning-interventions/saved-reviews/:id`                                 | (none)        | JwtAuthGuard            | **PUBLIC**  | Student-facing intervention/chatbot routes (prompt-config ones are @Roles teacher and classified separately). |
| PATCH  | `/api/learning-interventions/saved-reviews/:id`                                 | (none)        | JwtAuthGuard            | **PUBLIC**  | Student-facing intervention/chatbot routes (prompt-config ones are @Roles teacher and classified separately). |
| DELETE | `/api/learning-interventions/saved-reviews/:id`                                 | (none)        | JwtAuthGuard            | **PUBLIC**  | Student-facing intervention/chatbot routes (prompt-config ones are @Roles teacher and classified separately). |

### LlmModelsController (`llm/llm-models.controller.ts`)

| Method | Path              | @Roles        | Guards                  | Door        | Note                            |
| ------ | ----------------- | ------------- | ----------------------- | ----------- | ------------------------------- |
| GET    | `/api/llm/models` | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin). |

### LogsController (`logs/logs.controller.ts`)

| Method | Path                         | @Roles          | Guards                  | Door     | Note                    |
| ------ | ---------------------------- | --------------- | ----------------------- | -------- | ----------------------- |
| POST   | `/api/logs/cursor`           | student,teacher | JwtAuthGuard,RolesGuard | **BOTH** | Explicit shared @Roles. |
| POST   | `/api/logs/clicks`           | student,teacher | JwtAuthGuard,RolesGuard | **BOTH** | Explicit shared @Roles. |
| POST   | `/api/logs/scroll`           | student,teacher | JwtAuthGuard,RolesGuard | **BOTH** | Explicit shared @Roles. |
| POST   | `/api/logs/keystrokes`       | student,teacher | JwtAuthGuard,RolesGuard | **BOTH** | Explicit shared @Roles. |
| POST   | `/api/logs/visibility`       | student,teacher | JwtAuthGuard,RolesGuard | **BOTH** | Explicit shared @Roles. |
| POST   | `/api/logs/clipboard`        | student,teacher | JwtAuthGuard,RolesGuard | **BOTH** | Explicit shared @Roles. |
| POST   | `/api/logs/replay-snapshots` | student,teacher | JwtAuthGuard,RolesGuard | **BOTH** | Explicit shared @Roles. |
| POST   | `/api/logs/viewport`         | student,teacher | JwtAuthGuard,RolesGuard | **BOTH** | Explicit shared @Roles. |
| POST   | `/api/logs/performance`      | student,teacher | JwtAuthGuard,RolesGuard | **BOTH** | Explicit shared @Roles. |
| POST   | `/api/logs/errors`           | student,teacher | JwtAuthGuard,RolesGuard | **BOTH** | Explicit shared @Roles. |
| POST   | `/api/logs/sync-anchor`      | student,teacher | JwtAuthGuard,RolesGuard | **BOTH** | Explicit shared @Roles. |

### ItemsController (`modules/items.controller.ts`)

| Method | Path                                   | @Roles        | Guards                  | Door        | Note                            |
| ------ | -------------------------------------- | ------------- | ----------------------- | ----------- | ------------------------------- |
| POST   | `/api/modules/:moduleId/items`         | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin). |
| PATCH  | `/api/modules/:moduleId/items/:id`     | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin). |
| DELETE | `/api/modules/:moduleId/items/:id`     | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin). |
| POST   | `/api/modules/:moduleId/items/reorder` | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin). |

### ItemActionsController (`modules/items.controller.ts`)

| Method | Path                                          | @Roles        | Guards                  | Door        | Note                                                                 |
| ------ | --------------------------------------------- | ------------- | ----------------------- | ----------- | -------------------------------------------------------------------- |
| POST   | `/api/items/:id/upload-url`                   | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin).                                      |
| POST   | `/api/items/:id/upload-url/confirm`           | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin).                                      |
| GET    | `/api/items/:id/download-url`                 | (none)        | JwtAuthGuard,RolesGuard | **BOTH**    | Course PDF presigned download — the student PDF path (★ MinIO flow). |
| GET    | `/api/items/:id/versions`                     | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin).                                      |
| GET    | `/api/items/:id/versions/:versionId`          | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin).                                      |
| POST   | `/api/items/:id/versions/:versionId/rollback` | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin).                                      |

### ModulesController (`modules/modules.controller.ts`)

| Method | Path                                     | @Roles        | Guards                  | Door        | Note                            |
| ------ | ---------------------------------------- | ------------- | ----------------------- | ----------- | ------------------------------- |
| POST   | `/api/courses/:courseId/modules`         | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin). |
| PATCH  | `/api/courses/:courseId/modules/:id`     | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin). |
| DELETE | `/api/courses/:courseId/modules/:id`     | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin). |
| POST   | `/api/courses/:courseId/modules/reorder` | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin). |

### Openface3Controller (`openface3/openface3.controller.ts`)

| Method | Path                                               | @Roles        | Guards                  | Door        | Note                            |
| ------ | -------------------------------------------------- | ------------- | ----------------------- | ----------- | ------------------------------- |
| GET    | `/api/openface3/jobs/:id`                          | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin). |
| GET    | `/api/openface3/jobs`                              | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin). |
| GET    | `/api/openface3/jobs/stats`                        | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin). |
| POST   | `/api/openface3/jobs/:id/retry`                    | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin). |
| GET    | `/api/openface3/health`                            | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin). |
| GET    | `/api/openface3/dead-letter`                       | admin         | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin). |
| POST   | `/api/openface3/dead-letter/:jobId/requeue`        | admin         | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin). |
| GET    | `/api/openface3/frames`                            | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin). |
| GET    | `/api/openface3/frames/student/:studentId`         | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin). |
| GET    | `/api/openface3/frames/session/:sessionId/summary` | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin). |

### PageContentController (`page-content/page-content.controller.ts`)

| Method | Path                                        | @Roles        | Guards                  | Door        | Note                            |
| ------ | ------------------------------------------- | ------------- | ----------------------- | ----------- | ------------------------------- |
| POST   | `/api/admin/ai/suggest-prompt`              | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin). |
| POST   | `/api/admin/pages/:pageId/generate-content` | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin). |

### PreGenerationController (`pre-generation/pre-generation.controller.ts`)

| Method | Path                                             | @Roles                | Guards                  | Door        | Note                            |
| ------ | ------------------------------------------------ | --------------------- | ----------------------- | ----------- | ------------------------------- |
| GET    | `/api/pre-generation/config/:courseId`           | teacher,admin         | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin). |
| PATCH  | `/api/pre-generation/config/:courseId`           | teacher,admin         | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin). |
| GET    | `/api/pre-generation/match-document`             | teacher,admin,student | JwtAuthGuard,RolesGuard | **BOTH**    | Explicit shared @Roles.         |
| GET    | `/api/pre-generation/ready`                      | teacher,admin,student | JwtAuthGuard,RolesGuard | **BOTH**    | Explicit shared @Roles.         |
| GET    | `/api/pre-generation/status/:documentId`         | teacher,admin         | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin). |
| GET    | `/api/pre-generation/exercises`                  | teacher,admin         | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin). |
| GET    | `/api/pre-generation/cost/:courseId`             | teacher,admin         | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin). |
| POST   | `/api/pre-generation/regenerate`                 | teacher,admin         | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin). |
| GET    | `/api/pre-generation/module-items/list`          | teacher,admin         | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin). |
| POST   | `/api/pre-generation/module-items/:itemId/queue` | teacher,admin         | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin). |

### PupilSizeController (`pupil-size/pupil-size.controller.ts`)

| Method | Path                                                | @Roles          | Guards                  | Door        | Note                                                                                                              |
| ------ | --------------------------------------------------- | --------------- | ----------------------- | ----------- | ----------------------------------------------------------------------------------------------------------------- |
| GET    | `/api/pupil-size/config/:courseId`                  | teacher,student | JwtAuthGuard,RolesGuard | **BOTH**    | Explicit shared @Roles.                                                                                           |
| PATCH  | `/api/pupil-size/config/:courseId`                  | teacher         | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin).                                                                                   |
| POST   | `/api/pupil-size/logs`                              | student         | JwtAuthGuard,RolesGuard | **PUBLIC**  | Explicit @Roles(student).                                                                                         |
| GET    | `/api/pupil-size/logs/:studentId/:courseId`         | teacher         | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin).                                                                                   |
| GET    | `/api/pupil-size/logs/:studentId/:sessionId/export` | (none)          | JwtAuthGuard,RolesGuard | **PRIVATE** | ★ BUG: no @Roles — any authenticated user can export any student's biometric CSV. Teacher-intent; fix in Phase 4. |

### PyfeatController (`pyfeat/pyfeat.controller.ts`)

| Method | Path                                    | @Roles          | Guards                  | Door        | Note                            |
| ------ | --------------------------------------- | --------------- | ----------------------- | ----------- | ------------------------------- |
| GET    | `/api/pyfeat/config/:courseId`          | teacher,student | JwtAuthGuard,RolesGuard | **BOTH**    | Explicit shared @Roles.         |
| PATCH  | `/api/pyfeat/config/:courseId`          | teacher         | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin). |
| POST   | `/api/pyfeat/jobs`                      | teacher         | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin). |
| GET    | `/api/pyfeat/jobs/:studentId/:courseId` | teacher         | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin). |
| GET    | `/api/pyfeat/jobs/:jobId/results`       | teacher         | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin). |
| GET    | `/api/pyfeat/jobs/:jobId/export`        | teacher         | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin). |
| POST   | `/api/pyfeat/jobs/:jobId/retry`         | teacher         | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin). |

### QuestionGenerationController (`question-generation/question-generation.controller.ts`)

| Method | Path                                                                | @Roles        | Guards                  | Door        | Note                            |
| ------ | ------------------------------------------------------------------- | ------------- | ----------------------- | ----------- | ------------------------------- |
| GET    | `/api/question-generation/jobs/:jobId`                              | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin). |
| GET    | `/api/question-generation/jobs`                                     | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin). |
| PATCH  | `/api/question-generation/jobs/:jobId/questions/:index/review`      | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin). |
| POST   | `/api/question-generation/jobs/:jobId/approve-all`                  | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin). |
| POST   | `/api/question-generation/jobs/:jobId/regenerate`                   | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin). |
| POST   | `/api/question-generation/grade-open-ended`                         | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin). |
| GET    | `/api/question-generation/feedback-config/:courseId`                | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin). |
| GET    | `/api/question-generation/feedback-config/:courseId/:feedbackLevel` | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin). |
| PUT    | `/api/question-generation/feedback-config/:courseId/:feedbackLevel` | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin). |
| DELETE | `/api/question-generation/feedback-config/:courseId/:feedbackLevel` | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin). |
| GET    | `/api/question-generation/feedback-settings/:courseId`              | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin). |
| PUT    | `/api/question-generation/feedback-settings/:courseId`              | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin). |

### QuestionsController (`questions/questions.controller.ts`)

| Method | Path                              | @Roles        | Guards                  | Door        | Note                            |
| ------ | --------------------------------- | ------------- | ----------------------- | ----------- | ------------------------------- |
| POST   | `/api/questions`                  | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin). |
| GET    | `/api/questions`                  | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin). |
| GET    | `/api/questions/course/:courseId` | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin). |
| POST   | `/api/questions/bulk-import`      | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin). |
| POST   | `/api/questions/bulk-status`      | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin). |
| GET    | `/api/questions/:id`              | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin). |
| PATCH  | `/api/questions/:id`              | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin). |
| DELETE | `/api/questions/:id`              | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin). |
| POST   | `/api/questions/:id/duplicate`    | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin). |
| POST   | `/api/questions/:id/archive`      | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin). |

### RagController (`rag/rag.controller.ts`)

| Method | Path                                  | @Roles        | Guards                  | Door        | Note                                                                      |
| ------ | ------------------------------------- | ------------- | ----------------------- | ----------- | ------------------------------------------------------------------------- |
| GET    | `/api/courses/:courseId/documents`    | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin).                                           |
| DELETE | `/api/documents/:documentId`          | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin).                                           |
| POST   | `/api/documents/:documentId/rechunk`  | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin).                                           |
| POST   | `/api/courses/:courseId/rag/query`    | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin).                                           |
| POST   | `/api/courses/:courseId/rag/generate` | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin).                                           |
| GET    | `/api/courses/:courseId/drafts`       | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin).                                           |
| GET    | `/api/drafts/:draftId`                | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin).                                           |
| POST   | `/api/drafts/:draftId/approve`        | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin).                                           |
| POST   | `/api/drafts/:draftId/reject`         | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin).                                           |
| GET    | `/api/courses/:courseId/llm-logs`     | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin).                                           |
| GET    | `/api/llm-settings`                   | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin).                                           |
| POST   | `/api/llm-settings`                   | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin).                                           |
| DELETE | `/api/llm-settings`                   | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin).                                           |
| POST   | `/api/llm-settings/cohere`            | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin).                                           |
| DELETE | `/api/llm-settings/cohere`            | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin).                                           |
| GET    | `/api/llm-settings/daily-cap`         | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Teacher's own daily AI limit and today's spend.                           |
| PUT    | `/api/llm-settings/daily-cap`         | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Sets or clears the teacher's own daily AI limit.                          |
| GET    | `/api/ops/backup-status`              | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | When the server was last backed up (staff reminder banner). @PrivateDoor. |

### StudentAiBudgetController (`rag/student-ai-budget.controller.ts`)

| Method | Path                                         | @Roles        | Guards                  | Door        | Note                                                                    |
| ------ | -------------------------------------------- | ------------- | ----------------------- | ----------- | ----------------------------------------------------------------------- |
| GET    | `/api/ai-spending/students`                  | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Each student's total AI spending and allowance. @PrivateDoor.           |
| GET    | `/api/ai-spending/alerts`                    | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Open allowance alerts (50, 75, 90, 95, 100%). @PrivateDoor.             |
| PUT    | `/api/ai-spending/students/:studentId/limit` | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Sets one student's allowance; teacher's own courses only. @PrivateDoor. |
| POST   | `/api/ai-spending/alerts/:alertId/keep`      | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Answers an alert without raising the limit. @PrivateDoor.               |

### RecordingController (`recording/recording.controller.ts`)

| Method | Path                                           | @Roles          | Guards                  | Door        | Note                            |
| ------ | ---------------------------------------------- | --------------- | ----------------------- | ----------- | ------------------------------- |
| GET    | `/api/recording/config/:courseId`              | teacher,student | JwtAuthGuard,RolesGuard | **BOTH**    | Explicit shared @Roles.         |
| PATCH  | `/api/recording/config/:courseId`              | teacher         | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin). |
| POST   | `/api/recording/segments/initiate`             | student         | JwtAuthGuard,RolesGuard | **PUBLIC**  | Explicit @Roles(student).       |
| PATCH  | `/api/recording/segments/:segmentId/complete`  | student         | JwtAuthGuard,RolesGuard | **PUBLIC**  | Explicit @Roles(student).       |
| PATCH  | `/api/recording/segments/:segmentId/fail`      | student         | JwtAuthGuard,RolesGuard | **PUBLIC**  | Explicit @Roles(student).       |
| GET    | `/api/recording/segments/:segmentId/download`  | teacher         | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin). |
| GET    | `/api/recording/segments/:studentId/:courseId` | teacher         | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin). |
| GET    | `/api/recording/consent/:courseId`             | student         | JwtAuthGuard,RolesGuard | **PUBLIC**  | Explicit @Roles(student).       |
| POST   | `/api/recording/consent/:courseId`             | student         | JwtAuthGuard,RolesGuard | **PUBLIC**  | Explicit @Roles(student).       |

### ReplayAnnotationsController (`replay-annotations/replay-annotations.controller.ts`)

| Method | Path                                | @Roles        | Guards                  | Door        | Note                            |
| ------ | ----------------------------------- | ------------- | ----------------------- | ----------- | ------------------------------- |
| GET    | `/api/replay-annotations/codes`     | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin). |
| POST   | `/api/replay-annotations/codes`     | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin). |
| PATCH  | `/api/replay-annotations/codes/:id` | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin). |
| DELETE | `/api/replay-annotations/codes/:id` | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin). |
| GET    | `/api/replay-annotations`           | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin). |
| POST   | `/api/replay-annotations`           | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin). |
| PATCH  | `/api/replay-annotations/:id`       | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin). |
| DELETE | `/api/replay-annotations/:id`       | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin). |

### StudentRagController (`student-rag/student-rag.controller.ts`)

| Method | Path                                                                        | @Roles  | Guards                  | Door       | Note                      |
| ------ | --------------------------------------------------------------------------- | ------- | ----------------------- | ---------- | ------------------------- |
| GET    | `/api/student-rag/courses/:courseId/documents`                              | student | JwtAuthGuard,RolesGuard | **PUBLIC** | Explicit @Roles(student). |
| GET    | `/api/student-rag/courses/:courseId/documents/:documentId`                  | student | JwtAuthGuard,RolesGuard | **PUBLIC** | Explicit @Roles(student). |
| PATCH  | `/api/student-rag/courses/:courseId/documents/:documentId/toggle`           | student | JwtAuthGuard,RolesGuard | **PUBLIC** | Explicit @Roles(student). |
| DELETE | `/api/student-rag/courses/:courseId/documents/:documentId`                  | student | JwtAuthGuard,RolesGuard | **PUBLIC** | Explicit @Roles(student). |
| DELETE | `/api/student-rag/documents/:documentId`                                    | student | JwtAuthGuard,RolesGuard | **PUBLIC** | Explicit @Roles(student). |
| POST   | `/api/student-rag/documents/:documentId/reprocess`                          | student | JwtAuthGuard,RolesGuard | **PUBLIC** | Explicit @Roles(student). |
| GET    | `/api/student-rag/documents/:documentId/guide`                              | student | JwtAuthGuard,RolesGuard | **PUBLIC** | Explicit @Roles(student). |
| POST   | `/api/student-rag/courses/:courseId/documents/:documentId/regenerate-guide` | student | JwtAuthGuard,RolesGuard | **PUBLIC** | Explicit @Roles(student). |
| GET    | `/api/student-rag/courses/:courseId/documents/importable`                   | student | JwtAuthGuard,RolesGuard | **PUBLIC** | Explicit @Roles(student). |
| POST   | `/api/student-rag/courses/:courseId/documents/import`                       | student | JwtAuthGuard,RolesGuard | **PUBLIC** | Explicit @Roles(student). |
| GET    | `/api/student-rag/documents/:documentId/presign`                            | student | JwtAuthGuard,RolesGuard | **PUBLIC** | Explicit @Roles(student). |

### TextMiningController (`text-mining/text-mining.controller.ts`)

| Method | Path                                                                         | @Roles        | Guards                  | Door        | Note                            |
| ------ | ---------------------------------------------------------------------------- | ------------- | ----------------------- | ----------- | ------------------------------- |
| GET    | `/api/text-mining/constructs`                                                | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin). |
| GET    | `/api/text-mining/sessions/:sessionId/dashboard`                             | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin). |
| GET    | `/api/text-mining/activity-sessions/:activitySessionId/dashboard`            | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin). |
| GET    | `/api/text-mining/sessions/:sessionId/detections`                            | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin). |
| GET    | `/api/text-mining/activity-sessions/:activitySessionId/detections`           | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin). |
| GET    | `/api/text-mining/sessions/:sessionId/detections.csv`                        | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin). |
| GET    | `/api/text-mining/activity-sessions/:activitySessionId/detections.csv`       | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin). |
| GET    | `/api/text-mining/students/:studentId/dashboard`                             | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin). |
| GET    | `/api/text-mining/courses/:courseId/prompts`                                 | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin). |
| PUT    | `/api/text-mining/courses/:courseId/prompts`                                 | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin). |
| POST   | `/api/text-mining/courses/:courseId/prompts/reset`                           | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin). |
| GET    | `/api/text-mining/courses/:courseId/prompts/:constructKey/versions/:version` | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin). |
| POST   | `/api/text-mining/prompts/try`                                               | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin). |
| GET    | `/api/text-mining/teacher-settings`                                          | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin). |
| PUT    | `/api/text-mining/teacher-settings`                                          | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin). |
| POST   | `/api/text-mining/sessions/:sessionId/reprocess`                             | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin). |

### TopicsController (`topics/topics.controller.ts`)

| Method | Path              | @Roles        | Guards                  | Door        | Note                                                        |
| ------ | ----------------- | ------------- | ----------------------- | ----------- | ----------------------------------------------------------- |
| POST   | `/api/topics`     | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin).                             |
| GET    | `/api/topics`     | (none)        | JwtAuthGuard,RolesGuard | **BOTH**    | Read-only; used by student course view and teacher builder. |
| GET    | `/api/topics/:id` | (none)        | JwtAuthGuard,RolesGuard | **BOTH**    | Read-only; used by student course view and teacher builder. |
| PATCH  | `/api/topics/:id` | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin).                             |
| DELETE | `/api/topics/:id` | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin).                             |

### UserManagementController (`user-management/user-management.controller.ts`)

| Method | Path                                                         | @Roles        | Guards                  | Door        | Note                            |
| ------ | ------------------------------------------------------------ | ------------- | ----------------------- | ----------- | ------------------------------- |
| GET    | `/api/user-management/students`                              | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin). |
| GET    | `/api/user-management/students/export`                       | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin). |
| GET    | `/api/user-management/account-review/export`                 | admin         | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin). |
| GET    | `/api/user-management/students/:studentId`                   | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin). |
| POST   | `/api/user-management/students`                              | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin). |
| POST   | `/api/user-management/students/bulk`                         | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin). |
| POST   | `/api/user-management/students/:studentId/resend-invitation` | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin). |
| POST   | `/api/user-management/users/:userId/reset-password`          | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin). |
| POST   | `/api/user-management/users/:userId/deactivate`              | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin). |
| POST   | `/api/user-management/users/:userId/reactivate`              | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin). |
| POST   | `/api/user-management/users/:userId/reset-2fa`               | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin). |
| POST   | `/api/user-management/enrollments/bulk`                      | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin). |
| GET    | `/api/user-management/my-usage`                              | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin). |
| GET    | `/api/user-management/courses-overview`                      | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin). |
| GET    | `/api/user-management/usage-summary`                         | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin). |
| GET    | `/api/user-management/pricing`                               | teacher,admin | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin). |
| PUT    | `/api/user-management/pricing/:id`                           | admin         | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin). |

### VlmController (`vlm/vlm.controller.ts`)

| Method | Path                               | @Roles                | Guards                  | Door        | Note                            |
| ------ | ---------------------------------- | --------------------- | ----------------------- | ----------- | ------------------------------- |
| POST   | `/api/vlm/describe-page`           | student,teacher,admin | JwtAuthGuard,RolesGuard | **BOTH**    | Explicit shared @Roles.         |
| GET    | `/api/vlm/config/course/:courseId` | student,teacher,admin | JwtAuthGuard,RolesGuard | **BOTH**    | Explicit shared @Roles.         |
| GET    | `/api/vlm/config`                  | teacher,admin         | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin). |
| PATCH  | `/api/vlm/config`                  | teacher,admin         | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin). |

### WebgazerController (`webgazer/webgazer.controller.ts`)

| Method | Path                                              | @Roles          | Guards                  | Door        | Note                                                                                                              |
| ------ | ------------------------------------------------- | --------------- | ----------------------- | ----------- | ----------------------------------------------------------------------------------------------------------------- |
| GET    | `/api/webgazer/config/:courseId`                  | teacher,student | JwtAuthGuard,RolesGuard | **BOTH**    | Explicit shared @Roles.                                                                                           |
| PATCH  | `/api/webgazer/config/:courseId`                  | teacher         | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin).                                                                                   |
| POST   | `/api/webgazer/logs`                              | student         | JwtAuthGuard,RolesGuard | **PUBLIC**  | Explicit @Roles(student).                                                                                         |
| POST   | `/api/webgazer/calibration`                       | student         | JwtAuthGuard,RolesGuard | **PUBLIC**  | Explicit @Roles(student).                                                                                         |
| GET    | `/api/webgazer/logs/:studentId/:courseId`         | teacher         | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin).                                                                                   |
| GET    | `/api/webgazer/logs/:studentId/:sessionId/export` | (none)          | JwtAuthGuard,RolesGuard | **PRIVATE** | ★ BUG: no @Roles — any authenticated user can export any student's biometric CSV. Teacher-intent; fix in Phase 4. |
| GET    | `/api/webgazer/calibration/:studentId/:courseId`  | teacher         | JwtAuthGuard,RolesGuard | **PRIVATE** | Explicit @Roles(teacher/admin).                                                                                   |

## Corrections found while implementing (Phase 3/4)

The Phase 0 extractor skipped a handler whenever another decorator (`@Throttle`, `@UsePipes`, …) sat between the HTTP-method decorator and the method. A direct grep of every `@Get/@Post/@Patch/@Put/@Delete` finds **342** routes, not 332. The ten missing rows, classified by the same rules:

| Method | Path                                                  | @Roles        | Door       | nginx allowlist                                      | DoorGuard                   |
| ------ | ----------------------------------------------------- | ------------- | ---------- | ---------------------------------------------------- | --------------------------- |
| POST   | `/api/learning-interventions/chat`                    | (none)        | **PUBLIC** | allowed by the `/api/learning-interventions/` prefix | class-level `@PublicDoor()` |
| POST   | `/api/student-rag/courses/:courseId/documents`        | student       | **PUBLIC** | allowed by the `/api/student-rag/` prefix            | `@Roles('student')`         |
| POST   | `/api/courses/:courseId/documents`                    | teacher,admin | PRIVATE    | denied (two segments after `/courses`)               | staff-only `@Roles`         |
| POST   | `/api/admin/courses/:courseId/generate-structure`     | teacher,admin | PRIVATE    | denied (default)                                     | staff-only `@Roles`         |
| POST   | `/api/admin/courses/:courseId/apply-structure/:jobId` | teacher,admin | PRIVATE    | denied (default)                                     | staff-only `@Roles`         |
| POST   | `/api/admin/pages/generate-content-batch`             | teacher,admin | PRIVATE    | denied (default)                                     | staff-only `@Roles`         |
| POST   | `/api/openface3/backfill`                             | teacher       | PRIVATE    | denied (default)                                     | staff-only `@Roles`         |
| POST   | `/api/pre-generation/regenerate-course`               | teacher       | PRIVATE    | denied (only two exact GETs are allowed)             | staff-only `@Roles`         |
| POST   | `/api/question-generation/generate`                   | teacher,admin | PRIVATE    | denied (default)                                     | staff-only `@Roles`         |
| POST   | `/api/user-management/users/bulk-provision`           | teacher,admin | PRIVATE    | denied (default)                                     | staff-only `@Roles`         |

Neither layer needed a change for these — both already had the right answer because the nginx allowlist is prefix/pattern based and DoorGuard derives from `@Roles`. Totals become **342 routes — 90 PUBLIC / 47 BOTH / 205 PRIVATE**.

Decision applied in Phase 3/4: `POST /api/auth/register` is **PRIVATE** (students are provisioned by a teacher; nginx `= /api/auth/register { return 404; }`, `@PrivateDoor()` on the handler).

Phase 4 also made the log-export presigned URLs relative (`/s3/...`, signed against the internal MinIO endpoint, like `BlobService`) — under the two-door stack MinIO is not published, so the previous absolute `BLOB_STORAGE_PUBLIC_ENDPOINT` URLs would have been unreachable from the teacher's browser.

## Telemetry rate limit (Prompt B, P1, 2026-11-26)

No route changed door. The learner telemetry routes below skip the global per-IP limit (30 requests per minute, which a lab behind one NAT address would share) and use `TelemetryRateGuard` instead: 600 requests per minute **per signed-in user** (`TELEMETRY_RATE_PER_MIN`), checked after `JwtAuthGuard`. Over the limit they answer 429 with `Retry-After`; the browser keeps the rows in its persistent queue and retries with back-off.

- `POST /api/activity-log/batch`
- `POST /api/logs/*` (cursor, clicks, scroll, keystrokes, visibility, clipboard, replay-snapshots, viewport, performance, errors, sync-anchor)
- `POST /api/recording/segments/initiate`, `PATCH /api/recording/segments/:segmentId/complete`, `PATCH /api/recording/segments/:segmentId/fail`
- `POST /api/webgazer/logs`, `POST /api/pupil-size/logs`

The six stream routes (cursor, clicks, scroll, keystrokes, visibility, clipboard) now also refuse a body whose `userId` is not the signed-in user (403).

## Learner prompt switches (Prompt B, P5d, 2026-11-26)

`CourseFlagsController` (`course-flags/course-flags.controller.ts`). Allowlist: `location ~ ^/api/course-flags/[^/]+$` (GET only).

| Method | Path                                  | Roles            | Guards                  | Door       | Notes                                                                 |
| ------ | ------------------------------------- | ---------------- | ----------------------- | ---------- | --------------------------------------------------------------------- |
| GET    | `/api/course-flags/:courseId`         | student, teacher | JwtAuthGuard,RolesGuard | **PUBLIC** | Which learner prompts are on. Student: enrolled; teacher: own course. |
| PATCH  | `/api/course-flags/:courseId`         | teacher          | JwtAuthGuard,RolesGuard | private    | Switch one prompt on or off (append-only history).                    |
| GET    | `/api/course-flags/:courseId/history` | teacher          | JwtAuthGuard,RolesGuard | private    | When each prompt was switched.                                        |

## Announcements (2026-11-26)

`AnnouncementsController` (`announcements/announcements.controller.ts`). Allowlist: `location = /api/announcements/active` (GET), `location ~ ^/api/announcements/[^/]+/ack$` (POST).

| Method | Path                         | Roles          | Guards                  | Door       | Notes                                                                       |
| ------ | ---------------------------- | -------------- | ----------------------- | ---------- | --------------------------------------------------------------------------- |
| GET    | `/api/announcements/active`  | student        | JwtAuthGuard,RolesGuard | **PUBLIC** | Notices for the student's courses and everyone, with their acknowledgement. |
| POST   | `/api/announcements/:id/ack` | student        | JwtAuthGuard,RolesGuard | **PUBLIC** | Acknowledge a notice (idempotent).                                          |
| GET    | `/api/announcements`         | teacher, admin | JwtAuthGuard,RolesGuard | private    | Own notices (admin: all) with acknowledgement counts.                       |
| POST   | `/api/announcements`         | teacher, admin | JwtAuthGuard,RolesGuard | private    | Teacher: own courses only; admin: also every student.                       |
| PATCH  | `/api/announcements/:id`     | teacher, admin | JwtAuthGuard,RolesGuard | private    | Edit own notice.                                                            |
| DELETE | `/api/announcements/:id`     | teacher, admin | JwtAuthGuard,RolesGuard | private    | Archive (kept, hidden).                                                     |

## Capture health (Prompt B, P6, 2026-11-26)

`LearningEventsController`: `GET /api/learning-events/sessions/:sessionId/capture-health`, `GET /api/learning-events/courses/:courseId/capture-health`, `GET /api/learning-events/courses/:courseId/capture-health.csv`. Roles teacher, admin (class-level); **private** door, not allowlisted. Teacher: own course only.

## KC-tagged battery (2026-11-26, `docs/assessment/IMPLEMENTATION_PLAN.md`)

`BatteryController` (`battery/battery.controller.ts`). Student only, enrolment-checked, occasions enforced on the server (course gates for PRE and POST_IMMEDIATE, the day 7 to 14 window for R_DELAYED and T_NEAR); refusals are 403 with a reason code, logged as `BATTERY_GATE_BLOCKED`. Never returns keys, rationales, rubrics, KC codes, scores or feedback. Allowlist: `location ^~ /api/battery/`; `location ^~ /api/battery-admin/` returns 404 (staff routes, Phases 4 and 5).

| Method | Path                                           | Roles   | Guards                  | Door       | Notes                                                                    |
| ------ | ---------------------------------------------- | ------- | ----------------------- | ---------- | ------------------------------------------------------------------------ |
| GET    | `/api/battery/lock`                            | student | JwtAuthGuard,RolesGuard | **PUBLIC** | Whether an occasion is open (the app pauses help and course pages).      |
| GET    | `/api/battery/courses/:courseId/status`        | student | JwtAuthGuard,RolesGuard | **PUBLIC** | Each occasion: available, locked (with reason), window dates, submitted. |
| POST   | `/api/battery/courses/:courseId/attempts`      | student | JwtAuthGuard,RolesGuard | **PUBLIC** | Start or resume; stores the delivery first; items without keys.          |
| PATCH  | `/api/battery/attempts/:attemptId/responses`   | student | JwtAuthGuard,RolesGuard | **PUBLIC** | Autosave answers, "haven't learned", confidence, timing.                 |
| POST   | `/api/battery/attempts/:attemptId/declaration` | student | JwtAuthGuard,RolesGuard | **PUBLIC** | "Did you use notes or any AI tool?"                                      |
| POST   | `/api/battery/attempts/:attemptId/submit`      | student | JwtAuthGuard,RolesGuard | **PUBLIC** | Final; returns only `{ submitted: true }`.                               |

**Assessment lock.** While a student has an open attempt, `BatteryLockGuard` (on `LearningInterventionsController`, `PromptLabController`, `NudgeController`) and `CourseGateService` (module, item and content checks: lessons, items, study notes, chat context) answer 403 `BATTERY_LOCKED`, logged as `BATTERY_LOCK_BLOCKED`. Doors are unchanged.

`BatteryAdminController` (`battery/battery-admin.controller.ts`, Phases 4 and 5). Staff only; **private** door (not allowlisted; `/api/battery-admin/` returns 404 on the student door). Course owner or admin; staff named as raters for the course (`efa_rater_assignments`) may rate only (not adjudicate, see agreement or export).

| Method | Path                                                    | Roles          | Guards                  | Door    | Notes                                                                                                                                        |
| ------ | ------------------------------------------------------- | -------------- | ----------------------- | ------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| GET    | `/api/battery-admin/courses/:courseId/rating/next`      | teacher, admin | JwtAuthGuard,RolesGuard | private | Next blinded FIX response for this rater (no learner, occasion, form).                                                                       |
| GET    | `/api/battery-admin/rating/:responseId`                 | teacher, admin | JwtAuthGuard,RolesGuard | private | One blinded response, to correct a score.                                                                                                    |
| POST   | `/api/battery-admin/rating/:responseId`                 | teacher, admin | JwtAuthGuard,RolesGuard | private | 0–3 score (a correction is a new row; history kept).                                                                                         |
| GET    | `/api/battery-admin/courses/:courseId/adjudication`     | teacher, admin | JwtAuthGuard,RolesGuard | private | Two raters more than 1 point apart.                                                                                                          |
| POST   | `/api/battery-admin/adjudication/:responseId`           | teacher, admin | JwtAuthGuard,RolesGuard | private | Adjudicator's 0–3 score (not one of the two raters).                                                                                         |
| GET    | `/api/battery-admin/courses/:courseId/agreement`        | teacher, admin | JwtAuthGuard,RolesGuard | private | Exact / within-1 agreement and quadratic κ, overall and per item.                                                                            |
| GET    | `/api/battery-admin/courses/:courseId/export/:file.csv` | teacher, admin | JwtAuthGuard,RolesGuard | private | Phase 5: `responses`, `assignments`, `evidence`, `qmatrix`, `kcmap`, `edges`; pseudonymised, research-consent filtered; owner or admin only. |

## Collaborative project course (2026-12-03, `docs/collab/DESIGN.md`)

`CollabController` (`collab/collab.controller.ts`). Every route sits behind `CollabEnabledGuard`: **404 unless `COLLAB_ENABLED=true`** (default false). Course routes also need `CollabAccessGuard`: the course must have an enabled `collab_course_config` row (else 404), students an ACTIVE enrolment, teachers their own course, admins any. Allowlist: `location ^~ /api/collab/`; `location ^~ /api/collab/admin/` returns 404 on the student door (staff routes, from Prompt 3).

| Method | Path                                    | Roles                   | Guards                                                          | Door       | Notes                                                              |
| ------ | --------------------------------------- | ----------------------- | --------------------------------------------------------------- | ---------- | ------------------------------------------------------------------ |
| GET    | `/api/collab/health`                    | none                    | CollabEnabledGuard                                              | **PUBLIC** | `{ enabled: true }`; 404 when off (the web reads that as off).     |
| GET    | `/api/collab/courses/:courseId/context` | student, teacher, admin | CollabEnabledGuard, JwtAuthGuard, RolesGuard, CollabAccessGuard | **PUBLIC** | `{ courseId, collab: true }`; 404 for a course that is not collab. |

Added in Prompt 3 (2026-12-03):

| Method | Path                                         | Roles                   | Guards                                                          | Door       | Notes                                                                                                 |
| ------ | -------------------------------------------- | ----------------------- | --------------------------------------------------------------- | ---------- | ----------------------------------------------------------------------------------------------------- |
| GET    | `/api/collab/courses/:courseId/home`         | student, teacher, admin | CollabEnabledGuard, JwtAuthGuard, RolesGuard, CollabAccessGuard | **PUBLIC** | Brief, milestones, resources and the student's group (null while not in one).                         |
| GET    | `/api/collab/resources/:resourceId/download` | student, teacher, admin | CollabEnabledGuard, JwtAuthGuard, RolesGuard                    | **PUBLIC** | 5-minute presigned link; students only while in a group of that project, staff only for their course. |

`CollabAdminController` (`collab/collab-admin.controller.ts`): staff only, **private** door (`/api/collab/admin/` returns 404 on the student door). Class guards `CollabEnabledGuard, JwtAuthGuard, RolesGuard` with `@Roles('teacher', 'admin')`; every route except `POST courses` also has `CollabStaffGuard` (course found from the course, project, group, milestone or resource id; 404 unless an enabled collab course; teachers their own course, admins any).

| Method | Path                                                | Notes                                                                                                   |
| ------ | --------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| POST   | `/api/collab/admin/courses`                         | New course (DRAFT) marked collab.                                                                       |
| GET    | `/api/collab/admin/courses/:courseId`               | Overview: switches, projects, milestones, resources, groups with membership history, enrolled students. |
| PATCH  | `/api/collab/admin/courses/:courseId/flags`         | `collab_*` switch (rows in `course_feature_flags`).                                                     |
| POST   | `/api/collab/admin/courses/:courseId/projects`      | New project.                                                                                            |
| PATCH  | `/api/collab/admin/projects/:projectId`             | Title, topic, brief (HTML), archive.                                                                    |
| POST   | `/api/collab/admin/projects/:projectId/milestones`  | New milestone.                                                                                          |
| PATCH  | `/api/collab/admin/milestones/:milestoneId`         | Title, description, due date, archive.                                                                  |
| POST   | `/api/collab/admin/projects/:projectId/resources`   | File upload (type check, ClamAV, MinIO); throttled 20 per 10 min.                                       |
| POST   | `/api/collab/admin/projects/:projectId/links`       | Link resource (http or https only).                                                                     |
| DELETE | `/api/collab/admin/resources/:resourceId`           | Archive (row kept).                                                                                     |
| GET    | `/api/collab/admin/resources/:resourceId/download`  | Presigned link for staff.                                                                               |
| POST   | `/api/collab/admin/projects/:projectId/groups`      | New group.                                                                                              |
| PATCH  | `/api/collab/admin/groups/:groupId`                 | Rename, archive.                                                                                        |
| POST   | `/api/collab/admin/groups/:groupId/members`         | Add or move an enrolled student (closes the open membership elsewhere in the project).                  |
| DELETE | `/api/collab/admin/groups/:groupId/members/:userId` | Close the membership (`left_at`); never deleted.                                                        |

Added in Prompt 4 (2026-12-03): `CollabDocsController` (`collab/collab-docs.controller.ts`), class guards `CollabEnabledGuard, JwtAuthGuard, RolesGuard`, `@Roles('student', 'teacher', 'admin')`; access checked in `CollabDocsService` (students: current group member and enrolled, read and write; course teacher and admins: read only).

| Method | Path                                                     | Door       | Notes                                                                                                                                                                                |
| ------ | -------------------------------------------------------- | ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| GET    | `/api/collab/groups/:groupId/documents`                  | **PUBLIC** | Documents of the group plus `access` (write or read).                                                                                                                                |
| POST   | `/api/collab/groups/:groupId/documents`                  | **PUBLIC** | New document (students who are members only).                                                                                                                                        |
| POST   | `/api/collab/documents/:documentId/ticket`               | **PUBLIC** | 5-minute HS256 ticket for apps/collab (`COLLAB_TICKET_SECRET`); staff tickets are read-only and refused on the public door; 503 when the secret is not set; throttled 60 per minute. |
| GET    | `/api/collab/documents/:documentId/state`                | **PUBLIC** | Latest snapshot merged with later updates (read-only fallback when apps/collab is down).                                                                                             |
| GET    | `/api/collab/documents/:documentId/versions`             | **PUBLIC** | Snapshot list.                                                                                                                                                                       |
| GET    | `/api/collab/documents/:documentId/versions/:snapshotId` | **PUBLIC** | One snapshot's state.                                                                                                                                                                |
| GET    | `/api/collab/documents/:documentId/authors`              | **PUBLIC** | Yjs client id to member name.                                                                                                                                                        |

Added in Prompt 5 (2026-12-03), same controller and access rules:

| Method | Path                                         | Door       | Notes                                                                                                                                                    |
| ------ | -------------------------------------------- | ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GET    | `/api/collab/groups/:groupId/workspace`      | **PUBLIC** | Course, group members, brief, milestones and resources for the workspace, plus `access`.                                                                 |
| POST   | `/api/collab/groups/:groupId/submissions`    | **PUBLIC** | `@Roles('student')`, members only; freezes the document as a `submission` snapshot plus an append-only `collab_submission` row; throttled 20 per minute. |
| GET    | `/api/collab/groups/:groupId/submissions`    | **PUBLIC** | Submissions of the group.                                                                                                                                |
| GET    | `/api/collab/submissions/:submissionId/html` | **PUBLIC** | Standalone HTML file of the frozen version; `attachment`, `nosniff`, CSP `default-src 'none'`; all text escaped, only http, https and mailto links kept. |
| GET    | `/api/collab/resources/:resourceId/preview`  | **PUBLIC** | First 50 rows of a CSV or XLSX dataset (same access check as download; files over 10 MB refused).                                                        |
| GET    | `/api/collab/resources/:resourceId/table`    | **PUBLIC** | The same dataset as a table of up to 5,000 rows and 100 columns, for "Open as a group spreadsheet" (same access check; 10 per minute). Added 2026-12-04. |

Staff only, `CollabAdminController`: `GET /api/collab/admin/courses/:courseId/groups-overview` (each group with members, documents and latest submissions; **private** door).

Added in Prompt 6 (2026-12-03): `CollabChatController` (`collab/collab-chat.controller.ts`), same class guards and access rules as `CollabDocsController` (students of the group write; course teacher and admins read only). Writes are `@Roles('student')`.

| Method | Path                                             | Door       | Notes                                                                                                                                                     |
| ------ | ------------------------------------------------ | ---------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| POST   | `/api/collab/groups/:groupId/rt-ticket`          | **PUBLIC** | 5-minute ticket for the group's `/collab/rt` room (room `group:<id>`, display name); staff read-only and refused on the public door; 60 per minute.       |
| GET    | `/api/collab/groups/:groupId/messages`           | **PUBLIC** | Chat history by page (`before` = message seq), unread count; 120 per minute.                                                                              |
| POST   | `/api/collab/groups/:groupId/messages`           | **PUBLIC** | Send (client id deduplicates); replies, mentions of current members, own attachments; 30 per minute.                                                      |
| GET    | `/api/collab/messages/:messageId`                | **PUBLIC** | One message (used when a live event was too large to carry it); 240 per minute.                                                                           |
| PATCH  | `/api/collab/messages/:messageId`                | **PUBLIC** | Edit own message (first version kept in `original_body`).                                                                                                 |
| DELETE | `/api/collab/messages/:messageId`                | **PUBLIC** | Soft delete own message (text kept; shown as "message deleted").                                                                                          |
| POST   | `/api/collab/messages/:messageId/reactions`      | **PUBLIC** | Toggle one of six reactions.                                                                                                                              |
| POST   | `/api/collab/groups/:groupId/read`               | **PUBLIC** | Last message seen (unread counts).                                                                                                                        |
| POST   | `/api/collab/groups/:groupId/attachments`        | **PUBLIC** | Upload: size limit from course config, extension + MIME + magic bytes, HEIC refused, ClamAV failing closed, image metadata removed, MinIO; 20 per 10 min. |
| GET    | `/api/collab/groups/:groupId/attachments`        | **PUBLIC** | Group attachments (`?pinned=true` for the resources list).                                                                                                |
| GET    | `/api/collab/attachments/:attachmentId/download` | **PUBLIC** | 5-minute presigned link after the membership check; 410 once removed; 300 per minute.                                                                     |
| POST   | `/api/collab/attachments/:attachmentId/pin`      | **PUBLIC** | Pin to or unpin from the group's resources.                                                                                                               |
| GET    | `/api/collab/documents/:documentId/comments`     | **PUBLIC** | Comment threads with anchors (Yjs relative positions, base64) and replies.                                                                                |
| POST   | `/api/collab/documents/:documentId/comments`     | **PUBLIC** | New thread on selected text, optional sentence starter.                                                                                                   |
| POST   | `/api/collab/comment-threads/:threadId/replies`  | **PUBLIC** | Reply.                                                                                                                                                    |
| POST   | `/api/collab/comment-threads/:threadId/resolve`  | **PUBLIC** | Resolve or reopen.                                                                                                                                        |

Staff only, `CollabAdminController` (**private** door): `POST /api/collab/admin/groups/:groupId/messages/:messageId/remove` and `POST /api/collab/admin/groups/:groupId/attachments/:attachmentId/remove` (on request, with a reason: text erased or stored file deleted, row kept, `COLLAB_CONTENT_REMOVED` security event).

Added in Prompt 7 (2026-12-03): `CollabAiController` (`collab/collab-ai.controller.ts`), same class guards, `@Roles('student')`: every route works on the caller's own conversation, so a teammate can never read another member's chat.

| Method | Path                                         | Door       | Notes                                                                                                                                  |
| ------ | -------------------------------------------- | ---------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| GET    | `/api/collab/groups/:groupId/ai`             | **PUBLIC** | The caller's own conversation and today's cap; 60 per minute.                                                                          |
| POST   | `/api/collab/groups/:groupId/ai/messages`    | **PUBLIC** | Ask: grounded in the brief, the open document and opened resources of the group; course teacher's key; daily cap (429); 10 per minute. |
| POST   | `/api/collab/ai/links`                       | **PUBLIC** | Record an insert into a group document or a share to the caller's own chat message; another member's reply answers 404.                |
| POST   | `/api/collab/groups/:groupId/ai/paste-match` | **PUBLIC** | Pasted text matched against the caller's own replies only; creates a `paste_match` link; the text itself is not stored.                |

Staff only, `CollabAdminController` (**private** door): `GET /api/collab/admin/groups/:groupId/ai-conversations` (every member's conversation, read only) and `PATCH /api/collab/admin/courses/:courseId/settings` (`aiDailyCap`; since Prompt 9 also `webcamKbps` 400 or 800 and `snapshotMode` default or lean).

Added in Prompt 8 (2026-12-03): `CollabPasteController` (`collab/collab-paste.controller.ts`), same class guards; writes `@Roles('student')`, reads also staff (read only).

| Method | Path                                       | Door       | Notes                                                                                                                      |
| ------ | ------------------------------------------ | ---------- | -------------------------------------------------------------------------------------------------------------------------- |
| POST   | `/api/collab/groups/:groupId/pastes`       | **PUBLIC** | Record a paste (text, clipboard HTML, GALS marker, range anchors); the source is worked out on the server; 120 per minute. |
| GET    | `/api/collab/documents/:documentId/pastes` | **PUBLIC** | Paste sources of a document (the chips).                                                                                   |
| PATCH  | `/api/collab/pastes/:pasteId/source`       | **PUBLIC** | "Add source" for an unknown paste; only the person who pasted it.                                                          |
| GET    | `/api/collab/groups/:groupId/sources`      | **PUBLIC** | The Sources panel: sources grouped by website, who used them and where.                                                    |
| POST   | `/api/collab/groups/:groupId/sources`      | **PUBLIC** | A source added by hand.                                                                                                    |
| POST   | `/api/collab/copy-events`                  | **PUBLIC** | Stub for the optional browser extension (Prompt 14): page address and copied text; only a hash of the text is stored.      |

Added in Prompt 9 (2026-12-04): two routes on `CollabController` (`collab/collab.controller.ts`), class guard `CollabEnabledGuard`.

| Method | Path                                       | Roles                   | Guards                                      | Door       | Notes                                                                                             |
| ------ | ------------------------------------------ | ----------------------- | ------------------------------------------- | ---------- | ------------------------------------------------------------------------------------------------- |
| GET    | `/api/collab/courses/:courseId/capture`    | student, teacher, admin | JwtAuthGuard, RolesGuard, CollabAccessGuard | **PUBLIC** | Workspace capture settings: `webcamKbps` (null = 800) and `snapshotMode` ('default' or 'lean').   |
| POST   | `/api/collab/groups/:groupId/session-link` | student                 | JwtAuthGuard, RolesGuard                    | **PUBLIC** | Joins the caller's own session to the group (`collab_session_link`), members only; 30 per minute. |

Added in Prompt 10 (2026-12-04): six student routes on `CollabProbesController` (`collab/collab-probes.controller.ts`, class guards `CollabEnabledGuard`, `JwtAuthGuard`, `RolesGuard`; membership checked in `CollabProbesService` through `groupAccess`) and one staff route on `CollabAdminController`.

| Method | Path                                             | Roles                   | Door        | Notes                                                                                                                                                                                                   |
| ------ | ------------------------------------------------ | ----------------------- | ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GET    | `/api/collab/groups/:groupId/prompts`            | student, teacher, admin | **PUBLIC**  | This week's group goal; for students which pop-ups are due (meeting log, pending peer ratings). Never scores.                                                                                           |
| POST   | `/api/collab/groups/:groupId/goal/ask`           | student                 | **PUBLIC**  | Claims the weekly goal question (one member at a time, held 30 min); 20 per minute.                                                                                                                     |
| POST   | `/api/collab/groups/:groupId/goal`               | student                 | **PUBLIC**  | Sets the weekly goal; pushed to the group as `probes:update`; 10 per minute.                                                                                                                            |
| POST   | `/api/collab/groups/:groupId/meeting-log`        | student                 | **PUBLIC**  | Meeting outside GALS, one row per member and session (details update it); 20 per minute.                                                                                                                |
| POST   | `/api/collab/groups/:groupId/reflection`         | student                 | **PUBLIC**  | Milestone reflection after a submission; 10 per minute.                                                                                                                                                 |
| POST   | `/api/collab/groups/:groupId/peer-ratings`       | student                 | **PUBLIC**  | Peer and self ratings for an open milestone, every current member once; 10 per minute.                                                                                                                  |
| GET    | `/api/collab/admin/groups/:groupId/self-reports` | teacher, admin          | **PRIVATE** | Goals, meeting logs, reflections and peer ratings with names (`CollabStaffGuard`).                                                                                                                      |
| GET    | `/api/collab/admin/groups/:groupId/dashboard`    | teacher, admin          | **PRIVATE** | Group dashboard with names: contribution, thinking process (AI questions and replies, chat, comments, goals, reflections), action counts, action sequences (`CollabStaffGuard`; `from`, `to` optional). |

The realtime room also carries `documents:update` (a teammate created a document) and `probes:update` (the weekly goal changed) since 2026-12-04.

**WebSocket paths (apps/collab, port 4100).** Not on the API's `/socket.io`: nginx `snippets/collab.conf` proxies `location ^~ /collab/` on both doors, with upgrade headers, 3600 s timeouts and `X-GALS-Door`; it answers 404 when the collab container is absent.

| Path                              | Service               | Purpose                                           | Door                                                    | Auth                                       |
| --------------------------------- | --------------------- | ------------------------------------------------- | ------------------------------------------------------- | ------------------------------------------ |
| `/collab/doc`                     | Hocuspocus (Prompt 4) | Shared documents                                  | **PUBLIC** (students); private door read-only for staff | Collab ticket from the API (DESIGN.md D10) |
| `/collab/rt`                      | Socket.IO (Prompt 6)  | Live chat events, typing, presence                | **PUBLIC** (students); private door read-only for staff | Collab ticket from the API                 |
| `/collab/health`, `/collab/ready` | apps/collab           | Liveness, readiness (503 while the switch is off) | both                                                    | none                                       |

Since Prompt 4, `/collab/doc` is live (Hocuspocus 4, tickets verified in apps/collab); since Prompt 6, `/collab/rt` is live (Socket.IO, group-room tickets; WebSocket with HTTP long-polling fallback, both under `/collab/rt/`). Chat writes go through the REST routes above and reach `/collab/rt` through Postgres NOTIFY (DESIGN.md D13). `pnpm check:two-door` runs `scripts/two-door/check-collab-paths.mjs` for this wiring (the route-coverage check sees HTTP controllers only).
