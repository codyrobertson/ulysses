-- Generated deterministically by @ulysses/compiler v0.3.0
-- Domain: ProjectApp v2.0.0
-- SourceDigest: f057703c53fe152ef6282a563e6f254cd5d69d4d250969cf3ab33ef98719390d

CREATE TABLE IF NOT EXISTS users (
  id UUID NOT NULL PRIMARY KEY,
  email TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS organizations (
  id UUID NOT NULL PRIMARY KEY,
  name TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS memberships (
  id UUID NOT NULL PRIMARY KEY,
  user_id UUID NOT NULL,
  org_id UUID NOT NULL,
  role TEXT NOT NULL,
  CONSTRAINT chk_memberships_role_enum CHECK (role IN ('owner', 'admin', 'member', 'outsider')),
  CONSTRAINT uq_memberships_user_org UNIQUE (user_id, org_id),
  CONSTRAINT fk_membership_user FOREIGN KEY (user_id) REFERENCES users (id),
  CONSTRAINT fk_membership_org FOREIGN KEY (org_id) REFERENCES organizations (id)
);

CREATE TABLE IF NOT EXISTS projects (
  id UUID NOT NULL PRIMARY KEY,
  org_id UUID NOT NULL,
  owner_id UUID NOT NULL,
  name TEXT NOT NULL,
  status TEXT NOT NULL,
  CONSTRAINT chk_projects_status_enum CHECK (status IN ('draft', 'active', 'completed', 'archived')),
  version INTEGER NOT NULL,
  archived_at TIMESTAMPTZ,
  CONSTRAINT fk_project_owner_membership FOREIGN KEY (owner_id, org_id) REFERENCES memberships (user_id, org_id),
  CONSTRAINT chk_projects_archived_timestamp_sync CHECK (((status = 'archived') = (archived_at IS NOT NULL))),
  CONSTRAINT chk_projects_monotonic_version CHECK ((version >= 1)),
  CONSTRAINT chk_projects_tenant_isolation CHECK ((org_id IS NOT NULL))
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
