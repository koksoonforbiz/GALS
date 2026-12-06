-- Collaborative project course: spreadsheet charts pasted into documents as
-- linked charts (PI request, 7 December 2026). Additive only: one new
-- activity action. The links and saved chart copies live in the shared Yjs
-- document, not in new tables.

ALTER TYPE "ActivityAction" ADD VALUE IF NOT EXISTS 'COLLAB_DOC_CHART_CHANGED';
