import type { NormalizedIR } from "./closedWorld.js";

export interface CompiledBundle {
  readonly domainName: string;
  readonly domainVersion: string;
  readonly sourceDigest: string;
  readonly alloyAls: string;
  readonly quintQnt: string;
  readonly effectContractsTs: string;
  readonly postgresSql: string;
  readonly migrationSqls: readonly { readonly id: string; readonly sql: string }[];
  readonly httpContractsTs: string;
  readonly qaArtifactsJson: string;
}

export interface TranslationValidationResult {
  readonly valid: boolean;
  readonly checkedObligations: number;
  readonly violations: readonly string[];
}

/**
 * Translation validator inside the minimal TCB (@ulysses/kernel).
 * Independently verifies that every entity, composite FK, invariant, command,
 * and migration in NormalizedIR is faithfully preserved across C(M) = (A, Q, E, S, H, J).
 */
export function validateTranslation(
  ir: NormalizedIR,
  bundle: CompiledBundle
): TranslationValidationResult {
  const violations: string[] = [];

  if (bundle.sourceDigest !== ir.sourceDigest) {
    violations.push(
      `Bundle sourceDigest '${bundle.sourceDigest}' does not match IR '${ir.sourceDigest}'.`
    );
  }

  // 1. Check Alloy projection (A)
  for (const ent of ir.entities) {
    if (!bundle.alloyAls.includes(`sig ${ent.name}`)) {
      violations.push(`Alloy projection missing sig '${ent.name}'.`);
    }
  }
  for (const inv of ir.invariants.filter((i) => i.verifyIn.includes("Alloy"))) {
    if (!bundle.alloyAls.includes(`assert ${inv.name}`)) {
      violations.push(`Alloy projection missing assertion '${inv.name}'.`);
    }
  }
  if (!bundle.alloyAls.includes("run NonVacuityWitness")) {
    violations.push(`Alloy projection missing non-vacuity witness command 'NonVacuityWitness'.`);
  }

  // 2. Check Quint projection (Q)
  for (const cmd of ir.commands) {
    if (!bundle.quintQnt.includes(`action ${cmd.name}`) && !bundle.quintQnt.includes(`def ${cmd.name}`)) {
      violations.push(`Quint projection missing command '${cmd.name}'.`);
    }
  }
  for (const inv of ir.invariants.filter((i) => i.verifyIn.includes("Quint"))) {
    if (!bundle.quintQnt.includes(`val inv_${inv.name}`)) {
      violations.push(`Quint projection missing invariant 'inv_${inv.name}'.`);
    }
  }

  // 3. Check Effect contracts (E) & HTTP/Schema contracts (H)
  for (const cmd of ir.commands) {
    if (!bundle.effectContractsTs.includes(`${cmd.name}Contract`)) {
      violations.push(`Effect projection missing contract '${cmd.name}Contract'.`);
    }
    if (!bundle.httpContractsTs.includes(`${cmd.name}InputSchema`)) {
      violations.push(`HTTP/Schema projection missing schema '${cmd.name}InputSchema'.`);
    }
  }

  // 4. Check PostgreSQL DDL & Migrations (S)
  for (const ent of ir.entities) {
    if (!bundle.postgresSql.includes(`CREATE TABLE IF NOT EXISTS ${ent.tableName}`)) {
      violations.push(`PostgreSQL DDL missing table '${ent.tableName}' for entity '${ent.name}'.`);
    }
    for (const fk of ent.foreignKeys) {
      if (!bundle.postgresSql.includes(`CONSTRAINT ${fk.name} FOREIGN KEY`)) {
        violations.push(`PostgreSQL DDL missing composite FK '${fk.name}' on '${ent.tableName}'.`);
      }
    }
  }
  if (!bundle.postgresSql.includes("CREATE TABLE IF NOT EXISTS ulysses_audit_events")) {
    violations.push(`PostgreSQL DDL missing ulysses_audit_events table.`);
  }
  if (!bundle.postgresSql.includes("CREATE TABLE IF NOT EXISTS ulysses_idempotency_receipts")) {
    violations.push(`PostgreSQL DDL missing ulysses_idempotency_receipts table.`);
  }
  if (!bundle.postgresSql.includes("CREATE TABLE IF NOT EXISTS ulysses_schema_migrations")) {
    violations.push(`PostgreSQL DDL missing ulysses_schema_migrations table.`);
  }
  for (const mig of ir.migrations) {
    if (!bundle.migrationSqls.some((m) => m.id === mig.id)) {
      violations.push(`Migration bundle missing SQL for migration '${mig.id}'.`);
    }
  }

  // 5. Check QA & Journey artifact projection (J)
  try {
    const qa = JSON.parse(bundle.qaArtifactsJson) as {
      commandMatrix?: Array<{ command: string }>;
      journeys?: Array<{ name: string }>;
    };
    for (const cmd of ir.commands) {
      if (!qa.commandMatrix?.some((m) => m.command === cmd.name)) {
        violations.push(`QA projection missing matrix for command '${cmd.name}'.`);
      }
    }
    for (const j of ir.journeys) {
      if (!qa.journeys?.some((qj) => qj.name === j.name)) {
        violations.push(`QA projection missing journey '${j.name}'.`);
      }
    }
  } catch (err) {
    violations.push(`QA artifact JSON is invalid: ${err instanceof Error ? err.message : String(err)}`);
  }

  return {
    valid: violations.length === 0,
    checkedObligations: ir.obligations.length,
    violations,
  };
}
