import { createHash } from "node:crypto";
import type { Expr, InvariantDef, LiteralValue } from "../../spec/src/index.js";
import type { NormalizedIR } from "../../kernel/src/index.js";

export type EntityRow = Record<string, LiteralValue>;
export type EntitiesStateSnapshot = Record<
  string,
  readonly EntityRow[] | Record<string, EntityRow>
>;

export interface TelemetrySpanEvent {
  readonly name: string;
  readonly timestampUnixNano: string;
  readonly attributes: Record<string, string | number | boolean>;
}

export interface TelemetrySpanStatus {
  readonly code: "UNSET" | "OK" | "ERROR";
  readonly message?: string;
}

export interface TelemetrySpan {
  traceId: string;
  spanId: string;
  parentSpanId?: string;
  name: string;
  kind: "INTERNAL" | "SERVER" | "CLIENT" | "PRODUCER" | "CONSUMER";
  startTimeUnixNano: string;
  endTimeUnixNano?: string;
  attributes: Record<string, string | number | boolean>;
  events: TelemetrySpanEvent[];
  status: TelemetrySpanStatus;
}

export interface InvariantDriftViolation {
  readonly invariantName: string;
  readonly category: InvariantDef["category"];
  readonly targetEntity: string;
  readonly entityId: string | null;
  readonly violatingRecord: EntityRow | null;
  readonly message: string;
}

export interface DriftSampleOptions {
  readonly sampleRate?: number;
  readonly deterministicSeed?: string;
  readonly nowUnixNano?: () => string;
}

export interface DriftCheckResult {
  readonly clean: boolean;
  readonly sampled: boolean;
  readonly domainName: string;
  readonly domainVersion: string;
  readonly checkedInvariants: number;
  readonly checkedEntities: number;
  readonly violations: readonly InvariantDriftViolation[];
  readonly span: TelemetrySpan;
}

function nowNsString(): string {
  return (BigInt(Date.now()) * 1_000_000n).toString();
}

function deterministicHexId(seed: string, bytesLen: number): string {
  return createHash("sha256")
    .update(seed)
    .digest("hex")
    .slice(0, bytesLen * 2);
}

export function createTelemetrySpan(params: {
  readonly name: string;
  readonly traceId?: string;
  readonly spanId?: string;
  readonly parentSpanId?: string;
  readonly kind?: TelemetrySpan["kind"];
  readonly attributes?: Record<string, string | number | boolean>;
  readonly startTimeUnixNano?: string;
}): TelemetrySpan {
  const startTimeUnixNano = params.startTimeUnixNano ?? nowNsString();
  const seedBase = `${params.name}:${startTimeUnixNano}`;
  return {
    traceId: params.traceId ?? deterministicHexId(`trace:${seedBase}`, 16),
    spanId: params.spanId ?? deterministicHexId(`span:${seedBase}`, 8),
    ...(params.parentSpanId ? { parentSpanId: params.parentSpanId } : {}),
    name: params.name,
    kind: params.kind ?? "INTERNAL",
    startTimeUnixNano,
    attributes: { ...(params.attributes ?? {}) },
    events: [],
    status: { code: "UNSET" },
  };
}

export function finishTelemetrySpan(
  span: TelemetrySpan,
  status?: TelemetrySpanStatus,
  endTimeUnixNano?: string
): TelemetrySpan {
  if (status) {
    span.status = status;
  } else if (span.status.code === "UNSET") {
    span.status = { code: "OK" };
  }
  span.endTimeUnixNano = endTimeUnixNano ?? nowNsString();
  return span;
}

function normalizeEntityRows(
  collection: readonly EntityRow[] | Record<string, EntityRow> | undefined
): readonly EntityRow[] {
  if (!collection) return [];
  if (Array.isArray(collection)) return collection;
  return Object.values(collection);
}

function getEntityId(row: EntityRow | null, pkField = "id"): string | null {
  if (!row) return null;
  const val = row[pkField] ?? row.id;
  return val === null || val === undefined ? null : String(val);
}

interface InvariantEvalEnv {
  readonly target: EntityRow | null;
  readonly entityVars: Record<string, EntityRow>;
  readonly entitiesState: EntitiesStateSnapshot;
}

export function evalInvariantExpr(expr: Expr, env: InvariantEvalEnv): LiteralValue {
  switch (expr.op) {
    case "lit":
      return expr.value;
    case "target":
      return env.target ? (env.target[expr.field] ?? null) : null;
    case "entityVar": {
      const rec = env.entityVars[expr.varName];
      return rec ? (rec[expr.field] ?? null) : null;
    }
    case "actor":
    case "input":
      return null;
    case "eq":
      return evalInvariantExpr(expr.left, env) === evalInvariantExpr(expr.right, env);
    case "neq":
      return evalInvariantExpr(expr.left, env) !== evalInvariantExpr(expr.right, env);
    case "gt":
      return Number(evalInvariantExpr(expr.left, env)) > Number(evalInvariantExpr(expr.right, env));
    case "gte":
      return Number(evalInvariantExpr(expr.left, env)) >= Number(evalInvariantExpr(expr.right, env));
    case "lt":
      return Number(evalInvariantExpr(expr.left, env)) < Number(evalInvariantExpr(expr.right, env));
    case "lte":
      return Number(evalInvariantExpr(expr.left, env)) <= Number(evalInvariantExpr(expr.right, env));
    case "add":
      return Number(evalInvariantExpr(expr.left, env)) + Number(evalInvariantExpr(expr.right, env));
    case "sub":
      return Number(evalInvariantExpr(expr.left, env)) - Number(evalInvariantExpr(expr.right, env));
    case "and":
      return expr.args.every((a) => Boolean(evalInvariantExpr(a, env)));
    case "or":
      return expr.args.some((a) => Boolean(evalInvariantExpr(a, env)));
    case "not":
      return !Boolean(evalInvariantExpr(expr.arg, env));
    case "implies":
      return (
        !Boolean(evalInvariantExpr(expr.antecedent, env)) ||
        Boolean(evalInvariantExpr(expr.consequent, env))
      );
    case "iff":
      return (
        Boolean(evalInvariantExpr(expr.left, env)) === Boolean(evalInvariantExpr(expr.right, env))
      );
    case "inList": {
      const v = evalInvariantExpr(expr.item, env);
      return expr.values.includes(v);
    }
    case "isNull":
      return evalInvariantExpr(expr.arg, env) === null;
    case "isNotNull":
      return evalInvariantExpr(expr.arg, env) !== null;
    case "existsRelated": {
      const rows = normalizeEntityRows(env.entitiesState[expr.targetEntity]);
      const expectedBindings = expr.bindings.map((b) => ({
        targetField: b.targetField,
        value: evalInvariantExpr(b.value, env),
      }));
      return rows.some((row) =>
        expectedBindings.every((b) => (row[b.targetField] ?? null) === b.value)
      );
    }
    case "forallEntities": {
      const rows = normalizeEntityRows(env.entitiesState[expr.entity]);
      return rows.every((row) =>
        Boolean(
          evalInvariantExpr(expr.predicate, {
            ...env,
            target: env.target ?? row,
            entityVars: { ...env.entityVars, [expr.varName]: row },
          })
        )
      );
    }
    case "existsEntity": {
      const rows = normalizeEntityRows(env.entitiesState[expr.entity]);
      return rows.some((row) =>
        Boolean(
          evalInvariantExpr(expr.predicate, {
            ...env,
            target: env.target ?? row,
            entityVars: { ...env.entityVars, [expr.varName]: row },
          })
        )
      );
    }
    case "allRelatedSatisfy": {
      const rows = normalizeEntityRows(env.entitiesState[expr.entity]);
      return rows.every((row) =>
        Boolean(
          evalInvariantExpr(expr.predicate, {
            ...env,
            target: env.target ?? row,
            entityVars: { ...env.entityVars, [expr.varName]: row },
          })
        )
      );
    }
  }
}

function shouldSampleSpan(span: TelemetrySpan, options?: DriftSampleOptions): boolean {
  const rate = options?.sampleRate ?? 1;
  if (rate >= 1) return true;
  if (rate <= 0) return false;
  const seed = options?.deterministicSeed ?? span.traceId;
  const hashHex = createHash("sha256").update(seed).digest("hex").slice(0, 8);
  const ratio = parseInt(hashHex, 16) / 0xffffffff;
  return ratio < rate;
}

function evaluateSingleInvariant(
  ir: NormalizedIR,
  inv: InvariantDef,
  currentEntitiesState: EntitiesStateSnapshot
): { checkedRows: number; violations: InvariantDriftViolation[] } {
  const violations: InvariantDriftViolation[] = [];
  const entityDef = ir.entities.find((e) => e.name === inv.targetEntity);
  const pkField = entityDef?.fields.find((f) => f.primaryKey)?.name ?? "id";

  if (inv.formula.op === "forallEntities") {
    const rows = normalizeEntityRows(currentEntitiesState[inv.formula.entity]);
    for (const row of rows) {
      const ok = Boolean(
        evalInvariantExpr(inv.formula.predicate, {
          target: row,
          entityVars: { [inv.formula.varName]: row },
          entitiesState: currentEntitiesState,
        })
      );
      if (!ok) {
        const entityId = getEntityId(row, pkField);
        violations.push({
          invariantName: inv.name,
          category: inv.category,
          targetEntity: inv.formula.entity,
          entityId,
          violatingRecord: row,
          message: `Invariant '${inv.name}' (${inv.category}) violated by ${inv.formula.entity}[${entityId ?? "?"}]: ${inv.description}`,
        });
      }
    }
    return { checkedRows: rows.length, violations };
  }

  if (inv.formula.op === "existsEntity") {
    const rows = normalizeEntityRows(currentEntitiesState[inv.formula.entity]);
    const ok = Boolean(
      evalInvariantExpr(inv.formula, {
        target: null,
        entityVars: {},
        entitiesState: currentEntitiesState,
      })
    );
    if (!ok) {
      violations.push({
        invariantName: inv.name,
        category: inv.category,
        targetEntity: inv.formula.entity,
        entityId: null,
        violatingRecord: null,
        message: `Existential invariant '${inv.name}' (${inv.category}) violated on '${inv.formula.entity}': ${inv.description}`,
      });
    }
    return { checkedRows: rows.length, violations };
  }

  // Row-level invariant quantified implicitly over targetEntity
  const rows = normalizeEntityRows(currentEntitiesState[inv.targetEntity]);
  for (const row of rows) {
    const ok = Boolean(
      evalInvariantExpr(inv.formula, {
        target: row,
        entityVars: {},
        entitiesState: currentEntitiesState,
      })
    );
    if (!ok) {
      const entityId = getEntityId(row, pkField);
      violations.push({
        invariantName: inv.name,
        category: inv.category,
        targetEntity: inv.targetEntity,
        entityId,
        violatingRecord: row,
        message: `Invariant '${inv.name}' (${inv.category}) violated by ${inv.targetEntity}[${entityId ?? "?"}]: ${inv.description}`,
      });
    }
  }
  return { checkedRows: rows.length, violations };
}

export function sampleAndCheckRuntimeInvariants(
  ir: NormalizedIR,
  span: TelemetrySpan,
  currentEntitiesState: EntitiesStateSnapshot,
  options?: DriftSampleOptions
): DriftCheckResult {
  const getNowNs = options?.nowUnixNano ?? nowNsString;
  const sampled = shouldSampleSpan(span, options);

  span.attributes["ulysses.domain.name"] = ir.domainName;
  span.attributes["ulysses.domain.version"] = ir.domainVersion;
  span.attributes["ulysses.source_digest"] = ir.sourceDigest;
  span.attributes["ulysses.drift.sampled"] = sampled;

  if (!sampled) {
    span.attributes["ulysses.invariants.checked"] = 0;
    span.attributes["ulysses.drift.detected"] = false;
    span.attributes["ulysses.drift.violation_count"] = 0;
    return {
      clean: true,
      sampled: false,
      domainName: ir.domainName,
      domainVersion: ir.domainVersion,
      checkedInvariants: 0,
      checkedEntities: 0,
      violations: [],
      span,
    };
  }

  const violations: InvariantDriftViolation[] = [];
  let checkedEntities = 0;

  for (const inv of ir.invariants) {
    const res = evaluateSingleInvariant(ir, inv, currentEntitiesState);
    checkedEntities += res.checkedRows;
    violations.push(...res.violations);
  }

  const driftDetected = violations.length > 0;
  span.attributes["ulysses.invariants.checked"] = ir.invariants.length;
  span.attributes["ulysses.entities.checked"] = checkedEntities;
  span.attributes["ulysses.drift.detected"] = driftDetected;
  span.attributes["ulysses.drift.violation_count"] = violations.length;

  const eventTs = getNowNs();
  if (driftDetected) {
    for (const v of violations) {
      span.events.push({
        name: "ulysses.invariant.drift",
        timestampUnixNano: eventTs,
        attributes: {
          "invariant.name": v.invariantName,
          "invariant.category": v.category,
          "entity.type": v.targetEntity,
          "entity.id": v.entityId ?? "<none>",
          "drift.message": v.message,
        },
      });
    }
    span.status = {
      code: "ERROR",
      message: `Runtime invariant drift detected (${violations.length} violation(s)): ${violations
        .map((v) => v.invariantName)
        .join(", ")}`,
    };
  } else {
    span.events.push({
      name: "ulysses.invariant.verified",
      timestampUnixNano: eventTs,
      attributes: {
        "invariants.checked": ir.invariants.length,
        "entities.checked": checkedEntities,
      },
    });
    if (span.status.code === "UNSET") {
      span.status = { code: "OK" };
    }
  }

  return {
    clean: !driftDetected,
    sampled: true,
    domainName: ir.domainName,
    domainVersion: ir.domainVersion,
    checkedInvariants: ir.invariants.length,
    checkedEntities,
    violations,
    span,
  };
}

export function formatSpanAsOtlpJson(spans: readonly TelemetrySpan[]): string {
  return JSON.stringify(
    {
      resourceSpans: [
        {
          resource: {
            attributes: [
              { key: "service.name", value: { stringValue: "ulysses-runtime" } },
            ],
          },
          scopeSpans: [
            {
              scope: { name: "@ulysses/attestation", version: "0.3.0" },
              spans: spans.map((s) => ({
                traceId: s.traceId,
                spanId: s.spanId,
                ...(s.parentSpanId ? { parentSpanId: s.parentSpanId } : {}),
                name: s.name,
                kind: s.kind,
                startTimeUnixNano: s.startTimeUnixNano,
                ...(s.endTimeUnixNano ? { endTimeUnixNano: s.endTimeUnixNano } : {}),
                attributes: Object.entries(s.attributes).map(([key, val]) => ({
                  key,
                  value:
                    typeof val === "boolean"
                      ? { boolValue: val }
                      : typeof val === "number"
                        ? { intValue: val }
                        : { stringValue: val },
                })),
                events: s.events.map((ev) => ({
                  name: ev.name,
                  timeUnixNano: ev.timestampUnixNano,
                  attributes: Object.entries(ev.attributes).map(([key, val]) => ({
                    key,
                    value:
                      typeof val === "boolean"
                        ? { boolValue: val }
                        : typeof val === "number"
                          ? { intValue: val }
                          : { stringValue: val },
                  })),
                })),
                status: s.status,
              })),
            },
          ],
        },
      ],
    },
    null,
    2
  );
}
