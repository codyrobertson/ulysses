import { describe, expect, it } from "vitest";
import { command, e, field, t } from "@ulysses/spec";
import { applyCommandEffects, evalExpr, type EvalEnv } from "../src/index.js";

describe("@ulysses/runtime pure evaluator", () => {
  it("evaluates closed-world AST expressions and command effects deterministically", () => {
    const cmd = command({
      name: "activate",
      mode: "mutate",
      targetEntity: "Project",
      targetIdInput: "id",
      inputs: [field("id", t.uuid()), field("expectedVersion", t.int())],
      authorize: e.and(
        e.eq(e.actor("orgId"), e.target("orgId")),
        e.inList(e.actor("role"), ["owner", "admin"])
      ),
      lifecycle: { statusField: "status", allowedFrom: ["draft"], toStatus: "active" },
      effects: [
        { field: "status", value: e.lit("active") },
        { field: "version", value: e.add(e.target("version"), e.lit(1)) },
      ],
    });

    const env: EvalEnv = {
      actor: { id: "u1", role: "owner", orgId: "org1" },
      input: { id: "p1", expectedVersion: 1 },
      target: { id: "p1", orgId: "org1", status: "draft", version: 1 },
      entityVars: {},
      lookupRelated: () => false,
    };

    expect(evalExpr(cmd.authorize, env)).toBe(true);
    const next = applyCommandEffects(cmd, env);
    expect(next.status).toBe("active");
    expect(next.version).toBe(2);
  });
});
