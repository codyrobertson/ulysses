import type { EntityDef, Expr, FieldDef } from "@ulysses/spec";
import type { NormalizedIR } from "@ulysses/kernel";
import { sqlLiteral, toSnakeCase } from "./utils.js";

function fieldToSqlType(f: FieldDef): string {
  if (f.type.kind === "EnumRef") {
    return "TEXT";
  }
  switch (f.type.primitive) {
    case "UUID":
      return "UUID";
    case "String":
      return "TEXT";
    case "Integer":
      return "INTEGER";
    case "Boolean":
      return "BOOLEAN";
    case "Timestamp":
      return "TIMESTAMPTZ";
    case "Digest":
      return "TEXT";
  }
}

function exprToSqlCheck(expr: Expr): string | null {
  switch (expr.op) {
    case "lit":
      return sqlLiteral(expr.value);
    case "target":
      return toSnakeCase(expr.field);
    case "entityVar":
      return toSnakeCase(expr.field);
    case "eq": {
      const l = exprToSqlCheck(expr.left);
      const r = exprToSqlCheck(expr.right);
      if (!l || !r) return null;
      return `(${l} = ${r})`;
    }
    case "neq": {
      const l = exprToSqlCheck(expr.left);
      const r = exprToSqlCheck(expr.right);
      if (!l || !r) return null;
      return `(${l} <> ${r})`;
    }
    case "gt": {
      const l = exprToSqlCheck(expr.left);
      const r = exprToSqlCheck(expr.right);
      if (!l || !r) return null;
      return `(${l} > ${r})`;
    }
    case "gte": {
      const l = exprToSqlCheck(expr.left);
      const r = exprToSqlCheck(expr.right);
      if (!l || !r) return null;
      return `(${l} >= ${r})`;
    }
    case "lt": {
      const l = exprToSqlCheck(expr.left);
      const r = exprToSqlCheck(expr.right);
      if (!l || !r) return null;
      return `(${l} < ${r})`;
    }
    case "lte": {
      const l = exprToSqlCheck(expr.left);
      const r = exprToSqlCheck(expr.right);
      if (!l || !r) return null;
      return `(${l} <= ${r})`;
    }
    case "isNull": {
      const a = exprToSqlCheck(expr.arg);
      return a ? `(${a} IS NULL)` : null;
    }
    case "isNotNull": {
      const a = exprToSqlCheck(expr.arg);
      return a ? `(${a} IS NOT NULL)` : null;
    }
    case "and": {
      const parts = expr.args.map(exprToSqlCheck);
      if (parts.some((p) => p === null)) return null;
      return `(${parts.join(" AND ")})`;
    }
    case "or": {
      const parts = expr.args.map(exprToSqlCheck);
      if (parts.some((p) => p === null)) return null;
      return `(${parts.join(" OR ")})`;
    }
    case "not": {
      const a = exprToSqlCheck(expr.arg);
      return a ? `(NOT ${a})` : null;
    }
    case "implies": {
      const a = exprToSqlCheck(expr.antecedent);
      const c = exprToSqlCheck(expr.consequent);
      if (!a || !c) return null;
      return `((NOT ${a}) OR ${c})`;
    }
    case "iff": {
      const l = exprToSqlCheck(expr.left);
      const r = exprToSqlCheck(expr.right);
      if (!l || !r) return null;
      return `(${l} = ${r})`;
    }
    case "forallEntities":
      return exprToSqlCheck(expr.predicate);
    default:
      return null;
  }
}

export function projectPostgresDdl(ir: NormalizedIR): string {
  const lines: string[] = [];
  lines.push(`-- Generated deterministically by @ulysses/compiler v${ir.compilerVersion}`);
  lines.push(`-- Domain: ${ir.domainName} v${ir.domainVersion}`);
  lines.push(`-- SourceDigest: ${ir.sourceDigest}`);
  lines.push("");

  const enumMap = new Map(ir.enums.map((e) => [e.name, e]));
  const entityMap = new Map(ir.entities.map((e) => [e.name, e]));

  // Dependency-safe table order: entities without FKs first, or topological sort
  const orderedEntities: EntityDef[] = [];
  const visited = new Set<string>();
  function visit(ent: EntityDef): void {
    if (visited.has(ent.name)) return;
    visited.add(ent.name);
    for (const fk of ent.foreignKeys) {
      const target = entityMap.get(fk.targetEntity);
      if (target) visit(target);
    }
    orderedEntities.push(ent);
  }
  for (const ent of ir.entities) visit(ent);

  for (const ent of orderedEntities) {
    lines.push(`CREATE TABLE IF NOT EXISTS ${ent.tableName} (`);
    const clauses: string[] = [];

    for (const f of ent.fields) {
      const colName = toSnakeCase(f.name);
      const sqlType = fieldToSqlType(f);
      const nullability = f.nullable ? "" : " NOT NULL";
      const pkClause = f.primaryKey ? " PRIMARY KEY" : "";
      clauses.push(`  ${colName} ${sqlType}${nullability}${pkClause}`);

      if (f.type.kind === "EnumRef") {
        const enumDef = enumMap.get(f.type.enumName)!;
        const vals = enumDef.values.map((v) => sqlLiteral(v)).join(", ");
        clauses.push(`  CONSTRAINT chk_${ent.tableName}_${colName}_enum CHECK (${colName} IN (${vals}))`);
      }
    }

    for (const uq of ent.uniqueKeys) {
      const cols = uq.columns.map(toSnakeCase).join(", ");
      clauses.push(`  CONSTRAINT ${uq.name} UNIQUE (${cols})`);
    }

    for (const fk of ent.foreignKeys) {
      const target = entityMap.get(fk.targetEntity)!;
      const cols = fk.columns.map(toSnakeCase).join(", ");
      const tcols = fk.targetColumns.map(toSnakeCase).join(", ");
      clauses.push(
        `  CONSTRAINT ${fk.name} FOREIGN KEY (${cols}) REFERENCES ${target.tableName} (${tcols})`
      );
    }

    // Row-level PostgresDDL invariants
    const ddlInvs = ir.invariants.filter(
      (i) => i.targetEntity === ent.name && i.enforceAt.includes("PostgresDDL")
    );
    for (const inv of ddlInvs) {
      const sqlExpr = exprToSqlCheck(inv.formula);
      if (sqlExpr) {
        clauses.push(`  CONSTRAINT chk_${ent.tableName}_${toSnakeCase(inv.name)} CHECK (${sqlExpr})`);
      }
    }

    lines.push(clauses.join(",\n"));
    lines.push(");");
    lines.push("");
  }

  // Mandatory Ulysses execution durability tables
  lines.push(`CREATE TABLE IF NOT EXISTS ulysses_audit_events (`);
  lines.push(`  audit_id UUID PRIMARY KEY,`);
  lines.push(`  domain_name TEXT NOT NULL,`);
  lines.push(`  command_name TEXT NOT NULL,`);
  lines.push(`  entity_name TEXT NOT NULL,`);
  lines.push(`  entity_id UUID NOT NULL,`);
  lines.push(`  actor_id UUID NOT NULL,`);
  lines.push(`  actor_role TEXT NOT NULL,`);
  lines.push(`  actor_org_id UUID NOT NULL,`);
  lines.push(`  outcome TEXT NOT NULL,`);
  lines.push(`  payload_hash TEXT NOT NULL,`);
  lines.push(`  before_state JSONB,`);
  lines.push(`  after_state JSONB,`);
  lines.push(`  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`);
  lines.push(`);`);
  lines.push("");

  lines.push(`CREATE TABLE IF NOT EXISTS ulysses_idempotency_receipts (`);
  lines.push(`  idempotency_key TEXT PRIMARY KEY,`);
  lines.push(`  command_name TEXT NOT NULL,`);
  lines.push(`  payload_hash TEXT NOT NULL,`);
  lines.push(`  outcome TEXT NOT NULL,`);
  lines.push(`  result_snapshot JSONB NOT NULL,`);
  lines.push(`  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`);
  lines.push(`);`);
  lines.push("");

  lines.push(`CREATE TABLE IF NOT EXISTS ulysses_schema_migrations (`);
  lines.push(`  sequence INTEGER PRIMARY KEY,`);
  lines.push(`  migration_id TEXT UNIQUE NOT NULL,`);
  lines.push(`  from_version TEXT NOT NULL,`);
  lines.push(`  to_version TEXT NOT NULL,`);
  lines.push(`  migration_digest TEXT NOT NULL,`);
  lines.push(`  applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`);
  lines.push(`);`);
  lines.push("");

  return lines.join("\n");
}

export function projectMigrationsSql(
  ir: NormalizedIR
): readonly { readonly id: string; readonly sql: string }[] {
  const entityMap = new Map(ir.entities.map((e) => [e.name, e]));

  return ir.migrations.map((mig) => {
    const lines: string[] = [];
    lines.push(`-- Migration ${mig.id} (${mig.fromVersion} -> ${mig.toVersion})`);
    lines.push(`-- Description: ${mig.description}`);
    lines.push(`BEGIN;`);

    for (const op of mig.operations) {
      const ent = entityMap.get(op.entity)!;
      switch (op.op) {
        case "addColumn": {
          const col = toSnakeCase(op.field.name);
          const typ = fieldToSqlType(op.field);
          lines.push(`ALTER TABLE ${ent.tableName} ADD COLUMN IF NOT EXISTS ${col} ${typ};`);
          break;
        }
        case "backfill": {
          const col = toSnakeCase(op.setField);
          lines.push(
            `UPDATE ${ent.tableName} SET ${col} = ${op.valueExprSql} WHERE ${op.whereSql};`
          );
          break;
        }
        case "addCheckConstraint": {
          lines.push(
            `ALTER TABLE ${ent.tableName} DROP CONSTRAINT IF EXISTS ${op.constraintName};`
          );
          lines.push(
            `ALTER TABLE ${ent.tableName} ADD CONSTRAINT ${op.constraintName} CHECK (${op.checkSql});`
          );
          break;
        }
      }
    }

    lines.push(
      `INSERT INTO ulysses_schema_migrations (sequence, migration_id, from_version, to_version, migration_digest)`
    );
    lines.push(
      `VALUES (${mig.sequence}, ${sqlLiteral(mig.id)}, ${sqlLiteral(mig.fromVersion)}, ${sqlLiteral(mig.toVersion)}, ${sqlLiteral(ir.sourceDigest)})`
    );
    lines.push(`ON CONFLICT (migration_id) DO NOTHING;`);
    lines.push(`COMMIT;`);
    return { id: mig.id, sql: lines.join("\n") };
  });
}
