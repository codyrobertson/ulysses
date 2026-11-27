import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Pool } from "pg";
import { ProjectAppDomain } from "../../../domains/project-app/src/index.js";
import { UlyssesReleaseDomain } from "../../../domains/ulysses-release/src/index.js";
import { compileDomain, projectPostgresDdl } from "../../compiler/src/index.js";
import { verifySignedEvidence } from "../../attestation/src/index.js";
import {
  compileWithHermeticCache,
  FRAMEWORK_27_CHECKS,
  HermeticBuildCache,
  runFull27CheckReleasePipeline,
} from "../src/index.js";

const PIPE_DB_URL = "postgresql://ulysses:ulysses@127.0.0.1:5432/ulysses_pipe";

describe("@ulysses/pipeline — Hermetic Build Cache", () => {
  it("handles miss -> hit determinism, disk persistence, spec-change invalidation, and tamper detection", () => {
    const cacheDir = mkdtempSync(join(tmpdir(), "ulysses-hermetic-cache-"));
    try {
      const cache1 = new HermeticBuildCache({ cacheDir });

      // First compile: cache miss
      const first = compileWithHermeticCache(ProjectAppDomain, cache1);
      expect(first.cacheHit).toBe(false);
      expect(first.result.ir.domainName).toBe("ProjectApp");

      const expectedKey = createHash("sha256")
        .update(`${cache1.compilerVersion}${first.result.ir.sourceDigest}${cache1.targetPlatform}`)
        .digest("hex");
      expect(first.cacheKey).toBe(expectedKey);

      // Second compile: cache hit with identical artifactDigest & bundle
      const second = compileWithHermeticCache(ProjectAppDomain, cache1);
      expect(second.cacheHit).toBe(true);
      expect(second.cacheKey).toBe(first.cacheKey);
      expect(second.result.manifest.artifactDigest).toBe(first.result.manifest.artifactDigest);
      expect(second.result.bundle).toEqual(first.result.bundle);
      expect(cache1.getStats()).toMatchObject({ hits: 1, misses: 1, invalidations: 0 });

      // Fresh cache instance reading from disk: cache hit
      const cache2 = new HermeticBuildCache({ cacheDir });
      const fromDisk = compileWithHermeticCache(ProjectAppDomain, cache2);
      expect(fromDisk.cacheHit).toBe(true);
      expect(fromDisk.cacheKey).toBe(first.cacheKey);
      expect(fromDisk.result.manifest.artifactDigest).toBe(first.result.manifest.artifactDigest);

      // Mutating spec invalidates cache key (new sourceDigest -> miss)
      const modifiedSpec = {
        ...ProjectAppDomain,
        domainVersion: "2.0.1",
      };
      const modifiedRes = compileWithHermeticCache(modifiedSpec, cache2);
      expect(modifiedRes.cacheHit).toBe(false);
      expect(modifiedRes.cacheKey).not.toBe(first.cacheKey);
      expect(modifiedRes.result.ir.sourceDigest).not.toBe(first.result.ir.sourceDigest);

      // Corrupting cached artifact on disk triggers digest verification failure and recompile
      const entryPath = join(cacheDir, `${first.cacheKey}.json`);
      const rawEntry = JSON.parse(readFileSync(entryPath, "utf8")) as {
        result: { bundle: { postgresSql: string } };
      };
      rawEntry.result.bundle.postgresSql += "\n-- TAMPERED_CACHE_BYTES";
      writeFileSync(entryPath, JSON.stringify(rawEntry), "utf8");

      const cache3 = new HermeticBuildCache({ cacheDir });
      const recovered = compileWithHermeticCache(ProjectAppDomain, cache3);
      expect(recovered.cacheHit).toBe(false);
      expect(recovered.result.manifest.artifactDigest).toBe(first.result.manifest.artifactDigest);
      expect(cache3.getStats().invalidations).toBe(1);
    } finally {
      rmSync(cacheDir, { recursive: true, force: true });
    }
  });
});

describe("@ulysses/pipeline — 27-Check Automated Release Pipeline", () => {
  let pool: Pool;
  const releaseCompiled = compileDomain(UlyssesReleaseDomain);

  beforeAll(async () => {
    pool = new Pool({ connectionString: PIPE_DB_URL });
    await pool.query(
      `DROP TABLE IF EXISTS release_pipelines, source_revisions, ulysses_audit_events, ulysses_idempotency_receipts, ulysses_schema_migrations CASCADE;`
    );
    await pool.query(projectPostgresDdl(releaseCompiled.ir));
  });

  afterAll(async () => {
    await pool.end();
  });

  it("defines all 27 mandatory framework checks across the 6 categories", () => {
    expect(FRAMEWORK_27_CHECKS).toHaveLength(27);
    const counts = new Map<string, number>();
    for (const c of FRAMEWORK_27_CHECKS) {
      counts.set(c.category, (counts.get(c.category) ?? 0) + 1);
    }
    expect(counts.get("Purity & Closed-World")).toBe(4);
    expect(counts.get("Compiler Determinism & Translation Validation")).toBe(5);
    expect(counts.get("Alloy Relational Safety & Non-Vacuity")).toBe(4);
    expect(counts.get("Quint Temporal & Reachability")).toBe(4);
    expect(counts.get("PostgreSQL DDL, Rollback & Prefix Migrations")).toBe(5);
    expect(counts.get("Conformance Replay, HTTP/Schema, Ed25519 Attestation & OTel Drift")).toBe(5);
  });

  it(
    "executes all 27 checks, verifies all 27 Ed25519 attestations, records transitions in PostgreSQL, and grants release",
    async () => {
      const cache = new HermeticBuildCache();
      const res = await runFull27CheckReleasePipeline(
        ProjectAppDomain,
        releaseCompiled.ir,
        pool,
        { cache }
      );

      expect(res.cacheHit).toBe(false);
      expect(res.checks).toHaveLength(27);
      expect(res.checksPassed).toBe(27);
      expect(res.checksRequired).toBe(27);
      expect(res.all27ChecksPassed).toBe(true);
      expect(res.all27AttestationsVerified).toBe(true);
      expect(res.releaseStatus).toBe("granted");
      expect(res.packageStatus).toBe("built");
      expect(res.releaseGranted).toBe(true);
      expect(res.grantCommandOutcome).toBe("Committed");
      expect(res.gateDecision.eligible).toBe(true);
      expect(res.failedCheckIds).toEqual([]);

      // Explicitly verify every one of the 27 Ed25519 signed attestations
      for (const rec of res.checks) {
        expect(rec.passed).toBe(true);
        const sigCheck = verifySignedEvidence(rec.attestation, res.verifierPublicKeyPem);
        expect(sigCheck.valid).toBe(true);
        expect(rec.attestation.evidence.boundSourceDigest).toBe(res.sourceDigest);
        expect(rec.attestation.evidence.boundArtifactDigest).toBe(res.artifactDigest);
      }

      // Confirm persisted PostgreSQL state
      const dbRow = await pool.query(
        `SELECT checks_passed, checks_required, artifact_status, package_status, release_status FROM release_pipelines WHERE id = $1`,
        [res.pipelineId]
      );
      expect(dbRow.rowCount).toBe(1);
      expect(dbRow.rows[0]).toEqual({
        checks_passed: 27,
        checks_required: 27,
        artifact_status: "generated",
        package_status: "built",
        release_status: "granted",
      });

      const auditCountRes = await pool.query(
        `SELECT COUNT(*)::int AS c FROM ulysses_audit_events WHERE entity_id = $1`,
        [res.pipelineId]
      );
      // 1 initPipeline + 1 generateArtifacts + 27 recordVerificationPass + 1 buildPackage + 1 grantRelease = 31
      expect(auditCountRes.rows[0]?.c).toBe(31);
    },
    30_000
  );

  it(
    "rejects release via recordVerificationFail and SignedReleaseGate when even 1 of the 27 checks fails",
    async () => {
      const failingCheck = FRAMEWORK_27_CHECKS[25]!; // check-26-ed25519-authority-separation
      const cache = new HermeticBuildCache();
      compileWithHermeticCache(ProjectAppDomain, cache);

      const res = await runFull27CheckReleasePipeline(
        ProjectAppDomain,
        releaseCompiled.ir,
        pool,
        {
          cache,
          failCheckIds: [failingCheck.id],
          runExternalSolvers: false,
        }
      );

      expect(res.cacheHit).toBe(true);
      expect(res.checks).toHaveLength(27);
      expect(res.all27ChecksPassed).toBe(false);
      expect(res.failedCheckIds).toEqual([failingCheck.id]);
      expect(res.checksPassed).toBe(0);
      expect(res.releaseStatus).toBe("revoked");
      expect(res.packageStatus).toBe("invalidated");
      expect(res.releaseGranted).toBe(false);
      expect(res.gateDecision.eligible).toBe(false);
      expect(res.grantCommandOutcome).toBe("ConstraintViolation");

      const dbRow = await pool.query(
        `SELECT checks_passed, package_status, release_status FROM release_pipelines WHERE id = $1`,
        [res.pipelineId]
      );
      expect(dbRow.rowCount).toBe(1);
      expect(dbRow.rows[0]).toEqual({
        checks_passed: 0,
        package_status: "invalidated",
        release_status: "revoked",
      });
    },
    30_000
  );
});
