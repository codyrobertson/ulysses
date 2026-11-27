-- Migration 001_initial_v1 (0.0.0 -> 1.0.0)
-- Description: Initial v1 relational schema with composite ownership FK and version monotonicity.
BEGIN;
INSERT INTO ulysses_schema_migrations (sequence, migration_id, from_version, to_version, migration_digest)
VALUES (1, '001_initial_v1', '0.0.0', '1.0.0', 'f057703c53fe152ef6282a563e6f254cd5d69d4d250969cf3ab33ef98719390d')
ON CONFLICT (migration_id) DO NOTHING;
COMMIT;