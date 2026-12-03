-- Collaborative project course, shared-document activity actions
-- (docs/collab/DESIGN.md section 7). Additive.
ALTER TYPE "ActivityAction" ADD VALUE IF NOT EXISTS 'COLLAB_DOC_OPENED';
ALTER TYPE "ActivityAction" ADD VALUE IF NOT EXISTS 'COLLAB_DOC_EDIT_BATCH';
ALTER TYPE "ActivityAction" ADD VALUE IF NOT EXISTS 'COLLAB_DOC_VERSION_VIEWED';
ALTER TYPE "ActivityAction" ADD VALUE IF NOT EXISTS 'COLLAB_DOC_RESTORED';
