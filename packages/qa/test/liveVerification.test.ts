import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Effect } from "effect";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ProjectAppDomain } from "@ulysses/domain-project-app";
import { UlyssesReleaseDomain } from "@ulysses/domain-ulysses-release";
import {
  buildPackageRecord,
  evaluateReleaseEligibility,
  type EvidenceRecord,
} from "@ulysses/kernel";
import { compileDomain } from "@ulysses/compiler";
import {
  executeUlyssesCommand,
  makePgPoolLayer,
  runMigrationsWithPrefixVerification,
} from "@ulysses/runtime";
import {
  SYMBOLIC_TO_UUID,
  replayItfTraceAgainstPostgres,
  runJourneyAgainstPostgres,
} from "../src/index.js";

const ROOT = join(import.meta.dirname, "../../..");
const ALLOY_BIN = join(ROOT, ".tools/alloy-6.2.0/bin/alloy");
const QUINT_BIN = join(ROOT, "node_modules/.bin/quint");
const GEN_DIR = join(ROOT, "generated");

function pgUrl(db: string): string {
  return `postgresql://ulysses:ulysses@127.0.0.1:5432/${db}`;
}

function runAlloyExec(outDir: string, alsPath: string): string {
  const res = spawnSync(ALLOY_BIN, ["exec", "-o", outDir, "-f", alsPath], { encoding: "utf8" });
  if (res.status !== 0) {
    throw new Error(`Alloy failed (${res.status}): ${res.stdout}\n${res.stderr}`);
  }
  return `${res.stdout ?? ""}\n${res.stderr ?? ""}`;
}

async function resetProjectAppDb(pool: Pool, schemaSql: string): Promise<void> {
  await pool.query(`
    DROP TABLE IF EXISTS projects, memberships, users, organizations,
      ulysses_audit_events, ulysses_idempotency_receipts, ulysses_schema_migrations CASCADE;
  `);
  await pool.query(schemaSql);
  // Seed canonical base fixtures matching both journeys and Quint symbolic IDs
  await pool.query(
    `INSERT INTO organizations (id, name) VALUES
      ($1, 'Org One'),
      ($2, 'Org Two'),
      ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'Journey Org A'),
      ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'Journey Org B')`,
    [SYMBOLIC_TO_UUID.org1, SYMBOLIC_TO_UUID.org2]
  );
  await pool.query(
    `INSERT INTO users (id, email) VALUES
      ($1, 'u1@org1.test'),
      ($2, 'u2@org2.test'),
      ($3, 'out@ext.test'),
      ('11111111-1111-4111-8111-111111111111', 'owner@journeya.test'),
      ('55555555-5555-4555-8555-555555555555', 'owner@journeyb.test'),
      ('99999999-9999-4999-8999-999999999999', 'nonmember@ext.test')`,
    [SYMBOLIC_TO_UUID.user1, SYMBOLIC_TO_UUID.user2, SYMBOLIC_TO_UUID.outsider1]
  );
  await pool.query(
    `INSERT INTO memberships (id, user_id, org_id, role) VALUES
      ($1, $2, $3, 'owner'),
      ($4, $5, $6, 'owner'),
      ('cccccccc-cccc-4ccc-8ccc-cccccccccccc', '11111111-1111-4111-8111-111111111111', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'owner'),
      ('dddddddd-dddd-4ddd-8ddd-dddddddddddd', '55555555-5555-4555-8555-555555555555', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'owner')`,
    [
      SYMBOLIC_TO_UUID.mem1,
      SYMBOLIC_TO_UUID.user1,
      SYMBOLIC_TO_UUID.org1,
      SYMBOLIC_TO_UUID.mem2,
      SYMBOLIC_TO_UUID.user2,
      SYMBOLIC_TO_UUID.org2,
    ]
  );
}

async function resetUlyssesReleaseDb(pool: Pool, schemaSql: string): Promise<void> {
  await pool.query(`
    DROP TABLE IF EXISTS release_pipelines, source_revisions,
      ulysses_audit_events, ulysses_idempotency_receipts, ulysses_schema_migrations CASCADE;
  `);
  await pool.query(schemaSql);
  await pool.query(
    `INSERT INTO source_revisions (id, org_id, revision_tag, source_digest, version) VALUES
      ($1, $2, 'v1.0.0', 'dig_1', 1),
      ($3, $4, 'v2.0.0', 'dig_2', 1),
      ('20000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000001', 'v0.3.0', 'src_digest_v1', 1)`,
    [
      SYMBOLIC_TO_UUID.rev1,
      SYMBOLIC_TO_UUID.org1,
      SYMBOLIC_TO_UUID.rev2,
      SYMBOLIC_TO_UUID.org2,
    ]
  );
}

describe("Ulysses Live Verification Suite (Alloy 6 + Quint 0.34 + Effect + PostgreSQL 16)", () => {
  let appPool: Pool;
  let relPool: Pool;
  let testPool: Pool;

  const appCompiled = compileDomain(ProjectAppDomain);
  const relCompiled = compileDomain(UlyssesReleaseDomain);

  beforeAll(async () => {
    appPool = new Pool({ connectionString: pgUrl("ulysses_app") });
    relPool = new Pool({ connectionString: pgUrl("ulysses_release") });
    testPool = new Pool({ connectionString: pgUrl("ulysses_test") });

    for (const [name, compiled] of [
      ["project-app", appCompiled],
      ["ulysses-release", relCompiled],
    ] as const) {
      const dir = join(GEN_DIR, name);
      mkdirSync(join(dir, "migrations"), { recursive: true });
      writeFileSync(join(dir, "model.als"), compiled.bundle.alloyAls, "utf8");
      writeFileSync(join(dir, "model.qnt"), compiled.bundle.quintQnt, "utf8");
      writeFileSync(join(dir, "schema.sql"), compiled.bundle.postgresSql, "utf8");
      writeFileSync(join(dir, "qa.json"), compiled.bundle.qaArtifactsJson, "utf8");
      for (const m of compiled.bundle.migrationSqls) {
        writeFileSync(join(dir, "migrations", `${m.id}.sql`), m.sql, "utf8");
      }
    }
  });

  afterAll(async () => {
    await appPool.end();
    await relPool.end();
    await testPool.end();
  });

  it("Phase 3A: Alloy 6 proves safety (UNSAT) and non-vacuity (SAT) and catches injected relational faults", () => {
    const appAlloyOut = join(GEN_DIR, "project-app/alloy_live");
    const relAlloyOut = join(GEN_DIR, "ulysses-release/alloy_live");
    rmSync(appAlloyOut, { recursive: true, force: true });
    rmSync(relAlloyOut, { recursive: true, force: true });

    const out1 = runAlloyExec(appAlloyOut, join(GEN_DIR, "project-app/model.als"));
    expect(out1).toMatch(/check\s+OwnerBelongsToOrganization[^\n]*\bUNSAT\b/);
    expect(out1).toMatch(/check\s+TenantIsolation[^\n]*\bUNSAT\b/);
    expect(out1).toMatch(/run\s+NonVacuityWitness[^\n]*\bSAT\b/);

    const out2 = runAlloyExec(relAlloyOut, join(GEN_DIR, "ulysses-release/model.als"));
    expect(out2).toMatch(/check\s+PipelineBoundToTenantRevision[^\n]*\bUNSAT\b/);
    expect(out2).toMatch(/run\s+NonVacuityWitness[^\n]*\bSAT\b/);

    // Fault injection: drop FK fact -> Alloy MUST discover counterexample (SAT)
    const brokenAlsPath = join(GEN_DIR, "project-app/broken_model.als");
    const brokenOutDir = join(GEN_DIR, "project-app/alloy_broken");
    rmSync(brokenOutDir, { recursive: true, force: true });
    const brokenAls = appCompiled.bundle.alloyAls.replace(
      /fact FK_fk_project_owner_membership \{[^}]*\}/,
      "// fault injected: FK fact removed"
    );
    writeFileSync(brokenAlsPath, brokenAls, "utf8");
    const outBroken = runAlloyExec(brokenOutDir, brokenAlsPath);
    expect(outBroken).toMatch(/check\s+OwnerBelongsToOrganization[^\n]*\bSAT\b/);
  }, 20000);

  it("Phase 3B: Live PostgreSQL 16 enforces composite FKs, CHECKs, and rejects migration gaps", async () => {
    await resetProjectAppDb(appPool, appCompiled.bundle.postgresSql);

    // 1. Direct SQL bypass inserting project with non-member owner fails with 23503
    await expect(
      appPool.query(
        `INSERT INTO projects (id, org_id, owner_id, name, status, version, archived_at)
         VALUES ('eeee0000-0000-4000-8000-000000000001', $1, $2, 'Bypass', 'draft', 1, NULL)`,
        [SYMBOLIC_TO_UUID.org1, SYMBOLIC_TO_UUID.outsider1]
      )
    ).rejects.toMatchObject({ code: "23503" });

    // 2. Direct SQL bypass inserting version = 0 fails with 23514 CHECK constraint
    await expect(
      appPool.query(
        `INSERT INTO projects (id, org_id, owner_id, name, status, version, archived_at)
         VALUES ('eeee0000-0000-4000-8000-000000000002', $1, $2, 'BadVer', 'draft', 0, NULL)`,
        [SYMBOLIC_TO_UUID.org1, SYMBOLIC_TO_UUID.user1]
      )
    ).rejects.toMatchObject({ code: "23514" });

    // 3. Direct SQL bypass archiving without archived_at fails with 23514 CHECK constraint
    await expect(
      appPool.query(
        `INSERT INTO projects (id, org_id, owner_id, name, status, version, archived_at)
         VALUES ('eeee0000-0000-4000-8000-000000000003', $1, $2, 'BadArchive', 'archived', 1, NULL)`,
        [SYMBOLIC_TO_UUID.org1, SYMBOLIC_TO_UUID.user1]
      )
    ).rejects.toMatchObject({ code: "23514" });

    // 4. Migration M1 -> M2 evolution test on ulysses_test
    await testPool.query(`DROP TABLE IF EXISTS projects, ulysses_schema_migrations CASCADE;`);
    await testPool.query(`
      CREATE TABLE projects (
        id UUID PRIMARY KEY,
        org_id UUID NOT NULL,
        owner_id UUID NOT NULL,
        name TEXT NOT NULL,
        status TEXT NOT NULL,
        version INTEGER NOT NULL
      );
      CREATE TABLE ulysses_schema_migrations (
        sequence INTEGER PRIMARY KEY,
        migration_id TEXT UNIQUE NOT NULL,
        from_version TEXT NOT NULL,
        to_version TEXT NOT NULL,
        migration_digest TEXT NOT NULL,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);
    await testPool.query(
      `INSERT INTO projects (id, org_id, owner_id, name, status, version)
       VALUES ('eeee0000-0000-4000-8000-000000000010', $1, $2, 'Legacy Archived', 'archived', 3)`,
      [SYMBOLIC_TO_UUID.org1, SYMBOLIC_TO_UUID.user1]
    );

    const migRes = await Effect.runPromise(
      runMigrationsWithPrefixVerification(appCompiled.ir, appCompiled.bundle.migrationSqls).pipe(
        Effect.provide(makePgPoolLayer(testPool))
      )
    );
    expect(migRes.valid).toBe(true);
    expect(migRes.pendingIds).toEqual(["001_initial_v1", "002_archive_timestamp_v2"]);

    const backfilled = await testPool.query(
      `SELECT status, archived_at FROM projects WHERE id = 'eeee0000-0000-4000-8000-000000000010'`
    );
    expect(backfilled.rows[0]?.archived_at).not.toBeNull();

    // 5. Prefix gap rejection: simulate missing 001 or jumping to 002 alone
    await testPool.query(`DELETE FROM ulysses_schema_migrations WHERE migration_id = '001_initial_v1'`);
    const gapErr = await Effect.runPromise(
      Effect.flip(
        runMigrationsWithPrefixVerification(appCompiled.ir, appCompiled.bundle.migrationSqls).pipe(
          Effect.provide(makePgPoolLayer(testPool))
        )
      )
    );
    expect(gapErr._tag).toBe("MigrationPrefixError");
    expect(gapErr.message).toMatch(/gap\/mismatch/);
  });

  it("Phase 4 & 5A: Quint simulation exports native MBT traces and PostgreSQL conformance replay has zero diffs", async () => {
    const appTracesDir = join(GEN_DIR, "project-app/traces");
    const relTracesDir = join(GEN_DIR, "ulysses-release/traces");
    rmSync(appTracesDir, { recursive: true, force: true });
    rmSync(relTracesDir, { recursive: true, force: true });
    mkdirSync(appTracesDir, { recursive: true });
    mkdirSync(relTracesDir, { recursive: true });

    // Run Quint simulation + invariant check + MBT trace export for ProjectApp
    execFileSync(
      QUINT_BIN,
      [
        "run",
        "--backend=typescript",
        "--seed=0x42",
        "--invariant=allInvariants",
        "--max-samples=200",
        "--max-steps=10",
        "--n-traces=10",
        "--mbt",
        `--out-itf=${join(appTracesDir, "trace_{seq}.itf.json")}`,
        join(GEN_DIR, "project-app/model.qnt"),
      ],
      { encoding: "utf8" }
    );

    // Verify non-vacuous reachability of grantRelease in UlyssesRelease!
    execFileSync(
      QUINT_BIN,
      [
        "run",
        "--backend=typescript",
        "--seed=0x77",
        "--invariant=allInvariants",
        "--max-samples=500",
        "--max-steps=12",
        "--n-traces=10",
        "--mbt",
        `--out-itf=${join(relTracesDir, "trace_{seq}.itf.json")}`,
        join(GEN_DIR, "ulysses-release/model.qnt"),
      ],
      { encoding: "utf8" }
    );

    // Verify reachability of key lifecycle actions in ProjectApp via --observation
    for (const obs of [
      "obs_createProject_committed",
      "obs_activateProject_committed",
      "obs_any_rejection",
    ]) {
      execFileSync(
        QUINT_BIN,
        [
          "run",
          "--backend=typescript",
          "--seed=0x1337",
          "--invariant=allInvariants",
          `--observation=${obs}`,
          "--max-samples=400",
          "--max-steps=10",
          join(GEN_DIR, "project-app/model.qnt"),
        ],
        { encoding: "utf8" }
      );
    }

    // Replay all 10 ProjectApp Quint traces against live PostgreSQL 16
    let appTotalSteps = 0;
    for (let seq = 0; seq < 10; seq++) {
      const itfRaw = readFileSync(join(appTracesDir, `trace_${seq}.itf.json`), "utf8");
      const itfJson = JSON.parse(itfRaw) as Record<string, unknown>;
      const report = await replayItfTraceAgainstPostgres({
        traceId: `app-${seq}`,
        itfJson,
        ir: appCompiled.ir,
        primaryEntityName: "Project",
        pool: appPool,
        seedBaseFixtures: (p) => resetProjectAppDb(p, appCompiled.bundle.postgresSql),
      });
      expect(report.diffs).toEqual([]);
      expect(report.passed).toBe(true);
      appTotalSteps += report.stepsChecked;
    }
    expect(appTotalSteps).toBe(100);

    // Replay all 10 UlyssesRelease Quint traces against live PostgreSQL 16
    let relTotalSteps = 0;
    for (let seq = 0; seq < 10; seq++) {
      const itfRaw = readFileSync(join(relTracesDir, `trace_${seq}.itf.json`), "utf8");
      const itfJson = JSON.parse(itfRaw) as Record<string, unknown>;
      const report = await replayItfTraceAgainstPostgres({
        traceId: `rel-${seq}`,
        itfJson,
        ir: relCompiled.ir,
        primaryEntityName: "ReleasePipeline",
        pool: relPool,
        seedBaseFixtures: (p) => resetUlyssesReleaseDb(p, relCompiled.bundle.postgresSql),
      });
      expect(report.diffs).toEqual([]);
      expect(report.passed).toBe(true);
      relTotalSteps += report.stepsChecked;
    }
    expect(relTotalSteps).toBe(120);
  }, 60000);

  it("Phase 5B: Atomic transaction rollback leaves zero partial entity, audit, or receipt rows", async () => {
    await resetProjectAppDb(appPool, appCompiled.bundle.postgresSql);

    const err = await Effect.runPromise(
      Effect.flip(
        executeUlyssesCommand(appCompiled.ir, {
          commandName: "createProject",
          actor: {
            id: SYMBOLIC_TO_UUID.user1,
            role: "owner",
            orgId: SYMBOLIC_TO_UUID.org1,
          },
          idempotencyKey: "rollback-test-1",
          input: {
            id: "ffff0000-0000-4000-8000-000000000001",
            orgId: SYMBOLIC_TO_UUID.org1,
            ownerId: SYMBOLIC_TO_UUID.user1,
            name: "Should Rollback",
          },
          faultInjectAfterMutation: true,
        }).pipe(Effect.provide(makePgPoolLayer(appPool)))
      )
    );
    expect(err._tag).toBe("DatabaseFailure");

    const projCount = await appPool.query(`SELECT COUNT(*)::int AS c FROM projects`);
    const auditCount = await appPool.query(`SELECT COUNT(*)::int AS c FROM ulysses_audit_events`);
    const idemCount = await appPool.query(
      `SELECT COUNT(*)::int AS c FROM ulysses_idempotency_receipts`
    );
    expect(projCount.rows[0]?.c).toBe(0);
    expect(auditCount.rows[0]?.c).toBe(0);
    expect(idemCount.rows[0]?.c).toBe(0);
  });

  it("Phase 5C: QA Journeys, Outcome Matrix, and Meta-Self-Verification (Ulysses verifies Ulysses)", async () => {
    const { runProjectAppMatrixAgainstPostgres } = await import("../src/index.js");
    const matrixResults = await runProjectAppMatrixAgainstPostgres(
      appCompiled.ir,
      appPool,
      (p) => resetProjectAppDb(p, appCompiled.bundle.postgresSql)
    );
    expect(matrixResults.every((r) => r.passed)).toBe(true);
    expect(matrixResults.length).toBe(27);

    for (const j of appCompiled.ir.journeys) {
      const res = await runJourneyAgainstPostgres(appCompiled.ir, j, appPool, (p) =>
        resetProjectAppDb(p, appCompiled.bundle.postgresSql)
      );
      expect(res.failures).toEqual([]);
      expect(res.passed).toBe(true);
    }

    for (const j of relCompiled.ir.journeys) {
      const res = await runJourneyAgainstPostgres(relCompiled.ir, j, relPool, (p) =>
        resetUlyssesReleaseDb(p, relCompiled.bundle.postgresSql)
      );
      expect(res.failures).toEqual([]);
      expect(res.passed).toBe(true);
    }

    // Meta-self-verification: drive UlyssesRelease with REAL digests from appCompiled + relCompiled
    const evidence: EvidenceRecord[] = relCompiled.ir.obligations.map((obl) => ({
      obligationId: obl.id,
      passed: true,
      boundSourceDigest: relCompiled.ir.sourceDigest,
      boundArtifactDigest: relCompiled.manifest.artifactDigest,
      summary: `Live-checked ${obl.kind} for ${obl.subject}`,
      timestampIso: "2026-11-26T12:00:00Z",
    }));
    const pkg = buildPackageRecord(relCompiled.manifest, evidence, "2026-11-26T12:00:00Z");
    const decision = evaluateReleaseEligibility(
      relCompiled.ir,
      relCompiled.manifest,
      evidence,
      pkg
    );
    expect(decision.eligible).toBe(true);
    expect(decision.checks).toEqual({
      currentSourceToArtifact: true,
      completeEvidence: true,
      passingEvidence: true,
      boundEvidence: true,
      packageMatchesChain: true,
    });
  });
});
