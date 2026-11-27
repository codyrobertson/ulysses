import { describe, expect, it } from "vitest";
import { command, defineDomain, e, entity, enumType, field, invariant, t } from "@ulysses/spec";
import {
  ClosedWorldValidationError,
  buildPackageRecord,
  buildProvenanceManifest,
  checkTraceConformance,
  evaluateReleaseEligibility,
  validateAndNormalize,
  verifyMigrationPrefix,
} from "../src/index.js";

function makeValidSpec() {
  return defineDomain({
    name: "Sample",
    domainVersion: "1.0.0",
    description: "Valid sample",
    enums: [enumType("Status", ["draft", "active"])],
    entities: [
      entity({
        name: "Item",
        tableName: "items",
        fields: [
          field("id", t.uuid(), { primaryKey: true }),
          field("orgId", t.uuid(), { isTenantKey: true }),
          field("status", t.enumRef("Status"), { isStatus: true }),
          field("version", t.int(), { isVersion: true }),
        ],
      }),
    ],
    commands: [
      command({
        name: "activate",
        mode: "mutate",
        targetEntity: "Item",
        targetIdInput: "id",
        inputs: [field("id", t.uuid()), field("expectedVersion", t.int())],
        authorize: e.eq(e.actor("orgId"), e.target("orgId")),
        lifecycle: { statusField: "status", allowedFrom: ["draft"], toStatus: "active" },
        effects: [
          { field: "status", value: e.lit("active") },
          { field: "version", value: e.add(e.target("version"), e.lit(1)) },
        ],
      }),
    ],
    invariants: [
      invariant({
        name: "VersionMin",
        description: "version >= 1",
        category: "TemporalMonotonic",
        targetEntity: "Item",
        formula: e.gte(e.target("version"), e.lit(1)),
        verifyIn: ["Quint"],
        enforceAt: ["PostgresDDL"],
      }),
    ],
  });
}

describe("@ulysses/kernel", () => {
  it("normalizes valid specs and generates full obligation ledger", () => {
    const ir = validateAndNormalize(makeValidSpec());
    expect(ir.obligations.length).toBeGreaterThanOrEqual(6);
    expect(ir.obligations.some((o) => o.id === "quint:safety:VersionMin")).toBe(true);
    expect(ir.obligations.some((o) => o.id === "pg:ddl:VersionMin")).toBe(true);
  });

  it("rejects unknown expression ops and missing fields (closed-world)", () => {
    const bad = {
      ...makeValidSpec(),
      invariants: [
        invariant({
          name: "BadExpr",
          description: "bad",
          category: "TemporalSafety",
          targetEntity: "Item",
          formula: { op: "arbitraryRegex" } as unknown as ReturnType<typeof e.lit>,
          verifyIn: ["Quint"],
          enforceAt: ["EffectGuard"],
        }),
      ],
    };
    expect(() => validateAndNormalize(bad)).toThrow(ClosedWorldValidationError);
  });

  it("enforces migration prefix integrity and rejects gaps", () => {
    expect(verifyMigrationPrefix(["v1", "v2", "v3"], ["v1", "v2"]).valid).toBe(true);
    const gap = verifyMigrationPrefix(["v1", "v2", "v3"], ["v1", "v3"]);
    expect(gap.valid).toBe(false);
    expect(gap.error).toMatch(/gap\/mismatch/);
  });

  it("enforces Merkle binding in Eligible(s,a,e,p)", () => {
    const ir = validateAndNormalize(makeValidSpec());
    const bundle = {
      domainName: ir.domainName,
      domainVersion: ir.domainVersion,
      sourceDigest: ir.sourceDigest,
      alloyAls: "",
      quintQnt: "",
      effectContractsTs: "",
      postgresSql: "",
      migrationSqls: [],
      httpContractsTs: "",
      qaArtifactsJson: "{}",
    };
    const manifest = buildProvenanceManifest(ir, bundle);
    const evidence = ir.obligations.map((o) => ({
      obligationId: o.id,
      passed: true,
      boundSourceDigest: ir.sourceDigest,
      boundArtifactDigest: manifest.artifactDigest,
      summary: "ok",
      timestampIso: "2026-11-26T00:00:00Z",
    }));
    const pkg = buildPackageRecord(manifest, evidence, "2026-11-26T00:00:00Z");
    expect(evaluateReleaseEligibility(ir, manifest, evidence, pkg).eligible).toBe(true);

    // Stale source digest invalidates evidence binding immediately
    const staleEvidence = evidence.map((ev, idx) =>
      idx === 0 ? { ...ev, boundSourceDigest: "deadbeef" } : ev
    );
    const decision = evaluateReleaseEligibility(ir, manifest, staleEvidence, pkg);
    expect(decision.eligible).toBe(false);
    expect(decision.checks.boundEvidence).toBe(false);
  });

  it("detects commuting square divergence in conformance kernel", () => {
    const ok = checkTraceConformance(
      "t1",
      [{ stepIndex: 0, command: "activate", expectedOutcome: "Committed", abstractStateAfter: { status: "active" } }],
      [
        {
          stepIndex: 0,
          command: "activate",
          actualOutcome: "Committed",
          projectedAbstractState: { status: "active" },
          durableChecks: { auditRecorded: true, receiptRecorded: true },
        },
      ]
    );
    expect(ok.passed).toBe(true);

    const bad = checkTraceConformance(
      "t2",
      [{ stepIndex: 0, command: "activate", expectedOutcome: "VersionConflict", abstractStateAfter: { status: "draft" } }],
      [
        {
          stepIndex: 0,
          command: "activate",
          actualOutcome: "Committed",
          projectedAbstractState: { status: "active" },
          durableChecks: { auditRecorded: true, receiptRecorded: true },
        },
      ]
    );
    expect(bad.passed).toBe(false);
    expect(bad.diffs.length).toBe(2);
  });
});
