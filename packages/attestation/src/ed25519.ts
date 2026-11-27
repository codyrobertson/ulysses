import { generateKeyPairSync, sign, verify } from "node:crypto";
import {
  canonicalJson,
  digestValue,
  evaluateReleaseEligibility,
  sha256Hex,
  type EvidenceRecord,
  type NormalizedIR,
  type PackageRecord,
  type ProvenanceManifest,
  type ReleaseDecision,
} from "../../kernel/src/index.js";

export type WorkerRole = "maintainer" | "verifier" | "release_bot";

export interface WorkerAuthority {
  readonly authorityId: string;
  readonly role: WorkerRole;
  readonly publicKeyPem: string;
  readonly privateKeyPem: string;
  readonly keyFingerprint: string;
}

export interface SigningKeyPairInput {
  readonly publicKeyPem: string;
  readonly privateKeyPem: string;
  readonly role?: WorkerRole;
  readonly authorityId?: string;
  readonly keyFingerprint?: string;
}

export interface SignedEvidenceAttestation {
  readonly kind: "SignedEvidenceAttestation";
  readonly algorithm: "Ed25519";
  readonly evidence: EvidenceRecord;
  readonly evidenceDigest: string;
  readonly signerAuthorityId: string;
  readonly signerRole: WorkerRole;
  readonly signerPublicKeyPem: string;
  readonly signerKeyFingerprint: string;
  readonly signedAtIso: string;
  readonly signatureBase64: string;
}

export interface EvidenceSignatureVerificationResult {
  readonly valid: boolean;
  readonly obligationId: string;
  readonly signerKeyFingerprint?: string;
  readonly reason?: string;
}

export interface RejectedAttestationDetail {
  readonly obligationId: string;
  readonly reason: string;
}

export interface SignedReleaseGateDecision {
  readonly eligible: boolean;
  readonly merkleDecision: ReleaseDecision;
  readonly checks: {
    readonly merkleEligible: boolean;
    readonly allSignaturesValid: boolean;
    readonly allSignersTrusted: boolean;
    readonly authoritySeparationEnforced: boolean;
  };
  readonly rejectedAttestations: readonly RejectedAttestationDetail[];
  readonly trustedSignersUsed: readonly string[];
}

export function generateWorkerAuthority(
  role: WorkerRole,
  authorityLabel?: string
): WorkerAuthority {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519", {
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });

  const keyFingerprint = sha256Hex(publicKey);
  const authorityId = authorityLabel
    ? `${role}:${authorityLabel}:${keyFingerprint.slice(0, 12)}`
    : `${role}:${keyFingerprint.slice(0, 16)}`;

  return {
    authorityId,
    role,
    publicKeyPem: publicKey,
    privateKeyPem: privateKey,
    keyFingerprint,
  };
}

export function canonicalAttestationPayload(params: {
  readonly evidence: EvidenceRecord;
  readonly evidenceDigest: string;
  readonly signerAuthorityId: string;
  readonly signerRole: WorkerRole;
  readonly signerPublicKeyPem: string;
  readonly signerKeyFingerprint: string;
  readonly signedAtIso: string;
}): string {
  return canonicalJson({
    domain: "ulysses.evidence.attestation.v1",
    algorithm: "Ed25519",
    evidence: params.evidence,
    evidenceDigest: params.evidenceDigest,
    signerAuthorityId: params.signerAuthorityId,
    signerRole: params.signerRole,
    signerPublicKeyPem: params.signerPublicKeyPem,
    signerKeyFingerprint: params.signerKeyFingerprint,
    signedAtIso: params.signedAtIso,
  });
}

export function signEvidenceAttestation(
  evidence: EvidenceRecord,
  verifierKeyPair: SigningKeyPairInput,
  signedAtIso = evidence.timestampIso
): SignedEvidenceAttestation {
  const signerRole: WorkerRole = verifierKeyPair.role ?? "verifier";
  const signerKeyFingerprint =
    verifierKeyPair.keyFingerprint ?? sha256Hex(verifierKeyPair.publicKeyPem);
  const signerAuthorityId =
    verifierKeyPair.authorityId ?? `${signerRole}:${signerKeyFingerprint.slice(0, 16)}`;
  const evidenceDigest = digestValue(evidence);

  const payload = canonicalAttestationPayload({
    evidence,
    evidenceDigest,
    signerAuthorityId,
    signerRole,
    signerPublicKeyPem: verifierKeyPair.publicKeyPem,
    signerKeyFingerprint,
    signedAtIso,
  });

  const signature = sign(null, Buffer.from(payload, "utf8"), verifierKeyPair.privateKeyPem);

  return {
    kind: "SignedEvidenceAttestation",
    algorithm: "Ed25519",
    evidence,
    evidenceDigest,
    signerAuthorityId,
    signerRole,
    signerPublicKeyPem: verifierKeyPair.publicKeyPem,
    signerKeyFingerprint,
    signedAtIso,
    signatureBase64: signature.toString("base64"),
  };
}

export function verifySignedEvidence(
  attestation: SignedEvidenceAttestation,
  expectedVerifierPublicKeyPem: string
): EvidenceSignatureVerificationResult {
  const obligationId = attestation?.evidence?.obligationId ?? "<unknown>";

  if (!attestation || attestation.kind !== "SignedEvidenceAttestation") {
    return {
      valid: false,
      obligationId,
      reason: "Invalid attestation envelope: expected SignedEvidenceAttestation.",
    };
  }

  if (attestation.algorithm !== "Ed25519") {
    return {
      valid: false,
      obligationId,
      reason: `Unsupported signature algorithm '${String(attestation.algorithm)}'.`,
    };
  }

  if (!attestation.signatureBase64 || attestation.signatureBase64.trim().length === 0) {
    return {
      valid: false,
      obligationId,
      reason: "Missing Ed25519 signature.",
    };
  }

  if (attestation.signerRole !== "verifier") {
    return {
      valid: false,
      obligationId,
      signerKeyFingerprint: attestation.signerKeyFingerprint,
      reason: `Authority separation violation: signer role '${attestation.signerRole}' cannot attest verification evidence (must be 'verifier').`,
    };
  }

  if (attestation.signerPublicKeyPem !== expectedVerifierPublicKeyPem) {
    return {
      valid: false,
      obligationId,
      signerKeyFingerprint: attestation.signerKeyFingerprint,
      reason: "Signer public key mismatch against expected verifier public key.",
    };
  }

  const expectedFingerprint = sha256Hex(expectedVerifierPublicKeyPem);
  if (attestation.signerKeyFingerprint !== expectedFingerprint) {
    return {
      valid: false,
      obligationId,
      signerKeyFingerprint: attestation.signerKeyFingerprint,
      reason: "Signer key fingerprint does not match expected verifier public key.",
    };
  }

  const computedEvidenceDigest = digestValue(attestation.evidence);
  if (attestation.evidenceDigest !== computedEvidenceDigest) {
    return {
      valid: false,
      obligationId,
      signerKeyFingerprint: attestation.signerKeyFingerprint,
      reason: "Evidence digest mismatch: evidence payload was tampered after signing.",
    };
  }

  const payload = canonicalAttestationPayload({
    evidence: attestation.evidence,
    evidenceDigest: attestation.evidenceDigest,
    signerAuthorityId: attestation.signerAuthorityId,
    signerRole: attestation.signerRole,
    signerPublicKeyPem: attestation.signerPublicKeyPem,
    signerKeyFingerprint: attestation.signerKeyFingerprint,
    signedAtIso: attestation.signedAtIso,
  });

  try {
    const signatureBytes = Buffer.from(attestation.signatureBase64, "base64");
    const ok = verify(
      null,
      Buffer.from(payload, "utf8"),
      expectedVerifierPublicKeyPem,
      signatureBytes
    );
    if (!ok) {
      return {
        valid: false,
        obligationId,
        signerKeyFingerprint: attestation.signerKeyFingerprint,
        reason: "Ed25519 signature verification failed.",
      };
    }
    return {
      valid: true,
      obligationId,
      signerKeyFingerprint: attestation.signerKeyFingerprint,
    };
  } catch (err) {
    return {
      valid: false,
      obligationId,
      signerKeyFingerprint: attestation.signerKeyFingerprint,
      reason: `Ed25519 verification error: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

export function evaluateSignedReleaseGate(
  ir: NormalizedIR,
  manifest: ProvenanceManifest,
  signedAttestations: readonly SignedEvidenceAttestation[],
  pkg: PackageRecord | null,
  trustedVerifierPubKeys: readonly string[]
): SignedReleaseGateDecision {
  const evidence: EvidenceRecord[] = signedAttestations.map((a) => a.evidence);
  const merkleDecision = evaluateReleaseEligibility(ir, manifest, evidence, pkg);

  const trustedSet = new Set(trustedVerifierPubKeys);
  const rejectedAttestations: RejectedAttestationDetail[] = [];
  const trustedSignersUsedSet = new Set<string>();

  let allSignaturesValid = true;
  let allSignersTrusted = trustedSet.size > 0;
  let authoritySeparationEnforced = true;

  if (trustedSet.size === 0) {
    rejectedAttestations.push({
      obligationId: "<trust-root>",
      reason: "No trusted verifier public keys configured for signed release gate.",
    });
  }

  const attestationByObligation = new Map<string, SignedEvidenceAttestation>();
  for (const att of signedAttestations) {
    const oblId = att?.evidence?.obligationId ?? "<unknown>";
    if (attestationByObligation.has(oblId)) {
      allSignaturesValid = false;
      rejectedAttestations.push({
        obligationId: oblId,
        reason: `Duplicate attestation supplied for obligation '${oblId}'.`,
      });
      continue;
    }
    attestationByObligation.set(oblId, att);

    if (att.signerRole !== "verifier") {
      authoritySeparationEnforced = false;
      rejectedAttestations.push({
        obligationId: oblId,
        reason: `Authority separation violation: signer role '${att.signerRole}' is not 'verifier'.`,
      });
    }

    if (!trustedSet.has(att.signerPublicKeyPem)) {
      allSignersTrusted = false;
      rejectedAttestations.push({
        obligationId: oblId,
        reason: `Untrusted verifier key '${att.signerKeyFingerprint}' for obligation '${oblId}'.`,
      });
      continue;
    }

    const verifyRes = verifySignedEvidence(att, att.signerPublicKeyPem);
    if (!verifyRes.valid) {
      allSignaturesValid = false;
      rejectedAttestations.push({
        obligationId: oblId,
        reason: verifyRes.reason ?? "Signature verification failed.",
      });
    } else {
      trustedSignersUsedSet.add(att.signerKeyFingerprint);
    }
  }

  for (const obl of ir.obligations.filter((o) => o.requiredForRelease)) {
    if (!attestationByObligation.has(obl.id)) {
      allSignaturesValid = false;
      rejectedAttestations.push({
        obligationId: obl.id,
        reason: `Missing signed attestation for required obligation '${obl.id}'.`,
      });
    }
  }

  const eligible =
    merkleDecision.eligible &&
    allSignaturesValid &&
    allSignersTrusted &&
    authoritySeparationEnforced &&
    rejectedAttestations.length === 0;

  return {
    eligible,
    merkleDecision,
    checks: {
      merkleEligible: merkleDecision.eligible,
      allSignaturesValid,
      allSignersTrusted,
      authoritySeparationEnforced,
    },
    rejectedAttestations,
    trustedSignersUsed: [...trustedSignersUsedSet].sort(),
  };
}
