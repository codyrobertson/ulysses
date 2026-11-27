// Generated deterministically by @ulysses/compiler v0.3.0
// Domain: UlyssesRelease v1.0.0
// SourceDigest: 31621795aa27d8724f7165588dfb1f03d56a2f5c81cd1b6622640ed42f1eb043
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

export interface buildPackageContract {
  readonly commandName: "buildPackage";
  readonly targetEntity: "ReleasePipeline";
  readonly mode: "mutate";
  readonly idempotent: true;
  readonly versionChecked: true;
  readonly run: (input: Record<string, unknown>) => Effect.Effect<Record<string, unknown>, UlyssesDomainError, DomainExecutionContext>;
}

export interface editSourceContract {
  readonly commandName: "editSource";
  readonly targetEntity: "ReleasePipeline";
  readonly mode: "mutate";
  readonly idempotent: true;
  readonly versionChecked: true;
  readonly run: (input: Record<string, unknown>) => Effect.Effect<Record<string, unknown>, UlyssesDomainError, DomainExecutionContext>;
}

export interface generateArtifactsContract {
  readonly commandName: "generateArtifacts";
  readonly targetEntity: "ReleasePipeline";
  readonly mode: "mutate";
  readonly idempotent: true;
  readonly versionChecked: true;
  readonly run: (input: Record<string, unknown>) => Effect.Effect<Record<string, unknown>, UlyssesDomainError, DomainExecutionContext>;
}

export interface grantReleaseContract {
  readonly commandName: "grantRelease";
  readonly targetEntity: "ReleasePipeline";
  readonly mode: "mutate";
  readonly idempotent: true;
  readonly versionChecked: true;
  readonly run: (input: Record<string, unknown>) => Effect.Effect<Record<string, unknown>, UlyssesDomainError, DomainExecutionContext>;
}

export interface initPipelineContract {
  readonly commandName: "initPipeline";
  readonly targetEntity: "ReleasePipeline";
  readonly mode: "create";
  readonly idempotent: true;
  readonly versionChecked: false;
  readonly run: (input: Record<string, unknown>) => Effect.Effect<Record<string, unknown>, UlyssesDomainError, DomainExecutionContext>;
}

export interface recordVerificationFailContract {
  readonly commandName: "recordVerificationFail";
  readonly targetEntity: "ReleasePipeline";
  readonly mode: "mutate";
  readonly idempotent: true;
  readonly versionChecked: true;
  readonly run: (input: Record<string, unknown>) => Effect.Effect<Record<string, unknown>, UlyssesDomainError, DomainExecutionContext>;
}

export interface recordVerificationPassContract {
  readonly commandName: "recordVerificationPass";
  readonly targetEntity: "ReleasePipeline";
  readonly mode: "mutate";
  readonly idempotent: true;
  readonly versionChecked: true;
  readonly run: (input: Record<string, unknown>) => Effect.Effect<Record<string, unknown>, UlyssesDomainError, DomainExecutionContext>;
}
