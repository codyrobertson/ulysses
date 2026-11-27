import type { DomainSpec } from "@ulysses/spec";
import {
  buildProvenanceManifest,
  validateAndNormalize,
  validateTranslation,
  type CompiledBundle,
  type NormalizedIR,
  type ProvenanceManifest,
  type TranslationValidationResult,
} from "@ulysses/kernel";
import { projectAlloy } from "./projectAlloy.js";
import { projectQuint } from "./projectQuint.js";
import { projectEffectContracts, projectHttpAndSchemaContracts } from "./projectEffect.js";
import { projectMigrationsSql, projectPostgresDdl } from "./projectPostgres.js";
import { projectQAArtifacts } from "./projectQA.js";

export interface CompilationResult {
  readonly ir: NormalizedIR;
  readonly bundle: CompiledBundle;
  readonly manifest: ProvenanceManifest;
  readonly translationValidation: TranslationValidationResult;
}

/**
 * 7-Stage Deterministic Compiler Pipeline:
 * 1. Source AST (pure TS combinators)
 * 2. Parsing & Purity Check
 * 3. Closed-World Semantic Analysis
 * 4. Canonical Normalization -> NormalizedIR
 * 5. Projection C: M -> (A, Q, E, S, H, J)
 * 6. Translation Validation (via @ulysses/kernel)
 * 7. Merkle Provenance Manifest Binding
 */
export function compileDomain(spec: DomainSpec): CompilationResult {
  const ir = validateAndNormalize(spec);

  const alloyAls = projectAlloy(ir);
  const quintQnt = projectQuint(ir);
  const effectContractsTs = projectEffectContracts(ir);
  const postgresSql = projectPostgresDdl(ir);
  const migrationSqls = projectMigrationsSql(ir);
  const httpContractsTs = projectHttpAndSchemaContracts(ir);
  const qaArtifactsJson = projectQAArtifacts(ir);

  const bundle: CompiledBundle = {
    domainName: ir.domainName,
    domainVersion: ir.domainVersion,
    sourceDigest: ir.sourceDigest,
    alloyAls,
    quintQnt,
    effectContractsTs,
    postgresSql,
    migrationSqls,
    httpContractsTs,
    qaArtifactsJson,
  };

  const translationValidation = validateTranslation(ir, bundle);
  if (!translationValidation.valid) {
    throw new Error(
      `Translation validation failed for '${ir.domainName}':\n- ${translationValidation.violations.join("\n- ")}`
    );
  }

  const manifest = buildProvenanceManifest(ir, bundle);

  return {
    ir,
    bundle,
    manifest,
    translationValidation,
  };
}
