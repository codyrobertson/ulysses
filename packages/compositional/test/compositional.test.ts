import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect } from "effect";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { OutboxRelayDomain } from "../../../domains/outbox/src/index.js";
import { ProjectAppDomain } from "../../../domains/project-app/src/index.js";
import { compileDomain } from "../../compiler/src/index.js";
import { validateAndNormalize } from "../../kernel/src/index.js";
import { executeUlyssesCommand, makePgPoolLayer } from "../../runtime/src/index.js";
import {
  PROJECT_ARCHIVE_OUTBOX_CONTRACT,
  executeProjectArchiveWithOutbox,
  verifyContextComposition,
  type ContextInterfaceContract,
} from "../src/index.js";

const ROOT = join(import.meta.dirname, "../../..");
const QUINT_BIN = join(ROOT, "node_modules/.bin/quint");
const COMP_PG_URL = "postgresql://ulysses:ulysses@127.0.0.1:5432/ulysses_comp";

const ORG_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const ORG_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const USER_A = "11111111-1111-4111-8111-111111111111";
const WORKER_A = "33333333-3333-4333-8333-333333333301";
const WORKER_B = "33333333-3333-4333-8333-333333333302";

async function resetCompositionalDb(
  pool: Pool,
  projectSql: string,
  outboxSql: string
): Promise<void> {
  await pool.query(`
    DROP TABLE IF EXISTS outbox_events, worker_nodes, projects, memberships, users, organizations,
      ulysses_audit_events, ulysses_idempotency_receipts, ulysses_schema_migrations CASCADE;
  `);
  await pool.query(projectSql);
  await pool.query(outboxSql);

  await pool.query(
    `INSERT INTO organizations (id, name) VALUES
      ($1, 'Tenant Alpha'),
      ($2, 'Tenant Beta')`,
    [ORG_A, ORG_B]
  );
  await pool.query(
    `INSERT INTO users (id, email) VALUES
      ($1, 'owner-a@alpha.test')`,
    [USER_A]
  );
  await pool.query(
    `INSERT INTO memberships (id, user_id, org_id, role) VALUES
      ('cccccccc-cccc-4ccc-8ccc-cccccccccccc', $1, $2, 'owner')`,
    [USER_A, ORG_A]
  );
  await pool.query(
    `INSERT INTO worker_nodes (id, org_id, active) VALUES
      ($1, $2, true),
      ($3, $4, true)`,
    [WORKER_A, ORG_A, WORKER_B, ORG_B]
  );
}

describe("@ulysses/compositional: Assume-Guarantee + Quint 0.34 + Atomic Project->Outbox Saga", () => {
  const projectCompiled = compileDomain(ProjectAppDomain);
  const outboxCompiled = compileDomain(OutboxRelayDomain);
  let workDir: string;
  let pool: Pool;

  beforeAll(() => {
    workDir = mkdtempSync(join(tmpdir(), "ulysses-compositional-"));
    pool = new Pool({ connectionString: COMP_PG_URL });
  });

  afterAll(async () => {
    await pool.end();
    rmSync(workDir, { recursive: true, force: true });
  });

  it("verifyContextComposition passes valid ProjectApp -> OutboxRelay contract and rejects unmet assumptions", () => {
    const validRes = verifyContextComposition(
      projectCompiled.ir,
      outboxCompiled.ir,
      PROJECT_ARCHIVE_OUTBOX_CONTRACT
    );
    expect(validRes.compatible).toBe(true);
    expect(validRes.unmetAssumptions).toEqual([]);
    expect(validRes.satisfiedAssumptions).toEqual([
      "orgIdMatchesTenant",
      "archiveEmitsTerminalArchivedState",
      "archivedTimestampSynced",
      "workerExistsInTenant",
      "nonNegativeFence",
    ]);
    expect(validRes.compositionalQuintSpec).toContain(
      "module ProjectApp_OutboxRelay_Composition"
    );
    expect(validRes.compositionalQuintSpec).toContain(
      "action archiveProjectAndEnqueueOutbox"
    );

    // 1. Mismatched / unmet assumptions: wrong fence lower bound, missing field, missing invariant
    const badContract: ContextInterfaceContract = {
      ...PROJECT_ARCHIVE_OUTBOX_CONTRACT,
      assumptions: [
        ...PROJECT_ARCHIVE_OUTBOX_CONTRACT.assumptions,
        {
          id: "requireMissingBillingField",
          description: "Producer provides non-existent billingTier field.",
          kind: "producerField",
          producerEntity: "Project",
          producerField: "billingTier",
        },
        {
          id: "requirePositiveInitialFence",
          description: "Consumer expects initial fencingToken >= 1 on enqueue.",
          kind: "consumerMonotonicBound",
          producerEntity: "Project",
          producerCommand: "archiveProject",
          consumerEntity: "OutboxEvent",
          consumerField: "fencingToken",
          consumerCommand: "enqueueOutbox",
          consumerInvariant: "MonotonicFencingToken",
          minValue: 1,
        },
        {
          id: "requireNonExistentInvariant",
          description: "Producer must satisfy a non-existent invariant.",
          kind: "producerInvariant",
          producerEntity: "Project",
          producerInvariant: "DoesNotExist",
        },
      ],
    };

    const badRes = verifyContextComposition(projectCompiled.ir, outboxCompiled.ir, badContract);
    expect(badRes.compatible).toBe(false);
    expect(badRes.unmetAssumptions).toEqual([
      "requireMissingBillingField",
      "requirePositiveInitialFence",
      "requireNonExistentInvariant",
    ]);

    // 2. Producer IR missing TenantIsolation invariant causes orgIdMatchesTenant & workerExistsInTenant to fail
    const noTenantIr = validateAndNormalize({
      ...ProjectAppDomain,
      invariants: ProjectAppDomain.invariants.filter((i) => i.category !== "TenantIsolation"),
      migrations: ProjectAppDomain.migrations.map((m) => ({
        ...m,
        preservedInvariants: m.preservedInvariants.filter((name) => name !== "TenantIsolation"),
      })),
    });
    const noTenantRes = verifyContextComposition(
      noTenantIr,
      outboxCompiled.ir,
      PROJECT_ARCHIVE_OUTBOX_CONTRACT
    );
    expect(noTenantRes.compatible).toBe(false);
    expect(noTenantRes.unmetAssumptions).toContain("orgIdMatchesTenant");
    expect(noTenantRes.unmetAssumptions).toContain("workerExistsInTenant");
  });

  it("verifies emitted compositional Quint 0.34 spec with typecheck + run --invariant=allCompositionalInvariants", () => {
    const res = verifyContextComposition(
      projectCompiled.ir,
      outboxCompiled.ir,
      PROJECT_ARCHIVE_OUTBOX_CONTRACT
    );
    expect(res.compatible).toBe(true);

    const qntPath = join(workDir, "compositional.qnt");
    writeFileSync(qntPath, res.compositionalQuintSpec, "utf8");

    const typecheckRes = spawnSync(QUINT_BIN, ["typecheck", qntPath], { encoding: "utf8" });
    expect(typecheckRes.status).toBe(0);

    const runOut = execFileSync(
      QUINT_BIN,
      [
        "run",
        "--backend=typescript",
        "--seed=0x42",
        "--invariant=allCompositionalInvariants",
        "--max-samples=200",
        "--max-steps=10",
        qntPath,
      ],
      { encoding: "utf8" }
    );
    expect(runOut).toContain("[ok] No violation found");

    // Non-vacuity witness: confirm coupled archive->enqueue and outbox delivery are reachable
    for (const obs of ["obs_coupled_archive_enqueue", "obs_coupled_delivered"]) {
      execFileSync(
        QUINT_BIN,
        [
          "run",
          "--backend=typescript",
          "--seed=0x77",
          "--invariant=allCompositionalInvariants",
          `--observation=${obs}`,
          "--max-samples=400",
          "--max-steps=12",
          qntPath,
        ],
        { encoding: "utf8" }
      );
    }
  }, 45000);

  it("executeProjectArchiveWithOutbox commits projects + outbox_events + 2 audit events + 2 receipts atomically", async () => {
    await resetCompositionalDb(
      pool,
      projectCompiled.bundle.postgresSql,
      outboxCompiled.bundle.postgresSql
    );

    const projectId = "22222222-2222-4222-8222-222222222222";
    const outboxEventId = "55555555-5555-4555-8555-555555555501";

    // Create & activate project first (status='active', version=2)
    const createRes = await Effect.runPromise(
      executeUlyssesCommand(projectCompiled.ir, {
        commandName: "createProject",
        actor: { id: USER_A, role: "owner", orgId: ORG_A },
        idempotencyKey: "comp-setup-create-1",
        input: { id: projectId, orgId: ORG_A, ownerId: USER_A, name: "Compositional Project" },
      }).pipe(Effect.provide(makePgPoolLayer(pool)))
    );
    expect(createRes.outcome).toBe("Committed");

    const activateRes = await Effect.runPromise(
      executeUlyssesCommand(projectCompiled.ir, {
        commandName: "activateProject",
        actor: { id: USER_A, role: "owner", orgId: ORG_A },
        idempotencyKey: "comp-setup-activate-1",
        input: { id: projectId, expectedVersion: 1 },
      }).pipe(Effect.provide(makePgPoolLayer(pool)))
    );
    expect(activateRes.outcome).toBe("Committed");

    const archivedAt = "2026-11-26T14:00:00.000Z";
    const sagaRes = await executeProjectArchiveWithOutbox(
      pool,
      projectCompiled.ir,
      outboxCompiled.ir,
      {
        actor: { id: USER_A, role: "owner", orgId: ORG_A },
        projectId,
        expectedProjectVersion: 2,
        archivedAt,
        outboxEventId,
        workerId: WORKER_A,
        idempotencyKey: "saga-happy-1",
      }
    );

    expect(sagaRes.committed).toBe(true);
    expect(sagaRes.projectOutcome).toBe("Committed");
    expect(sagaRes.outboxOutcome).toBe("Committed");
    expect(sagaRes.project?.status).toBe("archived");
    expect(sagaRes.project?.version).toBe(3);
    expect(sagaRes.outboxEvent?.status).toBe("pending");
    expect(sagaRes.outboxEvent?.fencingToken).toBe(0);
    expect(sagaRes.projectAuditId).not.toBeNull();
    expect(sagaRes.outboxAuditId).not.toBeNull();

    // Verify durable PostgreSQL rows
    const projRow = await pool.query(
      `SELECT status, version, archived_at FROM projects WHERE id = $1`,
      [projectId]
    );
    expect(projRow.rows[0]?.status).toBe("archived");
    expect(projRow.rows[0]?.version).toBe(3);
    expect(projRow.rows[0]?.archived_at).not.toBeNull();

    const outboxRow = await pool.query(
      `SELECT id, org_id, worker_id, fencing_token, status, retry_count, version FROM outbox_events WHERE id = $1`,
      [outboxEventId]
    );
    expect(outboxRow.rows[0]).toEqual({
      id: outboxEventId,
      org_id: ORG_A,
      worker_id: WORKER_A,
      fencing_token: 0,
      status: "pending",
      retry_count: 0,
      version: 1,
    });

    // 2 setup audits + 2 saga audits = 4 total, specifically 2 for this saga
    const auditRows = await pool.query(
      `SELECT domain_name, command_name, entity_name, entity_id, outcome
       FROM ulysses_audit_events
       WHERE audit_id IN ($1, $2)
       ORDER BY command_name ASC`,
      [sagaRes.projectAuditId, sagaRes.outboxAuditId]
    );
    expect(auditRows.rows).toEqual([
      {
        domain_name: "ProjectApp",
        command_name: "archiveProject",
        entity_name: "Project",
        entity_id: projectId,
        outcome: "Committed",
      },
      {
        domain_name: "OutboxRelay",
        command_name: "enqueueOutbox",
        entity_name: "OutboxEvent",
        entity_id: outboxEventId,
        outcome: "Committed",
      },
    ]);

    const receiptRows = await pool.query(
      `SELECT idempotency_key, command_name, outcome
       FROM ulysses_idempotency_receipts
       WHERE idempotency_key IN ('saga-happy-1:archiveProject', 'saga-happy-1:enqueueOutbox')
       ORDER BY idempotency_key ASC`
    );
    expect(receiptRows.rows).toEqual([
      {
        idempotency_key: "saga-happy-1:archiveProject",
        command_name: "archiveProject",
        outcome: "Committed",
      },
      {
        idempotency_key: "saga-happy-1:enqueueOutbox",
        command_name: "enqueueOutbox",
        outcome: "Committed",
      },
    ]);
  });

  it("faultInjectBeforeOutboxCommit rolls back BOTH projects (stays active) and outbox_events (0 rows)", async () => {
    await resetCompositionalDb(
      pool,
      projectCompiled.bundle.postgresSql,
      outboxCompiled.bundle.postgresSql
    );

    const projectId = "22222222-2222-4222-8222-222222222223";
    const outboxEventId = "55555555-5555-4555-8555-555555555502";

    await Effect.runPromise(
      executeUlyssesCommand(projectCompiled.ir, {
        commandName: "createProject",
        actor: { id: USER_A, role: "owner", orgId: ORG_A },
        idempotencyKey: "comp-fault-create-1",
        input: { id: projectId, orgId: ORG_A, ownerId: USER_A, name: "Fault Protected" },
      }).pipe(Effect.provide(makePgPoolLayer(pool)))
    );
    await Effect.runPromise(
      executeUlyssesCommand(projectCompiled.ir, {
        commandName: "activateProject",
        actor: { id: USER_A, role: "owner", orgId: ORG_A },
        idempotencyKey: "comp-fault-activate-1",
        input: { id: projectId, expectedVersion: 1 },
      }).pipe(Effect.provide(makePgPoolLayer(pool)))
    );

    await expect(
      executeProjectArchiveWithOutbox(pool, projectCompiled.ir, outboxCompiled.ir, {
        actor: { id: USER_A, role: "owner", orgId: ORG_A },
        projectId,
        expectedProjectVersion: 2,
        archivedAt: "2026-11-26T14:05:00.000Z",
        outboxEventId,
        workerId: WORKER_A,
        idempotencyKey: "saga-fault-1",
        faultInjectBeforeOutboxCommit: true,
      })
    ).rejects.toThrow(/Simulated mid-saga crash/);

    // Project MUST still be active at version 2 with archived_at = NULL
    const projRow = await pool.query(
      `SELECT status, version, archived_at FROM projects WHERE id = $1`,
      [projectId]
    );
    expect(projRow.rows[0]).toEqual({
      status: "active",
      version: 2,
      archived_at: null,
    });

    // Outbox MUST have 0 rows
    const outboxCount = await pool.query(`SELECT COUNT(*)::int AS c FROM outbox_events`);
    expect(outboxCount.rows[0]?.c).toBe(0);

    // Zero saga audit events or receipts persisted
    const sagaAudits = await pool.query(
      `SELECT COUNT(*)::int AS c FROM ulysses_audit_events WHERE command_name IN ('archiveProject', 'enqueueOutbox')`
    );
    expect(sagaAudits.rows[0]?.c).toBe(0);

    const sagaReceipts = await pool.query(
      `SELECT COUNT(*)::int AS c FROM ulysses_idempotency_receipts WHERE idempotency_key LIKE 'saga-fault-1:%'`
    );
    expect(sagaReceipts.rows[0]?.c).toBe(0);

    // Also prove cross-tenant worker constraint failure in outbox rolls back projects cleanly
    const crossTenantFail = await executeProjectArchiveWithOutbox(
      pool,
      projectCompiled.ir,
      outboxCompiled.ir,
      {
        actor: { id: USER_A, role: "owner", orgId: ORG_A },
        projectId,
        expectedProjectVersion: 2,
        archivedAt: "2026-11-26T14:06:00.000Z",
        outboxEventId,
        workerId: WORKER_B, // belongs to ORG_B, not ORG_A!
        idempotencyKey: "saga-cross-tenant-worker-1",
      }
    );
    expect(crossTenantFail.committed).toBe(false);
    expect(crossTenantFail.projectOutcome).toBe("Committed");
    expect(crossTenantFail.outboxOutcome).toBe("ConstraintViolation");

    const projAfterCrossTenant = await pool.query(
      `SELECT status, version, archived_at FROM projects WHERE id = $1`,
      [projectId]
    );
    expect(projAfterCrossTenant.rows[0]).toEqual({
      status: "active",
      version: 2,
      archived_at: null,
    });
    const outboxAfterCrossTenant = await pool.query(`SELECT COUNT(*)::int AS c FROM outbox_events`);
    expect(outboxAfterCrossTenant.rows[0]?.c).toBe(0);
  });
});
