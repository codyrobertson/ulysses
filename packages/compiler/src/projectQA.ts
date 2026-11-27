import { CANONICAL_OUTCOME_PRECEDENCE, type CommandOutcome } from "@ulysses/spec";
import { canonicalJson, type NormalizedIR } from "@ulysses/kernel";

export interface QAMatrixEntry {
  readonly command: string;
  readonly targetEntity: string;
  readonly mode: "create" | "mutate";
  readonly expectedOutcomesToExercise: readonly CommandOutcome[];
}

export interface QAArtifactBundle {
  readonly domainName: string;
  readonly domainVersion: string;
  readonly sourceDigest: string;
  readonly outcomePrecedence: readonly CommandOutcome[];
  readonly commandMatrix: readonly QAMatrixEntry[];
  readonly journeys: NormalizedIR["journeys"];
}

export function projectQAArtifacts(ir: NormalizedIR): string {
  const commandMatrix: QAMatrixEntry[] = ir.commands.map((cmd) => {
    const applicable: CommandOutcome[] = ["Unauthorized"];
    if (cmd.idempotent) {
      applicable.push("IdempotencyConflict", "IdempotencyReplay");
    }
    if (cmd.mode === "mutate") {
      applicable.push("NotFound");
    }
    if (cmd.versionChecked) {
      applicable.push("VersionConflict");
    }
    if (cmd.lifecycle) {
      applicable.push("InvalidTransition");
    }
    if (cmd.preconditions.length > 0 || cmd.mode === "create") {
      applicable.push("ConstraintViolation");
    }
    applicable.push("Committed");

    return {
      command: cmd.name,
      targetEntity: cmd.targetEntity,
      mode: cmd.mode,
      expectedOutcomesToExercise: applicable,
    };
  });

  const payload: QAArtifactBundle = {
    domainName: ir.domainName,
    domainVersion: ir.domainVersion,
    sourceDigest: ir.sourceDigest,
    outcomePrecedence: CANONICAL_OUTCOME_PRECEDENCE,
    commandMatrix,
    journeys: ir.journeys,
  };

  return JSON.stringify(JSON.parse(canonicalJson(payload)), null, 2);
}
