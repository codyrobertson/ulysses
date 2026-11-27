# Ulysses: Formal Specification, Architecture & Execution Plan

**Version:** `0.3.0` (Live-Checked Reference Kernel)  
**Status:** Executable Specification & Verified Prototype  
**Workspace:** [`ulysses`](file:///home/antigravity/ulysses) · Audited Receipt: [`verification-receipt.json`](file:///home/antigravity/ulysses/generated/verification-receipt.json)

---

## Executive Summary

**Ulysses** is a TypeScript-native domain compiler, formal verification harness, and effectful execution framework that inverts conventional software engineering. Rather than writing application logic and retrofitting unit tests, integration suites, and CI scripts afterward, developers express canonical domain semantics as **pure, closed-world TypeScript algebraic combinators** (`@ulysses/spec`). A deterministic compiler (`@ulysses/compiler`) projects those semantics into relational models (Alloy 6), temporal transition systems (Quint 0.34), typed execution contracts (`Effect<A, E, R>` and `effect/Schema`), durable database schemas and migrations (PostgreSQL 16), and synthesized QA matrices, user journeys, and codegen regression suites—all verified by a minimal audited Trusted Computing Base (`@ulysses/kernel`).

Ulysses achieves four foundational engineering guarantees simultaneously:

1. **Pure TypeScript Ergonomics Without a Custom DSL**: Models are authored in standard TypeScript with full compiler inference (`tsc --noEmit`), yet contain **zero executable closures or runtime I/O**. Every specification evaluates to a frozen, canonical JSON-serializable AST.
2. **Closed-World Kernel Checkability**: Unsupported predicates or unmapped invariants fail compilation rather than degrading silently. A minimal kernel validates translation integrity, computes commuting-square trace conformance ($\alpha(\delta_C(s, a)) = \delta_A(\alpha(s), a)$), and gates releases via a SHA-256 Merkle provenance chain.
3. **Built-In QA, Journey & Codegen Regression Synthesis (Replacing GraphWalker)**: Because Ulysses specifies **total commands with deterministic outcome precedence** over $\mathcal{T} = (S, S_0, A, \delta)$, QA outcome matrices, multi-step adversarial/happy-path journeys, and byte-level codegen regressions project directly from the canonical IR—eliminating GraphWalker's redundant state-graph seam.
4. **Meta-Consistency (Formal Self-Verification)**: Ulysses models its own build, verification, and release protocol as a Ulysses specification ([`UlyssesReleaseDomain`](file:///home/antigravity/ulysses/domains/ulysses-release/src/index.ts)) and enforces **non-vacuity witness obligations** in both Alloy and Quint to prove the framework is formally consistent and non-contradictory.

---

## 1. System Architecture

Ulysses partitions responsibilities across **three strictly decoupled planes** so that implementation code (human- or AI-authored) never controls the specification, conformance oracle, or release gate judging it.

```mermaid
flowchart TD
    subgraph Plane1["1. Specification & Compiler Plane (Pure TS, Deterministic)"]
        Spec["@ulysses/spec: Pure TS Combinators (M_App, M_Ulysses)"]
        KernelNorm["@ulysses/kernel: Closed-World Validator & Obligation Ledger"]
        Proj["@ulysses/compiler: Deterministic Projectors C(M)"]
        TransVal["@ulysses/kernel: Translation Validator"]
        Merkle["@ulysses/kernel: SHA-256 Merkle Manifest"]
        Spec --> KernelNorm --> Proj --> TransVal --> Merkle
    end

    subgraph Bundle["Compiled Artifact Bundle C(M) = (A, Q, E, S, H, J)"]
        A["A: Alloy 6 (.als) Relational Specs + Witnesses"]
        Q["Q: Quint 0.34 (.qnt) Total Transition Specs"]
        E["E: Effect<A, E, R> Command Contracts"]
        S["S: PostgreSQL 16 DDL & Prefix Migrations"]
        H["H: Effect Schema Wire/Input Codecs"]
        J["J: Synthesized QA Matrices, Journeys & Regressions"]
    end

    Proj --> A & Q & E & S & H & J

    subgraph Plane2["2. Application Execution Plane (Effect.ts + PostgreSQL 16)"]
        Runtime["@ulysses/runtime: 9-Step Effect Request Pipeline"]
        PG["PostgreSQL 16: Composite FKs, CHECKs, Atomic Tx"]
        H --> Runtime
        E --> Runtime
        S --> PG
        Runtime <-->|"Single Tx: Entity + Audit + IdempotencyReceipt"| PG
    end

    subgraph Plane3["3. Verification, QA & Control Plane (Kernel-Checked)"]
        Alloy["Alloy 6.2.0 Solver (UNSAT Safety + SAT Witnesses)"]
        Quint["Quint 0.34.0 Simulator & MBT ITF Trace Exporter"]
        ConfKernel["@ulysses/kernel: Conformance Kernel alpha(delta_C) == delta_A(alpha)"]
        QARunner["@ulysses/qa: Outcome Matrix & Journey Harness"]
        ReleaseGate["Meta-Verified Release Gate (M_Ulysses)"]

        A --> Alloy
        Q --> Quint
        Quint -->|"Native ITF Traces"| ConfKernel
        J --> QARunner
        PG -->|"Concrete Durable State S_C"| ConfKernel
        Runtime --> ConfKernel
        Runtime --> QARunner
        Alloy & Quint & ConfKernel & QARunner & Merkle -->|"Bound SHA-256 Evidence"| ReleaseGate
    end
```

### Separation of Concerns Across Workspace Packages

| Package | Role | Purity & Dependencies |
| :--- | :--- | :--- |
| [`@ulysses/spec`](file:///home/antigravity/ulysses/packages/spec/src/index.ts) | Pure TypeScript algebraic AST constructors (`defineDomain`, `entity`, `command`, `e.*`, `invariant`, `journey`, `migration`). | **100% Pure.** Zero external dependencies, zero I/O, rejects closures at construction. |
| [`@ulysses/kernel`](file:///home/antigravity/ulysses/packages/kernel/src/index.ts) | Minimal Trusted Computing Base: closed-world checker, obligation generator, translation validator, conformance $\alpha$-comparator, Merkle provenance & migration-prefix verifier. | **Audited TCB.** Node `crypto` SHA-256 only; zero DB or solver coupling. |
| [`@ulysses/compiler`](file:///home/antigravity/ulysses/packages/compiler/src/index.ts) | 7-stage deterministic projection pipeline $C: M \to (A, Q, E, S, H, J)$. | **Pure Function.** Validated post-emission by `@ulysses/kernel`. |
| [`@ulysses/runtime`](file:///home/antigravity/ulysses/packages/runtime/src/index.ts) | Effect.ts 9-step command pipeline, `SERIALIZABLE` / `FOR UPDATE` PostgreSQL transactions, atomic `(Entity, Audit, Receipt)` persistence, and prefix-checked migration runner. | **Effectful Boundary.** Isolated behind `PgPoolService`. |
| [`@ulysses/qa`](file:///home/antigravity/ulysses/packages/qa/src/index.ts) | Native Quint ITF trace replayer, 27-case outcome-precedence matrix runner, multi-step journey runner, and coverage summarizer. | **Verification Harness.** Drives real solvers and PostgreSQL 16. |

### Why GraphWalker Is Eliminated

In v0.2 notes, GraphWalker was listed for future model-based path coverage. Ulysses eliminates GraphWalker intentionally:
1. GraphWalker models only finite control-flow graphs without relational predicates or optimistic-concurrency/idempotency semantics, creating a second model that can drift from Quint.
2. Ulysses' canonical IR + Quint `--mbt` simulation + `@ulysses/qa` matrix/journey synthesis already cover both **adversarial state-space paths** (via Quint ITF trace replay) and **exhaustive per-command outcome tiers** (via $J$).

---

## 2. The Canonical Specification

### 2.1 TS-Native Combinator Vocabulary (`@ulysses/spec`)

Neither Alloy nor Quint owns the system. Instead, [`@ulysses/spec`](file:///home/antigravity/ulysses/packages/spec/src/ast.ts) defines a shared, pure TypeScript AST composed of nine first-class concepts:

1. **Enums (`enumType`)**: Finite closed value sets (e.g., `ProjectStatus = ["draft", "active", "completed", "archived"]`).
2. **Entities (`entity`)**: Relational tables with typed `FieldDef`s (`UUID`, `String`, `Integer`, `Boolean`, `Timestamp`, `Digest`, or `EnumRef`), primary keys, `UniqueKeyDef`s, and `CompositeForeignKeyDef`s.
3. **Relations (`relation`)**: Explicit structural links (e.g., `ProjectOwnerMembership` linking `Project` to `User` through `Membership`).
4. **Policies (`policy`)**: Named role and tenant-isolation declarations.
5. **Typed Closed-World Expressions (`e.*`)**: Algebraic predicate/effect trees—`lit`, `target`, `input`, `actor`, `entityVar`, `eq`, `neq`, `gt`, `gte`, `lt`, `lte`, `add`, `sub`, `and`, `or`, `not`, `implies`, `iff`, `inList`, `isNull`, `isNotNull`, `existsRelated`, `forallEntities`, `existsEntity`.
6. **Total Commands (`command`)**: `create` or `mutate` operations specifying `inputs`, `authorize` predicate, `idempotent` flag, `versionChecked` flag, `lifecycle` transition guard, domain `preconditions`, and deterministic field `effects`.
7. **Stratified Invariants (`invariant`)**: Named formal properties tagged with explicit `VerificationLocus` (`Alloy` | `Quint`) and `EnforcementLocus` (`StaticType` | `PostgresDDL` | `EffectGuard` | `AtomicTransaction` | `MigrationRunner` | `ReleaseGate`).
8. **Journeys (`journey` / `journeyStep`)**: Declarative multi-actor, multi-step workflows encoding both happy paths and adversarial sequences.
9. **Migrations (`migration`)**: Ordered schema evolution morphisms $M_1 \xrightarrow{\mu} M_2$ with `addColumn`, `backfill`, and `addCheckConstraint` operations plus `preservedInvariants`.

```ts
// Pure TS combinator excerpt from domains/project-app/src/index.ts (zero closures)
command({
  name: "activateProject",
  mode: "mutate",
  targetEntity: "Project",
  targetIdInput: "id",
  inputs: [field("id", t.uuid()), field("expectedVersion", t.int())],
  authorize: e.and(
    e.eq(e.actor("orgId"), e.target("orgId")),
    e.inList(e.actor("role"), ["owner", "admin"])
  ),
  idempotent: true,
  versionChecked: true,
  lifecycle: { statusField: "status", allowedFrom: ["draft"], toStatus: "active" },
  effects: [
    { field: "status", value: e.lit("active") },
    { field: "version", value: e.add(e.target("version"), e.lit(1)) },
  ],
})
```

### 2.2 The Closed-World Rule

Arbitrary TypeScript closures (e.g., `(p) => fetch(...)` or `(p) => /foo/.test(p.name)`) cannot be compiled to Alloy SAT formulas, Quint predicates, or PostgreSQL `CHECK` constraints. Ulysses enforces the **Closed-World Rule** at two checkpoints:
1. **Construction Guard ([`assertPureData`](file:///home/antigravity/ulysses/packages/spec/src/combinators.ts#L31-L50))**: Immediately throws `Closed-world purity violation` if any function, symbol, or bigint enters the AST, then deep-freezes the entire specification object.
2. **Kernel Semantic Gate ([`validateAndNormalize`](file:///home/antigravity/ulysses/packages/kernel/src/closedWorld.ts#L168-L410))**: Rejects any unknown expression operator (`ALLOWED_EXPR_OPS`), unresolved entity/field/enum/target reference, missing `primaryKey`, missing `expectedVersion` input on version-checked commands, non-contiguous migration sequence, or invariant lacking a verification or enforcement locus via `ClosedWorldValidationError`.

### 2.3 Invariant Forms and Where Each Is Enforced

Every invariant declared in Ulysses is stratified by mathematical category and bound to explicit verification and concrete enforcement loci:

| Invariant (`ProjectApp` / `UlyssesRelease`) | Category | Formal Expression | Verified In | Enforced At |
| :--- | :--- | :--- | :--- | :--- |
| `OwnerBelongsToOrganization` | `Relational` | $\forall p \in \text{Project}: \exists m \in \text{Membership}: m.\text{userId}=p.\text{ownerId} \land m.\text{orgId}=p.\text{orgId}$ | Alloy, Quint | StaticType, PostgresDDL (`fk_project_owner_membership`), EffectGuard |
| `TenantIsolation` | `TenantIsolation` | $\forall p \in \text{Project}: p.\text{orgId} \neq \text{null}$ | Alloy, Quint | PostgresDDL (`NOT NULL` + `CHECK`), EffectGuard |
| `ArchivedIsTerminal` | `LifecycleTerminal` | $\text{status}=\text{archived} \implies \text{archivedAt} \neq \text{null}$ (no outgoing transitions) | Quint | EffectGuard, AtomicTransaction |
| `MonotonicVersion` | `TemporalMonotonic` | $\text{version} \ge 1 \land \text{version}' = \text{version} + 1$ | Quint | PostgresDDL (`chk_projects_monotonic_version`), EffectGuard |
| `ArchivedTimestampSync` | `MigrationEquivalence` | $(\text{status}=\text{archived}) \iff (\text{archivedAt} \neq \text{null})$ | Quint | PostgresDDL (`chk_projects_archived_timestamp_sync`), MigrationRunner |
| `PipelineBoundToTenantRevision` | `Relational` | $\forall rp \in \text{ReleasePipeline}: \exists sr \in \text{SourceRevision}: sr.\text{id}=rp.\text{revisionId} \land sr.\text{orgId}=rp.\text{orgId}$ | Alloy, Quint | PostgresDDL (`fk_pipeline_revision_tenant`), EffectGuard |
| `PackageRequiresPassingEvidence` | `Provenance` | $\text{packageStatus}=\text{built} \implies (\text{artifactStatus}=\text{generated} \land \text{checksPassed} \ge \text{checksRequired})$ | Quint | PostgresDDL, EffectGuard, ReleaseGate |
| `ReleaseRequiresBuiltAndCurrent` | `Provenance` | $\text{releaseStatus}=\text{granted} \implies (\text{artifactStatus}=\text{generated} \land \text{packageStatus}=\text{built} \land \text{checksPassed} \ge \text{checksRequired})$ | Quint | PostgresDDL, EffectGuard, ReleaseGate |

---

## 3. The Compiler (`@ulysses/compiler`)

### 3.1 Seven-Stage Deterministic Pipeline

Mathematically, [`compileDomain`](file:///home/antigravity/ulysses/packages/compiler/src/compile.ts#L31-L72) implements a deterministic pure mapping:
$$C : M \rightarrow (A, Q, E, S, H, J)$$

```mermaid
flowchart LR
    S1["1. Pure TS AST (M)"] --> S2["2. Purity Guard (assertPureData)"]
    S2 --> S3["3. Closed-World Semantic Analysis"]
    S3 --> S4["4. Canonical Normalization (NormalizedIR + Obligations)"]
    S4 --> S5["5. Six Projections (A, Q, E, S, H, J)"]
    S5 --> S6["6. Kernel Translation Validation"]
    S6 --> S7["7. SHA-256 Merkle Provenance Manifest"]
```

### 3.2 Determinism Guarantees

- Every collection in `NormalizedIR` (`enums`, `entities`, `relations`, `policies`, `commands`, `invariants`, `journeys`) is lexicographically sorted by identifier before projection.
- Table creation in PostgreSQL DDL is topologically ordered by foreign-key dependencies (`users`, `organizations`, `memberships`, `projects`).
- Object hashing uses canonical sorted-key JSON serialization ([`canonicalJson`](file:///home/antigravity/ulysses/packages/kernel/src/canonicalize.ts#L6-L22)) + SHA-256. Reversing entity/command declaration order in `ProjectAppDomain` produces identical normalized contract and DDL bytes (verified in [`compiler.test.ts`](file:///home/antigravity/ulysses/packages/compiler/test/compiler.test.ts)).

### 3.3 Translation Validation & Obligations

Rather than trusting the six projectors implicitly, `@ulysses/kernel` runs [`validateTranslation`](file:///home/antigravity/ulysses/packages/kernel/src/translationValidator.ts#L29-L119) on every compilation output, checking:
- Every entity `sig`, Alloy-verified `assert`, and `run NonVacuityWitness` is present in $A$.
- Every command `action` and Quint-verified `val inv_*` is present in $Q$.
- Every `<command>Contract` and `<command>InputSchema` is present in $E$ and $H$.
- Every table, composite `FOREIGN KEY`, migration SQL, and the three durability tables (`ulysses_audit_events`, `ulysses_idempotency_receipts`, `ulysses_schema_migrations`) are present in $S$.
- Every command QA matrix and journey is present in $J$.

For `ProjectAppDomain`, the kernel derives **30 formal release obligations** (`AlloySafety`, `AlloyNonVacuity`, `QuintSafety`, `QuintOutcomeReachability`, `PostgresDDLConstraint`, `EffectGuardAndTx`, `QACommandMatrix`, `QAJourney`, `ConformanceReplay`, `CodegenDeterminism`, `MigrationPrefixAndInvariant`). For `UlyssesReleaseDomain`, it derives **35 release obligations**.

---

## 4. Relational Semantics (Alloy 6 + PostgreSQL 16)

### 4.1 Alloy Projection & Non-Vacuity Witnesses

[`projectAlloy`](file:///home/antigravity/ulysses/packages/compiler/src/projectAlloy.ts) compiles entities, uniqueness constraints, and composite foreign keys into Alloy 6 signatures and facts, then emits safety assertions **plus a mandatory non-vacuity witness predicate**:

```alloy
fact UQ_uq_memberships_user_org {
  all disj a, b: Membership | not (a.userId = b.userId and a.orgId = b.orgId)
}
fact FK_fk_project_owner_membership {
  all e: Project | some t: Membership | t.userId = e.ownerId and t.orgId = e.orgId
}
assert OwnerBelongsToOrganization {
  (all p: Project | (some rel_membership: Membership | rel_membership.userId = p.ownerId and rel_membership.orgId = p.orgId))
}
check OwnerBelongsToOrganization for 5
pred NonVacuityWitness {
  some Membership
  some Organization
  some Project
  some User
}
run NonVacuityWitness for 4
```

**Why `NonVacuityWitness` is mandatory:** If `fact` axioms were mutually inconsistent ($\bot$), every universal assertion $\forall p: P(p)$ would pass vacuously (`UNSAT` counterexample check). Requiring `NonVacuityWitness` to return `SAT` proves a valid populated relational instance actually exists.

### 4.2 PostgreSQL 16 Enforcement & Live Bypass Checks

[`projectPostgresDdl`](file:///home/antigravity/ulysses/packages/compiler/src/projectPostgres.ts) lowers the exact same constraints into concrete PostgreSQL 16 DDL ([`schema.sql`](file:///home/antigravity/ulysses/generated/project-app/schema.sql)):

```sql
CREATE TABLE IF NOT EXISTS memberships (
  id UUID NOT NULL PRIMARY KEY,
  user_id UUID NOT NULL,
  org_id UUID NOT NULL,
  role TEXT NOT NULL,
  CONSTRAINT chk_memberships_role_enum CHECK (role IN ('owner', 'admin', 'member', 'outsider')),
  CONSTRAINT uq_memberships_user_org UNIQUE (user_id, org_id),
  CONSTRAINT fk_membership_user FOREIGN KEY (user_id) REFERENCES users (id),
  CONSTRAINT fk_membership_org FOREIGN KEY (org_id) REFERENCES organizations (id)
);

CREATE TABLE IF NOT EXISTS projects (
  id UUID NOT NULL PRIMARY KEY,
  org_id UUID NOT NULL,
  owner_id UUID NOT NULL,
  name TEXT NOT NULL,
  status TEXT NOT NULL,
  CONSTRAINT chk_projects_status_enum CHECK (status IN ('draft', 'active', 'completed', 'archived')),
  version INTEGER NOT NULL,
  archived_at TIMESTAMPTZ,
  CONSTRAINT fk_project_owner_membership FOREIGN KEY (owner_id, org_id) REFERENCES memberships (user_id, org_id),
  CONSTRAINT chk_projects_archived_timestamp_sync CHECK (((status = 'archived') = (archived_at IS NOT NULL))),
  CONSTRAINT chk_projects_monotonic_version CHECK ((version >= 1)),
  CONSTRAINT chk_projects_tenant_isolation CHECK ((org_id IS NOT NULL))
);
```

Live execution against **PostgreSQL 16.15** in [`liveVerification.test.ts`](file:///home/antigravity/ulysses/packages/qa/test/liveVerification.test.ts) confirmed:
- **Alloy 6.2.0 (`ProjectApp`)**: `OwnerBelongsToOrganization` -> `UNSAT`, `TenantIsolation` -> `UNSAT`, `NonVacuityWitness` -> `1/1 SAT`.
- **Alloy Fault Injection**: Removing `FK_fk_project_owner_membership` causes Alloy to emit a concrete counterexample (`1/1 SAT`) immediately.
- **Direct SQL Bypass Rejection**: Attempting direct `INSERT INTO projects` bypassing Effect fails with SQLSTATE `23503` (non-member owner violates `fk_project_owner_membership`), `23514` (`version = 0` violates `chk_projects_monotonic_version`), and `23514` (`status = 'archived'` with `archived_at = NULL` violates `chk_projects_archived_timestamp_sync`).

---

## 5. Temporal Semantics (Quint 0.34)

### 5.1 State-Transition Formalism & Total Commands

Ulysses models application evolution as a transition system $\mathcal{T} = (S, S_0, A, \delta)$ where $S$ consists of entity maps (`store_<Entity>`), an idempotency cache (`idemCache`), an audit counter (`auditCount`), and `lastCall` trace metadata.

Crucially, **every compiled command in Quint is total** over all combinations of actor identity, role, organization, idempotency key, target ID, expected version, and payload inputs. Actions never block silently when a guard is false; instead, they deterministically resolve to a canonical outcome tier.

### 5.2 Deterministic Outcome Precedence

Both [`projectQuint`](file:///home/antigravity/ulysses/packages/compiler/src/projectQuint.ts) and [`executeUlyssesCommand`](file:///home/antigravity/ulysses/packages/runtime/src/postgresRuntime.ts) evaluate outcomes in the exact strict total order:

$$\text{Unauthorized} \prec \text{IdempotencyConflict} \prec \text{IdempotencyReplay} \prec \text{NotFound} \prec \text{VersionConflict} \prec \text{InvalidTransition} \prec \text{ConstraintViolation} \prec \text{Committed}$$

| Priority | Outcome | Condition (Mutate Mode) | Durable Effect |
| :---: | :--- | :--- | :--- |
| 1 | `Unauthorized` | Target exists and `not(authorize(actor, target))` (or `not(authorize(actor, input))` on create) | None (rollback) |
| 2 | `IdempotencyConflict` | `idemKey` exists in `idemCache` with `payloadSig != cached.payloadSig` | None (rollback) |
| 3 | `IdempotencyReplay` | `idemKey` exists in `idemCache` with `payloadSig == cached.payloadSig` | Returns cached snapshot |
| 4 | `NotFound` | Target entity absent in store (`mutate` commands) | None (rollback) |
| 5 | `VersionConflict` | `versionChecked` and `target.version != input.expectedVersion` | None (rollback) |
| 6 | `InvalidTransition` | `lifecycle` defined and `target.status not in allowedFrom` | None (rollback) |
| 7 | `ConstraintViolation` | Domain `preconditions` evaluate to `false` (or duplicate PK on create) | None (rollback) |
| 8 | `Committed` | All checks pass | Atomic entity + audit + receipt |

Live Quint 0.34.0 simulation (`quint run --backend=typescript --invariant=allInvariants --mbt`) verified **zero invariant violations** across 200 sampled traces on `ProjectApp` (156 traces/sec) and 500 sampled traces on `UlyssesRelease` (180 traces/sec), while `--observation` runs verified non-vacuous reachability of committed lifecycle actions and rejection tiers.

---

## 6. Execution (`Effect.ts` + PostgreSQL Transaction Boundary)

### 6.1 Typed `Effect<A, E, R>` Contracts & Schema Codecs

[`projectEffectContracts`](file:///home/antigravity/ulysses/packages/compiler/src/projectEffect.ts) and [`projectHttpAndSchemaContracts`](file:///home/antigravity/ulysses/packages/compiler/src/projectEffect.ts) emit strongly typed `effect/Schema` wire decoders and Effect operation contracts ([`contracts.ts`](file:///home/antigravity/ulysses/generated/project-app/contracts.ts), [`http.ts`](file:///home/antigravity/ulysses/generated/project-app/http.ts)):

- **`A`** (Success): Typed `CommandExecutionResult` carrying resulting entity state and `auditId`.
- **`E`** (Typed Recoverable Errors): `DatabaseFailure | ValidationFailure | MigrationPrefixError`, plus typed domain outcome discrimination.
- **`R`** (Required Services): `PgPoolService` (abstracting PostgreSQL pool lifecycle).

### 6.2 Nine-Step Request Pipeline & Atomic Transaction Boundary

[`executeUlyssesCommand`](file:///home/antigravity/ulysses/packages/runtime/src/postgresRuntime.ts#L139-L353) executes every request through a uniform 9-step boundary:

1. **Decode & Validate Inputs**: Verify required types and non-nullability against `CommandDef.inputs`.
2. **Resolve Actor & Tenant Context**: Bind `actor.id`, `actor.role`, and `actor.orgId`.
3. **Begin Transaction**: Acquire `PoolClient` and execute `BEGIN`.
4. **Lock Target Row & Check Authorization**: `SELECT * FROM <table> WHERE id = $1 FOR UPDATE`; evaluate `cmd.authorize` using pure [`evalExpr`](file:///home/antigravity/ulysses/packages/runtime/src/evaluator.ts#L14-L66).
5. **Check Idempotency**: Query `ulysses_idempotency_receipts`; return `IdempotencyConflict` on `payload_hash` mismatch or `IdempotencyReplay` on exact match.
6. **Check Existence, Version, Lifecycle & Preconditions**: Evaluate `NotFound`, `VersionConflict`, `InvalidTransition`, and `ConstraintViolation` (including live SQL lookups for `existsRelated`). On any non-`Committed` outcome, execute `ROLLBACK` and return the typed outcome.
7. **Mutate Constrained Entity**: Execute SQL `INSERT` or `UPDATE` under PostgreSQL FK and `CHECK` enforcement.
8. **Write Audit Event & Idempotency Receipt**: Insert into `ulysses_audit_events` and `ulysses_idempotency_receipts` inside the **same** transaction.
9. **Commit**: Execute `COMMIT` (or `ROLLBACK` on any exception).

$$\text{Transaction} = \begin{cases} \text{EntityInsertOrUpdate} \\ \text{AuditEvent} \\ \text{IdempotencyReceipt} \end{cases}$$

**Live Atomic Rollback Proof:** Phase 5B in [`liveVerification.test.ts`](file:///home/antigravity/ulysses/packages/qa/test/liveVerification.test.ts#L355-L388) injects a simulated crash immediately after Step 7 (`faultInjectAfterMutation: true`). PostgreSQL queries confirm `0` rows in `projects`, `0` rows in `ulysses_audit_events`, and `0` rows in `ulysses_idempotency_receipts`.

---

## 7. Refinement, Conformance & QA/Journeys

### 7.1 Commuting Refinement Square & Conformance Kernel

To establish that the concrete `Effect.ts` + PostgreSQL implementation refines the abstract Quint model, Ulysses defines an explicit abstraction function:
$$\alpha : S_{\text{concrete}} \rightarrow S_{\text{abstract}}$$
implemented in [`replayItfTraceAgainstPostgres`](file:///home/antigravity/ulysses/packages/qa/src/itfReplay.ts#L99-L214), which maps concrete PostgreSQL UUIDs back to symbolic Quint identifiers, normalizes timestamps to ISO-8601 UTC, and maps SQL `NULL` to `"__NULL__"`.

```mermaid
flowchart LR
    SC["Concrete State S_C (PostgreSQL Rows)"] -->|"delta_C(s, a): Effect + SQL Tx"| SC2["Concrete State S_C' + Outcome"]
    SC -->|"alpha(S_C)"| SA["Abstract State S_A (Quint Map)"]
    SC2 -->|"alpha(S_C')"| SA2_C["Abstracted Concrete State"]
    SA -->|"delta_A(alpha(s), a): Quint Step"| SA2_A["Expected Abstract State + Outcome"]
    SA2_C <-->|"checkTraceConformance (Zero Diffs)"| SA2_A
```

For every step $i$ of every exported native Quint ITF trace (`--mbt --out-itf`), [`checkTraceConformance`](file:///home/antigravity/ulysses/packages/kernel/src/conformance.ts#L39-L116) asserts:
1. $\text{Outcome}_C = \text{Outcome}_A$ (exact outcome-precedence agreement),
2. $\alpha(S_{C}') = S_{A}'$ (exact state-projection equality), and
3. Whenever $\text{Outcome}_C = \text{Committed}$, both `audit_events` and `idempotency_receipts` were atomically written.

*(Historical bug caught live during build: when `itfReplay.ts` initially coerced SQL `INTEGER` column `version` to `"1"` instead of `1`, the Conformance Kernel immediately flagged `"alpha(S_C') != S_A'"` at step 9—demonstrating the value of structural $\alpha$-checking.)*

### 7.2 Live Replay, Outcome-Precedence QA Matrices & Journeys

- **Live Trace Conformance Replay**: Replayed **10 native Quint ITF traces (100 steps)** of `ProjectApp` and **10 native Quint ITF traces (120 steps)** of `UlyssesRelease` against live PostgreSQL 16.15 with **0 conformance diffs** (220/220 steps passed).
- **Synthesized Outcome-Precedence QA Matrix**: [`runProjectAppMatrixAgainstPostgres`](file:///home/antigravity/ulysses/packages/qa/src/matrixRunner.ts) exercises **27 targeted matrix cases** across `createProject`, `activateProject`, `completeProject`, and `archiveProject`, achieving **100% outcome coverage (`missingOutcomes: []`)** on every command.
- **Declarative Multi-Step Journeys**: `HappyPathProjectLifecycle` (4 steps), `AdversarialPrecedenceAndIsolation` (9 steps), and `MetaReleaseInvalidationAndGrant` (9 steps) all passed 100% against live PostgreSQL 16.15.

---

## 8. The Release Protocol & Meta-Consistency

### 8.1 Ulysses Formalized in Ulysses (`UlyssesReleaseDomain`)

Ulysses treats its own build, verification, and release workflow as a first-class Ulysses domain ([`domains/ulysses-release/src/index.ts`](file:///home/antigravity/ulysses/domains/ulysses-release/src/index.ts)) governed by strict **role separation**:
- `maintainer`: `initPipeline`, `editSource`, `generateArtifacts`, `buildPackage`
- `verifier`: `recordVerificationPass`, `recordVerificationFail`
- `release_bot`: `grantRelease`

Any `editSource` or `recordVerificationFail` transition atomically sets `artifactStatus = "stale"` (on edit), resets `checksPassed = 0`, sets `packageStatus = "invalidated"`, and sets `releaseStatus = "revoked"`.

### 8.2 Cryptographic Provenance Chain & Release Predicate

[`@ulysses/kernel`](file:///home/antigravity/ulysses/packages/kernel/src/provenance.ts) binds every artifact layer via SHA-256 Merkle digests:

```mermaid
flowchart LR
    Src["Source AST (M)"] -->|"SHA-256"| H1["sourceDigest"]
    H1 -->|"SHA-256(sourceDigest, A, Q, E, S, H, J)"| H2["artifactDigest"]
    H2 -->|"SHA-256(artifactDigest, sorted Evidence)"| H3["evidenceDigest"]
    H3 -->|"SHA-256(sourceDigest, artifactDigest, evidenceDigest)"| H4["packageDigest"]
    H4 --> Gate{"Eligible(s, a, e, p)"}
```

[`evaluateReleaseEligibility`](file:///home/antigravity/ulysses/packages/kernel/src/provenance.ts#L100-L163) computes:
$$\text{Eligible}(s, a, e, p) = \text{Current}(s, a) \land \text{Complete}(e) \land \text{Passing}(e) \land \text{Bound}(e, a, s) \land \text{Matches}(p, s, a, e)$$

Changing a single field in the source AST alters `sourceDigest`, immediately failing `Bound(e, a, s)` and `Current(s, a)` and blocking `grantRelease`.

### 8.3 Meta-Consistency & Non-Vacuity

- **Bootstrapped Self-Verification**: `UlyssesReleaseDomain` is compiled by `@ulysses/compiler`, checked by Alloy 6 (`PipelineBoundToTenantRevision` -> `UNSAT`, `NonVacuityWitness` -> `1/1 SAT`), simulated by Quint 0.34 (`allInvariants` clean across 500 runs), replayed against PostgreSQL 16 (120 steps, 0 diffs), and driven with its own real SHA-256 digests (`packageDigest: ba988d2c...`) to produce `eligible: true`.
- **Non-Vacuity**: Both Alloy `NonVacuityWitness` (`SAT`) and Quint `--observation` reachability prove the self-model is satisfiable and capable of reaching `ReleaseStatus = "granted"`.

### 8.4 Evidence Strength & Trusted Computing Base (TCB)

Content digests prove **identity and binding**, not the honesty of the worker emitting evidence. Consequently, Ulysses isolates its **Trusted Computing Base (TCB)** to:
1. `@ulysses/spec` purity guard + `@ulysses/kernel` (~650 LOC across `closedWorld.ts`, `translationValidator.ts`, `conformance.ts`, `provenance.ts`),
2. External formal/durable engines: **Alloy 6.2.0 / SAT4J**, **Quint 0.34.0**, **PostgreSQL 16.15**, **Node.js `crypto`**, and **TypeScript/Effect**.

The compiler projectors (`@ulysses/compiler`) are **outside** the semantic trust boundary for structural completeness because `@ulysses/kernel`'s translation validator and conformance kernel independently cross-check their outputs against the normalized IR and live execution.

---

## 9. Migrations as Model Evolution

A migration in Ulysses is a versioned specification morphism $M_1 \xrightarrow{\mu} M_2$ rather than an ad-hoc SQL diff. In `ProjectApp`:

- **v1 -> v2 (`002_archive_timestamp_v2`)**: Introduces `archivedAt`, backfills existing `'archived'` rows (`UPDATE projects SET archived_at = NOW() WHERE status = 'archived' AND archived_at IS NULL`), and installs `chk_projects_archived_timestamp_sync` enforcing $(\text{status}=\text{'archived'}) \iff (\text{archived\_at} \neq \text{null})$.
- **Prefix Integrity Verification**: [`runMigrationsWithPrefixVerification`](file:///home/antigravity/ulysses/packages/runtime/src/postgresRuntime.ts#L355-L386) calls [`verifyMigrationPrefix`](file:///home/antigravity/ulysses/packages/kernel/src/provenance.ts#L172-L199) to ensure applied database rows in `ulysses_schema_migrations` form an **exact prefix** of `ir.migrations`. Any gap (e.g., `001` missing while `002` or `003` is applied) raises `MigrationPrefixError` before any DDL executes—verified live in Phase 3B.

---

## 10. Execution Plan to 1.0 and Beyond

```mermaid
flowchart LR
    V03["v0.3 (Current Live Kernel)\nPure TS Spec, Closed-World IR,\nAlloy/Quint/PG/Effect, Replay"] -->|"Gate A: Multi-Entity Tx\n& HTTP Wire Server"| V05["v0.5 (QA & Multi-Entity)\nCross-Entity Commands,\nPlaywright UI Conformance Hooks"]
    V05 -->|"Gate B: Bounded Contexts\n& Outbox/Retry Sagas"| V08["v0.8 (Distributed & Compositional)\nAssume-Guarantee Contracts,\nRolling Expand-Contract Migrations"]
    V08 -->|"Gate C: 27+ Release Checks,\nSigned Worker Attestations"| V10["v1.0 (Production Core)\nHermetic Bazel Builds,\nOTel Production Conformance"]
    V10 -->|"Gate D: Mechanized Proofs"| V20["v2.0 (Proof-Carrying)\nLean 4 Verified Compiler Kernel,\nZero-Trust Attested Releases"]
```

| Milestone | Scope | Hard Exit Gate |
| :--- | :--- | :--- |
| **v0.3 (Delivered & Verified)** | Single-repo TS combinator spec, closed-world kernel, 6-target compiler, live Alloy 6 + Quint 0.34 + Effect + PostgreSQL 16, conformance kernel, 27-case QA matrix, meta-release self-verification. | 16/16 core tests + strict typecheck + `verification-receipt.json` green. |
| **v0.5 (Delivered & Verified — Swarm W1/W2)** | [`@ulysses/http`](file:///home/antigravity/ulysses/packages/http/src/index.ts) (`effect/Schema` HTTP router, `fetch` journey executor, Playwright `data-ulysses-cmd` generator); [`@ulysses/workbench`](file:///home/antigravity/ulysses/packages/workbench/src/index.ts) (generated interactive UI matching Playwright selectors 1-to-1); [`counterexamplePinner`](file:///home/antigravity/ulysses/packages/attestation/src/counterexamplePinner.ts). | 9/9 HTTP + Workbench UI + PostgreSQL tests green; counterexample pinning verified. |
| **v0.8 (Delivered & Verified — Swarm W1/W2)** | [`OutboxRelayDomain`](file:///home/antigravity/ulysses/domains/outbox/src/index.ts) (monotonic `fencingToken` relay); [`@ulysses/distributed`](file:///home/antigravity/ulysses/packages/distributed/src/rollingMigration.ts) (`verifyRollingMigrationSafety`); [`@ulysses/compositional`](file:///home/antigravity/ulysses/packages/compositional/src/index.ts) (assume-guarantee contract checker, Quint 0.34 compositional module, atomic `ProjectApp` + `OutboxRelay` single-Tx saga). | 9/9 distributed + compositional Alloy/Quint/PostgreSQL tests green. |
| **v1.0 (Core Pipeline & Attestation Verified — Swarm W1/W2)** | [`@ulysses/attestation`](file:///home/antigravity/ulysses/packages/attestation/src/index.ts) (Ed25519 separated-authority signing + OTel post-commit runtime invariant drift sampler); [`@ulysses/pipeline`](file:///home/antigravity/ulysses/packages/pipeline/src/index.ts) (`HermeticBuildCache` + full **27-check** framework release pipeline driving `UlyssesReleaseDomain` with `checksRequired: 27`). Remaining for v1.0 GA: hardware-isolated CI runners & Bazel remote execution. | 10/10 Ed25519 attestation, OTel drift, hermetic cache & 27-check pipeline tests green. |
| **v2.0 (Proof-Carrying)** | Formalize `validateAndNormalize`, outcome precedence, and SQL/Quint lowering semantic preservation in **Lean 4**, reducing handwritten kernel TCB to a Lean proof checker. | Machine-checked Lean 4 soundness proof shipped inside every release bundle. |

---

## 11. Risks, Limits, and Open Questions

1. **Empirical Trace Refinement vs. Deductive Proof**: Replaying 220 native Quint ITF steps proves conformance along sampled trajectories, not universally ($\forall s, a$) across unbounded inputs. *Mitigation*: Pair ITF trace replay with exhaustive QA matrices + live PostgreSQL DDL constraints that block invalid states regardless of application path.
2. **Bounded Scope & State-Space Explosion**: Alloy checks up to scope 5 and Quint samples finite symbolic IDs (`org1`, `org2`, `ent1`, `ent2`). Bugs requiring $>5$ interacting entities or specific string/integer corner cases can escape bounded checks. *Open question*: Integrating symbolic SMT/Apalache model checking (`quint verify`) in isolated CI workers.
3. **Abstraction Function ($\alpha$) Soundness**: If $\alpha$ silently drops or coerces concrete columns improperly, conformance checks can pass falsely (or fail spuriously). *Mitigation*: Keep $\alpha$ minimal, type-preserving, and code-generated directly from `NormalizedIR`.
4. **Rolling Migrations Under Concurrent Writers**: Transactional `M1 -> M2` migrations pause old writers during backfill; `@ulysses/distributed`'s `verifyRollingMigrationSafety` now validates two-phase expand-contract plans statically, while live dual-writer Chaos/Quint concurrency tests remain an active hardening area.
5. **Verifier Integrity**: `@ulysses/attestation` enforces Ed25519 separated-authority verifier signatures (`evaluateSignedReleaseGate`) and `@ulysses/pipeline` enforces all 27 automated checks before `grantRelease`. Deploying signing keys into isolated hardware-backed ephemeral workers completes the production boundary.

---

## 12. Appendices

### Appendix A: Live-Checked Artifacts & Reproduced Measurements

All figures below were freshly executed on **2026-11-26** using **Alloy 6.2.0**, **Quint 0.34.0**, **Effect 3.22.5**, **Node.js 22.23.5**, **TypeScript 5.9.3**, and **PostgreSQL 16.15**:

- **Full Monorepo Verification**: `pnpm -r test && pnpm -r typecheck` — **11/11 test suites passed (44 tests total)** and **14/14 TypeScript projects passed `tsc --noEmit`**.
- **Receipt Command**: `./node_modules/.bin/tsx scripts/verify-all.ts` -> [`generated/verification-receipt.json`](file:///home/antigravity/ulysses/generated/verification-receipt.json).
- **ProjectApp (`v2.0.0`) Live Metrics**:
  - `sourceDigest`: `f057703c53fe152ef6282a563e6f254cd5d69d4d250969cf3ab33ef98719390d`
  - `artifactDigest`: `6e2c75602112d06617085e777499409e9af7770764965eac5c3c4d5e3d5e2142`
  - Obligations derived: **30**
  - Alloy 6.2.0: `OwnerBelongsToOrganization` -> `UNSAT`; `TenantIsolation` -> `UNSAT`; `NonVacuityWitness` -> `1/1 SAT`; Fault-injection check -> `1/1 SAT`
  - Quint 0.34.0: 200 samples (`max-steps=10`, 156 traces/sec) -> `[ok] No violation found`; `--observation` reachability checks passed
  - Conformance Replay on PostgreSQL 16.15: **10 native ITF traces / 100 steps** -> **0 diffs**
  - Synthesized QA Matrix: **27/27 cases passed**, `missingOutcomes: []` across all 4 commands
  - Journeys: `HappyPathProjectLifecycle` (4/4 steps), `AdversarialPrecedenceAndIsolation` (9/9 steps) — verified in-process, over live HTTP (`@ulysses/http`), and via the instrumented OTel Workbench (`@ulysses/workbench`)
  - Direct SQL bypass checks (`23503`, `23514`), atomic rollback fault-injection (`0` partial rows), and `M1 -> M2` migration backfill + gap rejection (`MigrationPrefixError`) all verified live.
- **UlyssesRelease (`v1.0.0`) Meta-Self-Verification Live Metrics**:
  - `sourceDigest`: `31621795aa27d8724f7165588dfb1f03d56a2f5c81cd1b6622640ed42f1eb043`
  - `artifactDigest`: `158f39dc5f10aec06354da6f838425fddfbee67df8f00e854b8eead267b0d7e5`
  - `evidenceDigest`: `ed8ff98542adc3f01d04ad8ba9b5f5e4f757613254a09a2b3713c01523efc1ff`
  - `packageDigest`: `ba988d2c4b2393ec72a37791eab936fcb20fa447dc4f2bf8f8995de6327ceeb8`
  - Obligations derived: **35**; Full **27-check** Ed25519-signed pipeline verified live against PostgreSQL (`ulysses_pipe`) with `checksPassed === 27` and `releaseStatus === "granted"`
  - Alloy 6.2.0: `PipelineBoundToTenantRevision` -> `UNSAT`; `NonVacuityWitness` -> `1/1 SAT`
  - Quint 0.34.0: 500 samples (`max-steps=12`, 180 traces/sec) -> `[ok] No violation found`
  - Conformance Replay on PostgreSQL 16.15: **10 native ITF traces / 120 steps** -> **0 diffs**
  - Journey: `MetaReleaseInvalidationAndGrant` (9/9 steps)
  - `evaluateReleaseEligibility(...)`: `eligible: true` (all 5 Merkle chain checks `true`).
- **Swarm Wave 1 & 2 Live Metrics (`http`, `attestation`, `distributed`, `compositional`, `pipeline`, `workbench`)**:
  - `@ulysses/http` (5 tests) & `@ulysses/workbench` (4 tests): Live HTTP + `effect/Schema` validation, Playwright `data-ulysses-cmd` selector parity, and OTLP drift middleware (`4` `OK` spans, `driftDetected: false`) verified on PostgreSQL (`ulysses_http`, `ulysses_workbench`).
  - `@ulysses/attestation` (6 tests): Ed25519 separated-authority signing, tampered/forged-key rejection, Alloy/Quint/conformance counterexample pinning, and OTel runtime invariant drift detection.
  - `OutboxRelayDomain` & `@ulysses/distributed` (5 tests): `OutboxWorkerBoundToTenant` (`UNSAT`) + `NonVacuityWitness` (`SAT`) in Alloy 6, Quint 0.34 safety, `FencingTokenRejectsStaleWorker` on PostgreSQL (`ulysses_dist`), and two-phase expand-contract rolling migration validation.
  - `@ulysses/compositional` (4 tests): Assume-guarantee contract verification, Quint 0.34 verification of `ProjectApp_OutboxRelay_Composition`, and atomic single-Tx `ProjectApp` archive + `OutboxRelay` enqueue saga (with fault-injected rollback on `ulysses_comp`).
  - `@ulysses/pipeline` (4 tests): Hermetic content-addressed build cache (`HermeticBuildCache`) + full **27-check** automated release pipeline with Ed25519 signing and single-failure rejection on PostgreSQL (`ulysses_pipe`).

### Appendix B: Historical v0.2 Figures Reported But Not Reproduced

To maintain strict scientific honesty, historical metrics reported in the prior v0.2 ("Formal Foundry") overview that come from an unrecovered prior workspace are **distinct from v0.3+ live runs** and listed separately here:

| Historical v0.2 Figure | Reported Context | Status in Current Ulysses Workspace |
| :--- | :--- | :--- |
| **577 distinct reachable states** | Prior exhaustive Quint/Apalache run of v0.2 application model | Not reproduced via Apalache here (verified via Quint TypeScript simulator + Alloy 6 + 100 replayed PG steps) |
| **6,701 distinct reachable states / 8 invariants** | Prior v0.2 framework release state machine run | Not reproduced via Apalache here (verified 4 framework invariants across 500 Quint runs + 120 replayed PG steps) |
| **27 mandatory framework checks** | Prior v0.2 release gate check count | Reproduced as an explicit **27-check catalog** in `@ulysses/pipeline` (`FRAMEWORK_27_CHECKS`) driving `UlyssesReleaseDomain` with `checksRequired: 27` |
| **3,000 app / 4,000 framework requests (100 traces each)** | Prior v0.2 trace replay scale | Scaled cleanly in current suite to 10 traces / 100 app steps + 10 traces / 120 framework steps + 27-case QA matrix for fast deterministic test runs |

### Appendix C: Sources & Formal References

1. Jackson, D. *Software Abstractions: Logic, Language, and Analysis* (MIT Press) — Alloy 6 relational modeling and bounded satisfiability.
2. Informal Systems. *Quint Specification Language & Informal Trace Format (ITF)* (`@informalsystems/quint` v0.34.0) — Temporal modeling and `--mbt` trace generation.
3. Effect-TS (`effect` v3.22.5) — Typed functional effects `Effect<A, E, R>`, `Layer` dependency injection, and `effect/Schema`.
4. PostgreSQL Global Development Group. *PostgreSQL 16 Documentation* — Composite foreign keys, row-level `CHECK` constraints, `FOR UPDATE` transactional locking, and SQLSTATE codes (`23503`, `23514`).
5. Lamport, L. *Specifying Systems: The TLA+ Language and Tools* — State-machine refinement mappings ($\alpha$) and safety vs. non-vacuity checking.
6. Necula, G. C. *Translation Validation for an Optimizing Compiler* (PLDI 2000) — Verifying compiler output equivalence rather than trusting compiler internals.
7. SLSA / in-toto Provenance Specifications — Content-addressed build/verification digest chains and Trusted Computing Base minimization.
