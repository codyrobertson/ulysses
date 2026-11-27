-- Generated deterministically by @ulysses/compiler v0.3.0
-- Domain: UlyssesRelease v1.0.0
-- SourceDigest: 31621795aa27d8724f7165588dfb1f03d56a2f5c81cd1b6622640ed42f1eb043

CREATE TABLE IF NOT EXISTS source_revisions (
  id UUID NOT NULL PRIMARY KEY,
  org_id UUID NOT NULL,
  revision_tag TEXT NOT NULL,
  source_digest TEXT NOT NULL,
  version INTEGER NOT NULL,
  CONSTRAINT uq_source_revision_id_org UNIQUE (id, org_id)
);

CREATE TABLE IF NOT EXISTS release_pipelines (
  id UUID NOT NULL PRIMARY KEY,
  org_id UUID NOT NULL,
  revision_id UUID NOT NULL,
  source_digest TEXT NOT NULL,
  artifact_digest TEXT,
  evidence_digest TEXT,
  package_digest TEXT,
  artifact_status TEXT NOT NULL,
  CONSTRAINT chk_release_pipelines_artifact_status_enum CHECK (artifact_status IN ('missing', 'generated', 'stale')),
  checks_passed INTEGER NOT NULL,
  checks_required INTEGER NOT NULL,
  package_status TEXT NOT NULL,
  CONSTRAINT chk_release_pipelines_package_status_enum CHECK (package_status IN ('unbuilt', 'built', 'invalidated')),
  release_status TEXT NOT NULL,
  CONSTRAINT chk_release_pipelines_release_status_enum CHECK (release_status IN ('pending', 'granted', 'revoked')),
  version INTEGER NOT NULL,
  CONSTRAINT fk_pipeline_revision_tenant FOREIGN KEY (revision_id, org_id) REFERENCES source_revisions (id, org_id),
  CONSTRAINT chk_release_pipelines_monotonic_pipeline_version CHECK ((version >= 1)),
  CONSTRAINT chk_release_pipelines_package_requires_passing_evidence CHECK (((NOT (package_status = 'built')) OR ((artifact_status = 'generated') AND (checks_passed >= checks_required) AND (artifact_digest IS NOT NULL) AND (evidence_digest IS NOT NULL)))),
  CONSTRAINT chk_release_pipelines_release_requires_built_and_current CHECK (((NOT (release_status = 'granted')) OR ((artifact_status = 'generated') AND (package_status = 'built') AND (checks_passed >= checks_required) AND (package_digest IS NOT NULL))))
);

CREATE TABLE IF NOT EXISTS ulysses_audit_events (
  audit_id UUID PRIMARY KEY,
  domain_name TEXT NOT NULL,
  command_name TEXT NOT NULL,
  entity_name TEXT NOT NULL,
  entity_id UUID NOT NULL,
  actor_id UUID NOT NULL,
  actor_role TEXT NOT NULL,
  actor_org_id UUID NOT NULL,
  outcome TEXT NOT NULL,
  payload_hash TEXT NOT NULL,
  before_state JSONB,
  after_state JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS ulysses_idempotency_receipts (
  idempotency_key TEXT PRIMARY KEY,
  command_name TEXT NOT NULL,
  payload_hash TEXT NOT NULL,
  outcome TEXT NOT NULL,
  result_snapshot JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS ulysses_schema_migrations (
  sequence INTEGER PRIMARY KEY,
  migration_id TEXT UNIQUE NOT NULL,
  from_version TEXT NOT NULL,
  to_version TEXT NOT NULL,
  migration_digest TEXT NOT NULL,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
