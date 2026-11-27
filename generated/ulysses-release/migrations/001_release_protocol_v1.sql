-- Migration 001_release_protocol_v1 (0.0.0 -> 1.0.0)
-- Description: Initial Ulysses release protocol relational schema.
BEGIN;
INSERT INTO ulysses_schema_migrations (sequence, migration_id, from_version, to_version, migration_digest)
VALUES (1, '001_release_protocol_v1', '0.0.0', '1.0.0', '31621795aa27d8724f7165588dfb1f03d56a2f5c81cd1b6622640ed42f1eb043')
ON CONFLICT (migration_id) DO NOTHING;
COMMIT;