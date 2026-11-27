import { randomUUID } from "node:crypto";
import { Context, Effect, Layer } from "effect";
import type { Pool, PoolClient } from "pg";
import type { CommandDef, CommandOutcome, EntityDef, LiteralValue } from "@ulysses/spec";
import {
  digestValue,
  verifyMigrationPrefix,
  type MigrationHistoryValidation,
  type NormalizedIR,
} from "@ulysses/kernel";
import { applyCommandEffects, evalExpr, type EvalEnv } from "./evaluator.js";

export class PgPoolService extends Context.Tag("PgPoolService")<PgPoolService, Pool>() {}

export interface ActorContext {
  readonly id: string;
  readonly role: string;
  readonly orgId: string;
}

export interface CommandInvocation {
  readonly commandName: string;
  readonly actor: ActorContext;
  readonly idempotencyKey: string;
  readonly input: Record<string, LiteralValue>;
  readonly faultInjectAfterMutation?: boolean;
}

export interface CommandExecutionResult {
  readonly commandName: string;
  readonly outcome: CommandOutcome;
  readonly entity: Record<string, LiteralValue> | null;
  readonly auditId: string | null;
}

export interface UlyssesRuntimeError {
  readonly _tag: "DatabaseFailure" | "ValidationFailure" | "MigrationPrefixError";
  readonly message: string;
}

function toSnakeCase(name: string): string {
  return name
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/[-\s]+/g, "_")
    .toLowerCase();
}

function rowToEntityRecord(
  ent: EntityDef,
  row: Record<string, unknown>
): Record<string, LiteralValue> {
  const rec: Record<string, LiteralValue> = {};
  for (const f of ent.fields) {
    const col = toSnakeCase(f.name);
    const val = row[col];
    if (val === undefined || val === null) {
      rec[f.name] = null;
    } else if (val instanceof Date) {
      rec[f.name] = val.toISOString();
    } else {
      rec[f.name] = val as LiteralValue;
    }
  }
  return rec;
}

function validateCommandInputs(
  cmd: CommandDef,
  input: Record<string, LiteralValue>
): string | null {
  for (const f of cmd.inputs) {
    const val = input[f.name];
    if (val === undefined || (val === null && !f.nullable)) {
      return `Missing required input '${f.name}' for command '${cmd.name}'.`;
    }
    if (val !== null && f.type.kind === "Primitive") {
      if (f.type.primitive === "Integer" && typeof val !== "number") {
        return `Input '${f.name}' must be an Integer.`;
      }
      if (f.type.primitive === "Boolean" && typeof val !== "boolean") {
        return `Input '${f.name}' must be a Boolean.`;
      }
    }
  }
  return null;
}

async function checkRelatedExists(
  client: PoolClient,
  entityMap: Map<string, EntityDef>,
  targetEntityName: string,
  bindings: readonly { readonly targetField: string; readonly value: LiteralValue }[]
): Promise<boolean> {
  const ent = entityMap.get(targetEntityName);
  if (!ent) return false;
  const whereClauses = bindings.map((b, idx) => `${toSnakeCase(b.targetField)} = $${idx + 1}`);
  const params = bindings.map((b) => b.value);
  const res = await client.query(
    `SELECT 1 FROM ${ent.tableName} WHERE ${whereClauses.join(" AND ")} LIMIT 1`,
    params
  );
  return (res.rowCount ?? 0) > 0;
}

/**
 * Evaluates preconditions recursively against live transactional Postgres rows
 * for `existsRelated` nodes.
 */
async function resolveRelatedCacheForCommand(
  client: PoolClient,
  entityMap: Map<string, EntityDef>,
  cmd: CommandDef,
  envBase: Omit<EvalEnv, "lookupRelated">
): Promise<Map<string, boolean>> {
  const cache = new Map<string, boolean>();
  const dummyEnv: EvalEnv = { ...envBase, lookupRelated: () => false };

  async function scanExpr(expr: CommandDef["authorize"]): Promise<void> {
    if (expr.op === "existsRelated") {
      const bindings = expr.bindings.map((b) => ({
        targetField: b.targetField,
        value: evalExpr(b.value, dummyEnv),
      }));
      const key = `${expr.targetEntity}:${JSON.stringify(bindings)}`;
      if (!cache.has(key)) {
        cache.set(key, await checkRelatedExists(client, entityMap, expr.targetEntity, bindings));
      }
      return;
    }
    if ("left" in expr) await scanExpr(expr.left);
    if ("right" in expr) await scanExpr(expr.right);
    if ("arg" in expr) await scanExpr(expr.arg);
    if ("args" in expr) {
      for (const a of expr.args) await scanExpr(a);
    }
    if ("antecedent" in expr) await scanExpr(expr.antecedent);
    if ("consequent" in expr) await scanExpr(expr.consequent);
    if ("item" in expr) await scanExpr(expr.item);
  }

  await scanExpr(cmd.authorize);
  for (const p of cmd.preconditions) {
    await scanExpr(p.guard);
  }
  return cache;
}

/**
 * Executes a compiled Ulysses command through the 9-step Effect + PostgreSQL atomic pipeline:
 * 1. Decode/validate inputs
 * 2. Establish actor & tenant context
 * 3. Begin PostgreSQL transaction (SERIALIZABLE / row lock)
 * 4. Load target entity & evaluate authorization
 * 5. Evaluate idempotency receipt (Replay / Conflict)
 * 6. Evaluate NotFound / VersionConflict / InvalidTransition / Preconditions
 * 7. Execute constrained SQL INSERT/UPDATE
 * 8. Write audit event & idempotency receipt in the same transaction
 * 9. Commit (or rollback atomically on any failure)
 */
export function executeUlyssesCommand(
  ir: NormalizedIR,
  invocation: CommandInvocation
): Effect.Effect<CommandExecutionResult, UlyssesRuntimeError, PgPoolService> {
  return Effect.gen(function* () {
    const pool = yield* PgPoolService;
    const cmd = ir.commands.find((c) => c.name === invocation.commandName);
    if (!cmd) {
      return yield* Effect.fail({
        _tag: "ValidationFailure" as const,
        message: `Unknown command '${invocation.commandName}' in domain '${ir.domainName}'.`,
      });
    }

    const inputErr = validateCommandInputs(cmd, invocation.input);
    if (inputErr) {
      return yield* Effect.fail({
        _tag: "ValidationFailure" as const,
        message: inputErr,
      });
    }

    const entityMap = new Map(ir.entities.map((e) => [e.name, e]));
    const targetEnt = entityMap.get(cmd.targetEntity)!;
    const idField = cmd.targetIdInput ?? "id";
    const targetIdVal = invocation.input[idField];
    const pkField = targetEnt.fields.find((f) => f.primaryKey)!;
    const pkCol = toSnakeCase(pkField.name);
    const payloadHash = digestValue({ command: cmd.name, input: invocation.input });

    return yield* Effect.tryPromise({
      try: async () => {
        const client = await pool.connect();
        try {
          await client.query("BEGIN");

          // Step 4: Load target row if present
          const existingRes = await client.query(
            `SELECT * FROM ${targetEnt.tableName} WHERE ${pkCol} = $1 FOR UPDATE`,
            [targetIdVal]
          );
          const recExists = (existingRes.rowCount ?? 0) > 0;
          const targetRow = recExists
            ? rowToEntityRecord(targetEnt, existingRes.rows[0] as Record<string, unknown>)
            : null;

          // Step 5: Load idempotency receipt
          const idemRes = await client.query(
            `SELECT payload_hash, outcome, result_snapshot FROM ulysses_idempotency_receipts WHERE idempotency_key = $1`,
            [invocation.idempotencyKey]
          );
          const hasIdem = (idemRes.rowCount ?? 0) > 0;
          const idemRow = hasIdem ? (idemRes.rows[0] as { payload_hash: string; outcome: string; result_snapshot: Record<string, LiteralValue> }) : null;
          const idemMatch = idemRow !== null && idemRow.payload_hash === payloadHash;

          const envBase: Omit<EvalEnv, "lookupRelated"> = {
            actor: invocation.actor,
            input: invocation.input,
            target: targetRow,
            entityVars: {},
          };
          const relCache = await resolveRelatedCacheForCommand(client, entityMap, cmd, envBase);
          const env: EvalEnv = {
            ...envBase,
            lookupRelated: (entityName, bindings) => {
              const key = `${entityName}:${JSON.stringify(bindings)}`;
              return relCache.get(key) ?? false;
            },
          };

          // Evaluate outcome following strict CANONICAL_OUTCOME_PRECEDENCE
          let outcome: CommandOutcome;
          if (cmd.mode === "create") {
            const isAuth = Boolean(evalExpr(cmd.authorize, env));
            const precondOk =
              !recExists && cmd.preconditions.every((p) => Boolean(evalExpr(p.guard, env)));
            if (!isAuth) outcome = "Unauthorized";
            else if (hasIdem && !idemMatch) outcome = "IdempotencyConflict";
            else if (hasIdem && idemMatch) outcome = "IdempotencyReplay";
            else if (!precondOk) outcome = "ConstraintViolation";
            else outcome = "Committed";
          } else {
            const isAuth = recExists ? Boolean(evalExpr(cmd.authorize, env)) : true;
            const verOk =
              !cmd.versionChecked ||
              (targetRow !== null && targetRow.version === invocation.input.expectedVersion);
            const lifeOk =
              !cmd.lifecycle ||
              (targetRow !== null &&
                cmd.lifecycle.allowedFrom.includes(
                  String(targetRow[cmd.lifecycle.statusField] ?? "")
                ));
            const precondOk =
              targetRow !== null &&
              cmd.preconditions.every((p) => Boolean(evalExpr(p.guard, env)));

            if (recExists && !isAuth) outcome = "Unauthorized";
            else if (hasIdem && !idemMatch) outcome = "IdempotencyConflict";
            else if (hasIdem && idemMatch) outcome = "IdempotencyReplay";
            else if (!recExists) outcome = "NotFound";
            else if (!verOk) outcome = "VersionConflict";
            else if (!lifeOk) outcome = "InvalidTransition";
            else if (!precondOk) outcome = "ConstraintViolation";
            else outcome = "Committed";
          }

          if (outcome !== "Committed") {
            await client.query("ROLLBACK");
            return {
              commandName: cmd.name,
              outcome,
              entity: outcome === "IdempotencyReplay" ? (idemRow?.result_snapshot ?? targetRow) : targetRow,
              auditId: null,
            };
          }

          // Step 7: Mutate / Insert target entity
          const nextRec = applyCommandEffects(cmd, env);
          if (cmd.mode === "create") {
            const cols = targetEnt.fields.map((f) => toSnakeCase(f.name));
            const placeholders = cols.map((_, idx) => `$${idx + 1}`).join(", ");
            const values = targetEnt.fields.map((f) => nextRec[f.name] ?? null);
            await client.query(
              `INSERT INTO ${targetEnt.tableName} (${cols.join(", ")}) VALUES (${placeholders})`,
              values
            );
          } else {
            const nonPkFields = targetEnt.fields.filter((f) => !f.primaryKey);
            const setClauses = nonPkFields
              .map((f, idx) => `${toSnakeCase(f.name)} = $${idx + 1}`)
              .join(", ");
            const values = nonPkFields.map((f) => nextRec[f.name] ?? null);
            values.push(targetIdVal ?? null);
            await client.query(
              `UPDATE ${targetEnt.tableName} SET ${setClauses} WHERE ${pkCol} = $${values.length}`,
              values
            );
          }

          // Optional fault injection to prove atomic transaction rollback
          if (invocation.faultInjectAfterMutation) {
            throw new Error("Simulated mid-transaction crash after entity mutation before audit+receipt");
          }

          // Step 8: Write AuditEvent and IdempotencyReceipt atomically
          const auditId = randomUUID();
          await client.query(
            `INSERT INTO ulysses_audit_events (audit_id, domain_name, command_name, entity_name, entity_id, actor_id, actor_role, actor_org_id, outcome, payload_hash, before_state, after_state)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
            [
              auditId,
              ir.domainName,
              cmd.name,
              targetEnt.name,
              String(targetIdVal),
              invocation.actor.id,
              invocation.actor.role,
              invocation.actor.orgId,
              outcome,
              payloadHash,
              targetRow ? JSON.stringify(targetRow) : null,
              JSON.stringify(nextRec),
            ]
          );

          await client.query(
            `INSERT INTO ulysses_idempotency_receipts (idempotency_key, command_name, payload_hash, outcome, result_snapshot)
             VALUES ($1, $2, $3, $4, $5)`,
            [invocation.idempotencyKey, cmd.name, payloadHash, outcome, JSON.stringify(nextRec)]
          );

          // Step 9: Commit
          await client.query("COMMIT");
          return {
            commandName: cmd.name,
            outcome,
            entity: nextRec,
            auditId,
          };
        } catch (err) {
          await client.query("ROLLBACK").catch(() => {});
          throw err;
        } finally {
          client.release();
        }
      },
      catch: (err): UlyssesRuntimeError => ({
        _tag: "DatabaseFailure",
        message: err instanceof Error ? err.message : String(err),
      }),
    });
  });
}

export function runMigrationsWithPrefixVerification(
  ir: NormalizedIR,
  migrationSqls: readonly { readonly id: string; readonly sql: string }[]
): Effect.Effect<MigrationHistoryValidation, UlyssesRuntimeError, PgPoolService> {
  return Effect.gen(function* () {
    const pool = yield* PgPoolService;
    return yield* Effect.tryPromise({
      try: async () => {
        const res = await pool.query(
          `SELECT migration_id FROM ulysses_schema_migrations ORDER BY sequence ASC`
        );
        const appliedIds = res.rows.map((r) => String((r as { migration_id: string }).migration_id));
        const knownIds = ir.migrations.map((m) => m.id);
        const check = verifyMigrationPrefix(knownIds, appliedIds);
        if (!check.valid) {
          throw new Error(check.error ?? "Migration history prefix validation failed.");
        }
        for (const pendingId of check.pendingIds) {
          const migSql = migrationSqls.find((m) => m.id === pendingId);
          if (!migSql) {
            throw new Error(`Missing compiled SQL for pending migration '${pendingId}'.`);
          }
          await pool.query(migSql.sql);
        }
        return check;
      },
      catch: (err): UlyssesRuntimeError => ({
        _tag: "MigrationPrefixError",
        message: err instanceof Error ? err.message : String(err),
      }),
    });
  });
}

export function makePgPoolLayer(pool: Pool): Layer.Layer<PgPoolService> {
  return Layer.succeed(PgPoolService, pool);
}
