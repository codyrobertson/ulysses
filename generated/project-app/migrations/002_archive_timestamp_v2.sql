-- Migration 002_archive_timestamp_v2 (1.0.0 -> 2.0.0)
-- Description: Model evolution M1 -> M2: introduce archived_at column, backfill archived rows, and enforce status = 'archived' <=> archived_at IS NOT NULL.
BEGIN;
ALTER TABLE projects ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ;
UPDATE projects SET archived_at = NOW() WHERE status = 'archived' AND archived_at IS NULL;
ALTER TABLE projects DROP CONSTRAINT IF EXISTS chk_projects_archived_timestamp_sync;
ALTER TABLE projects ADD CONSTRAINT chk_projects_archived_timestamp_sync CHECK ((status = 'archived') = (archived_at IS NOT NULL));
INSERT INTO ulysses_schema_migrations (sequence, migration_id, from_version, to_version, migration_digest)
VALUES (2, '002_archive_timestamp_v2', '1.0.0', '2.0.0', 'f057703c53fe152ef6282a563e6f254cd5d69d4d250969cf3ab33ef98719390d')
ON CONFLICT (migration_id) DO NOTHING;
COMMIT;