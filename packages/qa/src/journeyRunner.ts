import { Effect } from "effect";
import type { Pool } from "pg";
import type { CommandOutcome, JourneyDef } from "@ulysses/spec";
import type { NormalizedIR } from "@ulysses/kernel";
import { executeUlyssesCommand, makePgPoolLayer } from "@ulysses/runtime";

export interface JourneyExecutionResult {
  readonly journeyName: string;
  readonly passed: boolean;
  readonly stepsExecuted: number;
  readonly failures: readonly string[];
}

export async function runJourneyAgainstPostgres(
  ir: NormalizedIR,
  journey: JourneyDef,
  pool: Pool,
  resetAndSeed: (pool: Pool) => Promise<void>
): Promise<JourneyExecutionResult> {
  await resetAndSeed(pool);
  const failures: string[] = [];

  for (const step of journey.steps) {
    const res = await Effect.runPromise(
      executeUlyssesCommand(ir, {
        commandName: step.command,
        actor: {
          id: step.actorId,
          role: step.actorRole,
          orgId: step.actorOrgId,
        },
        idempotencyKey: `${journey.name}:${step.idempotencyKey}`,
        input: step.input,
      }).pipe(Effect.provide(makePgPoolLayer(pool)))
    );

    if (res.outcome !== step.expectedOutcome) {
      failures.push(
        `Step '${step.stepName}' (${step.command}): expected '${step.expectedOutcome}', got '${res.outcome}'.`
      );
    }
  }

  return {
    journeyName: journey.name,
    passed: failures.length === 0,
    stepsExecuted: journey.steps.length,
    failures,
  };
}

export interface MatrixCoverageSummary {
  readonly command: string;
  readonly coveredOutcomes: readonly CommandOutcome[];
  readonly missingOutcomes: readonly CommandOutcome[];
}

/**
 * Computes which outcomes across all journeys + conformance traces were exercised
 * for each command in the synthesized QA matrix.
 */
export function summarizeOutcomeCoverage(
  ir: NormalizedIR,
  observedPairs: readonly { readonly command: string; readonly outcome: CommandOutcome }[]
): readonly MatrixCoverageSummary[] {
  return ir.commands.map((cmd) => {
    const observed = new Set(
      observedPairs.filter((p) => p.command === cmd.name).map((p) => p.outcome)
    );
    const expected: CommandOutcome[] = ["Unauthorized", "Committed"];
    if (cmd.idempotent) expected.push("IdempotencyReplay", "IdempotencyConflict");
    if (cmd.mode === "mutate") expected.push("NotFound");
    if (cmd.versionChecked) expected.push("VersionConflict");
    if (cmd.lifecycle) expected.push("InvalidTransition");
    if (cmd.preconditions.length > 0 || cmd.mode === "create") expected.push("ConstraintViolation");

    return {
      command: cmd.name,
      coveredOutcomes: expected.filter((o) => observed.has(o)),
      missingOutcomes: expected.filter((o) => !observed.has(o)),
    };
  });
}
