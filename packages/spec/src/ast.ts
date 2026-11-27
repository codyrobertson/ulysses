/**
 * @ulysses/spec — Closed-world pure algebraic AST types.
 * Zero I/O, zero executable closures: every construct is purely data.
 */

export type PrimitiveType =
  | "UUID"
  | "String"
  | "Integer"
  | "Boolean"
  | "Timestamp"
  | "Digest";

export interface EnumTypeDef {
  readonly kind: "Enum";
  readonly name: string;
  readonly values: readonly string[];
}

export type FieldType =
  | { readonly kind: "Primitive"; readonly primitive: PrimitiveType }
  | { readonly kind: "EnumRef"; readonly enumName: string };

export interface FieldDef {
  readonly name: string;
  readonly type: FieldType;
  readonly nullable?: boolean;
  readonly primaryKey?: boolean;
  readonly isVersion?: boolean;
  readonly isStatus?: boolean;
  readonly isTenantKey?: boolean;
  readonly isActorRef?: boolean;
}

export interface CompositeForeignKeyDef {
  readonly name: string;
  readonly columns: readonly string[];
  readonly targetEntity: string;
  readonly targetColumns: readonly string[];
  readonly invariantRef: string;
}

export interface UniqueKeyDef {
  readonly name: string;
  readonly columns: readonly string[];
}

export interface EntityDef {
  readonly kind: "Entity";
  readonly name: string;
  readonly tableName: string;
  readonly fields: readonly FieldDef[];
  readonly uniqueKeys: readonly UniqueKeyDef[];
  readonly foreignKeys: readonly CompositeForeignKeyDef[];
  readonly singleton?: boolean;
}

export type RelationCardinality = "one-to-one" | "one-to-many" | "many-to-many" | "composite-membership";

export interface RelationDef {
  readonly kind: "Relation";
  readonly name: string;
  readonly fromEntity: string;
  readonly toEntity: string;
  readonly throughEntity?: string;
  readonly cardinality: RelationCardinality;
  readonly mapping: readonly { readonly fromField: string; readonly toField: string }[];
}

export type LiteralValue = string | number | boolean | null;

export type Expr =
  | { readonly op: "lit"; readonly value: LiteralValue }
  | { readonly op: "target"; readonly field: string }
  | { readonly op: "input"; readonly field: string }
  | { readonly op: "actor"; readonly field: string }
  | { readonly op: "entityVar"; readonly varName: string; readonly field: string }
  | { readonly op: "eq"; readonly left: Expr; readonly right: Expr }
  | { readonly op: "neq"; readonly left: Expr; readonly right: Expr }
  | { readonly op: "gt"; readonly left: Expr; readonly right: Expr }
  | { readonly op: "gte"; readonly left: Expr; readonly right: Expr }
  | { readonly op: "lt"; readonly left: Expr; readonly right: Expr }
  | { readonly op: "lte"; readonly left: Expr; readonly right: Expr }
  | { readonly op: "add"; readonly left: Expr; readonly right: Expr }
  | { readonly op: "sub"; readonly left: Expr; readonly right: Expr }
  | { readonly op: "and"; readonly args: readonly Expr[] }
  | { readonly op: "or"; readonly args: readonly Expr[] }
  | { readonly op: "not"; readonly arg: Expr }
  | { readonly op: "implies"; readonly antecedent: Expr; readonly consequent: Expr }
  | { readonly op: "iff"; readonly left: Expr; readonly right: Expr }
  | { readonly op: "inList"; readonly item: Expr; readonly values: readonly LiteralValue[] }
  | { readonly op: "isNull"; readonly arg: Expr }
  | { readonly op: "isNotNull"; readonly arg: Expr }
  | {
      readonly op: "existsRelated";
      readonly targetEntity: string;
      readonly bindings: readonly { readonly targetField: string; readonly value: Expr }[];
    }
  | {
      readonly op: "forallEntities";
      readonly entity: string;
      readonly varName: string;
      readonly predicate: Expr;
    }
  | {
      readonly op: "existsEntity";
      readonly entity: string;
      readonly varName: string;
      readonly predicate: Expr;
    }
  | {
      readonly op: "allRelatedSatisfy";
      readonly entity: string;
      readonly varName: string;
      readonly predicate: Expr;
    };

export type CommandOutcome =
  | "Unauthorized"
  | "IdempotencyConflict"
  | "IdempotencyReplay"
  | "NotFound"
  | "VersionConflict"
  | "InvalidTransition"
  | "ConstraintViolation"
  | "Committed";

export const CANONICAL_OUTCOME_PRECEDENCE: readonly CommandOutcome[] = [
  "Unauthorized",
  "IdempotencyConflict",
  "IdempotencyReplay",
  "NotFound",
  "VersionConflict",
  "InvalidTransition",
  "ConstraintViolation",
  "Committed",
] as const;

export interface CommandEffectDef {
  readonly field: string;
  readonly value: Expr;
}

export interface CommandDef {
  readonly kind: "Command";
  readonly name: string;
  readonly mode: "create" | "mutate";
  readonly targetEntity: string;
  readonly targetIdInput?: string;
  readonly inputs: readonly FieldDef[];
  readonly authorize: Expr;
  readonly idempotent: boolean;
  readonly versionChecked: boolean;
  readonly lifecycle?: {
    readonly statusField: string;
    readonly allowedFrom: readonly string[];
    readonly toStatus: string;
  };
  readonly preconditions: readonly {
    readonly name: string;
    readonly guard: Expr;
  }[];
  readonly effects: readonly CommandEffectDef[];
}

export type InvariantCategory =
  | "Relational"
  | "TenantIsolation"
  | "TemporalSafety"
  | "TemporalMonotonic"
  | "LifecycleTerminal"
  | "Provenance"
  | "MigrationEquivalence";

export type VerificationLocus = "Alloy" | "Quint";
export type EnforcementLocus =
  | "StaticType"
  | "PostgresDDL"
  | "EffectGuard"
  | "AtomicTransaction"
  | "MigrationRunner"
  | "ReleaseGate";

export interface InvariantDef {
  readonly kind: "Invariant";
  readonly name: string;
  readonly description: string;
  readonly category: InvariantCategory;
  readonly targetEntity: string;
  readonly formula: Expr;
  readonly verifyIn: readonly VerificationLocus[];
  readonly enforceAt: readonly EnforcementLocus[];
  readonly terminalStates?: readonly string[];
  readonly monotonicField?: string;
}

export interface PolicyDef {
  readonly kind: "Policy";
  readonly name: string;
  readonly description: string;
  readonly allowedRoles: readonly string[];
  readonly tenantScoped: boolean;
}

export interface JourneyStepDef {
  readonly stepName: string;
  readonly actorId: string;
  readonly actorRole: string;
  readonly actorOrgId: string;
  readonly command: string;
  readonly idempotencyKey: string;
  readonly input: Record<string, LiteralValue>;
  readonly expectedOutcome: CommandOutcome;
}

export interface JourneyDef {
  readonly kind: "Journey";
  readonly name: string;
  readonly description: string;
  readonly tags: readonly ("happy-path" | "adversarial" | "tenant-isolation" | "concurrency" | "idempotency" | "lifecycle" | "meta-release")[];
  readonly steps: readonly JourneyStepDef[];
}

export type MigrationOp =
  | {
      readonly op: "addColumn";
      readonly entity: string;
      readonly field: FieldDef;
      readonly defaultSql?: string;
    }
  | {
      readonly op: "backfill";
      readonly entity: string;
      readonly setField: string;
      readonly valueExprSql: string;
      readonly whereSql: string;
    }
  | {
      readonly op: "addCheckConstraint";
      readonly entity: string;
      readonly constraintName: string;
      readonly checkSql: string;
      readonly invariantRef: string;
    };

export interface MigrationDef {
  readonly kind: "Migration";
  readonly id: string;
  readonly sequence: number;
  readonly fromVersion: string;
  readonly toVersion: string;
  readonly description: string;
  readonly operations: readonly MigrationOp[];
  readonly preservedInvariants: readonly string[];
}

export interface DomainSpec {
  readonly kind: "DomainSpec";
  readonly specVersion: "0.3.0";
  readonly name: string;
  readonly domainVersion: string;
  readonly description: string;
  readonly enums: readonly EnumTypeDef[];
  readonly entities: readonly EntityDef[];
  readonly relations: readonly RelationDef[];
  readonly policies: readonly PolicyDef[];
  readonly commands: readonly CommandDef[];
  readonly invariants: readonly InvariantDef[];
  readonly journeys: readonly JourneyDef[];
  readonly migrations: readonly MigrationDef[];
}
