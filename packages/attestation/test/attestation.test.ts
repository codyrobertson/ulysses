import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { ProjectAppDomain } from "../../../domains/project-app/src/index.js";
import { compileDomain } from "../../compiler/src/index.js";
import {
  buildPackageRecord,
  checkTraceConformance,
  evaluateReleaseEligibility,
  type EvidenceRecord,
} from "../../kernel/src/index.js";
import {
  createTelemetrySpan,
  emitPinnedRegressionArtifacts,
  evaluateSignedReleaseGate,
  finishTelemetrySpan,
  formatSpanAsOtlpJson,
  generateWorkerAuthority,
  parseAlloyCounterexample,
  parseQuintViolationTrace,
  pinConformanceDiff,
  replayPinnedRegressionCase,
  sampleAndCheckRuntimeInvariants,
  signEvidenceAttestation,
  verifySignedEvidence,
  type EntitiesStateSnapshot,
} from "../src/index.js";

const REPO_ROOT = resolve(process.cwd(), "../..");

function buildValidEvidence(
  ir: ReturnType<typeof compileDomain>["ir"],
  artifactDigest: string,
  timestampIso = "2026-11-26T19:00:00Z"
): EvidenceRecord[] {
  return ir.obligations.map((obl) => ({
    obligationId: obl.id,
    passed: true,
    boundSourceDigest: ir.sourceDigest,
    boundArtifactDigest: artifactDigest,
    summary: `Verified ${obl.kind} (${obl.subject})`,
    timestampIso,
  }));
}

describe("@ulysses/attestation — Ed25519 Signed Release Gate", () => {
  it("passes when all obligations are Merkle-bound and signed by a trusted verifier", () => {
    const compiled = compileDomain(ProjectAppDomain);
    const maintainer = generateWorkerAuthority("maintainer", "ci-author");
    const verifier = generateWorkerAuthority("verifier", "ci-prover");
    const releaseBot = generateWorkerAuthority("release_bot", "ci-releaser");

    expect(maintainer.role).toBe("maintainer");
    expect(verifier.role).toBe("verifier");
    expect(releaseBot.role).toBe("release_bot");
    expect(maintainer.publicKeyPem).not.toBe(verifier.publicKeyPem);
    expect(verifier.publicKeyPem).not.toBe(releaseBot.publicKeyPem);

    const evidence = buildValidEvidence(compiled.ir, compiled.manifest.artifactDigest);
    const pkg = buildPackageRecord(compiled.manifest, evidence, "2026-11-26T19:00:00Z");

    const signedAttestations = evidence.map((ev) =>
      signEvidenceAttestation(ev, verifier, "2026-11-26T19:00:01Z")
    );

    for (const att of signedAttestations) {
      const check = verifySignedEvidence(att, verifier.publicKeyPem);
      expect(check.valid).toBe(true);
    }

    const decision = evaluateSignedReleaseGate(
      compiled.ir,
      compiled.manifest,
      signedAttestations,
      pkg,
      [verifier.publicKeyPem]
    );

    expect(decision.eligible).toBe(true);
    expect(decision.checks.merkleEligible).toBe(true);
    expect(decision.checks.allSignaturesValid).toBe(true);
    expect(decision.checks.allSignersTrusted).toBe(true);
    expect(decision.checks.authoritySeparationEnforced).toBe(true);
    expect(decision.rejectedAttestations).toEqual([]);
    expect(decision.trustedSignersUsed).toEqual([verifier.keyFingerprint]);
  });

  it("rejects forged-digest evidence signed with an untrusted or wrong-role key even when Merkle digests match", () => {
    const compiled = compileDomain(ProjectAppDomain);
    const trustedVerifier = generateWorkerAuthority("verifier", "trusted");
    const rogueVerifier = generateWorkerAuthority("verifier", "rogue");
    const maintainer = generateWorkerAuthority("maintainer", "maintainer-trying-to-attest");

    const evidence = buildValidEvidence(compiled.ir, compiled.manifest.artifactDigest);
    const pkg = buildPackageRecord(compiled.manifest, evidence, "2026-11-26T19:00:00Z");

    // Merkle binding alone WOULD pass because sourceDigest, artifactDigest, and pkg all match
    expect(
      evaluateReleaseEligibility(compiled.ir, compiled.manifest, evidence, pkg).eligible
    ).toBe(true);

    // Case A: Attacker signs with a rogue verifier key not in trustedVerifierPubKeys
    const rogueAttestations = evidence.map((ev) =>
      signEvidenceAttestation(ev, rogueVerifier)
    );
    const rogueDecision = evaluateSignedReleaseGate(
      compiled.ir,
      compiled.manifest,
      rogueAttestations,
      pkg,
      [trustedVerifier.publicKeyPem]
    );
    expect(rogueDecision.merkleDecision.eligible).toBe(true);
    expect(rogueDecision.eligible).toBe(false);
    expect(rogueDecision.checks.allSignersTrusted).toBe(false);
    expect(rogueDecision.rejectedAttestations.length).toBe(evidence.length);

    // Case B: Authority separation violation — maintainer key signs attestation (even if pubkey listed)
    const maintainerAttestations = evidence.map((ev) =>
      signEvidenceAttestation(ev, maintainer)
    );
    const roleDecision = evaluateSignedReleaseGate(
      compiled.ir,
      compiled.manifest,
      maintainerAttestations,
      pkg,
      [maintainer.publicKeyPem]
    );
    expect(roleDecision.eligible).toBe(false);
    expect(roleDecision.checks.authoritySeparationEnforced).toBe(false);
    expect(roleDecision.rejectedAttestations[0]?.reason).toMatch(/Authority separation violation/);
  });

  it("rejects tampered evidence even when signed originally by a trusted verifier", () => {
    const compiled = compileDomain(ProjectAppDomain);
    const verifier = generateWorkerAuthority("verifier", "trusted");

    const evidence = buildValidEvidence(compiled.ir, compiled.manifest.artifactDigest);
    const signedAttestations = evidence.map((ev) => signEvidenceAttestation(ev, verifier));

    // Tamper with the first attestation's summary and recompute pkg with tampered evidence
    const tamperedAttestations = signedAttestations.map((att, idx) =>
      idx === 0
        ? {
            ...att,
            evidence: {
              ...att.evidence,
              summary: "TAMPERED_VERIFICATION_CLAIM",
            },
          }
        : att
    );

    const singleVerify = verifySignedEvidence(tamperedAttestations[0]!, verifier.publicKeyPem);
    expect(singleVerify.valid).toBe(false);
    expect(singleVerify.reason).toMatch(/tampered|mismatch|failed/i);

    const pkg = buildPackageRecord(
      compiled.manifest,
      tamperedAttestations.map((a) => a.evidence),
      "2026-11-26T19:00:00Z"
    );

    const gateDecision = evaluateSignedReleaseGate(
      compiled.ir,
      compiled.manifest,
      tamperedAttestations,
      pkg,
      [verifier.publicKeyPem]
    );
    expect(gateDecision.eligible).toBe(false);
    expect(gateDecision.checks.allSignaturesValid).toBe(false);
    expect(gateDecision.rejectedAttestations.some((r) => r.obligationId === evidence[0]!.obligationId)).toBe(
      true
    );
  });
});

describe("@ulysses/attestation — Counterexample Pinner", () => {
  it("parses Alloy SAT counterexample (broken_model.als) and emits deterministic regression fixture + test", () => {
    const compiled = compileDomain(ProjectAppDomain);
    const receiptJson = readFileSync(
      resolve(REPO_ROOT, "generated/project-app/alloy_broken/receipt.json"),
      "utf8"
    );
    const solutionMarkdown = readFileSync(
      resolve(REPO_ROOT, "generated/project-app/alloy_broken/OwnerBelongsToOrganization-solution-0.md"),
      "utf8"
    );
    const brokenAls = readFileSync(
      resolve(REPO_ROOT, "generated/project-app/broken_model.als"),
      "utf8"
    );
    const healthyAls = readFileSync(
      resolve(REPO_ROOT, "generated/project-app/model.als"),
      "utf8"
    );

    const cases = parseAlloyCounterexample({
      domainName: "ProjectApp",
      receiptJson,
      solutionMarkdown,
      alsSource: brokenAls,
    });

    expect(cases.length).toBe(1);
    const pinned = cases[0]!;
    expect(pinned.sourceKind).toBe("alloy-sat");
    expect(pinned.violatedInvariantOrAssertion).toBe("OwnerBelongsToOrganization");
    expect(pinned.skolems).toHaveProperty("$OwnerBelongsToOrganization_p");

    const artifacts1 = emitPinnedRegressionArtifacts(pinned);
    const artifacts2 = emitPinnedRegressionArtifacts(pinned);
    expect(artifacts1.fixtureJson).toBe(artifacts2.fixtureJson);
    expect(artifacts1.testTs).toBe(artifacts2.testTs);
    expect(artifacts1.testTs).toContain("replayPinnedRegressionCase");
    expect(artifacts1.testTs).toContain("OwnerBelongsToOrganization");

    const brokenReplay = replayPinnedRegressionCase(pinned, {
      alsSource: brokenAls,
      ir: compiled.ir,
    });
    expect(brokenReplay.bugStillReproduces).toBe(true);

    const fixedReplay = replayPinnedRegressionCase(pinned, {
      alsSource: healthyAls,
      ir: compiled.ir,
    });
    expect(fixedReplay.bugStillReproduces).toBe(false);
  });

  it("minimizes a Quint ITF violation trace and pins a synthetic conformance diff", () => {
    const syntheticItf = {
      "#meta": {
        format: "ITF",
        status: "violation",
        violatedInvariant: "ArchivedTimestampSync",
      },
      states: [
        {
          "#meta": { index: 0 },
          "mbt::actionTaken": "init",
          "mbt::nondetPicks": {},
          lastCall: { outcome: "Committed" },
          store_Project: { "#map": [] },
        },
        {
          "#meta": { index: 1 },
          "mbt::actionTaken": "activateProject",
          "mbt::nondetPicks": { actorId: "user1", actorRole: "owner", actorOrgId: "org1" },
          lastCall: { outcome: "NotFound" },
          store_Project: { "#map": [] },
        },
        {
          "#meta": { index: 2 },
          "mbt::actionTaken": "archiveProject",
          "mbt::nondetPicks": {
            actorId: "user1",
            actorRole: "owner",
            actorOrgId: "org1",
            in_id: "ent1",
          },
          lastCall: { outcome: "Committed" },
          invariantViolated: true,
          violationReason: "status=archived while archivedAt=null",
          store_Project: {
            "#map": [["ent1", { id: "ent1", status: "archived", archivedAt: "__NULL__" }]],
          },
        },
      ],
    };

    const quintPinned = parseQuintViolationTrace({
      domainName: "ProjectApp",
      itfJson: syntheticItf,
      violatedInvariant: "ArchivedTimestampSync",
    });

    // Redundant step 1 (NotFound with unchanged stores) was stripped during minimization
    expect(quintPinned.minimizedSteps.length).toBe(2);
    expect(quintPinned.minimizedSteps[0]?.action).toBe("init");
    expect(quintPinned.minimizedSteps[1]?.action).toBe("archiveProject");

    const absTrace = [
      {
        stepIndex: 0,
        command: "createProject",
        expectedOutcome: "Committed" as const,
        abstractStateAfter: { ent1: { status: "draft" } },
      },
      {
        stepIndex: 1,
        command: "activateProject",
        expectedOutcome: "VersionConflict" as const,
        abstractStateAfter: { ent1: { status: "draft" } },
      },
    ];
    const concTrace = [
      {
        stepIndex: 0,
        command: "createProject",
        actualOutcome: "Committed" as const,
        projectedAbstractState: { ent1: { status: "draft" } },
        durableChecks: { auditRecorded: true, receiptRecorded: true },
      },
      {
        stepIndex: 1,
        command: "activateProject",
        actualOutcome: "Committed" as const,
        projectedAbstractState: { ent1: { status: "active" } },
        durableChecks: { auditRecorded: true, receiptRecorded: true },
      },
    ];

    const diffReport = checkTraceConformance("synthetic-trace-42", absTrace, concTrace);
    expect(diffReport.passed).toBe(false);

    const diffPinned = pinConformanceDiff({
      domainName: "ProjectApp",
      report: diffReport,
      abstractTrace: absTrace,
      concreteTrace: concTrace,
    });
    const emitted = emitPinnedRegressionArtifacts(diffPinned);
    expect(emitted.fixtureFileName).toMatch(/\.fixture\.json$/);
    expect(emitted.testFileName).toMatch(/\.regression\.test\.ts$/);
    expect(JSON.parse(emitted.fixtureJson).counterexampleDigest).toBe(
      diffPinned.counterexampleDigest
    );

    const replay = replayPinnedRegressionCase(diffPinned);
    expect(replay.bugStillReproduces).toBe(true);
    expect(replay.details.length).toBeGreaterThanOrEqual(2);
  });
});

describe("@ulysses/attestation — OTel Drift Sampler", () => {
  it("passes on consistent post-commit state and immediately catches injected invariant violations", () => {
    const compiled = compileDomain(ProjectAppDomain);

    const healthyState: EntitiesStateSnapshot = {
      Organization: [{ id: "org-1", name: "Org One" }],
      User: [{ id: "user-1", email: "owner@org1.test" }],
      Membership: [{ id: "mem-1", userId: "user-1", orgId: "org-1", role: "owner" }],
      Project: [
        {
          id: "proj-1",
          orgId: "org-1",
          ownerId: "user-1",
          name: "Healthy Project",
          status: "active",
          version: 2,
          archivedAt: null,
        },
      ],
    };

    const okSpan = createTelemetrySpan({
      name: "ulysses.command.activateProject",
      kind: "SERVER",
    });
    const okResult = sampleAndCheckRuntimeInvariants(compiled.ir, okSpan, healthyState);
    finishTelemetrySpan(okResult.span);

    expect(okResult.clean).toBe(true);
    expect(okResult.violations).toEqual([]);
    expect(okResult.span.status.code).toBe("OK");
    expect(okResult.span.attributes["ulysses.drift.detected"]).toBe(false);
    expect(okResult.span.events.some((e) => e.name === "ulysses.invariant.verified")).toBe(true);

    // Inject multiple runtime drifts:
    // 1. ownerId 'outsider-99' has no Membership in org-1 (violates OwnerBelongsToOrganization)
    // 2. status='archived' with archivedAt=null (violates ArchivedIsTerminal & ArchivedTimestampSync)
    // 3. version=0 (violates MonotonicVersion)
    const driftedState: EntitiesStateSnapshot = {
      ...healthyState,
      Project: [
        {
          id: "proj-drifted",
          orgId: "org-1",
          ownerId: "outsider-99",
          name: "Drifted Project",
          status: "archived",
          version: 0,
          archivedAt: null,
        },
      ],
    };

    const driftSpan = createTelemetrySpan({
      name: "ulysses.command.archiveProject",
      kind: "SERVER",
    });
    const driftResult = sampleAndCheckRuntimeInvariants(compiled.ir, driftSpan, driftedState);
    finishTelemetrySpan(driftResult.span);

    expect(driftResult.clean).toBe(false);
    const violatedNames = driftResult.violations.map((v) => v.invariantName);
    expect(violatedNames).toContain("OwnerBelongsToOrganization");
    expect(violatedNames).toContain("ArchivedIsTerminal");
    expect(violatedNames).toContain("ArchivedTimestampSync");
    expect(violatedNames).toContain("MonotonicVersion");

    expect(driftResult.span.status.code).toBe("ERROR");
    expect(driftResult.span.attributes["ulysses.drift.detected"]).toBe(true);
    expect(driftResult.span.attributes["ulysses.drift.violation_count"]).toBe(
      driftResult.violations.length
    );
    expect(
      driftResult.span.events.filter((e) => e.name === "ulysses.invariant.drift").length
    ).toBe(driftResult.violations.length);

    const otlp = JSON.parse(formatSpanAsOtlpJson([driftResult.span])) as {
      resourceSpans: Array<{ scopeSpans: Array<{ spans: unknown[] }> }>;
    };
    expect(otlp.resourceSpans[0]?.scopeSpans[0]?.spans.length).toBe(1);
  });
});
