// Generated deterministically by @ulysses/compiler v0.3.0
// Domain: ProjectApp v2.0.0
// SourceDigest: f057703c53fe152ef6282a563e6f254cd5d69d4d250969cf3ab33ef98719390d
import { Schema } from "effect";

export const ActorRoleSchema = Schema.Literal("owner", "admin", "member", "outsider");
export type ActorRole = typeof ActorRoleSchema.Type;
export const ProjectStatusSchema = Schema.Literal("draft", "active", "completed", "archived");
export type ProjectStatus = typeof ProjectStatusSchema.Type;

export const activateProjectInputSchema = Schema.Struct({
  id: Schema.String,
  expectedVersion: Schema.Int,
});
export type activateProjectInput = typeof activateProjectInputSchema.Type;

export const archiveProjectInputSchema = Schema.Struct({
  id: Schema.String,
  expectedVersion: Schema.Int,
  archivedAt: Schema.NullOr(Schema.String),
});
export type archiveProjectInput = typeof archiveProjectInputSchema.Type;

export const completeProjectInputSchema = Schema.Struct({
  id: Schema.String,
  expectedVersion: Schema.Int,
});
export type completeProjectInput = typeof completeProjectInputSchema.Type;

export const createProjectInputSchema = Schema.Struct({
  id: Schema.String,
  orgId: Schema.String,
  ownerId: Schema.String,
  name: Schema.String,
});
export type createProjectInput = typeof createProjectInputSchema.Type;

export const ActorContextSchema = Schema.Struct({
  id: Schema.String,
  role: Schema.String,
  orgId: Schema.String,
});
export type ActorContext = typeof ActorContextSchema.Type;