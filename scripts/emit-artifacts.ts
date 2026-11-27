import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { compileDomain } from "../packages/compiler/src/index.js";
import { ProjectAppDomain } from "../domains/project-app/src/index.js";
import { UlyssesReleaseDomain } from "../domains/ulysses-release/src/index.js";

function emit(dir: string, spec: Parameters<typeof compileDomain>[0]) {
  mkdirSync(dir, { recursive: true });
  mkdirSync(join(dir, "migrations"), { recursive: true });
  const res = compileDomain(spec);
  writeFileSync(join(dir, "model.als"), res.bundle.alloyAls, "utf8");
  writeFileSync(join(dir, "model.qnt"), res.bundle.quintQnt, "utf8");
  writeFileSync(join(dir, "contracts.ts"), res.bundle.effectContractsTs, "utf8");
  writeFileSync(join(dir, "schema.sql"), res.bundle.postgresSql, "utf8");
  writeFileSync(join(dir, "http.ts"), res.bundle.httpContractsTs, "utf8");
  writeFileSync(join(dir, "qa.json"), res.bundle.qaArtifactsJson, "utf8");
  writeFileSync(join(dir, "manifest.json"), JSON.stringify(res.manifest, null, 2), "utf8");
  for (const m of res.bundle.migrationSqls) {
    writeFileSync(join(dir, "migrations", `${m.id}.sql`), m.sql, "utf8");
  }
  return res;
}

const r1 = emit(join(process.cwd(), "generated/project-app"), ProjectAppDomain);
const r2 = emit(join(process.cwd(), "generated/ulysses-release"), UlyssesReleaseDomain);
console.log("Emitted ProjectApp:", r1.manifest.artifactDigest);
console.log("Emitted UlyssesRelease:", r2.manifest.artifactDigest);
