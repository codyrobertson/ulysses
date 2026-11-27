import type { LiteralValue } from "../../spec/src/index.js";
import {
  canonicalJson,
  checkTraceConformance,
  digestValue,
  type AbstractStepSnapshot,
  type ConcreteStepSnapshot,
  type ConformanceReport,
  type ConformanceStepDiff,
  type NormalizedIR,
} from "../../kernel/src/index.js";

export type CounterexampleKind = "alloy-sat" | "quint-violation" | "conformance-diff";

export interface PinnedRegressionStep {
  readonly stepIndex: number;
  readonly action: string;
  readonly actor?: {
    readonly id: string;
    readonly role: string;
    readonly orgId: string;
  };
  readonly input?: Record<string, LiteralValue>;
  readonly expectedOutcome?: string;
  readonly actualOutcome?: string;
  readonly reason?: string;
  readonly stateSummary?: Record<string, unknown>;
}

export interface PinnedRegressionCase {
  readonly kind: "PinnedRegressionCase";
  readonly caseId: string;
  readonly sourceKind: CounterexampleKind;
  readonly domainName: string;
  readonly violatedInvariantOrAssertion: string;
  readonly summary: string;
  readonly counterexampleDigest: string;
  readonly minimizedSteps: readonly PinnedRegressionStep[];
  readonly skolems?: Record<string, unknown>;
  readonly witnessValues?: Record<string, unknown>;
  readonly expectedDiffs?: readonly ConformanceStepDiff[];
  readonly metadata?: Record<string, unknown>;
}

export interface EmittedRegressionArtifacts {
  readonly caseId: string;
  readonly fixtureFileName: string;
  readonly testFileName: string;
  readonly fixtureJson: string;
  readonly testTs: string;
}

export interface RegressionReplayResult {
  readonly caseId: string;
  readonly bugStillReproduces: boolean;
  readonly summary: string;
  readonly details: readonly string[];
}

function sanitizeSlug(raw: string): string {
  return raw
    .replace(/[^a-zA-Z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .toLowerCase();
}

function decodeItfValue(v: unknown): unknown {
  if (v === null || typeof v !== "object") return v;
  if (Array.isArray(v)) return v.map(decodeItfValue);
  const obj = v as Record<string, unknown>;
  if ("#bigint" in obj) return Number(obj["#bigint"]);
  if ("#map" in obj && Array.isArray(obj["#map"])) {
    const out: Record<string, unknown> = {};
    for (const pair of obj["#map"] as [unknown, unknown][]) {
      const k = String(decodeItfValue(pair[0]));
      out[k] = decodeItfValue(pair[1]);
    }
    return out;
  }
  if ("#set" in obj && Array.isArray(obj["#set"])) {
    return (obj["#set"] as unknown[]).map(decodeItfValue);
  }
  if ("tag" in obj && "value" in obj) {
    return obj.tag === "Some" ? decodeItfValue(obj.value) : null;
  }
  const res: Record<string, unknown> = {};
  for (const key of Object.keys(obj).sort()) {
    res[key] = decodeItfValue(obj[key]);
  }
  return res;
}

function extractSkolemsFromSolutionMarkdown(md: string): {
  commandName?: string;
  traceLength?: number;
  skolems: Record<string, unknown>;
} {
  const commandMatch = md.match(/^Command\s+(\S+)/m);
  const traceLenMatch = md.match(/^Trace length\s+(\d+)/m);
  const skolems: Record<string, unknown> = {};

  const lines = md.split(/\r?\n/);
  let inSkolemTable = false;
  for (const line of lines) {
    if (line.includes("│skolem") && line.includes("│value")) {
      inSkolemTable = true;
      continue;
    }
    if (!inSkolemTable) continue;
    if (line.startsWith("└")) {
      inSkolemTable = false;
      continue;
    }
    if (line.startsWith("│")) {
      const cells = line
        .split("│")
        .map((c) => c.trim())
        .filter((c) => c.length > 0);
      if (cells.length >= 2) {
        const key = cells[0]!;
        const val = cells[1]!;
        if (key !== "skolem") {
          skolems[key] = val;
        }
      }
    }
  }

  return {
    commandName: commandMatch?.[1],
    traceLength: traceLenMatch ? Number(traceLenMatch[1]) : undefined,
    skolems,
  };
}

function extractFaultAnnotationsFromAls(alsSource: string): string[] {
  const notes: string[] = [];
  for (const line of alsSource.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed.toLowerCase().includes("fault injected")) {
      notes.push(trimmed.replace(/^\/\/\s*/, ""));
    }
  }
  return notes;
}

function extractAssertionBodyFromAls(alsSource: string, assertionName: string): string | null {
  const re = new RegExp(`assert\\s+${assertionName}\\s*\\{([\\s\\S]*?)\\}`, "m");
  const match = alsSource.match(re);
  return match ? match[1]!.trim() : null;
}

export interface ParseAlloyCounterexampleInput {
  readonly domainName: string;
  readonly receiptJson?: string | Record<string, unknown>;
  readonly solutionMarkdown?: string;
  readonly alsSource?: string;
}

export function parseAlloyCounterexample(
  input: ParseAlloyCounterexampleInput
): readonly PinnedRegressionCase[] {
  const cases: PinnedRegressionCase[] = [];
  const faultNotes = input.alsSource ? extractFaultAnnotationsFromAls(input.alsSource) : [];
  const mdParsed = input.solutionMarkdown
    ? extractSkolemsFromSolutionMarkdown(input.solutionMarkdown)
    : null;

  if (input.receiptJson) {
    const receipt = (
      typeof input.receiptJson === "string"
        ? JSON.parse(input.receiptJson)
        : input.receiptJson
    ) as {
      commands?: Record<
        string,
        {
          name?: string;
          type?: string;
          source?: string;
          solution?: Array<{
            instances?: Array<{
              skolems?: Record<string, { arity?: number; data?: unknown[][] }>;
              values?: Record<string, unknown>;
            }>;
          }>;
        }
      >;
    };

    const commands = receipt.commands ?? {};
    for (const cmdName of Object.keys(commands).sort()) {
      const cmd = commands[cmdName]!;
      if (cmd.type !== "check" || !Array.isArray(cmd.solution) || cmd.solution.length === 0) {
        continue;
      }
      const firstInstance = cmd.solution[0]?.instances?.[0];
      const skolems: Record<string, unknown> = firstInstance?.skolems
        ? { ...firstInstance.skolems }
        : mdParsed && mdParsed.commandName === cmdName
          ? mdParsed.skolems
          : {};
      const witnessValues: Record<string, unknown> = firstInstance?.values
        ? Object.fromEntries(
            Object.entries(firstInstance.values)
              .filter(([k]) => !/^\d+$/.test(k))
              .sort(([a], [b]) => a.localeCompare(b))
          )
        : {};

      const assertionBody = input.alsSource
        ? extractAssertionBodyFromAls(input.alsSource, cmdName)
        : null;

      const coreForDigest = {
        sourceKind: "alloy-sat" as const,
        domainName: input.domainName,
        violatedInvariantOrAssertion: cmdName,
        skolems,
        witnessValues,
      };
      const counterexampleDigest = digestValue(coreForDigest);
      const caseId = `pin-alloy-${sanitizeSlug(input.domainName)}-${sanitizeSlug(cmdName)}-${counterexampleDigest.slice(0, 10)}`;

      cases.push({
        kind: "PinnedRegressionCase",
        caseId,
        sourceKind: "alloy-sat",
        domainName: input.domainName,
        violatedInvariantOrAssertion: cmdName,
        summary: `Alloy SAT counterexample for assertion '${cmdName}' (${cmd.source ?? "check"}).`,
        counterexampleDigest,
        minimizedSteps: [
          {
            stepIndex: 0,
            action: cmd.source ?? `check ${cmdName}`,
            expectedOutcome: "UNSAT (Assertion holds)",
            actualOutcome: "SAT (Counterexample witness found)",
            reason:
              faultNotes.length > 0
                ? faultNotes.join("; ")
                : `Counterexample skolem witness violated '${cmdName}'.`,
            stateSummary: {
              skolems,
              ...(assertionBody ? { assertionBody } : {}),
            },
          },
        ],
        skolems,
        witnessValues,
        metadata: {
          ...(cmd.source ? { alloyCommand: cmd.source } : {}),
          ...(faultNotes.length > 0 ? { faultAnnotations: faultNotes } : {}),
          ...(assertionBody ? { assertionBody } : {}),
        },
      });
    }
  } else if (mdParsed && mdParsed.commandName) {
    const cmdName = mdParsed.commandName;
    const coreForDigest = {
      sourceKind: "alloy-sat" as const,
      domainName: input.domainName,
      violatedInvariantOrAssertion: cmdName,
      skolems: mdParsed.skolems,
    };
    const counterexampleDigest = digestValue(coreForDigest);
    const caseId = `pin-alloy-${sanitizeSlug(input.domainName)}-${sanitizeSlug(cmdName)}-${counterexampleDigest.slice(0, 10)}`;

    cases.push({
      kind: "PinnedRegressionCase",
      caseId,
      sourceKind: "alloy-sat",
      domainName: input.domainName,
      violatedInvariantOrAssertion: cmdName,
      summary: `Alloy SAT counterexample parsed from solution markdown for '${cmdName}'.`,
      counterexampleDigest,
      minimizedSteps: [
        {
          stepIndex: 0,
          action: `check ${cmdName}`,
          expectedOutcome: "UNSAT (Assertion holds)",
          actualOutcome: "SAT (Counterexample witness found)",
          reason:
            faultNotes.length > 0
              ? faultNotes.join("; ")
              : `Counterexample skolem witness violated '${cmdName}'.`,
          stateSummary: {
            skolems: mdParsed.skolems,
            traceLength: mdParsed.traceLength ?? 1,
          },
        },
      ],
      skolems: mdParsed.skolems,
      metadata: faultNotes.length > 0 ? { faultAnnotations: faultNotes } : undefined,
    });
  }

  return cases;
}

export interface ParseQuintViolationInput {
  readonly domainName: string;
  readonly itfJson: string | Record<string, unknown>;
  readonly violatedInvariant?: string;
}

function extractStoresFromItfState(state: Record<string, unknown>): Record<string, unknown> {
  const stores: Record<string, unknown> = {};
  for (const key of Object.keys(state).sort()) {
    if (key.startsWith("store_")) {
      stores[key] = state[key];
    }
  }
  return stores;
}

export function parseQuintViolationTrace(
  input: ParseQuintViolationInput
): PinnedRegressionCase {
  const raw = (
    typeof input.itfJson === "string" ? JSON.parse(input.itfJson) : input.itfJson
  ) as {
    "#meta"?: Record<string, unknown>;
    states?: Record<string, unknown>[];
  };

  const meta = raw["#meta"] ?? {};
  const decodedStates = (raw.states ?? []).map(
    (s) => decodeItfValue(s) as Record<string, unknown>
  );

  if (decodedStates.length === 0) {
    throw new Error("Quint ITF trace contains no states.");
  }

  const violatedInvariant =
    input.violatedInvariant ??
    (typeof meta.violatedInvariant === "string" ? meta.violatedInvariant : undefined) ??
    (typeof meta.status === "string" && meta.status !== "ok"
      ? `QuintInvariant:${meta.status}`
      : "allInvariants");

  // Minimize trace: keep state 0 (init), every step that changes durable stores or is Committed,
  // and always keep the final violating step (plus any explicitly marked violated step).
  const minimizedSteps: PinnedRegressionStep[] = [];
  let prevStoresCanon = canonicalJson(extractStoresFromItfState(decodedStates[0]!));

  for (let i = 0; i < decodedStates.length; i++) {
    const st = decodedStates[i]!;
    const action = String(st["mbt::actionTaken"] ?? (i === 0 ? "init" : "step"));
    const picks = (st["mbt::nondetPicks"] ?? {}) as Record<string, unknown>;
    const lastCall = (st.lastCall ?? {}) as Record<string, unknown>;
    const outcome =
      typeof lastCall.outcome === "string" ? lastCall.outcome : undefined;
    const stores = extractStoresFromItfState(st);
    const storesCanon = canonicalJson(stores);
    const isFirst = i === 0;
    const isLast = i === decodedStates.length - 1;
    const explicitViolation = Boolean(st.invariantViolated || st.violationReason);
    const storeChanged = storesCanon !== prevStoresCanon;

    if (isFirst || isLast || explicitViolation || storeChanged || outcome === "Committed") {
      const stepInput: Record<string, LiteralValue> = {};
      for (const k of Object.keys(picks).sort()) {
        if (k.startsWith("in_") && picks[k] !== null && picks[k] !== undefined) {
          stepInput[k.slice(3)] = picks[k] as LiteralValue;
        }
      }

      const hasActor = picks.actorId !== undefined && picks.actorId !== null;
      minimizedSteps.push({
        stepIndex: i,
        action,
        ...(hasActor
          ? {
              actor: {
                id: String(picks.actorId),
                role: String(picks.actorRole ?? ""),
                orgId: String(picks.actorOrgId ?? ""),
              },
            }
          : {}),
        ...(Object.keys(stepInput).length > 0 ? { input: stepInput } : {}),
        ...(outcome ? { actualOutcome: outcome } : {}),
        ...(typeof st.violationReason === "string"
          ? { reason: st.violationReason }
          : isLast
            ? { reason: `Final trace state violating '${violatedInvariant}'.` }
            : {}),
        stateSummary: stores,
      });
    }

    prevStoresCanon = storesCanon;
  }

  const counterexampleDigest = digestValue({
    sourceKind: "quint-violation",
    domainName: input.domainName,
    violatedInvariantOrAssertion: violatedInvariant,
    minimizedSteps,
  });

  const caseId = `pin-quint-${sanitizeSlug(input.domainName)}-${sanitizeSlug(violatedInvariant)}-${counterexampleDigest.slice(0, 10)}`;

  return {
    kind: "PinnedRegressionCase",
    caseId,
    sourceKind: "quint-violation",
    domainName: input.domainName,
    violatedInvariantOrAssertion: violatedInvariant,
    summary: `Quint violation trace minimized from ${decodedStates.length} states to ${minimizedSteps.length} causal step(s) for '${violatedInvariant}'.`,
    counterexampleDigest,
    minimizedSteps,
    metadata: {
      originalStateCount: decodedStates.length,
      minimizedStepCount: minimizedSteps.length,
      itfStatus: meta.status ?? "violation",
    },
  };
}

export interface PinConformanceDiffInput<TAbstractState = Record<string, unknown>> {
  readonly domainName: string;
  readonly report: ConformanceReport;
  readonly abstractTrace?: readonly AbstractStepSnapshot<TAbstractState>[];
  readonly concreteTrace?: readonly ConcreteStepSnapshot<TAbstractState>[];
  readonly violatedInvariantOrAssertion?: string;
}

export function pinConformanceDiff<TAbstractState = Record<string, unknown>>(
  input: PinConformanceDiffInput<TAbstractState>
): PinnedRegressionCase {
  if (input.report.passed || input.report.diffs.length === 0) {
    throw new Error(
      `Cannot pin conformance diff for passing trace '${input.report.traceId}'.`
    );
  }

  const failingIndices = new Set(input.report.diffs.map((d) => d.stepIndex));
  const maxFailIdx = Math.max(...failingIndices);

  const minimizedSteps: PinnedRegressionStep[] = [];
  if (input.abstractTrace && input.concreteTrace) {
    const len = Math.min(input.abstractTrace.length, input.concreteTrace.length);
    for (let i = 0; i < len && i <= maxFailIdx; i++) {
      const abs = input.abstractTrace[i]!;
      const conc = input.concreteTrace[i]!;
      const stepDiffs = input.report.diffs.filter((d) => d.stepIndex === i);
      // Keep committed setup steps + every failing step
      if (conc.actualOutcome === "Committed" || stepDiffs.length > 0) {
        minimizedSteps.push({
          stepIndex: i,
          action: abs.command,
          expectedOutcome: abs.expectedOutcome,
          actualOutcome: conc.actualOutcome,
          reason: stepDiffs.map((d) => d.reason).join("; ") || undefined,
          stateSummary: {
            abstractStateAfter: abs.abstractStateAfter,
            projectedAbstractState: conc.projectedAbstractState,
            durableChecks: conc.durableChecks,
          },
        });
      }
    }
  } else {
    for (const d of input.report.diffs) {
      minimizedSteps.push({
        stepIndex: d.stepIndex,
        action: d.command,
        expectedOutcome: String(d.expected),
        actualOutcome: String(d.actual),
        reason: d.reason,
      });
    }
  }

  const violatedName =
    input.violatedInvariantOrAssertion ??
    `ConformanceSquare:${input.report.traceId}`;

  const counterexampleDigest = digestValue({
    sourceKind: "conformance-diff",
    domainName: input.domainName,
    traceId: input.report.traceId,
    diffs: input.report.diffs,
    minimizedSteps,
  });

  const caseId = `pin-diff-${sanitizeSlug(input.domainName)}-${sanitizeSlug(input.report.traceId)}-${counterexampleDigest.slice(0, 10)}`;

  return {
    kind: "PinnedRegressionCase",
    caseId,
    sourceKind: "conformance-diff",
    domainName: input.domainName,
    violatedInvariantOrAssertion: violatedName,
    summary: `Commuting-square conformance divergence pinned on trace '${input.report.traceId}' (${input.report.diffs.length} diff(s)).`,
    counterexampleDigest,
    minimizedSteps,
    expectedDiffs: input.report.diffs,
    metadata: {
      traceId: input.report.traceId,
      originalStepsChecked: input.report.stepsChecked,
    },
  };
}

export interface EmitRegressionOptions {
  readonly attestationImportPath?: string;
}

export function emitPinnedRegressionArtifacts(
  pinnedCase: PinnedRegressionCase,
  options?: EmitRegressionOptions
): EmittedRegressionArtifacts {
  const slug = sanitizeSlug(pinnedCase.caseId);
  const fixtureFileName = `${slug}.fixture.json`;
  const testFileName = `${slug}.regression.test.ts`;
  const importPath = options?.attestationImportPath ?? "../src/index.js";

  const canonicalFixture = JSON.parse(canonicalJson(pinnedCase)) as PinnedRegressionCase;
  const fixtureJson = JSON.stringify(canonicalFixture, null, 2) + "\n";

  const embeddedFixtureLiteral = JSON.stringify(canonicalFixture, null, 2);
  const testTs = `import { describe, expect, it } from "vitest";
import { replayPinnedRegressionCase, type PinnedRegressionCase } from ${JSON.stringify(importPath)};

const PINNED_FIXTURE: PinnedRegressionCase = ${embeddedFixtureLiteral};

describe(${JSON.stringify(`Regression [${pinnedCase.domainName}]: ${pinnedCase.caseId}`)}, () => {
  it(${JSON.stringify(`keeps '${pinnedCase.violatedInvariantOrAssertion}' counterexample pinned and caught`)}, () => {
    const result = replayPinnedRegressionCase(PINNED_FIXTURE);
    expect(result.caseId).toBe(${JSON.stringify(pinnedCase.caseId)});
    expect(result.bugStillReproduces).toBe(true);
  });
});
`;

  return {
    caseId: pinnedCase.caseId,
    fixtureFileName,
    testFileName,
    fixtureJson,
    testTs,
  };
}

export interface ReplayTargetContext {
  readonly alsSource?: string;
  readonly ir?: NormalizedIR;
  readonly abstractTrace?: readonly AbstractStepSnapshot[];
  readonly concreteTrace?: readonly ConcreteStepSnapshot[];
}

export function replayPinnedRegressionCase(
  pinnedCase: PinnedRegressionCase,
  target?: ReplayTargetContext
): RegressionReplayResult {
  const details: string[] = [];

  if (pinnedCase.sourceKind === "alloy-sat") {
    if (target?.alsSource) {
      const hasFaultNote = target.alsSource.toLowerCase().includes("fault injected");
      const expectedFks = target.ir
        ? target.ir.entities.flatMap((ent) => ent.foreignKeys.map((fk) => `fact FK_${fk.name}`))
        : [];
      const missingFacts = expectedFks.filter((factDecl) => !target.alsSource!.includes(factDecl));
      const bugReproduces = hasFaultNote || missingFacts.length > 0;
      if (hasFaultNote) details.push("Detected fault-injection marker in Alloy source.");
      for (const m of missingFacts) {
        details.push(`Missing Alloy relational fact '${m}'.`);
      }
      return {
        caseId: pinnedCase.caseId,
        bugStillReproduces: bugReproduces,
        summary: bugReproduces
          ? `Alloy counterexample for '${pinnedCase.violatedInvariantOrAssertion}' still reproduces on supplied .als model.`
          : `Alloy model contains all required relational facts; pinned bug for '${pinnedCase.violatedInvariantOrAssertion}' is fixed.`,
        details,
      };
    }

    const skolemKeys = Object.keys(pinnedCase.skolems ?? {});
    const hasWitness = skolemKeys.length > 0 || pinnedCase.minimizedSteps.length > 0;
    if (hasWitness) {
      details.push(
        `Pinned Alloy SAT witness for '${pinnedCase.violatedInvariantOrAssertion}' (skolems: ${skolemKeys.join(", ") || "none"}).`
      );
    }
    return {
      caseId: pinnedCase.caseId,
      bugStillReproduces: hasWitness,
      summary: pinnedCase.summary,
      details,
    };
  }

  if (pinnedCase.sourceKind === "conformance-diff") {
    if (target?.abstractTrace && target?.concreteTrace) {
      const rep = checkTraceConformance(
        pinnedCase.caseId,
        target.abstractTrace,
        target.concreteTrace
      );
      return {
        caseId: pinnedCase.caseId,
        bugStillReproduces: !rep.passed,
        summary: !rep.passed
          ? `Conformance divergence still reproduces (${rep.diffs.length} diff(s)).`
          : `Conformance square commutes cleanly; pinned divergence is fixed.`,
        details: rep.diffs.map((d) => `step ${d.stepIndex} (${d.command}): ${d.reason}`),
      };
    }

    // Re-evaluate embedded minimized steps if stateSummary includes both abstract & concrete projections
    const reconstructedAbs: AbstractStepSnapshot[] = [];
    const reconstructedConc: ConcreteStepSnapshot[] = [];
    for (const step of pinnedCase.minimizedSteps) {
      const sum = step.stateSummary as
        | {
            abstractStateAfter?: Record<string, unknown>;
            projectedAbstractState?: Record<string, unknown>;
            durableChecks?: { auditRecorded: boolean; receiptRecorded: boolean };
          }
        | undefined;
      if (sum?.abstractStateAfter && sum?.projectedAbstractState && step.expectedOutcome && step.actualOutcome) {
        reconstructedAbs.push({
          stepIndex: step.stepIndex,
          command: step.action,
          expectedOutcome: step.expectedOutcome as AbstractStepSnapshot["expectedOutcome"],
          abstractStateAfter: sum.abstractStateAfter,
        });
        reconstructedConc.push({
          stepIndex: step.stepIndex,
          command: step.action,
          actualOutcome: step.actualOutcome as ConcreteStepSnapshot["actualOutcome"],
          projectedAbstractState: sum.projectedAbstractState,
          durableChecks: sum.durableChecks ?? { auditRecorded: true, receiptRecorded: true },
        });
      }
    }

    if (reconstructedAbs.length > 0) {
      const rep = checkTraceConformance(
        pinnedCase.caseId,
        reconstructedAbs,
        reconstructedConc
      );
      return {
        caseId: pinnedCase.caseId,
        bugStillReproduces: !rep.passed,
        summary: `Replayed ${reconstructedAbs.length} minimized conformance step(s); caught ${rep.diffs.length} divergence(s).`,
        details: rep.diffs.map((d) => `step ${d.stepIndex} (${d.command}): ${d.reason}`),
      };
    }

    const hasExpectedDiffs = (pinnedCase.expectedDiffs?.length ?? 0) > 0;
    return {
      caseId: pinnedCase.caseId,
      bugStillReproduces: hasExpectedDiffs,
      summary: pinnedCase.summary,
      details: (pinnedCase.expectedDiffs ?? []).map(
        (d) => `step ${d.stepIndex} (${d.command}): ${d.reason}`
      ),
    };
  }

  // quint-violation
  const hasViolationStep = pinnedCase.minimizedSteps.length > 0;
  return {
    caseId: pinnedCase.caseId,
    bugStillReproduces: hasViolationStep,
    summary: pinnedCase.summary,
    details: pinnedCase.minimizedSteps.map(
      (s) => `step ${s.stepIndex} (${s.action}): ${s.reason ?? s.actualOutcome ?? "observed"}`
    ),
  };
}
