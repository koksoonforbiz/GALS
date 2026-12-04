# Collaborative project course: regression baseline

Recorded for Prompt 2, 3 December 2026, on the developer laptop (Windows 11, Node 24.14, local Postgres, Redis and MinIO in WSL Docker). Every later prompt compares against this. "Before" is commit 0c1e9fa (the commit running on lithium); "after" is the Prompt 2 working tree.

## API (Jest, `pnpm --filter @ats/api test`, test database `ats_db_test`)

| | Suites | Tests | Result |
|---|---|---|---|
| Before (0c1e9fa) | 99 | 938 | all passed |
| After Prompt 2 | 101 | 952 | all passed (938 existing + 14 collab: `collab.spec.ts` 11, `collab.integration.spec.ts` 3) |

## Playwright (committed specs only; `e2e/agents-tmp/` holds uncommitted local scripts and is excluded)

Command: `pnpm exec playwright test $(git ls-files 'e2e/*.spec.ts') e2e/collab-isolation.e2e.spec.ts --retries=0`, no stack credentials in the environment.

| Result | Count | Notes |
|---|---|---|
| passed | 32 | all `*.unit.spec.ts` (interactive lesson events, lesson scope, MCQ order, Prompt Lab matching, replay CSV) |
| skipped | 12 | end-to-end specs gated on `E2E_STUDENT_LOGIN` and similar (interactive lesson, puzzles, knowledge tests, battery, camera guard, capture, learner prompts, study notes, EF staff, collab isolation) |
| failed | 2 | `happy-path.spec.ts` and `dialogue-learning.spec.ts`: not gated, they expect a dev server on `localhost:5173`, which is held by a Windows service on this laptop (fail in 0 ms, connection refused). Same failure before collab code; environmental, not a regression. |
| did not run | 5 | the later steps of those two serial specs |

## End-to-end with the local stack

`e2e/collab-isolation.e2e.spec.ts`, prompting course, local API on `[::1]:3000`, student door on Vite port 5180:

| API started with | Result |
|---|---|
| `COLLAB_ENABLED` unset | passed: `/api/collab/health` 404; course page makes no collab request; `/student/collab/<course>` returns to the course page; lesson renders |
| `COLLAB_ENABLED=true`, no collab course | passed: health 200; otherwise identical |

## Checks

| Check | Before | After |
|---|---|---|
| `pnpm check:two-door` route coverage | 452 routes OK | 454 routes, 179 public, 66 nginx locations, OK |
| Student bundle strings | OK | OK (one documented exception: `/collab/health`) |
| Collab path check (new) | n/a | OK |
| Entry chunk, student | 2,856,325 bytes | 2,856,549 (+224; limit +5,120) |
| Entry chunk, staff | 3,996,148 bytes | 3,996,372 (+224) |
| `apps/collab` tests (node --test) | n/a | 3 passed |
| Typecheck (turbo, all packages) | OK | OK |

## Prompt 11 comparison (4 December 2026, after Prompt 10 and fixes, commit ba40e19 plus the Prompt 11 tree)

| Suite | Baseline (Prompt 2) | Prompt 11 | Notes |
|---|---|---|---|
| API (Jest) | 101 suites, 952 tests | 113 suites, 1,020 tests, all passed | +12 collab suites and tests; no existing test changed result |
| Playwright, committed specs, no stack credentials | 32 passed, 12 skipped, 2 failed, 5 did not run | 40 passed, 24 skipped, 2 failed, 5 did not run | +8 collab unit tests; +12 collab end-to-end specs, gated on credentials like the others. Same 2 environmental failures (`happy-path`, `dialogue-learning` need a dev server on port 5173). |
| `collab-isolation` (prompting course, switch on) | passed | passed | webcam still 800 kbit/s on the lesson |
| `collab-regression` (new: slide lesson completed with the switch on) | n/a | passed | gates, saves, batches stored, no collab pop-up or request beyond the status checks |
| `interactive-lesson` with the switch on | passed (switch off) | see DEPLOY.md: run before each deploy | |
