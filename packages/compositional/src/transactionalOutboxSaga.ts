import { randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import type { CommandDef, CommandOutcome, EntityDef, Expr, LiteralValue } from "../../spec/src/index.js";
import { digestValue, type NormalizedIR } from "../../kernel/src/index.js";
import {
  applyCommandEffects,
  evalExpr,
  type ActorContext,
  type EvalEnv,
} from "../../runtime/src/index.js";

export interface ProjectArchiveWithOutboxParams {
  readonly actor: ActorContext;
  readonly projectId: string;
  readonly expectedProjectVersion: number;
  readonly archivedAt: string;
  readonly outboxEventId: string;
  readonly workerId: string;
  readonly idempotencyKey: string;
  readonly outboxActor?: ActorContext;
  readonly faultInjectBeforeOutboxCommit?: boolean;
}

export interface ProjectArchiveSagaResult {
  readonly committed: boolean;
  readonly projectOutcome: CommandOutcome;
  readonly outboxOutcome: CommandOutcome | null;
  readonly project: Record<string, LiteralValue> | null;
  readonly outboxEvent: Record<string, LiteralValue> | null;
  readonly projectAuditId: string | null;
  readonly outboxAuditId: string | null;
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
): void {
  for (const f of cmd.inputs) {
    const val = input[f.name];
    if (val === undefined || (val === null && !f.nullable)) {
      throw new Error(`Missing required input '${f.name}' for command '${cmd.name}'.`);
    }
    if (val !== null && f.type.kind === "Primitive") {
      if (f.type.primitive === "Integer" && typeof val !== "number") {
        throw new Error(`Input '${f.name}' must be an Integer.`);
      }
      if (f.type.primitive === "Boolean" && typeof val !== "boolean") {
        throw new Error(`Input '${f.name}' must be a Boolean.`);
      }
    }
  }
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

async function resolveRelatedCacheForCommand(
  client: PoolClient,
  entityMap: Map<string, EntityDef>,
  cmd: CommandDef,
  envBase: Omit<EvalEnv, "lookupRelated">
): Promise<Map<string, boolean>> {
  const cache = new Map<string, boolean>();
  const dummyEnv: EvalEnv = { ...envBase, lookupRelated: () => false };

  async function scanExpr(expr: Expr): Promise<void> {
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
 * Executes `archiveProject` on `projects` AND `enqueueOutbox` on `outbox_events`
 * inside ONE single atomic PostgreSQL transaction (BEGIN ... COMMIT), writing
 * both entity mutations, both audit events, and both idempotency receipts.
 *
 * If `faultInjectBeforeOutboxCommit` is true or the outbox enqueue step fails
 * for any reason, the entire PostgreSQL transaction rolls back cleanly so
 * `projects` remains unmodified.
 */
export async function executeProjectArchiveWithOutbox(
  pool: Pool,
  projectIr: NormalizedIR,
  outboxIr: NormalizedIR,
  params: ProjectArchiveWithOutboxParams
): Promise<ProjectArchiveSagaResult> {
  const archiveCmd = projectIr.commands.find((c) => c.name === "archiveProject");
  if (!archiveCmd) {
    throw new Error(`Command 'archiveProject' not found in domain '${projectIr.domainName}'.`);
  }
  const enqueueCmd = outboxIr.commands.find((c) => c.name === "enqueueOutbox");
  if (!enqueueCmd) {
    throw new Error(`Command 'enqueueOutbox' not found in domain '${outboxIr.domainName}'.`);
  }

  const projectEntityMap = new Map(projectIr.entities.map((e) => [e.name, e]));
  const outboxEntityMap = new Map(outboxIr.entities.map((e) => [e.name, e]));

  const projectEnt = projectEntityMap.get(archiveCmd.targetEntity)!;
  const outboxEnt = outboxEntityMap.get(enqueueCmd.targetEntity)!;

  const projectInput: Record<string, LiteralValue> = {
    id: params.projectId,
    expectedVersion: params.expectedProjectVersion,
    archivedAt: params.archivedAt,
  };
  validateCommandInputs(archiveCmd, projectInput);

  const projectIdemKey = `${params.idempotencyKey}:archiveProject`;
  const outboxIdemKey = `${params.idempotencyKey}:enqueueOutbox`;
  const projectPayloadHash = digestValue({ command: archiveCmd.name, input: projectInput });

  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    // ------------------------------------------------------------------
    // Phase 1: Evaluate & apply archiveProject within the open transaction
    // ------------------------------------------------------------------
    const projPkField = projectEnt.fields.find((f) => f.primaryKey)!;
    const projPkCol = toSnakeCase(projPkField.name);
    const existingProjRes = await client.query(
      `SELECT * FROM ${projectEnt.tableName} WHERE ${projPkCol} = $1 FOR UPDATE`,
      [params.projectId]
    );
    const projExists = (existingProjRes.rowCount ?? 0) > 0;
    const targetProjRow = projExists
      ? rowToEntityRecord(projectEnt, existingProjRes.rows[0] as Record<string, unknown>)
      : null;

    const projIdemRes = await client.query(
      `SELECT payload_hash, outcome, result_snapshot FROM ulysses_idempotency_receipts WHERE idempotency_key = $1`,
      [projectIdemKey]
    );
    const hasProjIdem = (projIdemRes.rowCount ?? 0) > 0;
    const projIdemRow = hasProjIdem
      ? (projIdemRes.rows[0] as {
          payload_hash: string;
          outcome: string;
          result_snapshot: Record<string, LiteralValue>;
        })
      : null;
    const projIdemMatch = projIdemRow !== null && projIdemRow.payload_hash === projectPayloadHash;

    const projEnvBase: Omit<EvalEnv, "lookupRelated"> = {
      actor: params.actor,
      input: projectInput,
      target: targetProjRow,
      entityVars: {},
    };
    const projRelCache = await resolveRelatedCacheForCommand(
      client,
      projectEntityMap,
      archiveCmd,
      projEnvBase
    );
    const projEnv: EvalEnv = {
      ...projEnvBase,
      lookupRelated: (entityName, bindings) => {
        const key = `${entityName}:${JSON.stringify(bindings)}`;
        return projRelCache.get(key) ?? false;
      },
    };

    const projIsAuth = projExists ? Boolean(evalExpr(archiveCmd.authorize, projEnv)) : true;
    const projVerOk =
      !archiveCmd.versionChecked ||
      (targetProjRow !== null && targetProjRow.version === params.expectedProjectVersion);
    const projLifeOk =
      !archiveCmd.lifecycle ||
      (targetProjRow !== null &&
        archiveCmd.lifecycle.allowedFrom.includes(
          String(targetProjRow[archiveCmd.lifecycle.statusField] ?? "")
        ));
    const projPrecondOk =
      targetProjRow !== null &&
      archiveCmd.preconditions.every((p) => Boolean(evalExpr(p.guard, projEnv)));

    let projectOutcome: CommandOutcome;
    if (projExists && !projIsAuth) projectOutcome = "Unauthorized";
    else if (hasProjIdem && !projIdemMatch) projectOutcome = "IdempotencyConflict";
    else if (hasProjIdem && projIdemMatch) projectOutcome = "IdempotencyReplay";
    else if (!projExists) projectOutcome = "NotFound";
    else if (!projVerOk) projectOutcome = "VersionConflict";
    else if (!projLifeOk) projectOutcome = "InvalidTransition";
    else if (!projPrecondOk) projectOutcome = "ConstraintViolation";
    else projectOutcome = "Committed";

    if (projectOutcome !== "Committed") {
      let replayOutbox: Record<string, LiteralValue> | null = null;
      let outboxOutcome: CommandOutcome | null = null;
      if (projectOutcome === "IdempotencyReplay") {
        const outboxIdemRes = await client.query(
          `SELECT result_snapshot FROM ulysses_idempotency_receipts WHERE idempotency_key = $1`,
          [outboxIdemKey]
        );
        if ((outboxIdemRes.rowCount ?? 0) > 0) {
          replayOutbox = (outboxIdemRes.rows[0] as { result_snapshot: Record<string, LiteralValue> })
            .result_snapshot;
          outboxOutcome = "IdempotencyReplay";
        }
      }
      await client.query("ROLLBACK");
      return {
        committed: false,
        projectOutcome,
        outboxOutcome,
        project:
          projectOutcome === "IdempotencyReplay"
            ? (projIdemRow?.result_snapshot ?? targetProjRow)
            : targetProjRow,
        outboxEvent: replayOutbox,
        projectAuditId: null,
        outboxAuditId: null,
      };
    }

    const nextProjRec = applyCommandEffects(archiveCmd, projEnv);
    const projNonPkFields = projectEnt.fields.filter((f) => !f.primaryKey);
    const projSetClauses = projNonPkFields
      .map((f, idx) => `${toSnakeCase(f.name)} = $${idx + 1}`)
      .join(", ");
    const projUpdateValues = projNonPkFields.map((f) => nextProjRec[f.name] ?? null);
    projUpdateValues.push(params.projectId);
    await client.query(
      `UPDATE ${projectEnt.tableName} SET ${projSetClauses} WHERE ${projPkCol} = $${projUpdateValues.length}`,
      projUpdateValues
    );

    const projectAuditId = randomUUID();
    await client.query(
      `INSERT INTO ulysses_audit_events (audit_id, domain_name, command_name, entity_name, entity_id, actor_id, actor_role, actor_org_id, outcome, payload_hash, before_state, after_state)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
      [
        projectAuditId,
        projectIr.domainName,
        archiveCmd.name,
        projectEnt.name,
        params.projectId,
        params.actor.id,
        params.actor.role,
        params.actor.orgId,
        projectOutcome,
        projectPayloadHash,
        targetProjRow ? JSON.stringify(targetProjRow) : null,
        JSON.stringify(nextProjRec),
      ]
    );

    await client.query(
      `INSERT INTO ulysses_idempotency_receipts (idempotency_key, command_name, payload_hash, outcome, result_snapshot)
       VALUES ($1, $2, $3, $4, $5)`,
      [
        projectIdemKey,
        archiveCmd.name,
        projectPayloadHash,
        projectOutcome,
        JSON.stringify(nextProjRec),
      ]
    );

    // ------------------------------------------------------------------
    // Optional Fault Injection before Outbox enqueue/commit
    // ------------------------------------------------------------------
    if (params.faultInjectBeforeOutboxCommit) {
      throw new Error(
        "Simulated mid-saga crash before OutboxRelay enqueueOutbox commit; rolling back Project archive."
      );
    }

    // ------------------------------------------------------------------
    // Phase 2: Evaluate & apply enqueueOutbox in the SAME transaction
    // ------------------------------------------------------------------
    const tenantOrgId = String(nextProjRec.orgId);
    const outboxActor: ActorContext = params.outboxActor ?? {
      id: params.actor.id,
      role: "producer",
      orgId: tenantOrgId,
    };
    const outboxInput: Record<string, LiteralValue> = {
      id: params.outboxEventId,
      orgId: tenantOrgId,
      workerId: params.workerId,
    };
    validateCommandInputs(enqueueCmd, outboxInput);

    const outboxPayloadHash = digestValue({ command: enqueueCmd.name, input: outboxInput });
    const outboxPkField = outboxEnt.fields.find((f) => f.primaryKey)!;
    const outboxPkCol = toSnakeCase(outboxPkField.name);
    const existingOutboxRes = await client.query(
      `SELECT * FROM ${outboxEnt.tableName} WHERE ${outboxPkCol} = $1 FOR UPDATE`,
      [params.outboxEventId]
    );
    const outboxExists = (existingOutboxRes.rowCount ?? 0) > 0;
    const targetOutboxRow = outboxExists
      ? rowToEntityRecord(outboxEnt, existingOutboxRes.rows[0] as Record<string, unknown>)
      : null;

    const outboxIdemRes = await client.query(
      `SELECT payload_hash, outcome, result_snapshot FROM ulysses_idempotency_receipts WHERE idempotency_key = $1`,
      [outboxIdemKey]
    );
    const hasOutboxIdem = (outboxIdemRes.rowCount ?? 0) > 0;
    const outboxIdemRow = hasOutboxIdem
      ? (outboxIdemRes.rows[0] as {
          payload_hash: string;
          outcome: string;
          result_snapshot: Record<string, LiteralValue>;
        })
      : null;
    const outboxIdemMatch =
      outboxIdemRow !== null && outboxIdemRow.payload_hash === outboxPayloadHash;

    const outboxEnvBase: Omit<EvalEnv, "lookupRelated"> = {
      actor: outboxActor,
      input: outboxInput,
      target: targetOutboxRow,
      entityVars: {},
    };
    const outboxRelCache = await resolveRelatedCacheForCommand(
      client,
      outboxEntityMap,
      enqueueCmd,
      outboxEnvBase
    );
    const outboxEnv: EvalEnv = {
      ...outboxEnvBase,
      lookupRelated: (entityName, bindings) => {
        const key = `${entityName}:${JSON.stringify(bindings)}`;
        return outboxRelCache.get(key) ?? false;
      },
    };

    const outboxIsAuth = Boolean(evalExpr(enqueueCmd.authorize, outboxEnv));
    const outboxPrecondOk =
      !outboxExists && enqueueCmd.preconditions.every((p) => Boolean(evalExpr(p.guard, outboxEnv)));

    let outboxOutcome: CommandOutcome;
    if (!outboxIsAuth) outboxOutcome = "Unauthorized";
    else if (hasOutboxIdem && !outboxIdemMatch) outboxOutcome = "IdempotencyConflict";
    else if (hasOutboxIdem && outboxIdemMatch) outboxOutcome = "IdempotencyReplay";
    else if (!outboxPrecondOk) outboxOutcome = "ConstraintViolation";
    else outboxOutcome = "Committed";

    if (outboxOutcome !== "Committed") {
      // Roll back EVERYTHING including Phase 1 archiveProject update + audit + receipt!
      await client.query("ROLLBACK");
      return {
        committed: false,
        projectOutcome,
        outboxOutcome,
        project: null,
        outboxEvent: null,
        projectAuditId: null,
        outboxAuditId: null,
      };
    }

    const nextOutboxRec = applyCommandEffects(enqueueCmd, outboxEnv);
    const outboxCols = outboxEnt.fields.map((f) => toSnakeCase(f.name));
    const outboxPlaceholders = outboxCols.map((_, idx) => `$${idx + 1}`).join(", ");
    const outboxValues = outboxEnt.fields.map((f) => nextOutboxRec[f.name] ?? null);
    await client.query(
      `INSERT INTO ${outboxEnt.tableName} (${outboxCols.join(", ")}) VALUES (${outboxPlaceholders})`,
      outboxValues
    );

    const outboxAuditId = randomUUID();
    await client.query(
      `INSERT INTO ulysses_audit_events (audit_id, domain_name, command_name, entity_name, entity_id, actor_id, actor_role, actor_org_id, outcome, payload_hash, before_state, after_state)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
      [
        outboxAuditId,
        outboxIr.domainName,
        enqueueCmd.name,
        outboxEnt.name,
        params.outboxEventId,
        outboxActor.id,
        outboxActor.role,
        outboxActor.orgId,
        outboxOutcome,
        outboxPayloadHash,
        null,
        JSON.stringify(nextOutboxRec),
      ]
    );

    await client.query(
      `INSERT INTO ulysses_idempotency_receipts (idempotency_key, command_name, payload_hash, outcome, result_snapshot)
       VALUES ($1, $2, $3, $4, $5)`,
      [
        outboxIdemKey,
        enqueueCmd.name,
        outboxPayloadHash,
        outboxOutcome,
        JSON.stringify(nextOutboxRec),
      ]
    );

    await client.query("COMMIT");
    return {
      committed: true,
      projectOutcome,
      outboxOutcome,
      project: nextProjRec,
      outboxEvent: nextOutboxRec,
      projectAuditId,
      outboxAuditId,
    };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}
