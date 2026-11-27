import { describe, expect, it } from "vitest";
import { command, defineDomain, e, entity, enumType, field, invariant, t } from "../src/index.js";

describe("@ulysses/spec pure combinators", () => {
  it("constructs frozen pure ASTs without closures", () => {
    const spec = defineDomain({
      name: "Mini",
      domainVersion: "1.0.0",
      description: "Mini test domain",
      enums: [enumType("Status", ["draft", "active"])],
      entities: [
        entity({
          name: "Item",
          tableName: "items",
          fields: [
            field("id", t.uuid(), { primaryKey: true }),
            field("orgId", t.uuid(), { isTenantKey: true }),
            field("status", t.enumRef("Status"), { isStatus: true }),
            field("version", t.int(), { isVersion: true }),
          ],
        }),
      ],
      commands: [
        command({
          name: "activateItem",
          mode: "mutate",
          targetEntity: "Item",
          targetIdInput: "id",
          inputs: [field("id", t.uuid()), field("expectedVersion", t.int())],
          authorize: e.eq(e.actor("orgId"), e.target("orgId")),
          lifecycle: { statusField: "status", allowedFrom: ["draft"], toStatus: "active" },
          effects: [
            { field: "status", value: e.lit("active") },
            { field: "version", value: e.add(e.target("version"), e.lit(1)) },
          ],
        }),
      ],
      invariants: [
        invariant({
          name: "PositiveVersion",
          description: "Version is always >= 1",
          category: "TemporalMonotonic",
          targetEntity: "Item",
          formula: e.gte(e.target("version"), e.lit(1)),
          verifyIn: ["Quint"],
          enforceAt: ["PostgresDDL", "EffectGuard"],
        }),
      ],
    });

    expect(Object.isFrozen(spec)).toBe(true);
    expect(spec.kind).toBe("DomainSpec");
  });

  it("rejects closures passed into specifications (closed-world purity)", () => {
    expect(() =>
      defineDomain({
        name: "Impure",
        domainVersion: "1.0.0",
        description: "Should fail",
        entities: [],
        commands: [],
        invariants: [
          {
            kind: "Invariant",
            name: "Bad",
            description: "Contains function",
            category: "TemporalSafety",
            targetEntity: "Item",
            formula: (() => true) as unknown as ReturnType<typeof e.lit>,
            verifyIn: ["Quint"],
            enforceAt: ["EffectGuard"],
          },
        ],
      })
    ).toThrow(/Closed-world purity violation/);
  });
});
