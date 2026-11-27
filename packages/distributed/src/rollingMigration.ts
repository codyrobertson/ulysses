import type { EntityDef, MigrationOp } from "../../../packages/spec/src/index.js";
import type { NormalizedIR } from "../../../packages/kernel/src/index.js";

export type RollingMigrationSeverity = "error" | "warning";

export type RollingMigrationDiagnosticCode =
  | "EXPAND_NOT_NULL_WITHOUT_DEFAULT"
  | "EXPAND_BREAKING_CHECK_CONSTRAINT"
  | "CONTRACT_CHECK_BEFORE_BACKFILL"
  | "CONTRACT_ADD_COLUMN_IN_CONTRACT_PHASE"
  | "BACKFILL_BEFORE_COLUMN_EXISTS"
  | "MISSING_BACKFILL_BEFORE_CHECK"
  | "DESTRUCTIVE_SCHEMA_CHANGE"
  | "UNKNOWN_ENTITY_OR_FIELD"
  | "UNKNOWN_INVARIANT_REF";

export interface RollingMigrationDiagnostic {
  readonly code: RollingMigrationDiagnosticCode;
  readonly phase: "expand" | "contract" | "schema";
  readonly severity: RollingMigrationSeverity;
  readonly entity: string;
  readonly opIndex?: number;
  readonly message: string;
}

export interface RollingMigrationValidationResult {
  readonly safe: boolean;
  readonly valid: boolean;
  readonly expandOpsCount: number;
  readonly contractOpsCount: number;
  readonly diagnostics: readonly RollingMigrationDiagnostic[];
  readonly errors: readonly string[];
}

/**
 * Two-Phase Expand-Contract Rolling Migration Validator.
 *
 * Verifies zero-downtime rolling safety across M1 -> M_expand -> M2:
 * 1. During Expand (M1 -> M_expand), v1 writers are still active:
 *    - No NOT NULL column without defaultSql may be installed.
 *    - No breaking CHECK constraint may be installed.
 * 2. During Contract (M_expand -> M2):
 *    - Every backfill must execute after its column exists and strictly precede
 *      any Contract `addCheckConstraint` on the target entity.
 *    - New columns must not be deferred to the Contract phase.
 * 3. Schema evolution (fromIr -> toIr):
 *    - Rejects destructive entity or column removals while v1 instances run.
 */
export function verifyRollingMigrationSafety(
  fromIr: NormalizedIR,
  toIr: NormalizedIR,
  expandOps: readonly MigrationOp[],
  contractOps: readonly MigrationOp[]
): RollingMigrationValidationResult {
  const diagnostics: RollingMigrationDiagnostic[] = [];

  const fromEntities = new Map<string, EntityDef>(fromIr.entities.map((e) => [e.name, e]));
  const toEntities = new Map<string, EntityDef>(toIr.entities.map((e) => [e.name, e]));
  const toInvariants = new Set<string>(toIr.invariants.map((i) => i.name));

  // 1. Verify schema evolution compatibility between fromIr and toIr
  for (const fromEnt of fromIr.entities) {
    const toEnt = toEntities.get(fromEnt.name);
    if (!toEnt) {
      diagnostics.push({
        code: "DESTRUCTIVE_SCHEMA_CHANGE",
        phase: "schema",
        severity: "error",
        entity: fromEnt.name,
        message: `Entity '${fromEnt.name}' present in '${fromIr.domainName}@${fromIr.domainVersion}' was destructively removed in '${toIr.domainVersion}'.`,
      });
      continue;
    }
    const toFieldMap = new Map(toEnt.fields.map((f) => [f.name, f]));
    for (const fromField of fromEnt.fields) {
      const toField = toFieldMap.get(fromField.name);
      if (!toField) {
        diagnostics.push({
          code: "DESTRUCTIVE_SCHEMA_CHANGE",
          phase: "schema",
          severity: "error",
          entity: fromEnt.name,
          message: `Column '${fromEnt.name}.${fromField.name}' present in '${fromIr.domainVersion}' was destructively dropped in '${toIr.domainVersion}'.`,
        });
      } else if (fromField.nullable && !toField.nullable) {
        diagnostics.push({
          code: "DESTRUCTIVE_SCHEMA_CHANGE",
          phase: "schema",
          severity: "error",
          entity: fromEnt.name,
          message: `Column '${fromEnt.name}.${fromField.name}' tightened from nullable to NOT NULL in '${toIr.domainVersion}', breaking v1 writers.`,
        });
      }
    }
  }

  // Track available columns per entity starting from fromIr
  const availableColumns = new Map<string, Set<string>>();
  for (const ent of fromIr.entities) {
    availableColumns.set(ent.name, new Set(ent.fields.map((f) => f.name)));
  }
  for (const ent of toIr.entities) {
    if (!availableColumns.has(ent.name)) {
      availableColumns.set(ent.name, new Set(ent.fields.map((f) => f.name)));
    }
  }

  const expandedNewColumns = new Map<string, Set<string>>();
  const backfilledEntities = new Set<string>();
  let sawAnyCheckConstraint = false;

  // 2. Validate Expand Phase (M1 -> M_expand)
  expandOps.forEach((op, idx) => {
    const targetEnt = toEntities.get(op.entity) ?? fromEntities.get(op.entity);
    if (!targetEnt) {
      diagnostics.push({
        code: "UNKNOWN_ENTITY_OR_FIELD",
        phase: "expand",
        severity: "error",
        entity: op.entity,
        opIndex: idx,
        message: `Expand op[${idx}] targets unknown entity '${op.entity}'.`,
      });
      return;
    }

    switch (op.op) {
      case "addColumn": {
        const hasDefault = op.defaultSql !== undefined && op.defaultSql.trim().length > 0;
        if (!op.field.nullable && !hasDefault) {
          diagnostics.push({
            code: "EXPAND_NOT_NULL_WITHOUT_DEFAULT",
            phase: "expand",
            severity: "error",
            entity: op.entity,
            opIndex: idx,
            message: `Expand op[${idx}] adds NOT NULL column '${op.entity}.${op.field.name}' without defaultSql while v1 writers are active.`,
          });
        }
        const cols = availableColumns.get(op.entity) ?? new Set<string>();
        cols.add(op.field.name);
        availableColumns.set(op.entity, cols);

        const added = expandedNewColumns.get(op.entity) ?? new Set<string>();
        added.add(op.field.name);
        expandedNewColumns.set(op.entity, added);
        break;
      }
      case "backfill": {
        const cols = availableColumns.get(op.entity) ?? new Set<string>();
        if (!cols.has(op.setField)) {
          diagnostics.push({
            code: "BACKFILL_BEFORE_COLUMN_EXISTS",
            phase: "expand",
            severity: "error",
            entity: op.entity,
            opIndex: idx,
            message: `Expand op[${idx}] backfills '${op.entity}.${op.setField}' before the column exists.`,
          });
        }
        if (sawAnyCheckConstraint) {
          diagnostics.push({
            code: "CONTRACT_CHECK_BEFORE_BACKFILL",
            phase: "expand",
            severity: "error",
            entity: op.entity,
            opIndex: idx,
            message: `Expand op[${idx}] runs backfill on '${op.entity}.${op.setField}' after a CHECK constraint was already added.`,
          });
        }
        backfilledEntities.add(op.entity);
        break;
      }
      case "addCheckConstraint": {
        sawAnyCheckConstraint = true;
        diagnostics.push({
          code: "EXPAND_BREAKING_CHECK_CONSTRAINT",
          phase: "expand",
          severity: "error",
          entity: op.entity,
          opIndex: idx,
          message: `Expand op[${idx}] installs breaking CHECK constraint '${op.constraintName}' on '${op.entity}' while v1 writers are active.`,
        });
        if (!toInvariants.has(op.invariantRef)) {
          diagnostics.push({
            code: "UNKNOWN_INVARIANT_REF",
            phase: "expand",
            severity: "error",
            entity: op.entity,
            opIndex: idx,
            message: `Expand op[${idx}] CHECK constraint '${op.constraintName}' references unknown invariant '${op.invariantRef}'.`,
          });
        }
        break;
      }
    }
  });

  // 3. Validate Contract Phase (M_expand -> M2)
  contractOps.forEach((op, idx) => {
    const targetEnt = toEntities.get(op.entity) ?? fromEntities.get(op.entity);
    if (!targetEnt) {
      diagnostics.push({
        code: "UNKNOWN_ENTITY_OR_FIELD",
        phase: "contract",
        severity: "error",
        entity: op.entity,
        opIndex: idx,
        message: `Contract op[${idx}] targets unknown entity '${op.entity}'.`,
      });
      return;
    }

    switch (op.op) {
      case "addColumn": {
        const hasDefault = op.defaultSql !== undefined && op.defaultSql.trim().length > 0;
        if (!op.field.nullable && !hasDefault) {
          diagnostics.push({
            code: "EXPAND_NOT_NULL_WITHOUT_DEFAULT",
            phase: "contract",
            severity: "error",
            entity: op.entity,
            opIndex: idx,
            message: `Contract op[${idx}] adds NOT NULL column '${op.entity}.${op.field.name}' without defaultSql.`,
          });
        }
        diagnostics.push({
          code: "CONTRACT_ADD_COLUMN_IN_CONTRACT_PHASE",
          phase: "contract",
          severity: "error",
          entity: op.entity,
          opIndex: idx,
          message: `Contract op[${idx}] adds column '${op.entity}.${op.field.name}' in Contract phase; new columns must be added in Expand phase.`,
        });
        const cols = availableColumns.get(op.entity) ?? new Set<string>();
        cols.add(op.field.name);
        availableColumns.set(op.entity, cols);
        break;
      }
      case "backfill": {
        const cols = availableColumns.get(op.entity) ?? new Set<string>();
        if (!cols.has(op.setField)) {
          diagnostics.push({
            code: "BACKFILL_BEFORE_COLUMN_EXISTS",
            phase: "contract",
            severity: "error",
            entity: op.entity,
            opIndex: idx,
            message: `Contract op[${idx}] backfills '${op.entity}.${op.setField}' before the column exists.`,
          });
        }
        if (sawAnyCheckConstraint) {
          diagnostics.push({
            code: "CONTRACT_CHECK_BEFORE_BACKFILL",
            phase: "contract",
            severity: "error",
            entity: op.entity,
            opIndex: idx,
            message: `Contract op[${idx}] runs backfill on '${op.entity}.${op.setField}' after addCheckConstraint; every backfill must precede Contract addCheckConstraint.`,
          });
        }
        backfilledEntities.add(op.entity);
        break;
      }
      case "addCheckConstraint": {
        sawAnyCheckConstraint = true;
        if (!toInvariants.has(op.invariantRef)) {
          diagnostics.push({
            code: "UNKNOWN_INVARIANT_REF",
            phase: "contract",
            severity: "error",
            entity: op.entity,
            opIndex: idx,
            message: `Contract op[${idx}] CHECK constraint '${op.constraintName}' references unknown invariant '${op.invariantRef}'.`,
          });
        }
        const newlyAdded = expandedNewColumns.get(op.entity);
        if (newlyAdded && newlyAdded.size > 0 && !backfilledEntities.has(op.entity)) {
          diagnostics.push({
            code: "MISSING_BACKFILL_BEFORE_CHECK",
            phase: "contract",
            severity: "error",
            entity: op.entity,
            opIndex: idx,
            message: `Contract op[${idx}] installs CHECK constraint '${op.constraintName}' on '${op.entity}' without a preceding backfill for newly added column(s): ${[...newlyAdded].join(", ")}.`,
          });
        }
        break;
      }
    }
  });

  // 4. Verify any new non-nullable fields introduced in toIr were covered by expandOps
  for (const toEnt of toIr.entities) {
    const fromEnt = fromEntities.get(toEnt.name);
    if (!fromEnt) continue;
    const fromFields = new Set(fromEnt.fields.map((f) => f.name));
    const expandedCols = expandedNewColumns.get(toEnt.name) ?? new Set<string>();
    for (const toField of toEnt.fields) {
      if (!fromFields.has(toField.name) && !toField.nullable && !expandedCols.has(toField.name)) {
        diagnostics.push({
          code: "EXPAND_NOT_NULL_WITHOUT_DEFAULT",
          phase: "schema",
          severity: "error",
          entity: toEnt.name,
          message: `New non-nullable field '${toEnt.name}.${toField.name}' in '${toIr.domainVersion}' was not safely expanded with a defaultSql in expandOps.`,
        });
      }
    }
  }

  const errors = diagnostics.filter((d) => d.severity === "error").map((d) => d.message);
  const safe = errors.length === 0;

  return {
    safe,
    valid: safe,
    expandOpsCount: expandOps.length,
    contractOpsCount: contractOps.length,
    diagnostics,
    errors,
  };
}
