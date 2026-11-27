// Generated deterministically by @ulysses/compiler v0.3.0
// Domain: ProjectApp v2.0.0
// SourceDigest: f057703c53fe152ef6282a563e6f254cd5d69d4d250969cf3ab33ef98719390d
import type { Effect } from "effect";
import type { CommandOutcome } from "@ulysses/spec";

export type UlyssesCommandErrorTag = Exclude<CommandOutcome, "Committed" | "IdempotencyReplay"> | "DatabaseFailure";

export interface UlyssesDomainError {
  readonly _tag: UlyssesCommandErrorTag;
  readonly message: string;
}

export interface DomainExecutionContext {
  readonly executeInAtomicTx: unknown;
}

export interface activateProjectContract {
  readonly commandName: "activateProject";
  readonly targetEntity: "Project";
  readonly mode: "mutate";
  readonly idempotent: true;
  readonly versionChecked: true;
  readonly run: (input: Record<string, unknown>) => Effect.Effect<Record<string, unknown>, UlyssesDomainError, DomainExecutionContext>;
}

export interface archiveProjectContract {
  readonly commandName: "archiveProject";
  readonly targetEntity: "Project";
  readonly mode: "mutate";
  readonly idempotent: true;
  readonly versionChecked: true;
  readonly run: (input: Record<string, unknown>) => Effect.Effect<Record<string, unknown>, UlyssesDomainError, DomainExecutionContext>;
}

export interface completeProjectContract {
  readonly commandName: "completeProject";
  readonly targetEntity: "Project";
  readonly mode: "mutate";
  readonly idempotent: true;
  readonly versionChecked: true;
  readonly run: (input: Record<string, unknown>) => Effect.Effect<Record<string, unknown>, UlyssesDomainError, DomainExecutionContext>;
}

export interface createProjectContract {
  readonly commandName: "createProject";
  readonly targetEntity: "Project";
  readonly mode: "create";
  readonly idempotent: true;
  readonly versionChecked: false;
  readonly run: (input: Record<string, unknown>) => Effect.Effect<Record<string, unknown>, UlyssesDomainError, DomainExecutionContext>;
}
