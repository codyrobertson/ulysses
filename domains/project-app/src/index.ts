import {
  command,
  defineDomain,
  e,
  entity,
  enumType,
  field,
  invariant,
  journey,
  journeyStep,
  migration,
  policy,
  relation,
  t,
} from "@ulysses/spec";

export const ProjectAppDomain = defineDomain({
  name: "ProjectApp",
  domainVersion: "2.0.0",
  description:
    "Reference multi-tenant project management domain with relational ownership, optimistic concurrency, idempotency, terminal archiving, and v2 archivedAt evolution.",
  enums: [
    enumType("ActorRole", ["owner", "admin", "member", "outsider"]),
    enumType("ProjectStatus", ["draft", "active", "completed", "archived"]),
  ],
  entities: [
    entity({
      name: "Organization",
      tableName: "organizations",
      fields: [
        field("id", t.uuid(), { primaryKey: true }),
        field("name", t.string()),
      ],
    }),
    entity({
      name: "User",
      tableName: "users",
      fields: [
        field("id", t.uuid(), { primaryKey: true }),
        field("email", t.string()),
      ],
    }),
    entity({
      name: "Membership",
      tableName: "memberships",
      fields: [
        field("id", t.uuid(), { primaryKey: true }),
        field("userId", t.uuid(), { isActorRef: true }),
        field("orgId", t.uuid(), { isTenantKey: true }),
        field("role", t.enumRef("ActorRole")),
      ],
      uniqueKeys: [
        {
          name: "uq_memberships_user_org",
          columns: ["userId", "orgId"],
        },
      ],
      foreignKeys: [
        {
          name: "fk_membership_user",
          columns: ["userId"],
          targetEntity: "User",
          targetColumns: ["id"],
          invariantRef: "OwnerBelongsToOrganization",
        },
        {
          name: "fk_membership_org",
          columns: ["orgId"],
          targetEntity: "Organization",
          targetColumns: ["id"],
          invariantRef: "TenantIsolation",
        },
      ],
    }),
    entity({
      name: "Project",
      tableName: "projects",
      fields: [
        field("id", t.uuid(), { primaryKey: true }),
        field("orgId", t.uuid(), { isTenantKey: true }),
        field("ownerId", t.uuid(), { isActorRef: true }),
        field("name", t.string()),
        field("status", t.enumRef("ProjectStatus"), { isStatus: true }),
        field("version", t.int(), { isVersion: true }),
        field("archivedAt", t.timestamp(), { nullable: true }),
      ],
      foreignKeys: [
        {
          name: "fk_project_owner_membership",
          columns: ["ownerId", "orgId"],
          targetEntity: "Membership",
          targetColumns: ["userId", "orgId"],
          invariantRef: "OwnerBelongsToOrganization",
        },
      ],
    }),
  ],
  relations: [
    relation({
      name: "ProjectOwnerMembership",
      fromEntity: "Project",
      toEntity: "User",
      throughEntity: "Membership",
      cardinality: "composite-membership",
      mapping: [
        { fromField: "ownerId", toField: "userId" },
        { fromField: "orgId", toField: "orgId" },
      ],
    }),
  ],
  policies: [
    policy({
      name: "TenantAdminWrite",
      description: "Only owners and admins within the same tenant organization may mutate projects.",
      allowedRoles: ["owner", "admin"],
      tenantScoped: true,
    }),
  ],
  commands: [
    command({
      name: "createProject",
      mode: "create",
      targetEntity: "Project",
      targetIdInput: "id",
      inputs: [
        field("id", t.uuid()),
        field("orgId", t.uuid()),
        field("ownerId", t.uuid()),
        field("name", t.string()),
      ],
      authorize: e.and(
        e.eq(e.actor("orgId"), e.input("orgId")),
        e.inList(e.actor("role"), ["owner", "admin"])
      ),
      idempotent: true,
      versionChecked: false,
      preconditions: [
        {
          name: "OwnerMustBelongToOrg",
          guard: e.existsRelated("Membership", [
            { targetField: "userId", value: e.input("ownerId") },
            { targetField: "orgId", value: e.input("orgId") },
          ]),
        },
      ],
      effects: [
        { field: "id", value: e.input("id") },
        { field: "orgId", value: e.input("orgId") },
        { field: "ownerId", value: e.input("ownerId") },
        { field: "name", value: e.input("name") },
        { field: "status", value: e.lit("draft") },
        { field: "version", value: e.lit(1) },
        { field: "archivedAt", value: e.lit(null) },
      ],
    }),
    command({
      name: "activateProject",
      mode: "mutate",
      targetEntity: "Project",
      targetIdInput: "id",
      inputs: [field("id", t.uuid()), field("expectedVersion", t.int())],
      authorize: e.and(
        e.eq(e.actor("orgId"), e.target("orgId")),
        e.inList(e.actor("role"), ["owner", "admin"])
      ),
      idempotent: true,
      versionChecked: true,
      lifecycle: {
        statusField: "status",
        allowedFrom: ["draft"],
        toStatus: "active",
      },
      effects: [
        { field: "status", value: e.lit("active") },
        { field: "version", value: e.add(e.target("version"), e.lit(1)) },
      ],
    }),
    command({
      name: "completeProject",
      mode: "mutate",
      targetEntity: "Project",
      targetIdInput: "id",
      inputs: [field("id", t.uuid()), field("expectedVersion", t.int())],
      authorize: e.and(
        e.eq(e.actor("orgId"), e.target("orgId")),
        e.inList(e.actor("role"), ["owner", "admin"])
      ),
      idempotent: true,
      versionChecked: true,
      lifecycle: {
        statusField: "status",
        allowedFrom: ["active"],
        toStatus: "completed",
      },
      effects: [
        { field: "status", value: e.lit("completed") },
        { field: "version", value: e.add(e.target("version"), e.lit(1)) },
      ],
    }),
    command({
      name: "archiveProject",
      mode: "mutate",
      targetEntity: "Project",
      targetIdInput: "id",
      inputs: [
        field("id", t.uuid()),
        field("expectedVersion", t.int()),
        field("archivedAt", t.timestamp(), { nullable: true }),
      ],
      authorize: e.and(
        e.eq(e.actor("orgId"), e.target("orgId")),
        e.inList(e.actor("role"), ["owner", "admin"])
      ),
      idempotent: true,
      versionChecked: true,
      lifecycle: {
        statusField: "status",
        allowedFrom: ["draft", "active", "completed"],
        toStatus: "archived",
      },
      preconditions: [
        {
          name: "ArchiveTimestampRequired",
          guard: e.isNotNull(e.input("archivedAt")),
        },
      ],
      effects: [
        { field: "status", value: e.lit("archived") },
        { field: "version", value: e.add(e.target("version"), e.lit(1)) },
        { field: "archivedAt", value: e.input("archivedAt") },
      ],
    }),
  ],
  invariants: [
    invariant({
      name: "OwnerBelongsToOrganization",
      description:
        "Every project owner must hold a membership in the project's owning organization.",
      category: "Relational",
      targetEntity: "Project",
      formula: e.forallEntities(
        "Project",
        "p",
        e.existsRelated("Membership", [
          { targetField: "userId", value: e.varField("p", "ownerId") },
          { targetField: "orgId", value: e.varField("p", "orgId") },
        ])
      ),
      verifyIn: ["Alloy", "Quint"],
      enforceAt: ["StaticType", "PostgresDDL", "EffectGuard"],
    }),
    invariant({
      name: "TenantIsolation",
      description: "Every project belongs to a single immutable organization tenant.",
      category: "TenantIsolation",
      targetEntity: "Project",
      formula: e.forallEntities("Project", "p", e.isNotNull(e.varField("p", "orgId"))),
      verifyIn: ["Alloy", "Quint"],
      enforceAt: ["PostgresDDL", "EffectGuard"],
    }),
    invariant({
      name: "ArchivedIsTerminal",
      description: "Once a project enters archived status, no lifecycle transition can leave it.",
      category: "LifecycleTerminal",
      targetEntity: "Project",
      formula: e.implies(
        e.eq(e.target("status"), e.lit("archived")),
        e.isNotNull(e.target("archivedAt"))
      ),
      verifyIn: ["Quint"],
      enforceAt: ["EffectGuard", "AtomicTransaction"],
      terminalStates: ["archived"],
    }),
    invariant({
      name: "MonotonicVersion",
      description: "Project optimistic concurrency version starts at 1 and increases strictly.",
      category: "TemporalMonotonic",
      targetEntity: "Project",
      formula: e.gte(e.target("version"), e.lit(1)),
      verifyIn: ["Quint"],
      enforceAt: ["PostgresDDL", "EffectGuard"],
      monotonicField: "version",
    }),
    invariant({
      name: "ArchivedTimestampSync",
      description: "status = archived iff archivedAt != null (introduced in v2 migration).",
      category: "MigrationEquivalence",
      targetEntity: "Project",
      formula: e.iff(
        e.eq(e.target("status"), e.lit("archived")),
        e.isNotNull(e.target("archivedAt"))
      ),
      verifyIn: ["Quint"],
      enforceAt: ["PostgresDDL", "EffectGuard", "MigrationRunner"],
    }),
  ],
  journeys: [
    journey({
      name: "HappyPathProjectLifecycle",
      description: "Owner creates, activates, completes, and archives a project cleanly.",
      tags: ["happy-path", "lifecycle"],
      steps: [
        journeyStep("create-draft", {
          actorId: "11111111-1111-4111-8111-111111111111",
          actorRole: "owner",
          actorOrgId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
          command: "createProject",
          idempotencyKey: "j-happy-1",
          input: {
            id: "22222222-2222-4222-8222-222222222222",
            orgId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
            ownerId: "11111111-1111-4111-8111-111111111111",
            name: "Ulysses Core",
          },
          expectedOutcome: "Committed",
        }),
        journeyStep("activate-project", {
          actorId: "11111111-1111-4111-8111-111111111111",
          actorRole: "owner",
          actorOrgId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
          command: "activateProject",
          idempotencyKey: "j-happy-2",
          input: {
            id: "22222222-2222-4222-8222-222222222222",
            expectedVersion: 1,
          },
          expectedOutcome: "Committed",
        }),
        journeyStep("complete-project", {
          actorId: "11111111-1111-4111-8111-111111111111",
          actorRole: "admin",
          actorOrgId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
          command: "completeProject",
          idempotencyKey: "j-happy-3",
          input: {
            id: "22222222-2222-4222-8222-222222222222",
            expectedVersion: 2,
          },
          expectedOutcome: "Committed",
        }),
        journeyStep("archive-project", {
          actorId: "11111111-1111-4111-8111-111111111111",
          actorRole: "owner",
          actorOrgId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
          command: "archiveProject",
          idempotencyKey: "j-happy-4",
          input: {
            id: "22222222-2222-4222-8222-222222222222",
            expectedVersion: 3,
            archivedAt: "2026-11-26T12:00:00Z",
          },
          expectedOutcome: "Committed",
        }),
      ],
    }),
    journey({
      name: "AdversarialPrecedenceAndIsolation",
      description:
        "Exercises every rejection tier: non-member constraint, cross-tenant authorization, idempotency replay/conflict, stale version, missing entity, and terminal transition.",
      tags: ["adversarial", "tenant-isolation", "concurrency", "idempotency", "lifecycle"],
      steps: [
        journeyStep("reject-non-member-owner", {
          actorId: "11111111-1111-4111-8111-111111111111",
          actorRole: "owner",
          actorOrgId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
          command: "createProject",
          idempotencyKey: "j-adv-1",
          input: {
            id: "33333333-3333-4333-8333-333333333333",
            orgId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
            ownerId: "99999999-9999-4999-8999-999999999999",
            name: "Forbidden Owner",
          },
          expectedOutcome: "ConstraintViolation",
        }),
        journeyStep("create-valid", {
          actorId: "11111111-1111-4111-8111-111111111111",
          actorRole: "owner",
          actorOrgId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
          command: "createProject",
          idempotencyKey: "j-adv-2",
          input: {
            id: "44444444-4444-4444-8444-444444444444",
            orgId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
            ownerId: "11111111-1111-4111-8111-111111111111",
            name: "Tenant Protected",
          },
          expectedOutcome: "Committed",
        }),
        journeyStep("idempotent-exact-replay", {
          actorId: "11111111-1111-4111-8111-111111111111",
          actorRole: "owner",
          actorOrgId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
          command: "createProject",
          idempotencyKey: "j-adv-2",
          input: {
            id: "44444444-4444-4444-8444-444444444444",
            orgId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
            ownerId: "11111111-1111-4111-8111-111111111111",
            name: "Tenant Protected",
          },
          expectedOutcome: "IdempotencyReplay",
        }),
        journeyStep("idempotent-payload-conflict", {
          actorId: "11111111-1111-4111-8111-111111111111",
          actorRole: "owner",
          actorOrgId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
          command: "createProject",
          idempotencyKey: "j-adv-2",
          input: {
            id: "44444444-4444-4444-8444-444444444444",
            orgId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
            ownerId: "11111111-1111-4111-8111-111111111111",
            name: "Tampered Payload",
          },
          expectedOutcome: "IdempotencyConflict",
        }),
        journeyStep("reject-cross-tenant-actor", {
          actorId: "55555555-5555-4555-8555-555555555555",
          actorRole: "owner",
          actorOrgId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
          command: "activateProject",
          idempotencyKey: "j-adv-3",
          input: {
            id: "44444444-4444-4444-8444-444444444444",
            expectedVersion: 1,
          },
          expectedOutcome: "Unauthorized",
        }),
        journeyStep("reject-not-found", {
          actorId: "11111111-1111-4111-8111-111111111111",
          actorRole: "owner",
          actorOrgId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
          command: "activateProject",
          idempotencyKey: "j-adv-4",
          input: {
            id: "77777777-7777-4777-8777-777777777777",
            expectedVersion: 1,
          },
          expectedOutcome: "NotFound",
        }),
        journeyStep("reject-stale-version", {
          actorId: "11111111-1111-4111-8111-111111111111",
          actorRole: "owner",
          actorOrgId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
          command: "activateProject",
          idempotencyKey: "j-adv-5",
          input: {
            id: "44444444-4444-4444-8444-444444444444",
            expectedVersion: 99,
          },
          expectedOutcome: "VersionConflict",
        }),
        journeyStep("archive-from-draft", {
          actorId: "11111111-1111-4111-8111-111111111111",
          actorRole: "owner",
          actorOrgId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
          command: "archiveProject",
          idempotencyKey: "j-adv-6",
          input: {
            id: "44444444-4444-4444-8444-444444444444",
            expectedVersion: 1,
            archivedAt: "2026-11-26T12:05:00Z",
          },
          expectedOutcome: "Committed",
        }),
        journeyStep("reject-transition-from-archived", {
          actorId: "11111111-1111-4111-8111-111111111111",
          actorRole: "owner",
          actorOrgId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
          command: "activateProject",
          idempotencyKey: "j-adv-7",
          input: {
            id: "44444444-4444-4444-8444-444444444444",
            expectedVersion: 2,
          },
          expectedOutcome: "InvalidTransition",
        }),
      ],
    }),
  ],
  migrations: [
    migration({
      id: "001_initial_v1",
      sequence: 1,
      fromVersion: "0.0.0",
      toVersion: "1.0.0",
      description: "Initial v1 relational schema with composite ownership FK and version monotonicity.",
      operations: [],
      preservedInvariants: ["OwnerBelongsToOrganization", "TenantIsolation", "MonotonicVersion"],
    }),
    migration({
      id: "002_archive_timestamp_v2",
      sequence: 2,
      fromVersion: "1.0.0",
      toVersion: "2.0.0",
      description:
        "Model evolution M1 -> M2: introduce archived_at column, backfill archived rows, and enforce status = 'archived' <=> archived_at IS NOT NULL.",
      operations: [
        {
          op: "addColumn",
          entity: "Project",
          field: field("archivedAt", t.timestamp(), { nullable: true }),
        },
        {
          op: "backfill",
          entity: "Project",
          setField: "archivedAt",
          valueExprSql: "NOW()",
          whereSql: "status = 'archived' AND archived_at IS NULL",
        },
        {
          op: "addCheckConstraint",
          entity: "Project",
          constraintName: "chk_projects_archived_timestamp_sync",
          checkSql: "(status = 'archived') = (archived_at IS NOT NULL)",
          invariantRef: "ArchivedTimestampSync",
        },
      ],
      preservedInvariants: [
        "OwnerBelongsToOrganization",
        "TenantIsolation",
        "MonotonicVersion",
        "ArchivedTimestampSync",
      ],
    }),
  ],
});
