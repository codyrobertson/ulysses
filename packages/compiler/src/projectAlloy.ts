import type { EntityDef, Expr, FieldDef } from "@ulysses/spec";
import type { NormalizedIR } from "@ulysses/kernel";

function fieldTypeToAlloySig(f: FieldDef): string {
  if (f.type.kind === "EnumRef") return f.type.enumName;
  switch (f.type.primitive) {
    case "UUID":
      return "UUID";
    case "String":
      return "StringVal";
    case "Integer":
      return "Int";
    case "Boolean":
      return "BoolVal";
    case "Timestamp":
      return "TimestampVal";
    case "Digest":
      return "DigestVal";
  }
}

function exprToAlloy(expr: Expr, selfVar: string, ent: EntityDef): string {
  switch (expr.op) {
    case "lit": {
      if (expr.value === null) return "none";
      if (typeof expr.value === "number") return String(expr.value);
      if (typeof expr.value === "boolean") return expr.value ? "BoolTrue" : "BoolFalse";
      return `Enum_${String(expr.value)}`;
    }
    case "target":
      return `${selfVar}.${expr.field}`;
    case "entityVar":
      return `${expr.varName}.${expr.field}`;
    case "eq":
      return `(${exprToAlloy(expr.left, selfVar, ent)} = ${exprToAlloy(expr.right, selfVar, ent)})`;
    case "neq":
      return `(${exprToAlloy(expr.left, selfVar, ent)} != ${exprToAlloy(expr.right, selfVar, ent)})`;
    case "gt":
      return `(${exprToAlloy(expr.left, selfVar, ent)} > ${exprToAlloy(expr.right, selfVar, ent)})`;
    case "gte":
      return `(${exprToAlloy(expr.left, selfVar, ent)} >= ${exprToAlloy(expr.right, selfVar, ent)})`;
    case "lt":
      return `(${exprToAlloy(expr.left, selfVar, ent)} < ${exprToAlloy(expr.right, selfVar, ent)})`;
    case "lte":
      return `(${exprToAlloy(expr.left, selfVar, ent)} <= ${exprToAlloy(expr.right, selfVar, ent)})`;
    case "and":
      return `(${expr.args.map((a) => exprToAlloy(a, selfVar, ent)).join(" and ")})`;
    case "or":
      return `(${expr.args.map((a) => exprToAlloy(a, selfVar, ent)).join(" or ")})`;
    case "not":
      return `(not ${exprToAlloy(expr.arg, selfVar, ent)})`;
    case "implies":
      return `(${exprToAlloy(expr.antecedent, selfVar, ent)} implies ${exprToAlloy(expr.consequent, selfVar, ent)})`;
    case "iff":
      return `(${exprToAlloy(expr.left, selfVar, ent)} iff ${exprToAlloy(expr.right, selfVar, ent)})`;
    case "isNull":
      return `(no ${exprToAlloy(expr.arg, selfVar, ent)})`;
    case "isNotNull":
      return `(some ${exprToAlloy(expr.arg, selfVar, ent)})`;
    case "existsRelated": {
      const varName = `rel_${expr.targetEntity.toLowerCase()}`;
      const clauses = expr.bindings
        .map((b) => `${varName}.${b.targetField} = ${exprToAlloy(b.value, selfVar, ent)}`)
        .join(" and ");
      return `(some ${varName}: ${expr.targetEntity} | ${clauses})`;
    }
    case "forallEntities":
      return `(all ${expr.varName}: ${expr.entity} | ${exprToAlloy(expr.predicate, expr.varName, ent)})`;
    case "existsEntity":
      return `(some ${expr.varName}: ${expr.entity} | ${exprToAlloy(expr.predicate, expr.varName, ent)})`;
    default:
      return "some univ";
  }
}

export function projectAlloy(ir: NormalizedIR): string {
  const lines: string[] = [];
  lines.push(`// Generated deterministically by @ulysses/compiler v${ir.compilerVersion}`);
  lines.push(`// Domain: ${ir.domainName} v${ir.domainVersion}`);
  lines.push(`// SourceDigest: ${ir.sourceDigest}`);
  lines.push(`module ${ir.domainName}`);
  lines.push("");
  lines.push("sig UUID {}");
  lines.push("sig StringVal {}");
  lines.push("sig TimestampVal {}");
  lines.push("sig DigestVal {}");
  lines.push("abstract sig BoolVal {}");
  lines.push("one sig BoolTrue, BoolFalse extends BoolVal {}");
  lines.push("");

  for (const en of ir.enums) {
    lines.push(`abstract sig ${en.name} {}`);
    lines.push(`one sig ${en.values.map((v) => `Enum_${v}`).join(", ")} extends ${en.name} {}`);
    lines.push("");
  }

  const entityMap = new Map(ir.entities.map((e) => [e.name, e]));

  for (const ent of ir.entities) {
    lines.push(`sig ${ent.name} {`);
    const fieldLines = ent.fields.map((f) => {
      const mult = f.nullable ? "lone" : "one";
      return `  ${f.name}: ${mult} ${fieldTypeToAlloySig(f)}`;
    });
    lines.push(fieldLines.join(",\n"));
    lines.push("}");
    lines.push("");
  }

  // Primary keys and unique keys as structural facts
  for (const ent of ir.entities) {
    const pk = ent.fields.find((f) => f.primaryKey);
    if (pk) {
      lines.push(`fact PK_${ent.name} {`);
      lines.push(`  all disj a, b: ${ent.name} | a.${pk.name} != b.${pk.name}`);
      lines.push("}");
      lines.push("");
    }
    for (const uq of ent.uniqueKeys) {
      const eqs = uq.columns.map((c) => `a.${c} = b.${c}`).join(" and ");
      lines.push(`fact UQ_${uq.name} {`);
      lines.push(`  all disj a, b: ${ent.name} | not (${eqs})`);
      lines.push("}");
      lines.push("");
    }
    for (const fk of ent.foreignKeys) {
      const target = entityMap.get(fk.targetEntity)!;
      const conds = fk.columns
        .map((c, idx) => `t.${fk.targetColumns[idx]} = e.${c}`)
        .join(" and ");
      lines.push(`fact FK_${fk.name} {`);
      lines.push(`  all e: ${ent.name} | some t: ${target.name} | ${conds}`);
      lines.push("}");
      lines.push("");
    }
  }

  // Alloy assertions for invariants verified in Alloy
  const alloyInvs = ir.invariants.filter((inv) => inv.verifyIn.includes("Alloy"));
  for (const inv of alloyInvs) {
    const ent = entityMap.get(inv.targetEntity)!;
    const body =
      inv.formula.op === "forallEntities" || inv.formula.op === "existsEntity"
        ? exprToAlloy(inv.formula, "x", ent)
        : `all x: ${ent.name} | ${exprToAlloy(inv.formula, "x", ent)}`;
    lines.push(`assert ${inv.name} {`);
    lines.push(`  ${body}`);
    lines.push("}");
    lines.push(`check ${inv.name} for 5`);
    lines.push("");
  }

  // Non-vacuity witness check: prove every entity can be simultaneously populated
  lines.push("pred NonVacuityWitness {");
  for (const ent of ir.entities) {
    lines.push(`  some ${ent.name}`);
  }
  lines.push("}");
  lines.push("run NonVacuityWitness for 4");
  lines.push("");

  return lines.join("\n");
}
