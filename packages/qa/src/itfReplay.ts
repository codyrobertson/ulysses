import { Effect } from "effect";
import type { Pool } from "pg";
import type { CommandOutcome, LiteralValue } from "@ulysses/spec";
import {
  checkTraceConformance,
  type AbstractStepSnapshot,
  type ConcreteStepSnapshot,
  type ConformanceReport,
  type NormalizedIR,
} from "@ulysses/kernel";
import { executeUlyssesCommand, makePgPoolLayer } from "@ulysses/runtime";

/**
 * Deterministic bijection between Quint symbolic IDs and PostgreSQL UUIDs
 * for commuting-square trace conformance replay:
 *   alpha(delta_C(s, a)) == delta_A(alpha(s), a)
 */
export const SYMBOLIC_TO_UUID = {
  org1: "00000000-0000-4000-8000-000000000101",
  org2: "00000000-0000-4000-8000-000000000102",
  user1: "00000000-0000-4000-8000-000000000201",
  user2: "00000000-0000-4000-8000-000000000202",
  outsider1: "00000000-0000-4000-8000-000000000299",
  mem1: "00000000-0000-4000-8000-000000000301",
  mem2: "00000000-0000-4000-8000-000000000302",
  ent1: "00000000-0000-4000-8000-000000000401",
  ent2: "00000000-0000-4000-8000-000000000402",
  missing1: "00000000-0000-4000-8000-000000000499",
  rev1: "00000000-0000-4000-8000-000000000501",
  rev2: "00000000-0000-4000-8000-000000000502",
} as const satisfies Record<string, string>;

export const UUID_TO_SYMBOLIC: Record<string, string> = Object.fromEntries(
  Object.entries(SYMBOLIC_TO_UUID).map(([k, v]) => [v, k])
);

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
  for (const [k, val] of Object.entries(obj)) {
    res[k] = decodeItfValue(val);
  }
  return res;
}

function toSymbolicId(val: unknown): LiteralValue {
  if (val === null || val === undefined || val === "__NULL__") return "__NULL__";
  if (val instanceof Date) return val.toISOString();
  const str = String(val);
  return UUID_TO_SYMBOLIC[str] ?? str;
}

function toUuidIfSymbolic(val: unknown): LiteralValue {
  if (val === null || val === undefined) return null;
  if (typeof val === "number" || typeof val === "boolean") return val;
  const s = String(val);
  return (SYMBOLIC_TO_UUID as Record<string, string>)[s] ?? s;
}

function toSnakeCase(name: string): string {
  return name
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/[-\s]+/g, "_")
    .toLowerCase();
}

export interface ItfReplayOptions {
  readonly traceId: string;
  readonly itfJson: Record<string, unknown>;
  readonly ir: NormalizedIR;
  readonly primaryEntityName: string;
  readonly pool: Pool;
  readonly seedBaseFixtures: (pool: Pool) => Promise<void>;
}

/**
 * Replays a native Quint ITF trace step-by-step against Effect + PostgreSQL 16
 * and computes alpha(S_concrete) after each step via @ulysses/kernel.
 */
export async function replayItfTraceAgainstPostgres(
  opts: ItfReplayOptions
): Promise<ConformanceReport> {
  const { traceId, itfJson, ir, primaryEntityName, pool, seedBaseFixtures } = opts;
  const rawStates = (itfJson.states ?? []) as Record<string, unknown>[];
  const decodedStates = rawStates.map((s) => decodeItfValue(s) as Record<string, unknown>);

  await seedBaseFixtures(pool);

  const primaryEnt = ir.entities.find((e) => e.name === primaryEntityName)!;
  const storeKey = `store_${primaryEntityName}`;

  const abstractSteps: AbstractStepSnapshot<Record<string, Record<string, LiteralValue>>>[] = [];
  const concreteSteps: ConcreteStepSnapshot<Record<string, Record<string, LiteralValue>>>[] = [];

  // State 0 is init; states 1..N are command steps
  for (let i = 1; i < decodedStates.length; i++) {
    const st = decodedStates[i]!;
    const cmdName = String(st["mbt::actionTaken"] ?? "");
    const picks = (st["mbt::nondetPicks"] ?? {}) as Record<string, unknown>;
    const lastCall = (st.lastCall ?? {}) as Record<string, unknown>;
    const expectedOutcome = String(lastCall.outcome ?? "") as CommandOutcome;
    const abstractStore = (st[storeKey] ?? {}) as Record<string, Record<string, LiteralValue>>;

    // Normalize abstract timestamps (e.g., PostgreSQL normalizes Z to +00:00 or ISO string)
    const normalizedAbstractStore: Record<string, Record<string, LiteralValue>> = {};
    for (const [k, rec] of Object.entries(abstractStore)) {
      const normRec: Record<string, LiteralValue> = {};
      for (const f of primaryEnt.fields) {
        const val = rec[f.name] ?? "__NULL__";
        if (f.type.kind === "Primitive" && f.type.primitive === "Timestamp" && val !== "__NULL__") {
          normRec[f.name] = new Date(String(val)).toISOString();
        } else {
          normRec[f.name] = val;
        }
      }
      normalizedAbstractStore[k] = normRec;
    }

    abstractSteps.push({
      stepIndex: i - 1,
      command: cmdName,
      expectedOutcome,
      abstractStateAfter: normalizedAbstractStore,
    });

    const cmdDef = ir.commands.find((c) => c.name === cmdName);
    if (!cmdDef) {
      throw new Error(`ITF trace step ${i} references unknown command '${cmdName}'.`);
    }

    const input: Record<string, LiteralValue> = {};
    for (const inp of cmdDef.inputs) {
      const pickVal = picks[`in_${inp.name}`];
      input[inp.name] = toUuidIfSymbolic(pickVal);
    }

    const actor = {
      id: String(toUuidIfSymbolic(picks.actorId)),
      role: String(picks.actorRole ?? ""),
      orgId: String(toUuidIfSymbolic(picks.actorOrgId)),
    };
    const idempotencyKey = `trace-${traceId}-${String(picks.idemKey ?? "")}`;

    const beforeAuditCountRes = await pool.query(`SELECT COUNT(*)::int AS c FROM ulysses_audit_events`);
    const beforeAuditCount = Number((beforeAuditCountRes.rows[0] as { c: number }).c);

    const execResult = await Effect.runPromise(
      executeUlyssesCommand(ir, {
        commandName: cmdName,
        actor,
        idempotencyKey,
        input,
      }).pipe(Effect.provide(makePgPoolLayer(pool)))
    );

    const afterAuditCountRes = await pool.query(`SELECT COUNT(*)::int AS c FROM ulysses_audit_events`);
    const afterAuditCount = Number((afterAuditCountRes.rows[0] as { c: number }).c);

    const receiptCheckRes = await pool.query(
      `SELECT 1 FROM ulysses_idempotency_receipts WHERE idempotency_key = $1`,
      [idempotencyKey]
    );

    // Abstraction function alpha(S_concrete) -> S_abstract
    const tableRows = await pool.query(`SELECT * FROM ${primaryEnt.tableName}`);
    const projectedStore: Record<string, Record<string, LiteralValue>> = {};
    for (const row of tableRows.rows as Record<string, unknown>[]) {
      const symPk = String(toSymbolicId(row.id));
      const rec: Record<string, LiteralValue> = {};
      for (const f of primaryEnt.fields) {
        const col = toSnakeCase(f.name);
        const raw = row[col];
        if (raw === null || raw === undefined) {
          rec[f.name] = "__NULL__";
        } else if (typeof raw === "number" || typeof raw === "boolean") {
          rec[f.name] = raw;
        } else if (raw instanceof Date) {
          rec[f.name] = raw.toISOString();
        } else {
          rec[f.name] = toSymbolicId(raw);
        }
      }
      projectedStore[symPk] = rec;
    }

    concreteSteps.push({
      stepIndex: i - 1,
      command: cmdName,
      actualOutcome: execResult.outcome,
      projectedAbstractState: projectedStore,
      durableChecks: {
        auditRecorded: afterAuditCount === beforeAuditCount + 1,
        receiptRecorded: (receiptCheckRes.rowCount ?? 0) > 0,
      },
    });
  }

  return checkTraceConformance(traceId, abstractSteps, concreteSteps);
}
