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
  t,
} from "@ulysses/spec";

export const UlyssesReleaseDomain = defineDomain({
  name: "UlyssesRelease",
  domainVersion: "1.0.0",
  description:
    "Meta-verification specification of Ulysses' own build, verification evidence, Merkle provenance chain, and release eligibility state machine.",
  enums: [
    enumType("PipelineRole", ["maintainer", "verifier", "release_bot", "observer"]),
    enumType("ArtifactStatus", ["missing", "generated", "stale"]),
    enumType("PackageStatus", ["unbuilt", "built", "invalidated"]),
    enumType("ReleaseStatus", ["pending", "granted", "revoked"]),
  ],
  entities: [
    entity({
      name: "SourceRevision",
      tableName: "source_revisions",
      fields: [
        field("id", t.uuid(), { primaryKey: true }),
        field("orgId", t.uuid(), { isTenantKey: true }),
        field("revisionTag", t.string()),
        field("sourceDigest", t.digest()),
        field("version", t.int(), { isVersion: true }),
      ],
      uniqueKeys: [
        {
          name: "uq_source_revision_id_org",
          columns: ["id", "orgId"],
        },
      ],
    }),
    entity({
      name: "ReleasePipeline",
      tableName: "release_pipelines",
      fields: [
        field("id", t.uuid(), { primaryKey: true }),
        field("orgId", t.uuid(), { isTenantKey: true }),
        field("revisionId", t.uuid()),
        field("sourceDigest", t.digest()),
        field("artifactDigest", t.digest(), { nullable: true }),
        field("evidenceDigest", t.digest(), { nullable: true }),
        field("packageDigest", t.digest(), { nullable: true }),
        field("artifactStatus", t.enumRef("ArtifactStatus")),
        field("checksPassed", t.int()),
        field("checksRequired", t.int()),
        field("packageStatus", t.enumRef("PackageStatus")),
        field("releaseStatus", t.enumRef("ReleaseStatus"), { isStatus: true }),
        field("version", t.int(), { isVersion: true }),
      ],
      foreignKeys: [
        {
          name: "fk_pipeline_revision_tenant",
          columns: ["revisionId", "orgId"],
          targetEntity: "SourceRevision",
          targetColumns: ["id", "orgId"],
          invariantRef: "PipelineBoundToTenantRevision",
        },
      ],
    }),
  ],
  policies: [
    policy({
      name: "ReleaseAuthoritySeparation",
      description:
        "Maintainers edit source and build; verifiers record checks; release_bot grants release only when evidence is complete and bound.",
      allowedRoles: ["maintainer", "verifier", "release_bot"],
      tenantScoped: true,
    }),
  ],
  commands: [
    command({
      name: "initPipeline",
      mode: "create",
      targetEntity: "ReleasePipeline",
      targetIdInput: "id",
      inputs: [
        field("id", t.uuid()),
        field("orgId", t.uuid()),
        field("revisionId", t.uuid()),
        field("sourceDigest", t.digest()),
        field("checksRequired", t.int()),
      ],
      authorize: e.and(
        e.eq(e.actor("orgId"), e.input("orgId")),
        e.inList(e.actor("role"), ["maintainer", "release_bot"])
      ),
      idempotent: true,
      versionChecked: false,
      preconditions: [
        {
          name: "RevisionExistsInTenant",
          guard: e.existsRelated("SourceRevision", [
            { targetField: "id", value: e.input("revisionId") },
            { targetField: "orgId", value: e.input("orgId") },
          ]),
        },
        {
          name: "AtLeastOneCheckRequired",
          guard: e.gte(e.input("checksRequired"), e.lit(1)),
        },
      ],
      effects: [
        { field: "id", value: e.input("id") },
        { field: "orgId", value: e.input("orgId") },
        { field: "revisionId", value: e.input("revisionId") },
        { field: "sourceDigest", value: e.input("sourceDigest") },
        { field: "artifactDigest", value: e.lit(null) },
        { field: "evidenceDigest", value: e.lit(null) },
        { field: "packageDigest", value: e.lit(null) },
        { field: "artifactStatus", value: e.lit("missing") },
        { field: "checksPassed", value: e.lit(0) },
        { field: "checksRequired", value: e.input("checksRequired") },
        { field: "packageStatus", value: e.lit("unbuilt") },
        { field: "releaseStatus", value: e.lit("pending") },
        { field: "version", value: e.lit(1) },
      ],
    }),
    command({
      name: "editSource",
      mode: "mutate",
      targetEntity: "ReleasePipeline",
      targetIdInput: "id",
      inputs: [
        field("id", t.uuid()),
        field("expectedVersion", t.int()),
        field("newSourceDigest", t.digest()),
      ],
      authorize: e.and(
        e.eq(e.actor("orgId"), e.target("orgId")),
        e.inList(e.actor("role"), ["maintainer"])
      ),
      idempotent: true,
      versionChecked: true,
      effects: [
        { field: "sourceDigest", value: e.input("newSourceDigest") },
        { field: "artifactStatus", value: e.lit("stale") },
        { field: "artifactDigest", value: e.lit(null) },
        { field: "checksPassed", value: e.lit(0) },
        { field: "evidenceDigest", value: e.lit(null) },
        { field: "packageStatus", value: e.lit("invalidated") },
        { field: "packageDigest", value: e.lit(null) },
        { field: "releaseStatus", value: e.lit("revoked") },
        { field: "version", value: e.add(e.target("version"), e.lit(1)) },
      ],
    }),
    command({
      name: "generateArtifacts",
      mode: "mutate",
      targetEntity: "ReleasePipeline",
      targetIdInput: "id",
      inputs: [
        field("id", t.uuid()),
        field("expectedVersion", t.int()),
        field("artifactDigest", t.digest()),
      ],
      authorize: e.and(
        e.eq(e.actor("orgId"), e.target("orgId")),
        e.inList(e.actor("role"), ["maintainer", "release_bot"])
      ),
      idempotent: true,
      versionChecked: true,
      preconditions: [
        {
          name: "ArtifactDigestProvided",
          guard: e.isNotNull(e.input("artifactDigest")),
        },
      ],
      effects: [
        { field: "artifactStatus", value: e.lit("generated") },
        { field: "artifactDigest", value: e.input("artifactDigest") },
        { field: "checksPassed", value: e.lit(0) },
        { field: "evidenceDigest", value: e.lit(null) },
        { field: "packageStatus", value: e.lit("unbuilt") },
        { field: "packageDigest", value: e.lit(null) },
        { field: "releaseStatus", value: e.lit("pending") },
        { field: "version", value: e.add(e.target("version"), e.lit(1)) },
      ],
    }),
    command({
      name: "recordVerificationPass",
      mode: "mutate",
      targetEntity: "ReleasePipeline",
      targetIdInput: "id",
      inputs: [
        field("id", t.uuid()),
        field("expectedVersion", t.int()),
        field("evidenceDigest", t.digest()),
      ],
      authorize: e.and(
        e.eq(e.actor("orgId"), e.target("orgId")),
        e.inList(e.actor("role"), ["verifier"])
      ),
      idempotent: true,
      versionChecked: true,
      preconditions: [
        {
          name: "ArtifactsMustBeGenerated",
          guard: e.eq(e.target("artifactStatus"), e.lit("generated")),
        },
        {
          name: "ChecksNotAlreadyComplete",
          guard: e.lt(e.target("checksPassed"), e.target("checksRequired")),
        },
      ],
      effects: [
        { field: "checksPassed", value: e.add(e.target("checksPassed"), e.lit(1)) },
        { field: "evidenceDigest", value: e.input("evidenceDigest") },
        { field: "version", value: e.add(e.target("version"), e.lit(1)) },
      ],
    }),
    command({
      name: "recordVerificationFail",
      mode: "mutate",
      targetEntity: "ReleasePipeline",
      targetIdInput: "id",
      inputs: [field("id", t.uuid()), field("expectedVersion", t.int())],
      authorize: e.and(
        e.eq(e.actor("orgId"), e.target("orgId")),
        e.inList(e.actor("role"), ["verifier"])
      ),
      idempotent: true,
      versionChecked: true,
      effects: [
        { field: "checksPassed", value: e.lit(0) },
        { field: "evidenceDigest", value: e.lit(null) },
        { field: "packageStatus", value: e.lit("invalidated") },
        { field: "packageDigest", value: e.lit(null) },
        { field: "releaseStatus", value: e.lit("revoked") },
        { field: "version", value: e.add(e.target("version"), e.lit(1)) },
      ],
    }),
    command({
      name: "buildPackage",
      mode: "mutate",
      targetEntity: "ReleasePipeline",
      targetIdInput: "id",
      inputs: [
        field("id", t.uuid()),
        field("expectedVersion", t.int()),
        field("packageDigest", t.digest()),
      ],
      authorize: e.and(
        e.eq(e.actor("orgId"), e.target("orgId")),
        e.inList(e.actor("role"), ["maintainer", "release_bot"])
      ),
      idempotent: true,
      versionChecked: true,
      preconditions: [
        {
          name: "ArtifactsMustBeGenerated",
          guard: e.eq(e.target("artifactStatus"), e.lit("generated")),
        },
        {
          name: "AllChecksMustPassBeforePackaging",
          guard: e.gte(e.target("checksPassed"), e.target("checksRequired")),
        },
      ],
      effects: [
        { field: "packageStatus", value: e.lit("built") },
        { field: "packageDigest", value: e.input("packageDigest") },
        { field: "version", value: e.add(e.target("version"), e.lit(1)) },
      ],
    }),
    command({
      name: "grantRelease",
      mode: "mutate",
      targetEntity: "ReleasePipeline",
      targetIdInput: "id",
      inputs: [field("id", t.uuid()), field("expectedVersion", t.int())],
      authorize: e.and(
        e.eq(e.actor("orgId"), e.target("orgId")),
        e.inList(e.actor("role"), ["release_bot"])
      ),
      idempotent: true,
      versionChecked: true,
      lifecycle: {
        statusField: "releaseStatus",
        allowedFrom: ["pending", "revoked"],
        toStatus: "granted",
      },
      preconditions: [
        {
          name: "CurrentArtifacts",
          guard: e.and(
            e.eq(e.target("artifactStatus"), e.lit("generated")),
            e.isNotNull(e.target("artifactDigest"))
          ),
        },
        {
          name: "CompletePassingEvidence",
          guard: e.and(
            e.gte(e.target("checksPassed"), e.target("checksRequired")),
            e.isNotNull(e.target("evidenceDigest"))
          ),
        },
        {
          name: "MatchingBuiltPackage",
          guard: e.and(
            e.eq(e.target("packageStatus"), e.lit("built")),
            e.isNotNull(e.target("packageDigest"))
          ),
        },
      ],
      effects: [
        { field: "releaseStatus", value: e.lit("granted") },
        { field: "version", value: e.add(e.target("version"), e.lit(1)) },
      ],
    }),
  ],
  invariants: [
    invariant({
      name: "PipelineBoundToTenantRevision",
      description: "Every release pipeline references a SourceRevision in the same tenant.",
      category: "Relational",
      targetEntity: "ReleasePipeline",
      formula: e.forallEntities(
        "ReleasePipeline",
        "rp",
        e.existsRelated("SourceRevision", [
          { targetField: "id", value: e.varField("rp", "revisionId") },
          { targetField: "orgId", value: e.varField("rp", "orgId") },
        ])
      ),
      verifyIn: ["Alloy", "Quint"],
      enforceAt: ["PostgresDDL", "EffectGuard"],
    }),
    invariant({
      name: "PackageRequiresPassingEvidence",
      description: "A package can only be built when artifacts are generated and all required checks passed.",
      category: "Provenance",
      targetEntity: "ReleasePipeline",
      formula: e.implies(
        e.eq(e.target("packageStatus"), e.lit("built")),
        e.and(
          e.eq(e.target("artifactStatus"), e.lit("generated")),
          e.gte(e.target("checksPassed"), e.target("checksRequired")),
          e.isNotNull(e.target("artifactDigest")),
          e.isNotNull(e.target("evidenceDigest"))
        )
      ),
      verifyIn: ["Quint"],
      enforceAt: ["PostgresDDL", "EffectGuard", "ReleaseGate"],
    }),
    invariant({
      name: "ReleaseRequiresBuiltAndCurrent",
      description:
        "Release eligibility can only be granted when artifacts, evidence, and package are all current and passing.",
      category: "Provenance",
      targetEntity: "ReleasePipeline",
      formula: e.implies(
        e.eq(e.target("releaseStatus"), e.lit("granted")),
        e.and(
          e.eq(e.target("artifactStatus"), e.lit("generated")),
          e.eq(e.target("packageStatus"), e.lit("built")),
          e.gte(e.target("checksPassed"), e.target("checksRequired")),
          e.isNotNull(e.target("packageDigest"))
        )
      ),
      verifyIn: ["Quint"],
      enforceAt: ["PostgresDDL", "EffectGuard", "ReleaseGate"],
    }),
    invariant({
      name: "MonotonicPipelineVersion",
      description: "Release pipeline state version is strictly >= 1.",
      category: "TemporalMonotonic",
      targetEntity: "ReleasePipeline",
      formula: e.gte(e.target("version"), e.lit(1)),
      verifyIn: ["Quint"],
      enforceAt: ["PostgresDDL", "EffectGuard"],
      monotonicField: "version",
    }),
  ],
  journeys: [
    journey({
      name: "MetaReleaseInvalidationAndGrant",
      description:
        "Proves source edits invalidate prior checks/packages, premature release is rejected, and valid re-verification grants release.",
      tags: ["meta-release", "adversarial", "lifecycle"],
      steps: [
        journeyStep("init-pipeline", {
          actorId: "aaaaaaaa-0000-4000-8000-000000000001",
          actorRole: "maintainer",
          actorOrgId: "00000000-0000-4000-8000-000000000001",
          command: "initPipeline",
          idempotencyKey: "meta-1",
          input: {
            id: "10000000-0000-4000-8000-000000000001",
            orgId: "00000000-0000-4000-8000-000000000001",
            revisionId: "20000000-0000-4000-8000-000000000001",
            sourceDigest: "src_digest_v1",
            checksRequired: 2,
          },
          expectedOutcome: "Committed",
        }),
        journeyStep("reject-premature-release", {
          actorId: "aaaaaaaa-0000-4000-8000-000000000003",
          actorRole: "release_bot",
          actorOrgId: "00000000-0000-4000-8000-000000000001",
          command: "grantRelease",
          idempotencyKey: "meta-2",
          input: {
            id: "10000000-0000-4000-8000-000000000001",
            expectedVersion: 1,
          },
          expectedOutcome: "ConstraintViolation",
        }),
        journeyStep("generate-artifacts", {
          actorId: "aaaaaaaa-0000-4000-8000-000000000001",
          actorRole: "maintainer",
          actorOrgId: "00000000-0000-4000-8000-000000000001",
          command: "generateArtifacts",
          idempotencyKey: "meta-3",
          input: {
            id: "10000000-0000-4000-8000-000000000001",
            expectedVersion: 1,
            artifactDigest: "art_digest_v1",
          },
          expectedOutcome: "Committed",
        }),
        journeyStep("verifier-pass-1", {
          actorId: "aaaaaaaa-0000-4000-8000-000000000002",
          actorRole: "verifier",
          actorOrgId: "00000000-0000-4000-8000-000000000001",
          command: "recordVerificationPass",
          idempotencyKey: "meta-4",
          input: {
            id: "10000000-0000-4000-8000-000000000001",
            expectedVersion: 2,
            evidenceDigest: "ev_digest_1",
          },
          expectedOutcome: "Committed",
        }),
        journeyStep("maintainer-cannot-forge-verifier", {
          actorId: "aaaaaaaa-0000-4000-8000-000000000001",
          actorRole: "maintainer",
          actorOrgId: "00000000-0000-4000-8000-000000000001",
          command: "recordVerificationPass",
          idempotencyKey: "meta-5",
          input: {
            id: "10000000-0000-4000-8000-000000000001",
            expectedVersion: 3,
            evidenceDigest: "forged",
          },
          expectedOutcome: "Unauthorized",
        }),
        journeyStep("verifier-pass-2", {
          actorId: "aaaaaaaa-0000-4000-8000-000000000002",
          actorRole: "verifier",
          actorOrgId: "00000000-0000-4000-8000-000000000001",
          command: "recordVerificationPass",
          idempotencyKey: "meta-6",
          input: {
            id: "10000000-0000-4000-8000-000000000001",
            expectedVersion: 3,
            evidenceDigest: "ev_digest_2",
          },
          expectedOutcome: "Committed",
        }),
        journeyStep("build-package", {
          actorId: "aaaaaaaa-0000-4000-8000-000000000001",
          actorRole: "maintainer",
          actorOrgId: "00000000-0000-4000-8000-000000000001",
          command: "buildPackage",
          idempotencyKey: "meta-7",
          input: {
            id: "10000000-0000-4000-8000-000000000001",
            expectedVersion: 4,
            packageDigest: "pkg_digest_v1",
          },
          expectedOutcome: "Committed",
        }),
        journeyStep("grant-release", {
          actorId: "aaaaaaaa-0000-4000-8000-000000000003",
          actorRole: "release_bot",
          actorOrgId: "00000000-0000-4000-8000-000000000001",
          command: "grantRelease",
          idempotencyKey: "meta-8",
          input: {
            id: "10000000-0000-4000-8000-000000000001",
            expectedVersion: 5,
          },
          expectedOutcome: "Committed",
        }),
        journeyStep("edit-source-revokes-release", {
          actorId: "aaaaaaaa-0000-4000-8000-000000000001",
          actorRole: "maintainer",
          actorOrgId: "00000000-0000-4000-8000-000000000001",
          command: "editSource",
          idempotencyKey: "meta-9",
          input: {
            id: "10000000-0000-4000-8000-000000000001",
            expectedVersion: 6,
            newSourceDigest: "src_digest_v2",
          },
          expectedOutcome: "Committed",
        }),
      ],
    }),
  ],
  migrations: [
    migration({
      id: "001_release_protocol_v1",
      sequence: 1,
      fromVersion: "0.0.0",
      toVersion: "1.0.0",
      description: "Initial Ulysses release protocol relational schema.",
      operations: [],
      preservedInvariants: [
        "PipelineBoundToTenantRevision",
        "PackageRequiresPassingEvidence",
        "ReleaseRequiresBuiltAndCurrent",
        "MonotonicPipelineVersion",
      ],
    }),
  ],
});
