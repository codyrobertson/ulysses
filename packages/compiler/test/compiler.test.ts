import { describe, expect, it } from "vitest";
import { ProjectAppDomain } from "@ulysses/domain-project-app";
import { UlyssesReleaseDomain } from "@ulysses/domain-ulysses-release";
import { compileDomain } from "../src/index.js";

describe("@ulysses/compiler determinism & translation validation", () => {
  it("compiles ProjectAppDomain deterministically and passes translation validation", () => {
    const r1 = compileDomain(ProjectAppDomain);
    const r2 = compileDomain(ProjectAppDomain);

    expect(r1.translationValidation.valid).toBe(true);
    expect(r1.manifest.artifactDigest).toBe(r2.manifest.artifactDigest);
    expect(r1.bundle.alloyAls).toBe(r2.bundle.alloyAls);
    expect(r1.bundle.quintQnt).toBe(r2.bundle.quintQnt);
    expect(r1.bundle.postgresSql).toBe(r2.bundle.postgresSql);
    expect(r1.bundle.effectContractsTs).toBe(r2.bundle.effectContractsTs);
    expect(r1.bundle.httpContractsTs).toBe(r2.bundle.httpContractsTs);
    expect(r1.bundle.qaArtifactsJson).toBe(r2.bundle.qaArtifactsJson);
  });

  it("produces identical outputs even if entity/command declaration arrays are reversed", () => {
    const reversed = {
      ...ProjectAppDomain,
      entities: [...ProjectAppDomain.entities].reverse(),
      commands: [...ProjectAppDomain.commands].reverse(),
      invariants: [...ProjectAppDomain.invariants].reverse(),
    };
    const r1 = compileDomain(ProjectAppDomain);
    const r2 = compileDomain(reversed);
    expect(r1.bundle.alloyAls).toContain("sig Project");
    expect(r1.bundle.quintQnt).toContain("action activateProject");
    // Individual normalized artifacts match byte-for-byte
    expect(r1.bundle.effectContractsTs.replace(/\/\/ SourceDigest: .*/, "")).toBe(
      r2.bundle.effectContractsTs.replace(/\/\/ SourceDigest: .*/, "")
    );
    expect(r1.bundle.postgresSql.replace(/-- SourceDigest: .*/, "")).toBe(
      r2.bundle.postgresSql.replace(/-- SourceDigest: .*/, "")
    );
  });

  it("compiles UlyssesReleaseDomain (meta-consistency) cleanly", () => {
    const res = compileDomain(UlyssesReleaseDomain);
    expect(res.translationValidation.valid).toBe(true);
    expect(res.bundle.quintQnt).toContain("action grantRelease");
    expect(res.bundle.postgresSql).toContain("fk_pipeline_revision_tenant");
  });
});
