// Generated deterministically by @ulysses/compiler v0.3.0
// Domain: UlyssesRelease v1.0.0
// SourceDigest: 31621795aa27d8724f7165588dfb1f03d56a2f5c81cd1b6622640ed42f1eb043
import { Schema } from "effect";

export const ArtifactStatusSchema = Schema.Literal("missing", "generated", "stale");
export type ArtifactStatus = typeof ArtifactStatusSchema.Type;
export const PackageStatusSchema = Schema.Literal("unbuilt", "built", "invalidated");
export type PackageStatus = typeof PackageStatusSchema.Type;
export const PipelineRoleSchema = Schema.Literal("maintainer", "verifier", "release_bot", "observer");
export type PipelineRole = typeof PipelineRoleSchema.Type;
export const ReleaseStatusSchema = Schema.Literal("pending", "granted", "revoked");
export type ReleaseStatus = typeof ReleaseStatusSchema.Type;

export const buildPackageInputSchema = Schema.Struct({
  id: Schema.String,
  expectedVersion: Schema.Int,
  packageDigest: Schema.String,
});
export type buildPackageInput = typeof buildPackageInputSchema.Type;

export const editSourceInputSchema = Schema.Struct({
  id: Schema.String,
  expectedVersion: Schema.Int,
  newSourceDigest: Schema.String,
});
export type editSourceInput = typeof editSourceInputSchema.Type;

export const generateArtifactsInputSchema = Schema.Struct({
  id: Schema.String,
  expectedVersion: Schema.Int,
  artifactDigest: Schema.String,
});
export type generateArtifactsInput = typeof generateArtifactsInputSchema.Type;

export const grantReleaseInputSchema = Schema.Struct({
  id: Schema.String,
  expectedVersion: Schema.Int,
});
export type grantReleaseInput = typeof grantReleaseInputSchema.Type;

export const initPipelineInputSchema = Schema.Struct({
  id: Schema.String,
  orgId: Schema.String,
  revisionId: Schema.String,
  sourceDigest: Schema.String,
  checksRequired: Schema.Int,
});
export type initPipelineInput = typeof initPipelineInputSchema.Type;

export const recordVerificationFailInputSchema = Schema.Struct({
  id: Schema.String,
  expectedVersion: Schema.Int,
});
export type recordVerificationFailInput = typeof recordVerificationFailInputSchema.Type;

export const recordVerificationPassInputSchema = Schema.Struct({
  id: Schema.String,
  expectedVersion: Schema.Int,
  evidenceDigest: Schema.String,
});
export type recordVerificationPassInput = typeof recordVerificationPassInputSchema.Type;

export const ActorContextSchema = Schema.Struct({
  id: Schema.String,
  role: Schema.String,
  orgId: Schema.String,
});
export type ActorContext = typeof ActorContextSchema.Type;