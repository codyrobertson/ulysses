# Ulysses

**Ulysses** is a TypeScript-native domain compiler, formal verification harness, and effectful execution framework that inverts conventional software development: specify pure canonical domain semantics in TypeScript, verify relational and temporal properties in Alloy 6 and Quint 0.34, compile deterministic contracts and PostgreSQL 16 schemas/migrations, and continuously check runtime conformance and provenance-gated releases.

> Full 12-section formal specification, architecture, verification receipts, and roadmap: [`docs/ulysses-formal-spec.md`](docs/ulysses-formal-spec.md)

## Architecture

Ulysses separates concerns cleanly across three planes and 14 workspace projects:

| Package / Domain | Responsibility |
| :--- | :--- |
| `packages/spec` | Pure TypeScript algebraic combinators (`defineDomain`, `entity`, `relation`, `command`, `e.*`, `invariant`, `journey`, `migration`). Zero closures, zero I/O. |
| `packages/kernel` | Minimal Trusted Computing Base: closed-world validator, obligation ledger, translation validator, commuting-square conformance kernel, SHA-256 Merkle provenance & migration-prefix verifier. |
| `packages/compiler` | Deterministic 7-stage compiler `C: M -> (A, Q, E, S, H, J)` emitting Alloy 6 `.als`, Quint 0.34 `.qnt`, Effect contracts, PostgreSQL 16 DDL/migrations, `effect/Schema` codecs, and QA matrices/journeys. |
| `packages/runtime` | Effect.ts 9-step command pipeline with atomic PostgreSQL 16 transactions (`Entity + AuditEvent + IdempotencyReceipt`) and prefix-verified migration runner. |
| `packages/qa` | Native Quint ITF trace replayer, 27-case outcome-precedence matrix runner, and multi-step journey harness. |
| `packages/http` | `effect/Schema`-validated HTTP server, live `fetch` journey executor, and Playwright `data-ulysses-cmd` binding generator. |
| `packages/workbench` | Generated interactive HTML Workbench UI (`data-ulysses-cmd` parity) + OpenTelemetry invariant drift middleware (`GET /telemetry/spans`). |
| `packages/attestation` | Ed25519 separated-authority worker signing (`maintainer` / `verifier` / `release_bot`), counterexample-to-regression pinner, and OTel runtime invariant drift sampler. |
| `packages/distributed` | Two-phase expand-contract rolling migration safety validator (`verifyRollingMigrationSafety`). |
| `packages/compositional` | Bounded-context assume-guarantee contract checker, Quint 0.34 compositional model emitter, and atomic single-Tx `ProjectApp` + `OutboxRelay` saga. |
| `packages/pipeline` | Content-addressed `HermeticBuildCache` + full 27-check Ed25519-signed automated release pipeline. |
| `domains/project-app` | Reference multi-tenant project management domain (`ProjectApp` v2 with `archivedAt` migration). |
| `domains/ulysses-release` | Meta-self-verification domain modeling Ulysses' own build, evidence, and release state machine. |
| `domains/outbox` | Distributed outbox relay domain with monotonic fencing tokens. |

## Verification Status

Verified against **Alloy 6.2.0**, **Quint 0.34.0**, **Effect 3.22.5**, **Node.js 22**, **TypeScript 5.9**, and **PostgreSQL 16.15**:

- `pnpm -r test`: **11/11** test suites passed (**44** tests)
- `pnpm -r typecheck`: **14/14** TypeScript projects passed `tsc --noEmit`
- Audited live receipt: [`generated/verification-receipt.json`](generated/verification-receipt.json)

## Quick Start

```bash
pnpm install
pnpm -r typecheck
pnpm -r test
```

> Note: Live solver and database tests require PostgreSQL 16 (with databases `ulysses_app`, `ulysses_release`, `ulysses_test`, `ulysses_http`, `ulysses_dist`, `ulysses_comp`, `ulysses_pipe`, `ulysses_workbench`) and Alloy 6.2.0 installed under `.tools/alloy-6.2.0/bin/alloy`.
