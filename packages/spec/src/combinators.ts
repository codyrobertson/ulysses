import type {
  CommandDef,
  CommandEffectDef,
  CommandOutcome,
  CompositeForeignKeyDef,
  DomainSpec,
  EntityDef,
  EnumTypeDef,
  Expr,
  FieldDef,
  FieldType,
  InvariantCategory,
  InvariantDef,
  EnforcementLocus,
  JourneyDef,
  JourneyStepDef,
  LiteralValue,
  MigrationDef,
  MigrationOp,
  PolicyDef,
  PrimitiveType,
  RelationCardinality,
  RelationDef,
  UniqueKeyDef,
  VerificationLocus,
} from "./ast.js";

/**
 * Pure TypeScript combinators for building closed-world Ulysses domain specifications.
 * Any executable JS function/closure passed into a spec throws immediately so that
 * purity and static compilability hold by construction.
 */

export function assertPureData(value: unknown, path = "spec"): void {
  if (typeof value === "function") {
    throw new Error(
      `Closed-world purity violation at ${path}: functions/closures are forbidden in Ulysses specifications.`
    );
  }
  if (typeof value === "symbol" || typeof value === "bigint") {
    throw new Error(
      `Closed-world purity violation at ${path}: unsupported runtime primitive ${typeof value}.`
    );
  }
  if (value !== null && typeof value === "object") {
    if (Array.isArray(value)) {
      value.forEach((item, idx) => assertPureData(item, `${path}[${idx}]`));
    } else {
      for (const [k, v] of Object.entries(value)) {
        assertPureData(v, `${path}.${k}`);
      }
    }
  }
}

function deepFreeze<T>(obj: T): T {
  if (obj !== null && typeof obj === "object") {
    Object.freeze(obj);
    for (const value of Object.values(obj as Record<string, unknown>)) {
      deepFreeze(value);
    }
  }
  return obj;
}

export const t = {
  uuid: (): FieldType => ({ kind: "Primitive", primitive: "UUID" }),
  string: (): FieldType => ({ kind: "Primitive", primitive: "String" }),
  int: (): FieldType => ({ kind: "Primitive", primitive: "Integer" }),
  bool: (): FieldType => ({ kind: "Primitive", primitive: "Boolean" }),
  timestamp: (): FieldType => ({ kind: "Primitive", primitive: "Timestamp" }),
  digest: (): FieldType => ({ kind: "Primitive", primitive: "Digest" }),
  primitive: (primitive: PrimitiveType): FieldType => ({ kind: "Primitive", primitive }),
  enumRef: (enumName: string): FieldType => ({ kind: "EnumRef", enumName }),
} as const;

export function field(
  name: string,
  type: FieldType,
  opts: Omit<FieldDef, "name" | "type"> = {}
): FieldDef {
  return { name, type, ...opts };
}

export function enumType(name: string, values: readonly string[]): EnumTypeDef {
  return { kind: "Enum", name, values: [...values] };
}

export function entity(config: {
  name: string;
  tableName: string;
  fields: readonly FieldDef[];
  uniqueKeys?: readonly UniqueKeyDef[];
  foreignKeys?: readonly CompositeForeignKeyDef[];
  singleton?: boolean;
}): EntityDef {
  return {
    kind: "Entity",
    name: config.name,
    tableName: config.tableName,
    fields: [...config.fields],
    uniqueKeys: config.uniqueKeys ? [...config.uniqueKeys] : [],
    foreignKeys: config.foreignKeys ? [...config.foreignKeys] : [],
    singleton: config.singleton ?? false,
  };
}

export function relation(config: {
  name: string;
  fromEntity: string;
  toEntity: string;
  throughEntity?: string;
  cardinality: RelationCardinality;
  mapping: readonly { readonly fromField: string; readonly toField: string }[];
}): RelationDef {
  return {
    kind: "Relation",
    ...config,
  };
}

export const e = {
  lit: (value: LiteralValue): Expr => ({ op: "lit", value }),
  target: (fieldName: string): Expr => ({ op: "target", field: fieldName }),
  input: (fieldName: string): Expr => ({ op: "input", field: fieldName }),
  actor: (fieldName: string): Expr => ({ op: "actor", field: fieldName }),
  varField: (varName: string, fieldName: string): Expr => ({
    op: "entityVar",
    varName,
    field: fieldName,
  }),
  eq: (left: Expr, right: Expr): Expr => ({ op: "eq", left, right }),
  neq: (left: Expr, right: Expr): Expr => ({ op: "neq", left, right }),
  gt: (left: Expr, right: Expr): Expr => ({ op: "gt", left, right }),
  gte: (left: Expr, right: Expr): Expr => ({ op: "gte", left, right }),
  lt: (left: Expr, right: Expr): Expr => ({ op: "lt", left, right }),
  lte: (left: Expr, right: Expr): Expr => ({ op: "lte", left, right }),
  add: (left: Expr, right: Expr): Expr => ({ op: "add", left, right }),
  sub: (left: Expr, right: Expr): Expr => ({ op: "sub", left, right }),
  and: (...args: Expr[]): Expr => ({ op: "and", args }),
  or: (...args: Expr[]): Expr => ({ op: "or", args }),
  not: (arg: Expr): Expr => ({ op: "not", arg }),
  implies: (antecedent: Expr, consequent: Expr): Expr => ({
    op: "implies",
    antecedent,
    consequent,
  }),
  iff: (left: Expr, right: Expr): Expr => ({ op: "iff", left, right }),
  inList: (item: Expr, values: readonly LiteralValue[]): Expr => ({
    op: "inList",
    item,
    values: [...values],
  }),
  isNull: (arg: Expr): Expr => ({ op: "isNull", arg }),
  isNotNull: (arg: Expr): Expr => ({ op: "isNotNull", arg }),
  existsRelated: (
    targetEntity: string,
    bindings: readonly { readonly targetField: string; readonly value: Expr }[]
  ): Expr => ({
    op: "existsRelated",
    targetEntity,
    bindings: [...bindings],
  }),
  forallEntities: (entityName: string, varName: string, predicate: Expr): Expr => ({
    op: "forallEntities",
    entity: entityName,
    varName,
    predicate,
  }),
  existsEntity: (entityName: string, varName: string, predicate: Expr): Expr => ({
    op: "existsEntity",
    entity: entityName,
    varName,
    predicate,
  }),
} as const;

export function command(config: {
  name: string;
  mode: "create" | "mutate";
  targetEntity: string;
  targetIdInput?: string;
  inputs: readonly FieldDef[];
  authorize: Expr;
  idempotent?: boolean;
  versionChecked?: boolean;
  lifecycle?: {
    readonly statusField: string;
    readonly allowedFrom: readonly string[];
    readonly toStatus: string;
  };
  preconditions?: readonly { readonly name: string; readonly guard: Expr }[];
  effects: readonly CommandEffectDef[];
}): CommandDef {
  return {
    kind: "Command",
    name: config.name,
    mode: config.mode,
    targetEntity: config.targetEntity,
    targetIdInput: config.targetIdInput,
    inputs: [...config.inputs],
    authorize: config.authorize,
    idempotent: config.idempotent ?? true,
    versionChecked: config.versionChecked ?? config.mode === "mutate",
    lifecycle: config.lifecycle,
    preconditions: config.preconditions ? [...config.preconditions] : [],
    effects: [...config.effects],
  };
}

export function invariant(config: {
  name: string;
  description: string;
  category: InvariantCategory;
  targetEntity: string;
  formula: Expr;
  verifyIn: readonly VerificationLocus[];
  enforceAt: readonly EnforcementLocus[];
  terminalStates?: readonly string[];
  monotonicField?: string;
}): InvariantDef {
  return {
    kind: "Invariant",
    ...config,
    verifyIn: [...config.verifyIn],
    enforceAt: [...config.enforceAt],
  };
}

export function policy(config: {
  name: string;
  description: string;
  allowedRoles: readonly string[];
  tenantScoped: boolean;
}): PolicyDef {
  return {
    kind: "Policy",
    ...config,
    allowedRoles: [...config.allowedRoles],
  };
}

export function journeyStep(
  stepName: string,
  config: {
    actorId: string;
    actorRole: string;
    actorOrgId: string;
    command: string;
    idempotencyKey: string;
    input: Record<string, LiteralValue>;
    expectedOutcome: CommandOutcome;
  }
): JourneyStepDef {
  return { stepName, ...config };
}

export function journey(config: {
  name: string;
  description: string;
  tags: JourneyDef["tags"];
  steps: readonly JourneyStepDef[];
}): JourneyDef {
  return {
    kind: "Journey",
    ...config,
    tags: [...config.tags],
    steps: [...config.steps],
  };
}

export function migration(config: {
  id: string;
  sequence: number;
  fromVersion: string;
  toVersion: string;
  description: string;
  operations: readonly MigrationOp[];
  preservedInvariants: readonly string[];
}): MigrationDef {
  return {
    kind: "Migration",
    ...config,
    operations: [...config.operations],
    preservedInvariants: [...config.preservedInvariants],
  };
}

export function defineDomain(config: {
  name: string;
  domainVersion: string;
  description: string;
  enums?: readonly EnumTypeDef[];
  entities: readonly EntityDef[];
  relations?: readonly RelationDef[];
  policies?: readonly PolicyDef[];
  commands: readonly CommandDef[];
  invariants: readonly InvariantDef[];
  journeys?: readonly JourneyDef[];
  migrations?: readonly MigrationDef[];
}): DomainSpec {
  const spec: DomainSpec = {
    kind: "DomainSpec",
    specVersion: "0.3.0",
    name: config.name,
    domainVersion: config.domainVersion,
    description: config.description,
    enums: config.enums ? [...config.enums] : [],
    entities: [...config.entities],
    relations: config.relations ? [...config.relations] : [],
    policies: config.policies ? [...config.policies] : [],
    commands: [...config.commands],
    invariants: [...config.invariants],
    journeys: config.journeys ? [...config.journeys] : [],
    migrations: config.migrations ? [...config.migrations] : [],
  };
  assertPureData(spec, config.name);
  return deepFreeze(spec);
}
