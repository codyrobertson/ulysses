import { digestValue } from "./canonicalize.js";
import type { CompiledBundle } from "./translationValidator.js";
import type { NormalizedIR, Obligation } from "./closedWorld.js";

/**
 * Provenance & Release Protocol Kernel:
 * Computes Merkle-style content digests and evaluates:
 *   Eligible(s, a, e, p) = Current(s, a) /\ Complete(e) /\ Passing(e) /\ Bound(e, a, s) /\ Matches(p, s, a, e)
 */

export interface EvidenceRecord {
  readonly obligationId: string;
  readonly passed: boolean;
  readonly boundSourceDigest: string;
  readonly boundArtifactDigest: string;
  readonly summary: string;
  readonly timestampIso: string;
}

export interface ProvenanceManifest {
  readonly domainName: string;
  readonly domainVersion: string;
  readonly sourceDigest: string;
  readonly artifactDigest: string;
  readonly individualDigests: {
    readonly alloyAls: string;
    readonly quintQnt: string;
    readonly effectContractsTs: string;
    readonly postgresSql: string;
    readonly httpContractsTs: string;
    readonly qaArtifactsJson: string;
  };
}

export interface PackageRecord {
  readonly packageDigest: string;
  readonly sourceDigest: string;
  readonly artifactDigest: string;
  readonly evidenceDigest: string;
  readonly builtAtIso: string;
}

export interface ReleaseDecision {
  readonly eligible: boolean;
  readonly checks: {
    readonly currentSourceToArtifact: boolean;
    readonly completeEvidence: boolean;
    readonly passingEvidence: boolean;
    readonly boundEvidence: boolean;
    readonly packageMatchesChain: boolean;
  };
  readonly missingObligations: readonly string[];
  readonly failedObligations: readonly string[];
  readonly unboundObligations: readonly string[];
}

export function buildProvenanceManifest(
  ir: NormalizedIR,
  bundle: CompiledBundle
): ProvenanceManifest {
  const individualDigests = {
    alloyAls: digestValue(bundle.alloyAls),
    quintQnt: digestValue(bundle.quintQnt),
    effectContractsTs: digestValue(bundle.effectContractsTs),
    postgresSql: digestValue({ ddl: bundle.postgresSql, migrations: bundle.migrationSqls }),
    httpContractsTs: digestValue(bundle.httpContractsTs),
    qaArtifactsJson: digestValue(bundle.qaArtifactsJson),
  };

  const artifactDigest = digestValue({
    sourceDigest: ir.sourceDigest,
    individualDigests,
  });

  return {
    domainName: ir.domainName,
    domainVersion: ir.domainVersion,
    sourceDigest: ir.sourceDigest,
    artifactDigest,
    individualDigests,
  };
}

export function computeEvidenceDigest(
  artifactDigest: string,
  evidence: readonly EvidenceRecord[]
): string {
  const sorted = [...evidence].sort((a, b) => a.obligationId.localeCompare(b.obligationId));
  return digestValue({ artifactDigest, evidence: sorted });
}

export function buildPackageRecord(
  manifest: ProvenanceManifest,
  evidence: readonly EvidenceRecord[],
  builtAtIso = new Date().toISOString()
): PackageRecord {
  const evidenceDigest = computeEvidenceDigest(manifest.artifactDigest, evidence);
  const packageDigest = digestValue({
    sourceDigest: manifest.sourceDigest,
    artifactDigest: manifest.artifactDigest,
    evidenceDigest,
  });
  return {
    packageDigest,
    sourceDigest: manifest.sourceDigest,
    artifactDigest: manifest.artifactDigest,
    evidenceDigest,
    builtAtIso,
  };
}

export function evaluateReleaseEligibility(
  ir: NormalizedIR,
  manifest: ProvenanceManifest,
  evidence: readonly EvidenceRecord[],
  pkg: PackageRecord | null
): ReleaseDecision {
  const currentSourceToArtifact = manifest.sourceDigest === ir.sourceDigest;
  const requiredObligations: readonly Obligation[] = ir.obligations.filter(
    (o) => o.requiredForRelease
  );

  const evidenceMap = new Map<string, EvidenceRecord>();
  for (const ev of evidence) {
    evidenceMap.set(ev.obligationId, ev);
  }

  const missingObligations: string[] = [];
  const failedObligations: string[] = [];
  const unboundObligations: string[] = [];

  for (const obl of requiredObligations) {
    const rec = evidenceMap.get(obl.id);
    if (!rec) {
      missingObligations.push(obl.id);
      continue;
    }
    if (!rec.passed) {
      failedObligations.push(obl.id);
    }
    if (
      rec.boundSourceDigest !== ir.sourceDigest ||
      rec.boundArtifactDigest !== manifest.artifactDigest
    ) {
      unboundObligations.push(obl.id);
    }
  }

  const completeEvidence = missingObligations.length === 0;
  const passingEvidence = failedObligations.length === 0;
  const boundEvidence = unboundObligations.length === 0;

  const expectedEvidenceDigest = computeEvidenceDigest(manifest.artifactDigest, evidence);
  const expectedPkgDigest = digestValue({
    sourceDigest: ir.sourceDigest,
    artifactDigest: manifest.artifactDigest,
    evidenceDigest: expectedEvidenceDigest,
  });

  const packageMatchesChain =
    pkg !== null &&
    pkg.sourceDigest === ir.sourceDigest &&
    pkg.artifactDigest === manifest.artifactDigest &&
    pkg.evidenceDigest === expectedEvidenceDigest &&
    pkg.packageDigest === expectedPkgDigest;

  const eligible =
    currentSourceToArtifact &&
    completeEvidence &&
    passingEvidence &&
    boundEvidence &&
    packageMatchesChain;

  return {
    eligible,
    checks: {
      currentSourceToArtifact,
      completeEvidence,
      passingEvidence,
      boundEvidence,
      packageMatchesChain,
    },
    missingObligations,
    failedObligations,
    unboundObligations,
  };
}

export interface MigrationHistoryValidation {
  readonly valid: boolean;
  readonly appliedIds: readonly string[];
  readonly pendingIds: readonly string[];
  readonly error?: string;
}

/**
 * Verifies that applied migrations form an exact prefix of the canonical migration sequence.
 * Rejects gaps (e.g., [v1, v3] with v2 missing) or out-of-order / divergent histories.
 */
export function verifyMigrationPrefix(
  knownSequenceIds: readonly string[],
  appliedIds: readonly string[]
): MigrationHistoryValidation {
  if (appliedIds.length > knownSequenceIds.length) {
    return {
      valid: false,
      appliedIds,
      pendingIds: [],
      error: `Database has ${appliedIds.length} applied migrations, exceeding known sequence length ${knownSequenceIds.length}.`,
    };
  }
  for (let i = 0; i < appliedIds.length; i++) {
    if (appliedIds[i] !== knownSequenceIds[i]) {
      return {
        valid: false,
        appliedIds,
        pendingIds: knownSequenceIds.slice(i),
        error: `Migration history gap/mismatch at position ${i + 1}: expected '${knownSequenceIds[i]}', found '${appliedIds[i]}'.`,
      };
    }
  }
  return {
    valid: true,
    appliedIds,
    pendingIds: knownSequenceIds.slice(appliedIds.length),
  };
}
