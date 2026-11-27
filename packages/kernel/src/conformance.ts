import type { CommandOutcome } from "@ulysses/spec";
import { canonicalJson } from "./canonicalize.js";

/**
 * Conformance Kernel:
 * Checks the commuting refinement square:
 *   alpha(delta_C(s, a)) == delta_A(alpha(s), a)
 * over both returned CommandOutcome and abstracted durable state S_abstract.
 */

export interface AbstractStepSnapshot<TAbstractState = Record<string, unknown>> {
  readonly stepIndex: number;
  readonly command: string;
  readonly expectedOutcome: CommandOutcome;
  readonly abstractStateAfter: TAbstractState;
}

export interface ConcreteStepSnapshot<TAbstractState = Record<string, unknown>> {
  readonly stepIndex: number;
  readonly command: string;
  readonly actualOutcome: CommandOutcome;
  readonly projectedAbstractState: TAbstractState;
  readonly durableChecks: {
    readonly auditRecorded: boolean;
    readonly receiptRecorded: boolean;
  };
}

export interface ConformanceStepDiff {
  readonly stepIndex: number;
  readonly command: string;
  readonly reason: string;
  readonly expected: unknown;
  readonly actual: unknown;
}

export interface ConformanceReport {
  readonly traceId: string;
  readonly passed: boolean;
  readonly stepsChecked: number;
  readonly diffs: readonly ConformanceStepDiff[];
}

export function checkTraceConformance<TAbstractState>(
  traceId: string,
  abstractTrace: readonly AbstractStepSnapshot<TAbstractState>[],
  concreteTrace: readonly ConcreteStepSnapshot<TAbstractState>[]
): ConformanceReport {
  const diffs: ConformanceStepDiff[] = [];

  if (abstractTrace.length !== concreteTrace.length) {
    diffs.push({
      stepIndex: -1,
      command: "<trace-length>",
      reason: "Trace length mismatch between abstract Quint trace and concrete replay.",
      expected: abstractTrace.length,
      actual: concreteTrace.length,
    });
  }

  const len = Math.min(abstractTrace.length, concreteTrace.length);
  for (let i = 0; i < len; i++) {
    const abs = abstractTrace[i]!;
    const conc = concreteTrace[i]!;

    if (abs.command !== conc.command) {
      diffs.push({
        stepIndex: i,
        command: conc.command,
        reason: "Command mismatch at step",
        expected: abs.command,
        actual: conc.command,
      });
      continue;
    }

    if (abs.expectedOutcome !== conc.actualOutcome) {
      diffs.push({
        stepIndex: i,
        command: abs.command,
        reason: "Outcome precedence mismatch: alpha(delta_C) != delta_A(alpha)",
        expected: abs.expectedOutcome,
        actual: conc.actualOutcome,
      });
    }

    const expJson = canonicalJson(abs.abstractStateAfter);
    const actJson = canonicalJson(conc.projectedAbstractState);
    if (expJson !== actJson) {
      diffs.push({
        stepIndex: i,
        command: abs.command,
        reason: "Abstract state projection divergence: alpha(S_C') != S_A'",
        expected: abs.abstractStateAfter,
        actual: conc.projectedAbstractState,
      });
    }

    // Durable audit & idempotency receipt invariant on Committed actions
    if (conc.actualOutcome === "Committed") {
      if (!conc.durableChecks.auditRecorded || !conc.durableChecks.receiptRecorded) {
        diffs.push({
          stepIndex: i,
          command: abs.command,
          reason: "Atomic transaction invariant violated: Committed without audit+receipt.",
          expected: { auditRecorded: true, receiptRecorded: true },
          actual: conc.durableChecks,
        });
      }
    }
  }

  return {
    traceId,
    passed: diffs.length === 0,
    stepsChecked: len,
    diffs,
  };
}
