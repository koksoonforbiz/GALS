-- Collaborative project course: charts in group spreadsheets (PI request,
-- 6 December 2026). Additive only: one new activity action. The charts
-- themselves live in the shared Yjs document, not in new tables.

ALTER TYPE "ActivityAction" ADD VALUE IF NOT EXISTS 'COLLAB_SHEET_CHART_CHANGED';
