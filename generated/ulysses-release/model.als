// Generated deterministically by @ulysses/compiler v0.3.0
// Domain: UlyssesRelease v1.0.0
// SourceDigest: 31621795aa27d8724f7165588dfb1f03d56a2f5c81cd1b6622640ed42f1eb043
module UlyssesRelease

sig UUID {}
sig StringVal {}
sig TimestampVal {}
sig DigestVal {}
abstract sig BoolVal {}
one sig BoolTrue, BoolFalse extends BoolVal {}

abstract sig ArtifactStatus {}
one sig Enum_missing, Enum_generated, Enum_stale extends ArtifactStatus {}

abstract sig PackageStatus {}
one sig Enum_unbuilt, Enum_built, Enum_invalidated extends PackageStatus {}

abstract sig PipelineRole {}
one sig Enum_maintainer, Enum_verifier, Enum_release_bot, Enum_observer extends PipelineRole {}

abstract sig ReleaseStatus {}
one sig Enum_pending, Enum_granted, Enum_revoked extends ReleaseStatus {}

sig ReleasePipeline {
  id: one UUID,
  orgId: one UUID,
  revisionId: one UUID,
  sourceDigest: one DigestVal,
  artifactDigest: lone DigestVal,
  evidenceDigest: lone DigestVal,
  packageDigest: lone DigestVal,
  artifactStatus: one ArtifactStatus,
  checksPassed: one Int,
  checksRequired: one Int,
  packageStatus: one PackageStatus,
  releaseStatus: one ReleaseStatus,
  version: one Int
}

sig SourceRevision {
  id: one UUID,
  orgId: one UUID,
  revisionTag: one StringVal,
  sourceDigest: one DigestVal,
  version: one Int
}

fact PK_ReleasePipeline {
  all disj a, b: ReleasePipeline | a.id != b.id
}

fact FK_fk_pipeline_revision_tenant {
  all e: ReleasePipeline | some t: SourceRevision | t.id = e.revisionId and t.orgId = e.orgId
}

fact PK_SourceRevision {
  all disj a, b: SourceRevision | a.id != b.id
}

fact UQ_uq_source_revision_id_org {
  all disj a, b: SourceRevision | not (a.id = b.id and a.orgId = b.orgId)
}

assert PipelineBoundToTenantRevision {
  (all rp: ReleasePipeline | (some rel_sourcerevision: SourceRevision | rel_sourcerevision.id = rp.revisionId and rel_sourcerevision.orgId = rp.orgId))
}
check PipelineBoundToTenantRevision for 5

pred NonVacuityWitness {
  some ReleasePipeline
  some SourceRevision
}
run NonVacuityWitness for 4
