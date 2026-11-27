# KC-tagged pre/post battery: implementation plan (Phase 0)

Branch `assessment-battery-v0` · 2026-11-26 · draft v0, pending SME review and pilot

This plan maps what GALS has today to what the battery needs. It proposes the data model, modules, routes, UI and tests, and lists conflicts and decisions. No schema or feature code has been written. Phases 1 to 6 start only after approval.

Inputs read in full:
- `docs/assessments/improved_KT/GALS Prompting course — KC map & Q-matrix outline (draft v0 — pending SME review and pilot).xlsx` (the prompt's `KC_map_v0.xlsx`)
- `docs/assessments/improved_KT/GALS Prompting course — pre post assessment design (draft v0).md` (the prompt's `assessment_design_v0.md`)
- the schema, the knowledge-tests, interactive-lesson, activity-log, logs, learning-events, assessments/questions/attempts and course-gates modules
- `docs/two-door/api-classification.md`, `deploy/nginx/snippets/public-api-allowlist.conf`
- `docs/assessment/PROMPT_claude_code_assessments.md` (how the live knowledge tests were specified)

## 0. Before anything else: deviations from the prompt

| Prompt says | Found | What I did / propose |
| --- | --- | --- |
| Base branch `course-prompting` | Local `course-prompting` (094758b, 22 Oct) is 60 commits behind `course-prompting-kt`, which is what runs on lithium (8da2501) and contains all of it | Branched `assessment-battery-v0` from `course-prompting-kt`. Branching from `course-prompting` would drop the knowledge tests, capture work and announcements now in production. |
| Known uncommitted changes (trust proxy, user management, PATCH pipe, 2FA UI) | None. They were committed in 094758b. The working tree has only untracked files (security_check/, docs/EF_battery_v2/pdf/, docs/Patching/, e2e/agents-tmp/, the improved_KT folder) | Left untouched, not committed. |
| Inputs at `docs/assessment/KC_map_v0.xlsx` and `docs/assessment/assessment_design_v0.md` | Same content under the long names in `docs/assessments/improved_KT/` | Phase 1 copies them to the short names, records their sha256 in the import report and imports from there. |
| "OUT docs if present" | No OUT_05 / OUT_09 in the repo | Plan relies on the design doc's summary of them. |
| Reuse KnowledgeComponent, KcEvidence, UserMastery, ProposedKC, KcEdge, KcContentMapping, KnowledgeVersion | **All dropped** on 2026-09-07 (migration `20260907000000_drop_kc_systems`, commit ca30e33), with their modules | New tables with new names (§3). Old names must not be reused: the Python worker (`apps/worker/app/db.py:136-245`) still runs SQL against `question_kcs`, `kc_evidence` and `user_mastery` and would start writing into recreated tables. |

## 1. What exists and how it is reused

### Reused as is

| Existing | Where | Use in the battery |
| --- | --- | --- |
| Course gates (`course_gates`, `StudentGateCompletion`, `CourseGateService.assertContentAccess`) | `apps/api/src/course-gates/` | PRE and POST_IMMEDIATE are course gates, so the strict gate order (EF T0 → pre-test → Session 1 … → Session 8 → post-test → EF T2) keeps working and is enforced on the server. One additive enum value `BATTERY`. |
| Blinded two-rater scoring with adjudication, per-rater sha256 order, κ | `knowledge-test-admin.service.ts:341-507` | Same pattern for FIX responses (§5), new table for the 0-3 scale. |
| Seeded RNG (`seededInt`: sha256 of a key) | `knowledge-tests/assignment.ts:22-28` | Seeds for the half split and item order. |
| Atomic slot claiming (`FOR UPDATE SKIP LOCKED`) | `efa/allocation.service.ts:44-70` | Permuted-block allocation (§3.4). |
| Research pseudonym (`researchSalt`, `researchPseudonym`) | `learning-events/exports/exports.service.ts:11-24` | Every export. |
| Key stripping for the student payload | `studentItems`, `packages/shared/src/knowledge-tests.ts:82` | Same rule, with a test that the payload never holds keys, rationales or rubrics. |
| Staff access (`assertEfaStaff`) | `efa/staff-access.ts` | Rater queue and exports. |
| Active time (input gaps < 120 s, nothing while hidden) | `apps/web/src/lib/capture/activeTime.ts` | Per-item active time. |
| Visibility and clipboard streams | `visibility_logs` (`hiddenDurationMs`, `pageUrl`), `clipboard_logs` (`action`, `textLength`) | Contamination flags, computed on the server at submit (§4). |
| Age | EF questionnaire Part A item `A1` ("Age:", years) in `efa_answers`, answered at EF T0, which is gated before the pre-test | Age band for stratification. No age field exists anywhere else. |
| Import script pattern | `import-prompting-course.ts`, `import-knowledge-tests.ts` (hand-rolled CLI, `--dry-run`, `--force`, refuse changed rows that have attempts, exit 2 on refusal) | Both importers. |

### Not reused, and why

- **Legacy quiz (`Question`, `Assessment`, `Attempt`, `GradingResult`).** Attempts are per question with no attempt-level row; non-MCQ answers are sent to the Python worker (`GRADE_SUBMISSION`); `Question.kcIds` is a dormant uuid array. Building on it would put FIX answers on a grading path and mix the battery into teacher quizzes. The battery gets its own tables, so its responses can never reach `attempts.service.ts`, the worker or the practice-test LLM grader (`learning-interventions.service.ts:2380`).
- **Knowledge-test definitions and attempts.** Definitions are whole verbatim forms with slots; there is no KC tag, no per-learner item selection, no item-level delivery record and no IHLTY or confidence. The module stays as it is for the session tests (S1–S8 pre/post), which the design keeps as module checks.
- **Transfer task scores** (`transfer_task_scores`): lesson-slide scoring, unrelated to T-near.
- **outcomes.csv** (`learning-events/exports`): has a `delayed_test_score` column that is always empty. Phase 5 fills it from the battery (R_DELAYED total); nothing else in it changes.

### Randomisation and condition assignment today

- No experimental-condition field exists (Enrollment, User or elsewhere). The knowledge-test assignment has a TODO for it (`assignment.ts:14-16`).
- Existing randomisation: knowledge-test form orders (seeded hash, alternation by enrolment rank), the EF allocation table (`efa_allocation_slots`, 60 slots in permuted blocks of 6, claimed atomically at T0), and nudge A/B arms (hash of student and policy). None uses permuted blocks of 2/4 or strata.

### Notifications

None that can reach one learner. SMTP is configured only for OTP mail and is `CHANGE_ME` on lithium; there is no notification model, scheduler or queue (only `setInterval` sweepers); announcements are course-wide. Proposed: an in-app "Your follow-up check is open until <date>" card on the student home and course page, from the battery status endpoint. Email reminders are left out until SMTP is set up on lithium (noted as a gap).

## 2. Configuration (study version)

One row per study version (`battery_studies.config`, validated by a Zod schema in `packages/shared`). Defaults follow the design doc's recommendations. D1 to D7 are not settled; each one maps to a setting.

| Setting | Default | Decision |
| --- | --- | --- |
| `targetKcs` | S1.K4, S2.K4, S2.K9, S3.K6, S4.K4, S4.K8, S5.K7, S6.K8, S7.K2, S8.K5 | D1 |
| `prerequisiteKcs` | P.K1, P.K2, P.K3, P.K5, P.K6, P.K7, P.K9 | D1 |
| `preDesign` | `PREFERRED` (all prerequisites + half of targets); `WP8_ORIGINAL` = random half of all 17 | D2 |
| `prePrereqItems` | 2 (sets 1–2); 1 = set 1 only | D2 fallback (pilot median > 18 min) |
| `halfConstraints` | together: [S2.K4, S2.K9]; per half: 3 from S1–S4, 2 from S5–S8 | |
| `delayedExtraSet2Kcs` | **none named in the design doc** (see §8, Q5) | D3 |
| `tNear` | on, block T1, 6 scenarios, reserve F14 | D4 |
| `delayedWindow` | opens day 7, closes day 14 after the POST_IMMEDIATE submit (Asia/Singapore) | |
| `itemOrder` | `FIXED` (form order); `SHUFFLED` = seeded per learner | |
| `practiceItem` | on, unscored, before the first item | design §3 time assumptions |
| `allocation` | permuted blocks, sizes {2, 4} at random, strata by age band (< 40, 40–54, 55+, unknown) | |
| `instructions` | one text, the same on every occasion | |

## 3. Data model (Prisma, additive only)

All new tables, new enums, and two `ALTER TYPE … ADD VALUE` statements (activity actions, gate kind). No existing column or model changes. Names avoid the dropped KC tables (§0).

### 3.1 KC map

- `kc_map_versions`: id, study_key, version, source_file, source_sha256, kc_count, edge_count, report (Json: validation results), imported_at. Unique (study_key, version). This replaces the role of the dropped KnowledgeVersion.
- `kc_map_kcs`: id, version_id, kc_code (`P.K1`, `S1.K4` …), level (TARGET / PREREQUISITE), session (0 for prerequisites, 1–8), priority (CORE / STANDARD / SUPPORTING), statement, kc_type, target_solo, model_dependent (NO / LOW / HIGH), assess_note, stem_terms, misconceptions (Json: text and source), exclusions (text), assessed_in, sme_decision, sme_notes. Unique (version_id, kc_code).
- `kc_map_edges`: id, version_id, kc_id → kc_map_kcs, prerequisite_kc_id → kc_map_kcs, strength (NECESSARY / HELPFUL), sme1_rating, sme2_rating, notes. Unique (version_id, kc_id, prerequisite_kc_id).

The importer refuses: duplicate codes, an edge to an unknown KC, a cycle, a necessary chain longer than 4 edges, and a KC map line that disagrees with the Edges sheet. The current workbook passes: 84 KCs, 131 edges (68 necessary, 63 helpful), longest necessary chain 4 edges, reached four times (S8.K7 ← S8.K5 ← S5.K5 ← S5.K4 ← P.K5; S8.K6 by the same route; S4.K8 ← S4.K6 ← S4.K5 ← S4.K2 ← S1.K1; S4.K9 ← S4.K7 ← S4.K5 ← S4.K2 ← S1.K1), no SME ratings filled yet.

### 3.2 Item bank and Q-matrix

- `battery_items`: id, item_id (stable text id), version, kc_map_version_id, form (A / B / C / T1 / T2), isomorph_set (1–3), kc_role (TARGET / PREREQUISITE), solo_level, format (SELECT / VERIFY / SEQUENCE / FIX / SCENARIO), family (F01 … F16, T-near), stem, options (Json), answer_key (Json, by format), distractor_rationale (Json: per option, misconception and source), scenario_domain, t_near, model_dependent, est_difficulty, est_seconds, rubric (Json, FIX only: anchors for 0–3), status (DRAFT / SME_REVIEWED / PILOTED / RETIRED), content_sha256, created_at. Unique (item_id, version).
- `battery_item_kcs`: item_pk → battery_items, kc_pk → kc_map_kcs. Unique pair. Long-format Q-matrix.

The importer reads a spreadsheet with exactly the prompt's columns (a template is shipped in Phase 1, with PLACEHOLDER rows only). It refuses an item with no KC, more than 3 KCs, a prerequisite KC combined with a target KC, a KC from another KC map version, a key that does not fit the format (one key of 4 for SELECT; verdict plus one of 4 reasons for VERIFY and SCENARIO; a full order of 4–5 steps for SEQUENCE; a rubric for FIX), and a changed item that has deliveries (new version instead). It also warns, with the matching text, when a stem or option shares a run of 8 or more words with any row of the workbook's Exclusion list (96 rows: the course practice items, the named scenarios and the historical figures).

### 3.3 Assessments (WP8 §5.3 metadata)

- `battery_studies`: id, study_key, study_version, course_id, kc_map_version_id, config (Json, §2), allocation_version, created_at. Unique (study_key, study_version).
- `battery_assessments`: id, study_id, role (PRE / POST_IMMEDIATE / R_DELAYED / T_NEAR / MODULE_CHECK / PRACTICE), form_id (X, Y, C, T1: "the learner's first / other form" is resolved per assignment), attempt_policy (FIRST_ONLY), scoring_version, ai_lock (true for every battery role), max_score, window (Json: opens/closes rule), created_at. Unique (study_id, role).

Foreign keys: response → delivery → attempt → assessment → study; delivery → item → item_kcs → kc. All enforced.

### 3.4 Assignment (append-only)

- `battery_assignments`: id, study_id, student_id, study_version, form_order (AB / BA), pre_half (text[] of KC codes, or null when the learner gets no new pre-test), age_band, stratum, block_id, block_position, seed, allocation_version, source (NEW / LEGACY_PRE: learners who already took the old pre-study test; §6), created_at. Unique (study_id, student_id).
- `battery_allocation_blocks`: id, study_id, stratum, block_no, size (2 or 4), sequence (Json: form orders and halves), claimed_count. Generated from the study seed when a stratum first needs a block, so the whole sequence is reproducible from (seed, allocation_version, arrival order).
- Append-only is enforced in the database: a trigger refuses UPDATE and DELETE on `battery_assignments` (plain SQL in the migration).

Form order and pre-test half are assigned together. Each block holds equal numbers of AB and BA, and pairs each half with its complement, so the 10 target KCs are pre-tested equally often within each stratum. Check: 48 halves meet the constraints, the complement of every valid half is valid, and each KC is in exactly half of them.

### 3.5 Delivery, attempts, responses

- `battery_attempts`: id, assignment_id, assessment_id, student_session_id (joins to activity logs), status (IN_PROGRESS / SUBMITTED / SCORED), started_at, submitted_at, active_ms, declaration (NO / NOTES / AI / BOTH), flags (Json), scoring_version. Unique (assignment_id, assessment_id): one attempt per occasion, resumable, never re-taken.
- `battery_deliveries`: id, attempt_id, position, item_pk, form, isomorph_set, order_seed. Unique (attempt_id, position). Written in one transaction before the first item is sent, and never changed.
- `battery_responses`: id, delivery_id (unique), response (Json), ihlty (bool), confidence (1–4), first_shown_at, first_interaction_at, answered_at, active_ms, auto_score, max_score, scorer (rule id), scoring_version, updated_at. Saved on every change until submit, frozen at submit.
- `battery_fix_scores`: id, response_id, rater_id, role (RATER / ADJUDICATOR), score (0–3), rubric_version, created_at. Rows are never updated: a correction is a new row, so the full history stays.
- `battery_kc_evidence`: id, student_id, kc_pk, response_id, source (PRE_TEST), score, max_score, created_at. Written at PRE submit (deterministic items) and when a FIX score resolves. No mastery model is built.

### 3.6 Activity log

New actions: browser `BATTERY_OPENED`, `BATTERY_ITEM_SHOWN`, `BATTERY_ITEM_ANSWERED` (option ids, IHLTY, confidence, changed; character count only for FIX), `BATTERY_ITEM_EXITED`, `BATTERY_DECLARATION`; server `BATTERY_SUBMITTED`, `BATTERY_GATE_BLOCKED`, `BATTERY_LOCK_BLOCKED` (a locked feature was called during an attempt). Added in the enum, both Prisma schemas, the web union and the catalogue, with the generated catalogue doc and `catalogue.spec.ts`. Marked as measurement, so no learning-event rule uses them.

The prompt suggested `ASSESSMENT_ITEM_*` names. `ASSESSMENT_STARTED/SUBMITTED/GRADED` already belong to the legacy quiz, and `log-export.service.ts:214` collects every `ASSESSMENT_*` action into the quiz bucket. `BATTERY_*` avoids that (§8, Q3).

## 4. Modules, routes and UI

### API modules

- `apps/api/src/battery/`: `kc-map` (import + read), `bank` (import + validation), `sampler` (pure: half split, form order, item list), `allocation` (blocks, strata), `administration` (status, start, deliver, save, submit), `lock` (guard used by other modules), `scoring` (pure scorers in `packages/shared`, versioned), `rating` (FIX queue), `exports`.
- Scripts: `apps/api/prisma/scripts/import-kc-map.ts`, `import-battery-items.ts`, `setup-battery-study.ts` (creates the study and assessments from a config file, and places the two gates). All with `--dry-run`, refusal on drift, exit code 2 on refusal.
- xlsx parsing: no library exists. Add `exceljs` (pinned) to `apps/api` dependencies, used by the two scripts only (§8, Q6). The alternative is to require CSV exports of the sheets.

### Routes

| Method and path | Who | Door |
| --- | --- | --- |
| GET `/api/battery/courses/:courseId/status` | student | PUBLIC |
| POST `/api/battery/courses/:courseId/attempts` (start or resume; returns delivered items without keys) | student | PUBLIC |
| PATCH `/api/battery/attempts/:id/responses` (autosave, ≤ 32 KB) | student | PUBLIC |
| POST `/api/battery/attempts/:id/declaration` | student | PUBLIC |
| POST `/api/battery/attempts/:id/submit` (returns only `{submitted: true}`) | student | PUBLIC |
| GET `/api/battery-admin/courses/:courseId/overview`, `/config` | teacher, admin | private |
| GET `/api/battery-admin/courses/:courseId/{responses,qmatrix,assignments,kcmap,edges}.csv` | teacher, admin | private |
| GET `/api/battery-admin/rating/next`, POST `/api/battery-admin/rating/:responseId` | staff raters | private |
| GET `/api/battery-admin/rating/adjudication`, POST `…/adjudicate` | course owner, admin | private |
| GET `/api/battery-admin/courses/:courseId/agreement` | teacher, admin | private |

Imports run as scripts only, with no upload route. The nginx allowlist gets `location ^~ /api/battery/`; `/api/battery-admin/` stays under the default deny and goes into the student-bundle `FORBIDDEN` list. Every route goes into `api-classification.md`, and `check-route-coverage.mjs` has to pass.

### Assessment lock

"Open" means an attempt has been started and not submitted. While a learner has an open attempt:
- Server: `BatteryLockService.assertUnlocked(studentId)` is called by chat (`/learning-interventions/chat` and hints), Prompt Lab (`run`, `versions`, tests), `nudges/evaluate`, the course content endpoints and lesson slide state. A refusal is 403 `BATTERY_LOCKED`, logged as `BATTERY_LOCK_BLOCKED`.
- Web: a `BatteryLockProvider` in `Layout` reads the status. While locked, the other student routes redirect to the battery page, and `DockedChatbot`, Prompt Lab, `LearnerPrompts` (goal card, progress check, resume prompt, session reflection), nudges and the emotion survey are not mounted. Announcements still show, since a security or maintenance notice must reach the learner.
- Today the goal card also fires on the knowledge-check and puzzle pages, because its path test is `/\/courses\//` (`LearnerPrompts.tsx:60`). The lock covers battery pages; the same exclusion is proposed for the knowledge-check and puzzle pages (§8, Q9).

### Learner player (student bundle)

- Route `/student/courses/:courseId/battery/:role`, recorded like the knowledge checks (webcam and screen, `studentWebcam`).
- One item per screen, no timer, no correctness feedback during or after, and identical instructions and response options on every occasion. Keyboard accessible: radio groups, visible focus, and buttons to move steps for SEQUENCE (no drag-only control).
- Every selected-response item has "I haven't learned this yet" and a 1–4 confidence scale (separate from the lessons' 1–5 `CONFIDENCE_RATED`). Choosing IHLTY clears the option choice; confidence is still asked. FIX has neither.
- Formats: SELECT (4 options), VERIFY and SCENARIO (verdict, then one of 4 reasons, on one screen), SEQUENCE (4–5 steps), FIX (textarea, 2,000 characters).
- Per item: first shown, first interaction, answered, exit and active time excluding hidden-tab time.
- After the last item, the declaration item: "Did you use notes or any AI tool?" (No / Notes / AI tool / Both), then a review screen and a confirmed submit.
- Contamination flags, computed on the server at submit from that learner's `visibility_logs` and `clipboard_logs` between start and submit on the battery route: `hidden_gt_10s` (count and longest), `paste_gt_50` (count and longest). Only flags and counts are stored in the attempt.

### Staff pages (admin bundle)

A "Battery" tab on the course: study and config (read-only), imports status, assignment table, occasion progress, the FIX rating queue (one response at a time: no learner, occasion, form or condition; per-rater shuffled order; anchored rubric shown), adjudication list (pairs more than 1 point apart), agreement summary and the CSV exports.

## 5. Scoring and exports

- Deterministic scorers in `packages/shared` (`battery-scoring.ts`), each tagged with a scorer id and `scoring_version`:
  - SELECT: 1 / 0.
  - VERIFY and SCENARIO: 1 only if both tiers are right.
  - SEQUENCE: 2 for the exact order, 1 for one adjacent swap, else 0.
  - IHLTY: 0.
  - Blank: 0, counted as omitted.
- FIX: human only. Two raters; more than 1 point apart goes to adjudication (§8, Q7 for 1 point apart). Battery responses live in their own tables, so no LLM grader can reach them; a test fails the build if the battery module imports any LLM service.
- Exports (CSV, `researchPseudonym`):
  - **Responses, long:** pid, study_version, occasion, form, form_order, item_id, isomorph_set, kc_ids, position, response, score, max_score, ihlty, confidence, first_shown, first_interaction, answered, active_ms, flags, declaration, scoring_version, scorer.
  - **Q-matrix:** item_id, kc_id.
  - **Assignments:** pid, study_version, form_order, pre_half, stratum, block, position, seed, allocation_version, source.
  - **KC map and edges.**
- PRE responses also become `battery_kc_evidence` rows (source PRE_TEST).

## 6. Switching the pilot course over

The current students are the pilot (decision 2026-11-26), so the live course can change. On lithium, course 60e2d976 has 10 enrolled. 4 have started; 3 have submitted the old pre-study test; the session tests are in use (S1 pre 3, S1 post 2, S2 pre 1 in progress).

- The battery's PRE and POST_IMMEDIATE gates take the sequence positions of the old PRE_STUDY (30) and POST_STUDY (900) gates. The old study gates are set to not required (the existing "turn off" path keeps them for anyone who passed). The 16 session tests are unchanged.
- **Learners who already took the old pre-study test keep it as their only pre-test** (decision 2026-11-26). Their assignment is written with `source = LEGACY_PRE` and no pre-test half; their PRE gate is completed by a staff script with that reason. They get the new POST_IMMEDIATE, R_DELAYED and T-near. In the exports their pre/post gain uses two instruments, which the `source` column shows.
- Everyone else gets the new PRE when they reach it.
- This is a change to existing gates, so it runs only after approval of this plan, from `setup-battery-study.ts --switch-from-knowledge-tests`, and after the real items exist (§7).

## 7. Tests (Phase 6, and in each phase)

- **Sampler**, property test over 1,000+ seeds: half constraints always hold; PRE and POST_IMMEDIATE never share an item; PRE uses set 1 of form X, POST uses sets 1–2 of the other form, R_DELAYED uses form C as configured; within any complete block, AB = BA and each target KC is pre-tested equally often; the same seed always gives the same list; the `WP8_ORIGINAL` design too.
- **Scorers**: every format and edge case (IHLTY, blank, VERIFY one tier right, SEQUENCE adjacent and non-adjacent swaps).
- **Importers**: the real workbook (84 KCs, 131 edges, chain 4); rejection cases (duplicate code, unknown edge end, cycle, chain of 5, item with 0 or 4 KCs, prerequisite with target, key not fitting format, changed item with deliveries).
- **Integration**:
  - The gate order.
  - Delivery is stored before items are returned.
  - The student payload has no keys, rationales or rubrics.
  - The attempt is frozen after submit.
  - Windows: delayed and T-near are refused before day 7 and after day 14.
  - A locked learner gets 403 from chat, Prompt Lab, nudges and content.
  - The FIX queue is blind and stops at 2 raters; adjudication applies.
  - Exports are pseudonymous.
  - Assignment UPDATE is refused by the database.
- **E2E (Playwright)**: start an occasion; the chatbot, Prompt Lab and goal card are gone; other routes redirect; a hidden tab of more than 10 s and a long paste produce flags; declaration and submit work; the lock lifts.
- **Migrations from an empty database** (the API test suite runs `prisma migrate reset`), and `catalogue.spec.ts`, `check-route-coverage.mjs`, `check-student-bundle.mjs`.
- **Seed for dev and test only**: `seed-battery-placeholders.ts` writes items whose stems start "PLACEHOLDER — not for use". It refuses to run when `NODE_ENV=production` or when the database has real students. No real items are written.

Deploy notes go to `docs/assessment/DEPLOY_NOTES.md` at the end. Nothing is deployed to lithium in this work.

## 8. Questions for you

1. **Text capture for FIX answers.** FIX text is the outcome and has to be stored. Current behaviour: the app records all text (decision 2026-11-25, consent on the study form), and knowledge-test open answers are always stored as assessment data (decision 2026-10-22). Options:
   - (a) Always store FIX text as assessment data, like knowledge-test open answers. This is the recommendation, and it changes nothing in the consent model.
   - (b) Store it only when the learner's research consent allows, which drops the outcome for non-consenting learners.
   - (c) Add an explicit assessment clause to the study consent form.

   Nothing is changed until you choose.
2. **Item text in other recordings.** On the battery page the global clipboard logger stores copied and pasted text (up to 10,000 characters), and the screen replay records the items on screen. Both copy item stems into data that Studio and the exports can show, which exposes a fixed-form bank. Options:
   - (a) On battery pages, keep clipboard events but not their text, and mask item text in replay frames. This is the recommendation, and it keeps every behaviour signal.
   - (b) Keep recording as now and treat the replay and clipboard data as restricted.
3. **Action names:** `BATTERY_*` instead of `ASSESSMENT_ITEM_*` (to avoid the legacy quiz bucket)?
4. **WP8_ORIGINAL constraints:** for "random half of all 17 KCs", do the same rules apply (S2.K4 with S2.K9; a 3/2 split by session for targets)? And how many prerequisites go in each half (3 or 4)?
5. **Delayed extra set-2 KCs:** the design names no 3 KCs. Should I leave the setting empty, so the delayed form cannot open until it is set, or do you want to name them now?
6. **xlsx:** add `exceljs` to `apps/api`, or require CSV exports of the sheets?
7. **FIX final score when the raters are 1 point apart:** the mean (for example 1.5), the lower score, or adjudication too?
8. **Age band source:** EF questionnaire A1 at T0. Learners with no answer go to an `unknown` stratum. Is that acceptable?
9. **Goal card and other learner prompts on the knowledge-check and puzzle pages:** exclude them there too (outside the battery)?
10. **Reminders:** in-app only now, email after SMTP is set up on lithium?

### Answers (2026-11-26)

1. **FIX text:** always stored as assessment data (option a).
2. **Recording:** capture everything on battery pages as on other pages (clipboard text and replay included). Only staff can open Studio and the exports.
3. **Actions:** `BATTERY_*`.
4. **WP8_ORIGINAL:** the 10 targets split exactly as in PREFERRED (pair kept together, 3 + 2 by session); the 7 prerequisites split 3 / 4, paired with the complement inside each block, so every KC is pre-tested equally often.
5. **Delayed extra set-2 KCs:** S2.K4, S6.K8, S7.K2 (default, configurable). Their delayed set-3 item is SELECT, so set 2 (VERIFY, VERIFY, SEQUENCE) adds a relational-format item. The three span early, middle and late sessions. No FIX, so no extra rater load. The total stays at about 16 minutes.
6. **xlsx:** add `exceljs` to `apps/api`.
7. **FIX, raters 1 point apart:** final score is the mean. More than 1 point apart goes to adjudication.
8. **Age is required.** It comes from EF questionnaire A1, which is required at EF T0, and EF T0 is gated before the pre-test. If no A1 answer exists, the battery refuses to start (`AGE_REQUIRED`) and the player asks for the age (16–99, required). There is no `unknown` stratum: strata are < 40, 40–54 and 55+.
9. **Learner prompts:** also off on the knowledge-check and puzzle pages.
10. **No reminder system** (no learner emails are stored). The course page still shows when the follow-up window is open.

## 9. Conflicts in the input files

| Where | Conflict | Proposed handling |
| --- | --- | --- |
| Design §1 vs workbook | Design says 69 necessary / 62 helpful edges; the workbook (both sheets) has 68 / 63 | Import the workbook; the report states the counts. |
| Design §2 vs workbook Q-matrix sheet | Design lists 7 T-near families (F01, F03, F05, F07, F10, F13, F14); the workbook marks 9 as T-near candidates (adds F12, F16), and its Read me says 7 | Take the design's 7 as the T-near families; F12 and F16 stay candidates. |
| Design §2 vs workbook | F01 loads S2.K4, S2.K9 in the design, and S2.K2, S2.K4, S2.K9 in the workbook | Item rows decide, since the Q-matrix comes from the item bank. |
| Design §2 | T-near families "load on 2–3 Core KCs", but F03 (S3.K2, S3.K3), F05 (S4.K7) and F10 (S7.K3) include Standard KCs | Allowed by the importer; flagged in the report. |
| Workbook Read me | "Core: assessed on every form" | Superseded by Checkpoint 1 (only the 10 + 7 battery KCs). |
| G-2 depth ≤ 4 | Counted in edges (longest chain is 4 edges, 5 KCs) | The importer counts edges; the report says so. |
| Design §3 | The time and reliability figures assume a practice item and instructions (2½ min) | `practiceItem` setting, on by default. |

## 10. Order of work and size

| Phase | Content | Size |
| --- | --- | --- |
| 1 | Migration, KC map import, item bank import, study and assessment setup, assignment and allocation | about 2 days |
| 2 | Sampler, administration service, windows, gates | about 1.5 days |
| 3 | Player, lock (web and server), flags, actions | about 2 days |
| 4 | Scorers, FIX queue and adjudication | about 1 day |
| 5 | Exports, KC evidence, outcomes.csv delayed score | about 0.5 day |
| 6 | Property, integration and e2e tests, deploy notes | throughout, plus about 1 day |

Each phase ends with tests, a summary and a stop for your go-ahead, as the prompt asks.

## Progress

### Phase 1: data model and imports (done 2026-11-26, awaiting go-ahead for Phase 2)

- Migration `20261127090000_battery_phase1`: 9 new tables (`kc_map_versions`, `kc_map_kcs`, `kc_map_edges`, `battery_items`, `battery_item_kcs`, `battery_studies`, `battery_assessments`, `battery_allocation_blocks`, `battery_assignments`) and 10 new enums. Nothing existing is altered. A trigger refuses UPDATE and DELETE on `battery_assignments`. It applies to an empty database, and the battery tables match the Prisma schema exactly.
- `pnpm run import:kc-map`: the real workbook loads with 84 KCs, 131 edges (68 necessary, 63 helpful), acyclic, longest necessary chain 4 edges (5 chains) and 96 exclusion rows. It is immutable per version; an identical re-run is a no-op.
- `pnpm run import:battery-items`: validates every row before writing anything, the Q-matrix is in `battery_item_kcs`, and an identical row is a no-op. Only status may change in place; any other change needs a new version. The importer also warns about leakage against the exclusion list. The template is `docs/assessment/battery_item_bank_template.xlsx` (`pnpm run make:battery-item-template`).
- `pnpm run setup:battery-study`: the config (defaults plus a JSON override) is checked against the KC map, a fresh allocation seed is created, and the occasions PRE, POST_IMMEDIATE, R_DELAYED (day 7–14) and T_NEAR (T1) are created. It is immutable per study version.
- `BatteryAssignmentService.assign`: takes the age from EF A1, or the typed age, or refuses with `AGE_REQUIRED`. It uses permuted blocks of 2 or 4 per age-band stratum, places LEGACY_PRE learners in their own strata, is idempotent, and is safe under concurrent calls.
- `src/battery/blueprint.ts`: the design §2 blueprint (146 cells), a coverage report for a real bank, and PLACEHOLDER banks for development and tests.
- Tests: 38 new (KC map, real and rejection cases; item bank, every format and rejection case; leakage; blueprint; allocation property test over 1,200 seeds for both pre-test designs; config checks; assignment against the database). The API suite passes 854/854.
- Inputs copied to `docs/assessment/KC_map_v0.xlsx` (sha256 428cfd5c…) and `docs/assessment/assessment_design_v0.md`.

Found, not changed: the migrations already drift from `schema.prisma` in tables outside the battery (`replay_annotations`, `replay_codes`, `derived_at_risk_flags`, `password_history`, `security_events`, `session_replay_snapshots`, two `chunk_kind` indexes). As a result `prisma migrate dev` on the dev database asks for a reset. The battery migration was written with `prisma migrate diff` instead.

### Phase 2: administration engine (done 2026-11-26, awaiting go-ahead for Phase 3)

- **Migration `20261127100000_battery_phase2`** (additive):
  - Tables `battery_attempts` (one per learner and occasion), `battery_deliveries` (append-only by trigger) and `battery_responses` (used from Phase 3).
  - Enums `BatteryAttemptStatus` and `BatteryDeclaration`.
  - Gate kind `BATTERY` (`ALTER TYPE … ADD VALUE IF NOT EXISTS`).
- **`src/battery/sampler.ts`** (pure) builds the exact item list:
  - PRE: 19 items, form X, all prerequisites × sets 1–2 plus the 5 pre-tested targets × set 1 (12 items with one item per prerequisite).
  - POST_IMMEDIATE: 20 items, the other form, sets 1–2.
  - R_DELAYED: 13 items, form C, set 3 plus set 2 for S2.K4, S6.K8 and S7.K2.
  - T_NEAR: 6 scenarios from T1; F14 is held in reserve.
  - The newest deliverable version of each item is used; RETIRED items never are.
  - It names any missing cell and refuses two items for one cell.
  - Order is FIXED by default, or SHUFFLED with a seed per learner and occasion; the mode and seed are stored with the attempt.
- **`src/battery/schedule.ts`** (pure) gives each occasion's state:
  - PRE and POST_IMMEDIATE follow the course-gate sequence.
  - R_DELAYED and T_NEAR open in the window from day 7 to day 14 after the POST_IMMEDIATE submit. An attempt started inside the window can be finished after it closes.
  - Learners who kept the old pre-test get "not applicable" for PRE.
- **`BatteryAdministrationService`**:
  - `status` (with `needsAge`).
  - `start` assigns the learner if needed, then writes the attempt and every delivery in one transaction before returning items.
  - The student payload holds no key, rationale, rubric, KC code or estimate.
  - Resuming returns the stored items in the stored order; concurrent starts give one attempt; placeholders are refused in production.
  - The study a course runs is the one its BATTERY gates point to (`config.studyId`).
- **Switch-over** (`src/battery/gates.ts`, `pnpm run switch:battery-gates`):
  - The old PRE_STUDY and POST_STUDY gates are removed if nobody completed them, otherwise kept as not required.
  - Battery gates are placed at sequence 30 (before Session 1) and 900 (after Session 8).
  - Legacy learners' PRE gate is completed as a staff override with a reason.
  - It is idempotent, supports `--dry-run` (rolled back), and refuses to run until the bank covers every occasion.
- **Not-required gates** now show in the checklist and the home-page progress only to students who completed them (`CourseGateService.studentSteps`, `course-progress`). Without this, the old pre-study check would show as locked to the 7 learners who never took it.
- **Student checklist step `battery`** links to `/student/courses/:id/battery/pre|post`; the page comes in Phase 3.
- **`pnpm run seed:battery-placeholders`**: development only; refuses unless the database is on localhost and `NODE_ENV` is not production.
- **Shared code:** a `deliverStatuses` setting (default DRAFT, SME_REVIEWED, PILOTED), `BATTERY_MAX_SCORE`, the student item type and neutral labels.
- **Reminders:** none (decision 10). The window dates are in the status for the course page.
- **Tests:** 29 new (sampler, including no PRE/POST overlap over 1,000 allocated learners; schedule; administration against the database from switch-over to T-near). The API suite passes 883/883, and the route, bundle and catalogue checks pass.

### Phase 3: learner player and assessment lock (done 2026-11-26, awaiting go-ahead for Phase 4)

- **Student routes `/api/battery/*`** (`BatteryController`): lock, status, start or resume (including the saved answers and the declaration), autosave, declaration, submit. They are classified PUBLIC, allowlisted with `location ^~ /api/battery/`, and `/api/battery-admin/` returns 404 and is a forbidden string in the student bundle.
- **Assessment lock:** while an attempt is open, the following answer 403 `BATTERY_LOCKED`, logged as `BATTERY_LOCK_BLOCKED`:
  - every endpoint of `LearningInterventionsController` (chat, hints, practice), `PromptLabController` and `NudgeController`, through `BatteryLockGuard`;
  - lessons, items, study notes and chat context, through `CourseGateService.assertModuleOpen` and `assertContentAccess`.

  On the web, `useBatteryLock` (in `Layout`) sends every other student page back to the open occasion, and learner prompts and the sign-out reflection stay off. Learner prompts are also off on the knowledge-check and puzzle pages (decision 9). Staff are never locked.
- **Player** (`/student/courses/:id/battery/pre|post|follow-up|scenarios`, recorded like the knowledge checks):
  - The age prompt appears only when no EF A1 answer exists.
  - The same instructions on every occasion, then an unsaved neutral practice question, then one item per screen in all five formats. SEQUENCE uses Up and Down buttons, so it works by keyboard.
  - Every selected-response item offers "I haven't learned this yet" and a 1–4 confidence rating ("How sure are you?"). There is no timer and no feedback.
  - After the last item comes the declaration ("Did you use notes or any AI tool?": No / Notes / AI tool / Both), which is required, then a review and a confirmed submit.
  - On resume the learner returns to the first unanswered item.
- **Per-item timing:** first shown, first interaction, answered and active time without hidden-tab time (from `activeTime.ts`). It autosaves on change, on leaving an item, every 10 s and when the tab hides. The server keeps the earliest first times and the largest cumulative active time.
- **Submit:**
  - It needs the declaration (`DECLARATION_REQUIRED`).
  - It writes a response row for every delivered item, freezes the attempt (later saves get 409), completes the PRE or POST_IMMEDIATE gate and logs `BATTERY_SUBMITTED`.
  - It computes the contamination flags from the learner's visibility and clipboard streams on the battery page between start and submit: `hiddenOver10s`, `awayOver10s` (another window), `pastesOver50`, `copies`, plus the longest of each. Only these counts are stored on the attempt.
  - The page flushes the stream queues before submitting. Without that, the last seconds before submit would be missed. Phase 5 also recomputes the flags at export time from the streams, to catch anything sent late.
- **Actions** (additive migration `20261127110000_battery_actions`), named `BATTERY_*` so they stay out of the quiz's `ASSESSMENT_*` bucket:
  - Browser: `BATTERY_OPENED`, `BATTERY_ITEM_SHOWN`, `BATTERY_ITEM_ANSWERED` (option ids, IHLTY, confidence; a character count only for FIX text), `BATTERY_ITEM_EXITED`, `BATTERY_DECLARATION`.
  - Server: `BATTERY_SUBMITTED`, `BATTERY_GATE_BLOCKED`, `BATTERY_LOCK_BLOCKED`.

  They are in the API enum, both Prisma schemas, the web union and the catalogue (surface "H Battery pre/post checks").
- **Scripts:** `pnpm run seed:battery-e2e-local` (localhost only; a fresh student on each run, since assignments cannot be reset).
- **Tests:**
  - New unit and integration tests: responses and flags (9), and the player and lock over HTTP (5).
  - E2E `e2e/battery.e2e.spec.ts` covers the age prompt, practice question, all 19 items, the lock on all three AI routes and the redirect, a hidden tab and a long paste flagged, the declaration, submit, the lock lifting, and the stored attempt, responses and events.

### Phase 4: scoring (done 2026-11-26, awaiting go-ahead for Phase 5)

- **Deterministic scorers** in `packages/shared` (`scoreBatteryItem`, `BATTERY_SCORING_VERSION = battery-score-0.1.0`):
  - SELECT scores 1 for the key; VERIFY and SCENARIO score 1 only when both tiers are right; SEQUENCE scores 2 for the exact order, 1 for one adjacent swap, else 0.
  - "I haven't learned this yet" and a blank both score 0, under their own rules (`ihlty`, `omitted`). FIX returns null (human).
  - Every response stores its rule id and scoring version.
- **Scoring at submit**, in the transaction that freezes the attempt:
  - Each response gets `autoScore`, `scorer`, `scoringVersion` and, for non-FIX items, `finalScore` and `scoredAt`.
  - The attempt gets `autoScore` (the sum of rule scores). It becomes SCORED at once when it has no FIX item; otherwise it stays SUBMITTED until its FIX responses are resolved.
  - The learner still receives only `{ submitted: true }`.
- **FIX rating** (`BatteryRatingService`, staff routes `/api/battery-admin/*`, private door):
  - Two raters, blind to learner, occasion, form and condition: the payload holds an opaque response id, the item stem, the anchored 0–3 rubric and the text. Each rater sees the queue in their own sha256 order.
  - Owners, admins and staff named as raters (`efa_rater_assignments`) can rate. A third rater is refused (`TWO_RATERS`).
  - Raters can correct their score; the correction is a new row (`battery_fix_scores`, append-only by trigger, `CHECK score 0–3`), and the latest row per rater counts.
  - 0 or 1 point apart resolves to the mean (`human:mean`). More than 1 apart goes to adjudication by the course owner or an admin who was not one of the two raters (`human:adjudicator`).
  - After every score the response and attempt are settled again. A correction that re-opens a disagreement takes the attempt back to SUBMITTED.
- **Agreement:** exact and within-1 agreement and quadratic-weighted κ on 0–3, overall and per item, plus counts waiting for raters, waiting for adjudication and adjudicated.
- **Not reachable by an LLM:** battery responses are only in battery tables. `scoring.spec.ts` fails the build if any non-test file in `src/battery` imports an LLM, grading, worker or learning-interventions module.
- **Staff page** `/teacher/courses/:id/battery` (admin bundle), linked from the course builder, with Rate, Adjudicate and Agreement tabs.
- **Migration `20261127120000_battery_phase4`** (additive): `battery_fix_scores`; `final_score`, `final_scorer` and `scored_at` on `battery_responses`; `final_score` and `scored_at` on `battery_attempts`.
- **Tests:** 15 new (scorers, adjacent swap, FIX resolution and corrections, the import check; scoring at submit, the blinded queue, two raters only, rater refused as adjudicator, adjudication, corrections and history, agreement over HTTP). The API suite passes 915/915 (one Phase 3 expectation updated: a pre-test without FIX is now SCORED at submit).

### Phase 5: exports and KC evidence (done 2026-11-27, awaiting go-ahead for Phase 6)

- **KC evidence** (migration `20261127130000_battery_phase5`, additive: table `battery_kc_evidence`, enum `BatteryEvidenceSource`):
  - Every scored PRE response becomes one row per KC its item loads on, with source `PRE_TEST`, score, max score, "I haven't learned this yet", scorer, scoring version and answer time. The item's whole score counts for each of its KCs; splitting is left to the mastery model, which is not built.
  - Written in the submit transaction (`syncKcEvidence`, `src/battery/evidence.ts`), and brought up to date after every FIX score, so a correction changes the row and an unresolved FIX answer has none. Other occasions write nothing.
  - Learners who kept the old pre-test have no battery PRE, so no evidence.
- **Exports** (`BatteryExportsService`, `GET /api/battery-admin/courses/:courseId/export/{file}.csv`, private door, course owner or admin; raters cannot export). All use the one research pseudonym (`RESEARCH_EXPORT_SALT`, refused without it) and the research-consent filter of the learning-event exports.
  - `responses.csv`, long format, one row per delivered item of every submitted attempt. Columns:
    - learner, study and assignment: pid, study key and version, assignment source (NEW / LEGACY_PRE), form order;
    - attempt: occasion, form, order mode, status, start, submit, active time, declaration, attempt score and maximum;
    - item: position, item id, version and status, placeholder, isomorph set, KC ids, KC role, format;
    - answer and score: response (JSON), "I haven't learned this yet", confidence, final score, max score, rule score, scorer, scoring version;
    - FIX: the two counting raters (pseudonymised) with their scores, and the adjudicator with theirs;
    - timing: first shown, first interaction, answered, active time;
    - flags: the seven contamination counts, recomputed from the streams at export time (so events that arrived after submit count), and `flags_at_submit` as stored.
  - `assignments.csv`: pid, study, source, form order, pre-tested target and prerequisite KCs, age band and its source (no age in years), stratum, block number and size, position, seed, allocation version, time.
  - `evidence.csv`: the PRE_TEST rows above.
  - `qmatrix.csv`: item id and version × KC id, with form, set, role, format, SOLO level, family, T-near, status, placeholder.
  - `kcmap.csv` (84 KCs, with the KC map version and its sha256) and `edges.csv` (131 edges, with SME rating columns).
  - Open attempts are not exported, since they can still change.
- **outcomes.csv** (`learning-events`): `delayed_test_score` is now the final score of the learner's R_DELAYED attempt once it is SCORED; empty when not taken or while a FIX answer waits for raters. No other column changes.
- **Staff page:** an Exports tab on `/teacher/courses/:id/battery`.
- **Docs:** the export route is classified in `docs/two-door/api-classification.md`; nginx needs no change (`/api/battery-admin/` is already denied on the student door).
- **`pnpm run sync:battery-evidence`** (`[--course-id] [--dry-run]`): rebuilds PRE_TEST evidence from the final scores, for pre-tests submitted before this phase. Idempotent.
- **Not built:** the `overview` and `config` staff views listed in §4 (the CSVs cover them).
- **Tests:** 6 new integration tests, covering:
  - PRE evidence per KC, including "I haven't learned this yet", and idempotent.
  - No evidence for the post-test and the delayed form.
  - FIX rater and adjudicator columns, pseudonymised.
  - One row per delivered item, no real ids, and a hidden tab that arrived after submit flagged at export.
  - Q-matrix, assignments, KC map (84), edges (131) and evidence.
  - `delayed_test_score` filled once the delayed form is scored.
  - Access: raters and students refused, unknown files 404.
