import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect } from "effect";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { OutboxRelayDomain } from "../../../domains/outbox/src/index.js";
import { ProjectAppDomain } from "../../../domains/project-app/src/index.js";
import { compileDomain } from "../../../packages/compiler/src/index.js";
import { validateAndNormalize } from "../../../packages/kernel/src/index.js";
import { executeUlyssesCommand, makePgPoolLayer } from "../../../packages/runtime/src/index.js";
import { field, t, type DomainSpec, type MigrationOp } from "../../../packages/spec/src/index.js";
import { verifyRollingMigrationSafety } from "../src/index.js";

const ROOT = join(import.meta.dirname, "../../..");
const ALLOY_BIN = join(ROOT, ".tools/alloy-6.2.0/bin/alloy");
const QUINT_BIN = join(ROOT, "node_modules/.bin/quint");
const DIST_PG_URL = "postgresql://ulysses:ulysses@127.0.0.1:5432/ulysses_dist";

const ORG_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const WORKER_1 = "33333333-3333-4333-8333-333333333301";
const WORKER_2 = "33333333-3333-4333-8333-333333333302";

function runAlloyExec(outDir: string, alsPath: string): string {
  const res = spawnSync(ALLOY_BIN, ["exec", "-o", outDir, "-f", alsPath], { encoding: "utf8" });
  if (res.status !== 0) {
    throw new Error(`Alloy failed (${res.status}): ${res.stdout}\n${res.stderr}`);
  }
  return `${res.stdout ?? ""}\n${res.stderr ?? ""}`;
}

async function resetOutboxDb(pool: Pool, schemaSql: string): Promise<void> {
  await pool.query(`
    DROP TABLE IF EXISTS outbox_events, worker_nodes,
      ulysses_audit_events, ulysses_idempotency_receipts, ulysses_schema_migrations CASCADE;
  `);
  await pool.query(schemaSql);
  await pool.query(
    `INSERT INTO worker_nodes (id, org_id, active) VALUES
      ($1, $2, true),
      ($3, $2, true)`,
    [WORKER_1, ORG_A, WORKER_2]
  );
}

describe("@ulysses/distributed: OutboxRelayDomain + Two-Phase Expand-Contract Validator", () => {
  const outboxCompiled = compileDomain(OutboxRelayDomain);
  let workDir: string;
  let pool: Pool;

  beforeAll(() => {
    workDir = mkdtempSync(join(tmpdir(), "ulysses-distributed-"));
    pool = new Pool({ connectionString: DIST_PG_URL });
  });

  afterAll(async () => {
    await pool.end();
    rmSync(workDir, { recursive: true, force: true });
  });

  it("compiles OutboxRelayDomain cleanly and passes translation validation", () => {
    expect(outboxCompiled.translationValidation.valid).toBe(true);
    expect(outboxCompiled.bundle.alloyAls).toContain("sig WorkerNode");
    expect(outboxCompiled.bundle.alloyAls).toContain("sig OutboxEvent");
    expect(outboxCompiled.bundle.alloyAls).toContain("assert OutboxWorkerBoundToTenant");
    expect(outboxCompiled.bundle.quintQnt).toContain("action enqueueOutbox");
    expect(outboxCompiled.bundle.quintQnt).toContain("action acquireLease");
    expect(outboxCompiled.bundle.quintQnt).toContain("action markDelivered");
    expect(outboxCompiled.bundle.quintQnt).toContain("action reclaimExpiredLease");
    expect(outboxCompiled.bundle.postgresSql).toContain("CONSTRAINT fk_outbox_worker_tenant FOREIGN KEY");
    expect(outboxCompiled.bundle.postgresSql).toContain("CONSTRAINT uq_worker_nodes_id_org UNIQUE");
  });

  it("verifies OutboxWorkerBoundToTenant (UNSAT) and NonVacuityWitness (SAT) in Alloy 6", () => {
    const alsPath = join(workDir, "outbox.als");
    const alloyOutDir = join(workDir, "alloy_out");
    writeFileSync(alsPath, outboxCompiled.bundle.alloyAls, "utf8");

    const out = runAlloyExec(alloyOutDir, alsPath);
    expect(out).toMatch(/check\s+OutboxWorkerBoundToTenant[^\n]*\bUNSAT\b/);
    expect(out).toMatch(/run\s+NonVacuityWitness[^\n]*\bSAT\b/);

    // Fault injection: removing FK fact must produce a counterexample (SAT)
    const brokenAlsPath = join(workDir, "outbox_broken.als");
    const brokenOutDir = join(workDir, "alloy_broken");
    const brokenAls = outboxCompiled.bundle.alloyAls.replace(
      /fact FK_fk_outbox_worker_tenant \{[^}]*\}/,
      "// fault injected: composite FK removed"
    );
    writeFileSync(brokenAlsPath, brokenAls, "utf8");
    const brokenOut = runAlloyExec(brokenOutDir, brokenAlsPath);
    expect(brokenOut).toMatch(/check\s+OutboxWorkerBoundToTenant[^\n]*\bSAT\b/);
  }, 20000);

  it("verifies all temporal and monotonic invariants in Quint 0.34", () => {
    const qntPath = join(workDir, "outbox.qnt");
    writeFileSync(qntPath, outboxCompiled.bundle.quintQnt, "utf8");

    const quintOut = execFileSync(
      QUINT_BIN,
      [
        "run",
        "--backend=typescript",
        "--seed=0x42",
        "--invariant=allInvariants",
        "--max-samples=200",
        "--max-steps=10",
        qntPath,
      ],
      { encoding: "utf8" }
    );
    expect(quintOut).toContain("[ok] No violation found");
  }, 30000);

  it("runs FencingTokenRejectsStaleWorker journey and enforces DDL constraints against live PostgreSQL", async () => {
    await resetOutboxDb(pool, outboxCompiled.bundle.postgresSql);

    const journey = outboxCompiled.ir.journeys.find(
      (j) => j.name === "FencingTokenRejectsStaleWorker"
    );
    expect(journey).toBeDefined();

    for (const step of journey!.steps) {
      const res = await Effect.runPromise(
        executeUlyssesCommand(outboxCompiled.ir, {
          commandName: step.command,
          actor: {
            id: step.actorId,
            role: step.actorRole,
            orgId: step.actorOrgId,
          },
          idempotencyKey: `${journey!.name}:${step.idempotencyKey}`,
          input: step.input,
        }).pipe(Effect.provide(makePgPoolLayer(pool)))
      );
      expect(res.outcome).toBe(step.expectedOutcome);
    }

    // Verify final durable row state after stale worker rejection and worker2 delivery
    const rowRes = await pool.query(
      `SELECT worker_id, fencing_token, status, retry_count, version FROM outbox_events WHERE id = $1`,
      ["22222222-2222-4222-8222-222222222201"]
    );
    expect(rowRes.rows[0]).toEqual({
      worker_id: WORKER_2,
      fencing_token: 3,
      status: "delivered",
      retry_count: 1,
      version: 5,
    });

    // Also verify reclaimExpiredLease -> dead_letter transition
    const deadLetterId = "22222222-2222-4222-8222-222222222202";
    const enq = await Effect.runPromise(
      executeUlyssesCommand(outboxCompiled.ir, {
        commandName: "enqueueOutbox",
        actor: { id: "11111111-1111-4111-8111-111111111101", role: "producer", orgId: ORG_A },
        idempotencyKey: "dl-1",
        input: { id: deadLetterId, orgId: ORG_A, workerId: WORKER_1 },
      }).pipe(Effect.provide(makePgPoolLayer(pool)))
    );
    expect(enq.outcome).toBe("Committed");

    const lease = await Effect.runPromise(
      executeUlyssesCommand(outboxCompiled.ir, {
        commandName: "acquireLease",
        actor: { id: WORKER_1, role: "worker", orgId: ORG_A },
        idempotencyKey: "dl-2",
        input: { id: deadLetterId, expectedVersion: 1, workerId: WORKER_1 },
      }).pipe(Effect.provide(makePgPoolLayer(pool)))
    );
    expect(lease.outcome).toBe("Committed");

    const reclaimDl = await Effect.runPromise(
      executeUlyssesCommand(outboxCompiled.ir, {
        commandName: "reclaimExpiredLease",
        actor: { id: "44444444-4444-4444-8444-444444444401", role: "supervisor", orgId: ORG_A },
        idempotencyKey: "dl-3",
        input: { id: deadLetterId, expectedVersion: 2, nextStatus: "dead_letter" },
      }).pipe(Effect.provide(makePgPoolLayer(pool)))
    );
    expect(reclaimDl.outcome).toBe("Committed");
    expect(reclaimDl.entity?.status).toBe("dead_letter");
    expect(reclaimDl.entity?.fencingToken).toBe(2);
    expect(reclaimDl.entity?.retryCount).toBe(1);

    // Direct SQL bypasses must be rejected by PostgresDDL constraints
    // 1. Composite FK violation (23503) for non-existent / cross-tenant worker
    await expect(
      pool.query(
        `INSERT INTO outbox_events (id, org_id, worker_id, fencing_token, status, retry_count, version)
         VALUES ('eeee0000-0000-4000-8000-000000000001', $1, '99999999-9999-4999-8999-999999999999', 0, 'pending', 0, 1)`,
        [ORG_A]
      )
    ).rejects.toMatchObject({ code: "23503" });

    // 2. DeliveredHasPositiveFence CHECK violation (23514)
    await expect(
      pool.query(
        `INSERT INTO outbox_events (id, org_id, worker_id, fencing_token, status, retry_count, version)
         VALUES ('eeee0000-0000-4000-8000-000000000002', $1, $2, 0, 'delivered', 0, 1)`,
        [ORG_A, WORKER_1]
      )
    ).rejects.toMatchObject({ code: "23514" });

    // 3. MonotonicFencingToken CHECK violation (23514)
    await expect(
      pool.query(
        `INSERT INTO outbox_events (id, org_id, worker_id, fencing_token, status, retry_count, version)
         VALUES ('eeee0000-0000-4000-8000-000000000003', $1, $2, -1, 'pending', 0, 1)`,
        [ORG_A, WORKER_1]
      )
    ).rejects.toMatchObject({ code: "23514" });
  });

  it("verifyRollingMigrationSafety accepts valid 2-phase archivedAt expand->backfill->contract plan and rejects unsafe plans", () => {
    // Construct v1 IR (Project without archivedAt) and v2 IR (ProjectAppDomain with archivedAt)
    const v2Ir = validateAndNormalize(ProjectAppDomain);
    const v1Spec: DomainSpec = {
      ...ProjectAppDomain,
      domainVersion: "1.0.0",
      entities: ProjectAppDomain.entities.map((ent) =>
        ent.name === "Project"
          ? {
              ...ent,
              fields: ent.fields.filter((f) => f.name !== "archivedAt"),
            }
          : ent
      ),
      commands: ProjectAppDomain.commands.map((cmd) => {
        if (cmd.name === "createProject") {
          return {
            ...cmd,
            effects: cmd.effects.filter((eff) => eff.field !== "archivedAt"),
          };
        }
        if (cmd.name === "archiveProject") {
          return {
            ...cmd,
            inputs: cmd.inputs.filter((i) => i.name !== "archivedAt"),
            preconditions: [],
            effects: cmd.effects.filter((eff) => eff.field !== "archivedAt"),
          };
        }
        return cmd;
      }),
      invariants: ProjectAppDomain.invariants.filter(
        (inv) => inv.name !== "ArchivedIsTerminal" && inv.name !== "ArchivedTimestampSync"
      ),
      journeys: [],
      migrations: ProjectAppDomain.migrations.slice(0, 1),
    };
    const v1Ir = validateAndNormalize(v1Spec);

    const addArchivedAtOp: MigrationOp = {
      op: "addColumn",
      entity: "Project",
      field: field("archivedAt", t.timestamp(), { nullable: true }),
    };
    const backfillArchivedAtOp: MigrationOp = {
      op: "backfill",
      entity: "Project",
      setField: "archivedAt",
      valueExprSql: "NOW()",
      whereSql: "status = 'archived' AND archived_at IS NULL",
    };
    const addCheckOp: MigrationOp = {
      op: "addCheckConstraint",
      entity: "Project",
      constraintName: "chk_projects_archived_timestamp_sync",
      checkSql: "(status = 'archived') = (archived_at IS NOT NULL)",
      invariantRef: "ArchivedTimestampSync",
    };

    // 1. Valid 2-phase expand + backfill -> contract plan
    const validRes = verifyRollingMigrationSafety(
      v1Ir,
      v2Ir,
      [addArchivedAtOp, backfillArchivedAtOp],
      [addCheckOp]
    );
    expect(validRes.safe).toBe(true);
    expect(validRes.valid).toBe(true);
    expect(validRes.diagnostics).toEqual([]);

    // 2. Also valid when backfill sits at start of contract phase before addCheckConstraint
    const validSplitRes = verifyRollingMigrationSafety(
      v1Ir,
      v2Ir,
      [addArchivedAtOp],
      [backfillArchivedAtOp, addCheckOp]
    );
    expect(validSplitRes.safe).toBe(true);
    expect(validSplitRes.diagnostics).toEqual([]);

    // 3. Unsafe 1-phase plan: CHECK installed in expand phase before backfill
    const unsafe1Phase = verifyRollingMigrationSafety(
      v1Ir,
      v2Ir,
      [addArchivedAtOp, addCheckOp, backfillArchivedAtOp],
      []
    );
    expect(unsafe1Phase.safe).toBe(false);
    expect(unsafe1Phase.valid).toBe(false);
    expect(unsafe1Phase.diagnostics.map((d) => d.code)).toContain(
      "EXPAND_BREAKING_CHECK_CONSTRAINT"
    );
    expect(unsafe1Phase.diagnostics.map((d) => d.code)).toContain(
      "CONTRACT_CHECK_BEFORE_BACKFILL"
    );

    // 4. Unsafe contract ordering: addCheckConstraint before backfill in contractOps
    const unsafeContractOrder = verifyRollingMigrationSafety(
      v1Ir,
      v2Ir,
      [addArchivedAtOp],
      [addCheckOp, backfillArchivedAtOp]
    );
    expect(unsafeContractOrder.safe).toBe(false);
    expect(unsafeContractOrder.diagnostics.map((d) => d.code)).toContain(
      "CONTRACT_CHECK_BEFORE_BACKFILL"
    );
    expect(unsafeContractOrder.diagnostics.map((d) => d.code)).toContain(
      "MISSING_BACKFILL_BEFORE_CHECK"
    );

    // 5. Unsafe NOT NULL column without defaultSql during expand phase
    const unsafeNotNull = verifyRollingMigrationSafety(
      v1Ir,
      v2Ir,
      [
        {
          op: "addColumn",
          entity: "Project",
          field: field("archivedAt", t.timestamp(), { nullable: false }),
        },
        backfillArchivedAtOp,
      ],
      [addCheckOp]
    );
    expect(unsafeNotNull.safe).toBe(false);
    expect(unsafeNotNull.diagnostics.map((d) => d.code)).toContain(
      "EXPAND_NOT_NULL_WITHOUT_DEFAULT"
    );

    // 6. Unsafe destructive schema drop (v2 -> v1 drops archivedAt)
    const unsafeDrop = verifyRollingMigrationSafety(v2Ir, v1Ir, [], []);
    expect(unsafeDrop.safe).toBe(false);
    expect(unsafeDrop.diagnostics.map((d) => d.code)).toContain("DESTRUCTIVE_SCHEMA_CHANGE");
  });
});
