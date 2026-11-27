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
} from "../../../packages/spec/src/index.js";

export const OutboxRelayDomain = defineDomain({
  name: "OutboxRelay",
  domainVersion: "1.0.0",
  description:
    "Distributed outbox relay domain with tenant-scoped worker nodes, monotonic fencing tokens, lease reclamation, and stale-worker rejection.",
  enums: [
    enumType("RelayRole", ["producer", "worker", "supervisor"]),
    enumType("OutboxStatus", ["pending", "leased", "delivered", "dead_letter"]),
  ],
  entities: [
    entity({
      name: "WorkerNode",
      tableName: "worker_nodes",
      fields: [
        field("id", t.uuid(), { primaryKey: true }),
        field("orgId", t.uuid(), { isTenantKey: true }),
        field("active", t.bool()),
      ],
      uniqueKeys: [
        {
          name: "uq_worker_nodes_id_org",
          columns: ["id", "orgId"],
        },
      ],
    }),
    entity({
      name: "OutboxEvent",
      tableName: "outbox_events",
      fields: [
        field("id", t.uuid(), { primaryKey: true }),
        field("orgId", t.uuid(), { isTenantKey: true }),
        field("workerId", t.uuid(), { isActorRef: true }),
        field("fencingToken", t.int()),
        field("status", t.enumRef("OutboxStatus"), { isStatus: true }),
        field("retryCount", t.int()),
        field("version", t.int(), { isVersion: true }),
      ],
      foreignKeys: [
        {
          name: "fk_outbox_worker_tenant",
          columns: ["workerId", "orgId"],
          targetEntity: "WorkerNode",
          targetColumns: ["id", "orgId"],
          invariantRef: "OutboxWorkerBoundToTenant",
        },
      ],
    }),
  ],
  relations: [
    relation({
      name: "OutboxEventWorker",
      fromEntity: "OutboxEvent",
      toEntity: "WorkerNode",
      cardinality: "one-to-many",
      mapping: [
        { fromField: "workerId", toField: "id" },
        { fromField: "orgId", toField: "orgId" },
      ],
    }),
  ],
  policies: [
    policy({
      name: "OutboxTenantIsolation",
      description:
        "Producers enqueue events, workers acquire leases and mark deliveries, and supervisors reclaim expired leases within their tenant org.",
      allowedRoles: ["producer", "worker", "supervisor"],
      tenantScoped: true,
    }),
  ],
  commands: [
    command({
      name: "enqueueOutbox",
      mode: "create",
      targetEntity: "OutboxEvent",
      targetIdInput: "id",
      inputs: [
        field("id", t.uuid()),
        field("orgId", t.uuid()),
        field("workerId", t.uuid()),
      ],
      authorize: e.and(
        e.eq(e.actor("orgId"), e.input("orgId")),
        e.inList(e.actor("role"), ["producer", "supervisor"])
      ),
      idempotent: true,
      versionChecked: false,
      preconditions: [
        {
          name: "WorkerExistsInTenant",
          guard: e.existsRelated("WorkerNode", [
            { targetField: "id", value: e.input("workerId") },
            { targetField: "orgId", value: e.input("orgId") },
          ]),
        },
      ],
      effects: [
        { field: "id", value: e.input("id") },
        { field: "orgId", value: e.input("orgId") },
        { field: "workerId", value: e.input("workerId") },
        { field: "fencingToken", value: e.lit(0) },
        { field: "status", value: e.lit("pending") },
        { field: "retryCount", value: e.lit(0) },
        { field: "version", value: e.lit(1) },
      ],
    }),
    command({
      name: "acquireLease",
      mode: "mutate",
      targetEntity: "OutboxEvent",
      targetIdInput: "id",
      inputs: [
        field("id", t.uuid()),
        field("expectedVersion", t.int()),
        field("workerId", t.uuid()),
      ],
      authorize: e.and(
        e.eq(e.actor("orgId"), e.target("orgId")),
        e.inList(e.actor("role"), ["worker", "supervisor"])
      ),
      idempotent: true,
      versionChecked: true,
      lifecycle: {
        statusField: "status",
        allowedFrom: ["pending"],
        toStatus: "leased",
      },
      preconditions: [
        {
          name: "WorkerExistsInTenant",
          guard: e.existsRelated("WorkerNode", [
            { targetField: "id", value: e.input("workerId") },
            { targetField: "orgId", value: e.target("orgId") },
          ]),
        },
      ],
      effects: [
        { field: "workerId", value: e.input("workerId") },
        { field: "fencingToken", value: e.add(e.target("fencingToken"), e.lit(1)) },
        { field: "status", value: e.lit("leased") },
        { field: "version", value: e.add(e.target("version"), e.lit(1)) },
      ],
    }),
    command({
      name: "markDelivered",
      mode: "mutate",
      targetEntity: "OutboxEvent",
      targetIdInput: "id",
      inputs: [
        field("id", t.uuid()),
        field("expectedVersion", t.int()),
        field("fencingToken", t.int()),
      ],
      authorize: e.and(
        e.eq(e.actor("orgId"), e.target("orgId")),
        e.inList(e.actor("role"), ["worker", "supervisor"])
      ),
      idempotent: true,
      versionChecked: true,
      lifecycle: {
        statusField: "status",
        allowedFrom: ["leased"],
        toStatus: "delivered",
      },
      preconditions: [
        {
          name: "ValidFencingToken",
          guard: e.eq(e.input("fencingToken"), e.target("fencingToken")),
        },
      ],
      effects: [
        { field: "status", value: e.lit("delivered") },
        { field: "version", value: e.add(e.target("version"), e.lit(1)) },
      ],
    }),
    command({
      name: "reclaimExpiredLease",
      mode: "mutate",
      targetEntity: "OutboxEvent",
      targetIdInput: "id",
      inputs: [
        field("id", t.uuid()),
        field("expectedVersion", t.int()),
        field("nextStatus", t.enumRef("OutboxStatus")),
      ],
      authorize: e.and(
        e.eq(e.actor("orgId"), e.target("orgId")),
        e.inList(e.actor("role"), ["supervisor"])
      ),
      idempotent: true,
      versionChecked: true,
      lifecycle: {
        statusField: "status",
        allowedFrom: ["leased"],
        toStatus: "pending",
      },
      preconditions: [
        {
          name: "ValidReclaimStatus",
          guard: e.inList(e.input("nextStatus"), ["pending", "dead_letter"]),
        },
      ],
      effects: [
        { field: "fencingToken", value: e.add(e.target("fencingToken"), e.lit(1)) },
        { field: "retryCount", value: e.add(e.target("retryCount"), e.lit(1)) },
        { field: "status", value: e.input("nextStatus") },
        { field: "version", value: e.add(e.target("version"), e.lit(1)) },
      ],
    }),
  ],
  invariants: [
    invariant({
      name: "OutboxWorkerBoundToTenant",
      description: "Every outbox event references a WorkerNode belonging to the same organization tenant.",
      category: "Relational",
      targetEntity: "OutboxEvent",
      formula: e.forallEntities(
        "OutboxEvent",
        "ev",
        e.existsRelated("WorkerNode", [
          { targetField: "id", value: e.varField("ev", "workerId") },
          { targetField: "orgId", value: e.varField("ev", "orgId") },
        ])
      ),
      verifyIn: ["Alloy", "Quint"],
      enforceAt: ["PostgresDDL", "EffectGuard"],
    }),
    invariant({
      name: "MonotonicFencingToken",
      description: "Outbox fencing token starts at 0 and increases strictly across leases and reclaims.",
      category: "TemporalMonotonic",
      targetEntity: "OutboxEvent",
      formula: e.gte(e.target("fencingToken"), e.lit(0)),
      verifyIn: ["Quint"],
      enforceAt: ["PostgresDDL", "EffectGuard"],
      monotonicField: "fencingToken",
    }),
    invariant({
      name: "MonotonicOutboxVersion",
      description: "Outbox optimistic concurrency version starts at 1 and increases monotonically.",
      category: "TemporalMonotonic",
      targetEntity: "OutboxEvent",
      formula: e.gte(e.target("version"), e.lit(1)),
      verifyIn: ["Quint"],
      enforceAt: ["PostgresDDL", "EffectGuard"],
      monotonicField: "version",
    }),
    invariant({
      name: "DeliveredHasPositiveFence",
      description: "Any delivered outbox event must carry a strictly positive fencing token (>= 1).",
      category: "TemporalSafety",
      targetEntity: "OutboxEvent",
      formula: e.implies(
        e.eq(e.target("status"), e.lit("delivered")),
        e.gte(e.target("fencingToken"), e.lit(1))
      ),
      verifyIn: ["Quint"],
      enforceAt: ["PostgresDDL", "EffectGuard"],
    }),
  ],
  journeys: [
    journey({
      name: "FencingTokenRejectsStaleWorker",
      description:
        "Demonstrates a stale worker with an old fencing token receiving ConstraintViolation after reclaimExpiredLease bumps the fencing token and a new worker acquires a fresh lease.",
      tags: ["adversarial", "concurrency", "lifecycle", "tenant-isolation"],
      steps: [
        journeyStep("enqueue-outbox", {
          actorId: "11111111-1111-4111-8111-111111111101",
          actorRole: "producer",
          actorOrgId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
          command: "enqueueOutbox",
          idempotencyKey: "outbox-fence-1",
          input: {
            id: "22222222-2222-4222-8222-222222222201",
            orgId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
            workerId: "33333333-3333-4333-8333-333333333301",
          },
          expectedOutcome: "Committed",
        }),
        journeyStep("acquire-initial-lease", {
          actorId: "33333333-3333-4333-8333-333333333301",
          actorRole: "worker",
          actorOrgId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
          command: "acquireLease",
          idempotencyKey: "outbox-fence-2",
          input: {
            id: "22222222-2222-4222-8222-222222222201",
            expectedVersion: 1,
            workerId: "33333333-3333-4333-8333-333333333301",
          },
          expectedOutcome: "Committed",
        }),
        journeyStep("reclaim-expired-lease", {
          actorId: "44444444-4444-4444-8444-444444444401",
          actorRole: "supervisor",
          actorOrgId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
          command: "reclaimExpiredLease",
          idempotencyKey: "outbox-fence-3",
          input: {
            id: "22222222-2222-4222-8222-222222222201",
            expectedVersion: 2,
            nextStatus: "pending",
          },
          expectedOutcome: "Committed",
        }),
        journeyStep("reacquire-lease-worker2", {
          actorId: "33333333-3333-4333-8333-333333333302",
          actorRole: "worker",
          actorOrgId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
          command: "acquireLease",
          idempotencyKey: "outbox-fence-4",
          input: {
            id: "22222222-2222-4222-8222-222222222201",
            expectedVersion: 3,
            workerId: "33333333-3333-4333-8333-333333333302",
          },
          expectedOutcome: "Committed",
        }),
        journeyStep("reject-stale-worker-fencing-token", {
          actorId: "33333333-3333-4333-8333-333333333301",
          actorRole: "worker",
          actorOrgId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
          command: "markDelivered",
          idempotencyKey: "outbox-fence-5",
          input: {
            id: "22222222-2222-4222-8222-222222222201",
            expectedVersion: 4,
            fencingToken: 1,
          },
          expectedOutcome: "ConstraintViolation",
        }),
        journeyStep("deliver-with-current-fencing-token", {
          actorId: "33333333-3333-4333-8333-333333333302",
          actorRole: "worker",
          actorOrgId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
          command: "markDelivered",
          idempotencyKey: "outbox-fence-6",
          input: {
            id: "22222222-2222-4222-8222-222222222201",
            expectedVersion: 4,
            fencingToken: 3,
          },
          expectedOutcome: "Committed",
        }),
      ],
    }),
  ],
  migrations: [
    migration({
      id: "001_outbox_relay_v1",
      sequence: 1,
      fromVersion: "0.0.0",
      toVersion: "1.0.0",
      description: "Initial distributed outbox relay schema with worker tenant FK and monotonic fencing token checks.",
      operations: [],
      preservedInvariants: [
        "OutboxWorkerBoundToTenant",
        "MonotonicFencingToken",
        "MonotonicOutboxVersion",
        "DeliveredHasPositiveFence",
      ],
    }),
  ],
});
