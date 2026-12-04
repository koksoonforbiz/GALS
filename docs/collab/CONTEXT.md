# Collaborative project course: shared context for Claude Code

## Purpose
Build a proof of concept of a collaborative project course in GALS for a study (with
Prof Siaw Ling, NUS) on how groups collaborate: their interaction, thought processes,
use of AI and outside sources, and each member's individual contribution. Topics are
case projects such as financial analytics, cloud security and business analytics.

## What the course has
- Groups of 3 to 5 students assigned by the teacher, working for up to one semester.
- A group workspace: project brief, milestones, resources and datasets on the left; one
  or more shared documents edited live in the centre (like Google Docs); group chat,
  the student's own AI assistant and doc comments on the right.
- Group chat with attachments: images (pasted screenshots, photos), PDF, Word, Excel,
  PowerPoint, CSV, text. Optional voice notes (off by default).
- A private AI assistant per student. Teammates never see each other's AI chats.
  Moving AI output into the doc or chat is recorded as provenance.
- Automatic paste sources, OneNote style: pasted text shows where it came from.
- Group pop-ups: group goal, progress check, meeting log (one tap, details optional),
  milestone reflection, peer ratings at milestones.
- Sensing as in lessons: permission gate, webcam, eye tracking, tab sharing, with
  per-course settings for webcam bitrate and snapshot rate.
- Staff-only contribution analytics, research exports and GALS Studio support.

## Isolation contract (most important)
The work must not change how GALS behaves for any existing course.
1. A course is a collaborative project course only if a row exists for it in the new
   table collab_course_config with enabled = true. Use one helper (isCollabCourse) with
   a short cache. Do not add columns to existing tables to mark this.
2. A global environment switch COLLAB_ENABLED (default false). When false, every collab
   route returns 404, no collab UI is shown, and the collab container can be stopped
   with no effect on the rest of GALS.
3. All new server code lives in a new NestJS module (apps/api/src/collab) and a new
   real-time service (apps/collab). All student routes are under /api/collab/* and are
   guarded by CollabAccessGuard: signed in, enrolled in an enabled collab course, and a
   member of the group for group resources. Staff routes are under /api/collab/admin/*
   and are private-door only.
4. Existing code may be touched only at the integration points listed in
   docs/collab/INTEGRATION_POINTS.md (created by Prompt 2). Each touch must be a no-op
   for non-collab courses and be covered by a test that proves it.
5. Web: all collab pages and heavy libraries (editor, Yjs) load lazily in their own
   chunk. The existing student and staff bundles must not grow by more than a few KB.
6. Database: additive migrations only. New tables are prefixed collab_. No changes to
   existing columns, no cascading deletes into existing tables.
7. Runtime: the collab real-time service runs in its own container with a memory limit.
   A failure in collab code must never crash the API or block a lesson.
8. All existing unit and Playwright tests must pass after every prompt.

## GALS ground rules (from the infrastructure document)
- Migrations are additive only.
- Every new API route and Socket.IO namespace is classified public or private in
  docs/two-door/api-classification.md and the nginx allowlist.
- apps/web imports only types from @ats/shared, never runtime values.
- Capture code must never block the learner: failures are caught and queued.
- Student-facing text avoids em dashes. Plain, friendly wording.
- New LLM features go through apps/api/src/llm/model-registry.ts and the LLM service.
- Images are built off-server; Docker Hub is blocked on lithium. New containers must
  build from base images already used in the repository where possible.
- Rootless Docker: no ports below 1024; no docker cp; GPU access only after the admin
  enables the NVIDIA toolkit.
- Deployment needs an explicit go-ahead, a database backup and rollback tags. Never
  deploy from these prompts.
- Research exports stay on the server or approved storage.

## Data protection
- Collab courses capture typed text (shared documents, chat, comments, AI chats). Consent
  is the study consent form (PI decision, DESIGN.md D9); there is no in-app consent gate.
- Keystrokes and clipboard text are recorded in every course, the collab workspace
  included (PI decisions 2026-11-25 and 2026-12-05): the app-wide collector
  (apps/web/src/lib/interaction-log/useInteractionLogger.ts) stores each typing burst with
  every key and its key-down and key-up times plus the field's text (keystroke_logs), and
  every copy, cut and paste with its text, including copy buttons (clipboard_logs).
  Password and one-time-code fields keep counts only. The shared document's edit history
  (Yjs updates tagged with the author) is also stored, because it is the research
  instrument for contribution.
- Photos have location and device metadata removed on upload.
- Exports are pseudonymised with the existing study salt. Demo accounts are flagged and
  excluded from research exports.
- Staff can remove an attachment or message on request; removal is logged, content is
  deleted from storage.

## Technology choices (confirmed or changed in docs/collab/DESIGN.md)
- Editor: Tiptap (ProseMirror) with Yjs; only MIT or Apache licensed packages, no
  Tiptap Pro extensions. Comments are built in-house as marks plus threads.
- Real-time: Hocuspocus server in apps/collab (Node 24, TypeScript), Redis extension,
  y-indexeddb in the browser for offline edits. Group chat over Socket.IO in the same
  service with the Redis adapter, so collab real-time load stays off the main API.
- Authorship: every Yjs update is stored append-only with user id and time;
  Y.PermanentUserData maps Yjs client ids to users.
- Storage: Postgres via the existing Prisma schema (new models only); attachments in
  MinIO after ClamAV scanning.

## Naming
- Tables: collab_*. Module: CollabModule. Service: apps/collab. Container: collab.
- Routes: /api/collab/*, /api/collab/admin/*; WebSocket paths /collab/doc and
  /collab/rt (behind nginx on the student door).
- Actions in the action catalogue: prefix COLLAB_ (for example COLLAB_DOC_EDIT_BATCH).
- Course flags: collab_* (for example collab_meeting_log, collab_show_contribution).

## How every prompt ends
1. Run lint, type checks, unit tests and the existing Playwright suite. Fix failures.
2. Append to docs/collab/PROGRESS.md: date, prompt number, what changed, new tables and
   migrations, new routes and their door classification, new flags and defaults, how to
   test it by hand, and open questions.
3. Commit on the current branch with a message starting "collab:". Do not deploy.
4. Stop and summarise for the human reviewer.
