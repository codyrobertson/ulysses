import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { assertPureData, type DomainSpec } from "../../spec/src/index.js";
import {
  buildProvenanceManifest,
  digestValue,
  sha256Hex,
  validateTranslation,
} from "../../kernel/src/index.js";
import { compileDomain, type CompilationResult } from "../../compiler/src/index.js";

export const DEFAULT_COMPILER_VERSION = "0.3.0";

export interface HermeticBuildCacheOptions {
  readonly cacheDir?: string;
  readonly targetPlatform?: string;
  readonly compilerVersion?: string;
}

export interface HermeticCacheEntry {
  readonly cacheKey: string;
  readonly compilerVersion: string;
  readonly sourceDigest: string;
  readonly targetPlatform: string;
  readonly createdAtIso: string;
  readonly result: CompilationResult;
}

export interface HermeticCacheStats {
  readonly hits: number;
  readonly misses: number;
  readonly invalidations: number;
  readonly memoryEntries: number;
}

export interface HermeticCompileResult {
  readonly result: CompilationResult;
  readonly cacheHit: boolean;
  readonly cacheKey: string;
}

export interface CacheVerificationResult {
  readonly valid: boolean;
  readonly reason?: string;
}

export function computeHermeticCacheKey(
  compilerVersion: string,
  sourceDigest: string,
  targetPlatform: string
): string {
  return sha256Hex(`${compilerVersion}${sourceDigest}${targetPlatform}`);
}

export function verifyCachedCompilation(
  expectedSourceDigest: string,
  result: CompilationResult
): CacheVerificationResult {
  if (!result || !result.ir || !result.bundle || !result.manifest) {
    return { valid: false, reason: "Cached compilation result is structurally incomplete." };
  }

  if (result.ir.sourceDigest !== expectedSourceDigest) {
    return {
      valid: false,
      reason: `Cached IR sourceDigest '${result.ir.sourceDigest}' != expected '${expectedSourceDigest}'.`,
    };
  }

  if (result.manifest.sourceDigest !== expectedSourceDigest) {
    return {
      valid: false,
      reason: `Cached manifest sourceDigest '${result.manifest.sourceDigest}' != expected '${expectedSourceDigest}'.`,
    };
  }

  if (result.bundle.sourceDigest !== expectedSourceDigest) {
    return {
      valid: false,
      reason: `Cached bundle sourceDigest '${result.bundle.sourceDigest}' != expected '${expectedSourceDigest}'.`,
    };
  }

  const recomputed = buildProvenanceManifest(result.ir, result.bundle);
  if (recomputed.artifactDigest !== result.manifest.artifactDigest) {
    return {
      valid: false,
      reason: `Cached artifactDigest '${result.manifest.artifactDigest}' does not match recomputed digest '${recomputed.artifactDigest}'.`,
    };
  }

  const expectedInd = recomputed.individualDigests;
  const cachedInd = result.manifest.individualDigests;
  if (
    cachedInd.alloyAls !== expectedInd.alloyAls ||
    cachedInd.quintQnt !== expectedInd.quintQnt ||
    cachedInd.effectContractsTs !== expectedInd.effectContractsTs ||
    cachedInd.postgresSql !== expectedInd.postgresSql ||
    cachedInd.httpContractsTs !== expectedInd.httpContractsTs ||
    cachedInd.qaArtifactsJson !== expectedInd.qaArtifactsJson
  ) {
    return {
      valid: false,
      reason: "Cached individual artifact digests do not match recomputed bundle digests.",
    };
  }

  const tv = validateTranslation(result.ir, result.bundle);
  if (!tv.valid) {
    return {
      valid: false,
      reason: `Cached bundle failed translation validation: ${tv.violations.join("; ")}`,
    };
  }

  return { valid: true };
}

export class HermeticBuildCache {
  readonly cacheDir?: string;
  readonly targetPlatform: string;
  readonly compilerVersion: string;

  private readonly entries = new Map<string, HermeticCacheEntry>();
  private hits = 0;
  private misses = 0;
  private invalidations = 0;

  constructor(options: HermeticBuildCacheOptions = {}) {
    this.cacheDir = options.cacheDir;
    this.targetPlatform = options.targetPlatform ?? `${process.platform}-${process.arch}`;
    this.compilerVersion = options.compilerVersion ?? DEFAULT_COMPILER_VERSION;
    if (this.cacheDir) {
      mkdirSync(this.cacheDir, { recursive: true });
    }
  }

  computeKey(sourceDigest: string): string {
    return computeHermeticCacheKey(this.compilerVersion, sourceDigest, this.targetPlatform);
  }

  private diskPath(cacheKey: string): string | null {
    return this.cacheDir ? join(this.cacheDir, `${cacheKey}.json`) : null;
  }

  get(cacheKey: string): HermeticCacheEntry | null {
    const inMem = this.entries.get(cacheKey);
    if (inMem) {
      return inMem;
    }

    const filePath = this.diskPath(cacheKey);
    if (filePath && existsSync(filePath)) {
      try {
        const parsed = JSON.parse(readFileSync(filePath, "utf8")) as HermeticCacheEntry;
        this.entries.set(cacheKey, parsed);
        return parsed;
      } catch {
        this.invalidations += 1;
        rmSync(filePath, { force: true });
        return null;
      }
    }

    return null;
  }

  set(cacheKey: string, entry: HermeticCacheEntry): void {
    this.entries.set(cacheKey, entry);
    const filePath = this.diskPath(cacheKey);
    if (filePath && this.cacheDir) {
      mkdirSync(this.cacheDir, { recursive: true });
      writeFileSync(filePath, JSON.stringify(entry, null, 2), "utf8");
    }
  }

  has(cacheKey: string): boolean {
    if (this.entries.has(cacheKey)) return true;
    const filePath = this.diskPath(cacheKey);
    return filePath ? existsSync(filePath) : false;
  }

  invalidate(cacheKey: string): boolean {
    const existedInMem = this.entries.delete(cacheKey);
    const filePath = this.diskPath(cacheKey);
    let existedOnDisk = false;
    if (filePath && existsSync(filePath)) {
      rmSync(filePath, { force: true });
      existedOnDisk = true;
    }
    if (existedInMem || existedOnDisk) {
      this.invalidations += 1;
      return true;
    }
    return false;
  }

  clear(): void {
    const keys = [...this.entries.keys()];
    for (const k of keys) {
      const filePath = this.diskPath(k);
      if (filePath && existsSync(filePath)) {
        rmSync(filePath, { force: true });
      }
    }
    this.entries.clear();
  }

  recordHit(): void {
    this.hits += 1;
  }

  recordMiss(): void {
    this.misses += 1;
  }

  recordInvalidation(): void {
    this.invalidations += 1;
  }

  getStats(): HermeticCacheStats {
    return {
      hits: this.hits,
      misses: this.misses,
      invalidations: this.invalidations,
      memoryEntries: this.entries.size,
    };
  }
}

export function compileWithHermeticCache(
  spec: DomainSpec,
  cache: HermeticBuildCache
): HermeticCompileResult {
  assertPureData(spec, spec?.name ?? "domain");
  const sourceDigest = digestValue(spec);
  const cacheKey = cache.computeKey(sourceDigest);

  const existing = cache.get(cacheKey);
  if (existing) {
    const metadataMatches =
      existing.cacheKey === cacheKey &&
      existing.compilerVersion === cache.compilerVersion &&
      existing.sourceDigest === sourceDigest &&
      existing.targetPlatform === cache.targetPlatform;

    if (metadataMatches) {
      const verification = verifyCachedCompilation(sourceDigest, existing.result);
      if (verification.valid) {
        cache.recordHit();
        return {
          result: existing.result,
          cacheHit: true,
          cacheKey,
        };
      }
    }

    cache.invalidate(cacheKey);
  }

  cache.recordMiss();
  const result = compileDomain(spec);
  const verification = verifyCachedCompilation(result.ir.sourceDigest, result);
  if (!verification.valid) {
    throw new Error(
      `Compiled domain '${spec.name}' failed hermetic integrity check: ${verification.reason}`
    );
  }

  cache.set(cacheKey, {
    cacheKey,
    compilerVersion: cache.compilerVersion,
    sourceDigest: result.ir.sourceDigest,
    targetPlatform: cache.targetPlatform,
    createdAtIso: new Date().toISOString(),
    result,
  });

  return {
    result,
    cacheHit: false,
    cacheKey,
  };
}
