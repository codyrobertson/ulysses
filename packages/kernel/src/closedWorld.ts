import {
  assertPureData,
  type CommandDef,
  type DomainSpec,
  type EntityDef,
  type EnumTypeDef,
  type Expr,
  type InvariantDef,
  type JourneyDef,
  type MigrationDef,
  type PolicyDef,
  type RelationDef,
} from "@ulysses/spec";
import { digestValue } from "./canonicalize.js";

export type ObligationKind =
  | "AlloySafety"
  | "AlloyNonVacuity"
  | "QuintSafety"
  | "QuintOutcomeReachability"
  | "PostgresDDLConstraint"
  | "EffectGuardAndTx"
  | "ConformanceReplay"
  | "QACommandMatrix"
  | "QAJourney"
  | "CodegenDeterminism"
  | "MigrationPrefixAndInvariant";

export interface Obligation {
  readonly id: string;
  readonly kind: ObligationKind;
  readonly subject: string;
  readonly description: string;
  readonly requiredForRelease: boolean;
}

export interface NormalizedIR {
  readonly kind: "NormalizedIR";
  readonly compilerVersion: "0.3.0";
  readonly domainName: string;
  readonly domainVersion: string;
  readonly sourceDigest: string;
  readonly enums: readonly EnumTypeDef[];
  readonly entities: readonly EntityDef[];
  readonly relations: readonly RelationDef[];
  readonly policies: readonly PolicyDef[];
  readonly commands: readonly CommandDef[];
  readonly invariants: readonly InvariantDef[];
  readonly journeys: readonly JourneyDef[];
  readonly migrations: readonly MigrationDef[];
  readonly obligations: readonly Obligation[];
}

const ALLOWED_EXPR_OPS = new Set([
  "lit",
  "target",
  "input",
  "actor",
  "entityVar",
  "eq",
  "neq",
  "gt",
  "gte",
  "lt",
  "lte",
  "add",
  "sub",
  "and",
  "or",
  "not",
  "implies",
  "iff",
  "inList",
  "isNull",
  "isNotNull",
  "existsRelated",
  "forallEntities",
  "existsEntity",
]);

export class ClosedWorldValidationError extends Error {
  constructor(readonly errors: readonly string[]) {
    super(`Closed-world validation failed (${errors.length} error(s)):\n- ${errors.join("\n- ")}`);
    this.name = "ClosedWorldValidationError";
  }
}

function validateExpr(
  expr: Expr,
  ctx: {
    path: string;
    entityMap: Map<string, EntityDef>;
    targetEntity?: EntityDef;
    command?: CommandDef;
    boundVars: Map<string, EntityDef>;
  },
  errors: string[]
): void {
  if (!expr || typeof expr !== "object" || !("op" in expr)) {
    errors.push(`${ctx.path}: invalid expression node.`);
    return;
  }
  if (!ALLOWED_EXPR_OPS.has(expr.op)) {
    errors.push(`${ctx.path}: closed-world rejection of unsupported expression op '${expr.op}'.`);
    return;
  }

  switch (expr.op) {
    case "lit":
      return;
    case "target": {
      if (!ctx.targetEntity) {
        errors.push(`${ctx.path}: 'target.${expr.field}' used without a targetEntity in scope.`);
        return;
      }
      if (!ctx.targetEntity.fields.some((f) => f.name === expr.field)) {
        errors.push(
          `${ctx.path}: unknown field '${expr.field}' on targetEntity '${ctx.targetEntity.name}'.`
        );
      }
      return;
    }
    case "input": {
      if (!ctx.command) {
        errors.push(`${ctx.path}: 'input.${expr.field}' used outside a command.`);
        return;
      }
      if (!ctx.command.inputs.some((f) => f.name === expr.field)) {
        errors.push(
          `${ctx.path}: unknown input '${expr.field}' on command '${ctx.command.name}'.`
        );
      }
      return;
    }
    case "actor":
      if (!["id", "role", "orgId"].includes(expr.field)) {
        errors.push(
          `${ctx.path}: closed-world rejection of unknown actor attribute '${expr.field}'. Allowed: id, role, orgId.`
        );
      }
      return;
    case "entityVar": {
      const bound = ctx.boundVars.get(expr.varName);
      if (!bound) {
        errors.push(`${ctx.path}: unbound quantifier variable '${expr.varName}'.`);
        return;
      }
      if (!bound.fields.some((f) => f.name === expr.field)) {
        errors.push(`${ctx.path}: unknown field '${expr.field}' on variable '${expr.varName}:${bound.name}'.`);
      }
      return;
    }
    case "eq":
    case "neq":
    case "gt":
    case "gte":
    case "lt":
    case "lte":
    case "add":
    case "sub":
    case "iff":
      validateExpr(expr.left, ctx, errors);
      validateExpr(expr.right, ctx, errors);
      return;
    case "and":
    case "or":
      expr.args.forEach((arg, idx) => validateExpr(arg, { ...ctx, path: `${ctx.path}.args[${idx}]` }, errors));
      return;
    case "not":
    case "isNull":
    case "isNotNull":
      validateExpr(expr.arg, ctx, errors);
      return;
    case "implies":
      validateExpr(expr.antecedent, ctx, errors);
      validateExpr(expr.consequent, ctx, errors);
      return;
    case "inList":
      validateExpr(expr.item, ctx, errors);
      return;
    case "existsRelated": {
      const relTarget = ctx.entityMap.get(expr.targetEntity);
      if (!relTarget) {
        errors.push(`${ctx.path}: existsRelated references unknown entity '${expr.targetEntity}'.`);
        return;
      }
      for (const b of expr.bindings) {
        if (!relTarget.fields.some((f) => f.name === b.targetField)) {
          errors.push(
            `${ctx.path}: existsRelated binding references unknown field '${b.targetField}' on '${relTarget.name}'.`
          );
        }
        validateExpr(b.value, ctx, errors);
      }
      return;
    }
    case "forallEntities":
    case "existsEntity": {
      const ent = ctx.entityMap.get(expr.entity);
      if (!ent) {
        errors.push(`${ctx.path}: quantifier references unknown entity '${expr.entity}'.`);
        return;
      }
      const nextBound = new Map(ctx.boundVars);
      nextBound.set(expr.varName, ent);
      validateExpr(expr.predicate, { ...ctx, boundVars: nextBound }, errors);
      return;
    }
  }
}

export function validateAndNormalize(rawSpec: DomainSpec): NormalizedIR {
  const errors: string[] = [];
  try {
    assertPureData(rawSpec, rawSpec?.name ?? "domain");
  } catch (err) {
    errors.push(err instanceof Error ? err.message : String(err));
    throw new ClosedWorldValidationError(errors);
  }

  if (rawSpec.kind !== "DomainSpec") {
    errors.push(`Expected DomainSpec, got '${String((rawSpec as { kind?: unknown }).kind)}'.`);
  }

  const enumMap = new Map<string, EnumTypeDef>();
  for (const en of rawSpec.enums) {
    if (enumMap.has(en.name)) {
      errors.push(`Duplicate enum '${en.name}'.`);
    }
    if (en.values.length === 0) {
      errors.push(`Enum '${en.name}' must have at least one value.`);
    }
    enumMap.set(en.name, en);
  }

  const entityMap = new Map<string, EntityDef>();
  for (const ent of rawSpec.entities) {
    if (entityMap.has(ent.name)) {
      errors.push(`Duplicate entity '${ent.name}'.`);
    }
    const pks = ent.fields.filter((f) => f.primaryKey);
    if (pks.length !== 1) {
      errors.push(`Entity '${ent.name}' must have exactly 1 primaryKey field, found ${pks.length}.`);
    }
    for (const f of ent.fields) {
      if (f.type.kind === "EnumRef" && !enumMap.has(f.type.enumName)) {
        errors.push(`Entity '${ent.name}.${f.name}' references unknown enum '${f.type.enumName}'.`);
      }
    }
    entityMap.set(ent.name, ent);
  }

  for (const ent of rawSpec.entities) {
    for (const fk of ent.foreignKeys) {
      const target = entityMap.get(fk.targetEntity);
      if (!target) {
        errors.push(`Entity '${ent.name}' FK '${fk.name}' references unknown target entity '${fk.targetEntity}'.`);
        continue;
      }
      if (fk.columns.length !== fk.targetColumns.length || fk.columns.length === 0) {
        errors.push(`Entity '${ent.name}' FK '${fk.name}' column count mismatch.`);
      }
      for (const col of fk.columns) {
        if (!ent.fields.some((f) => f.name === col)) {
          errors.push(`Entity '${ent.name}' FK '${fk.name}' references unknown column '${col}'.`);
        }
      }
      for (const tcol of fk.targetColumns) {
        if (!target.fields.some((f) => f.name === tcol)) {
          errors.push(`Entity '${ent.name}' FK '${fk.name}' references unknown target column '${tcol}' on '${target.name}'.`);
        }
      }
    }
  }

  for (const rel of rawSpec.relations) {
    if (!entityMap.has(rel.fromEntity)) {
      errors.push(`Relation '${rel.name}' references unknown fromEntity '${rel.fromEntity}'.`);
    }
    if (!entityMap.has(rel.toEntity)) {
      errors.push(`Relation '${rel.name}' references unknown toEntity '${rel.toEntity}'.`);
    }
    if (rel.throughEntity && !entityMap.has(rel.throughEntity)) {
      errors.push(`Relation '${rel.name}' references unknown throughEntity '${rel.throughEntity}'.`);
    }
  }

  const commandMap = new Map<string, CommandDef>();
  for (const cmd of rawSpec.commands) {
    if (commandMap.has(cmd.name)) {
      errors.push(`Duplicate command '${cmd.name}'.`);
    }
    const target = entityMap.get(cmd.targetEntity);
    if (!target) {
      errors.push(`Command '${cmd.name}' targets unknown entity '${cmd.targetEntity}'.`);
      continue;
    }
    if (cmd.mode === "mutate") {
      const idInput = cmd.targetIdInput ?? "id";
      if (!cmd.inputs.some((i) => i.name === idInput)) {
        errors.push(`Mutating command '${cmd.name}' must declare targetIdInput '${idInput}'.`);
      }
      if (cmd.versionChecked && !cmd.inputs.some((i) => i.name === "expectedVersion")) {
        errors.push(`Version-checked command '${cmd.name}' must declare input 'expectedVersion'.`);
      }
    }
    validateExpr(
      cmd.authorize,
      { path: `command.${cmd.name}.authorize`, entityMap, targetEntity: target, command: cmd, boundVars: new Map() },
      errors
    );
    cmd.preconditions.forEach((p, idx) =>
      validateExpr(
        p.guard,
        {
          path: `command.${cmd.name}.preconditions[${idx}](${p.name})`,
          entityMap,
          targetEntity: target,
          command: cmd,
          boundVars: new Map(),
        },
        errors
      )
    );
    for (const eff of cmd.effects) {
      if (!target.fields.some((f) => f.name === eff.field)) {
        errors.push(`Command '${cmd.name}' effect sets unknown field '${eff.field}' on '${target.name}'.`);
      }
      validateExpr(
        eff.value,
        { path: `command.${cmd.name}.effects(${eff.field})`, entityMap, targetEntity: target, command: cmd, boundVars: new Map() },
        errors
      );
    }
    commandMap.set(cmd.name, cmd);
  }

  const invNames = new Set<string>();
  for (const inv of rawSpec.invariants) {
    if (invNames.has(inv.name)) {
      errors.push(`Duplicate invariant '${inv.name}'.`);
    }
    invNames.add(inv.name);
    const target = entityMap.get(inv.targetEntity);
    if (!target) {
      errors.push(`Invariant '${inv.name}' targets unknown entity '${inv.targetEntity}'.`);
      continue;
    }
    if (inv.verifyIn.length === 0) {
      errors.push(`Invariant '${inv.name}' has no verification locus (must include Alloy and/or Quint).`);
    }
    if (inv.enforceAt.length === 0) {
      errors.push(`Invariant '${inv.name}' has no concrete enforcement locus.`);
    }
    validateExpr(
      inv.formula,
      { path: `invariant.${inv.name}`, entityMap, targetEntity: target, boundVars: new Map() },
      errors
    );
  }

  for (const j of rawSpec.journeys) {
    for (const step of j.steps) {
      if (!commandMap.has(step.command)) {
        errors.push(`Journey '${j.name}' step '${step.stepName}' invokes unknown command '${step.command}'.`);
      }
    }
  }

  const sortedMigrations = [...rawSpec.migrations].sort((a, b) => a.sequence - b.sequence);
  for (let i = 0; i < sortedMigrations.length; i++) {
    const mig = sortedMigrations[i]!;
    if (mig.sequence !== i + 1) {
      errors.push(`Migration '${mig.id}' has non-contiguous sequence ${mig.sequence} (expected ${i + 1}).`);
    }
    for (const op of mig.operations) {
      if (!entityMap.has(op.entity)) {
        errors.push(`Migration '${mig.id}' targets unknown entity '${op.entity}'.`);
      }
    }
    for (const invRef of mig.preservedInvariants) {
      if (!invNames.has(invRef)) {
        errors.push(`Migration '${mig.id}' references unknown invariant '${invRef}'.`);
      }
    }
  }

  if (errors.length > 0) {
    throw new ClosedWorldValidationError(errors);
  }

  const normalizedEnums = [...rawSpec.enums].sort((a, b) => a.name.localeCompare(b.name));
  const normalizedEntities = [...rawSpec.entities].sort((a, b) => a.name.localeCompare(b.name));
  const normalizedRelations = [...rawSpec.relations].sort((a, b) => a.name.localeCompare(b.name));
  const normalizedPolicies = [...rawSpec.policies].sort((a, b) => a.name.localeCompare(b.name));
  const normalizedCommands = [...rawSpec.commands].sort((a, b) => a.name.localeCompare(b.name));
  const normalizedInvariants = [...rawSpec.invariants].sort((a, b) => a.name.localeCompare(b.name));
  const normalizedJourneys = [...rawSpec.journeys].sort((a, b) => a.name.localeCompare(b.name));

  // Derive formal verification & enforcement obligations directly from NormalizedIR
  const obligations: Obligation[] = [];
  for (const inv of normalizedInvariants) {
    if (inv.verifyIn.includes("Alloy")) {
      obligations.push({
        id: `alloy:safety:${inv.name}`,
        kind: "AlloySafety",
        subject: inv.name,
        description: `Alloy assertion check for relational invariant '${inv.name}'`,
        requiredForRelease: true,
      });
    }
    if (inv.verifyIn.includes("Quint")) {
      obligations.push({
        id: `quint:safety:${inv.name}`,
        kind: "QuintSafety",
        subject: inv.name,
        description: `Quint temporal safety invariant '${inv.name}' across reachable states`,
        requiredForRelease: true,
      });
    }
    if (inv.enforceAt.includes("PostgresDDL")) {
      obligations.push({
        id: `pg:ddl:${inv.name}`,
        kind: "PostgresDDLConstraint",
        subject: inv.name,
        description: `PostgreSQL DDL constraint enforcement for '${inv.name}'`,
        requiredForRelease: true,
      });
    }
  }

  obligations.push({
    id: `alloy:nonvacuity:${rawSpec.name}`,
    kind: "AlloyNonVacuity",
    subject: rawSpec.name,
    description: `Alloy non-vacuity witness exists for '${rawSpec.name}'`,
    requiredForRelease: true,
  });

  for (const cmd of normalizedCommands) {
    obligations.push({
      id: `quint:reach:${cmd.name}`,
      kind: "QuintOutcomeReachability",
      subject: cmd.name,
      description: `Quint witness reachability for command '${cmd.name}'`,
      requiredForRelease: true,
    });
    obligations.push({
      id: `effect:contract:${cmd.name}`,
      kind: "EffectGuardAndTx",
      subject: cmd.name,
      description: `Effect contract & atomic transaction boundary for '${cmd.name}'`,
      requiredForRelease: true,
    });
    obligations.push({
      id: `qa:matrix:${cmd.name}`,
      kind: "QACommandMatrix",
      subject: cmd.name,
      description: `Synthesized outcome-precedence QA matrix for '${cmd.name}'`,
      requiredForRelease: true,
    });
  }

  for (const j of normalizedJourneys) {
    obligations.push({
      id: `qa:journey:${j.name}`,
      kind: "QAJourney",
      subject: j.name,
      description: `Executable multi-step QA journey '${j.name}'`,
      requiredForRelease: true,
    });
  }

  obligations.push({
    id: `conformance:replay:${rawSpec.name}`,
    kind: "ConformanceReplay",
    subject: rawSpec.name,
    description: `Commuting-square trace conformance replay against PostgreSQL + Effect runtime`,
    requiredForRelease: true,
  });

  obligations.push({
    id: `codegen:determinism:${rawSpec.name}`,
    kind: "CodegenDeterminism",
    subject: rawSpec.name,
    description: `Byte-deterministic compilation & translation validation for '${rawSpec.name}'`,
    requiredForRelease: true,
  });

  for (const mig of sortedMigrations) {
    obligations.push({
      id: `migration:prefix:${mig.id}`,
      kind: "MigrationPrefixAndInvariant",
      subject: mig.id,
      description: `Migration '${mig.id}' prefix integrity & post-migration invariant check`,
      requiredForRelease: true,
    });
  }

  const irCore = {
    kind: "NormalizedIR" as const,
    compilerVersion: "0.3.0" as const,
    domainName: rawSpec.name,
    domainVersion: rawSpec.domainVersion,
    enums: normalizedEnums,
    entities: normalizedEntities,
    relations: normalizedRelations,
    policies: normalizedPolicies,
    commands: normalizedCommands,
    invariants: normalizedInvariants,
    journeys: normalizedJourneys,
    migrations: sortedMigrations,
    obligations,
  };

  return {
    ...irCore,
    sourceDigest: digestValue(rawSpec),
  };
}
