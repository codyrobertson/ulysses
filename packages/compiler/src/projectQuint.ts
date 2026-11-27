import type { CommandDef, EntityDef, Expr, FieldDef } from "@ulysses/spec";
import type { NormalizedIR } from "@ulysses/kernel";

function fieldQuintType(f: FieldDef): string {
  if (f.type.kind === "EnumRef") return "str";
  switch (f.type.primitive) {
    case "Integer":
      return "int";
    case "Boolean":
      return "bool";
    default:
      return "str";
  }
}

function fieldZeroValue(f: FieldDef): string {
  if (f.type.kind === "EnumRef") return `"__NONE__"`;
  switch (f.type.primitive) {
    case "Integer":
      return "0";
    case "Boolean":
      return "false";
    default:
      return `"__NULL__"`;
  }
}

function quintLit(value: string | number | boolean | null): string {
  if (value === null) return `"__NULL__"`;
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "number") return String(value);
  return JSON.stringify(value);
}

function exprToQuint(
  expr: Expr,
  ctx: {
    targetVar: string;
    actorVar: string;
    inputPrefix: string;
    storePrefix: string;
    entityMap: Map<string, EntityDef>;
    entityVarMap?: Map<string, string>;
  }
): string {
  switch (expr.op) {
    case "lit":
      return quintLit(expr.value);
    case "target":
      return `${ctx.targetVar}.${expr.field}`;
    case "input":
      return `${ctx.inputPrefix}${expr.field}`;
    case "actor":
      return `${ctx.actorVar}.${expr.field}`;
    case "entityVar": {
      const mapped = ctx.entityVarMap?.get(expr.varName) ?? expr.varName;
      return `${mapped}.${expr.field}`;
    }
    case "eq":
      return `(${exprToQuint(expr.left, ctx)} == ${exprToQuint(expr.right, ctx)})`;
    case "neq":
      return `(${exprToQuint(expr.left, ctx)} != ${exprToQuint(expr.right, ctx)})`;
    case "gt":
      return `(${exprToQuint(expr.left, ctx)} > ${exprToQuint(expr.right, ctx)})`;
    case "gte":
      return `(${exprToQuint(expr.left, ctx)} >= ${exprToQuint(expr.right, ctx)})`;
    case "lt":
      return `(${exprToQuint(expr.left, ctx)} < ${exprToQuint(expr.right, ctx)})`;
    case "lte":
      return `(${exprToQuint(expr.left, ctx)} <= ${exprToQuint(expr.right, ctx)})`;
    case "add":
      return `(${exprToQuint(expr.left, ctx)} + ${exprToQuint(expr.right, ctx)})`;
    case "sub":
      return `(${exprToQuint(expr.left, ctx)} - ${exprToQuint(expr.right, ctx)})`;
    case "and":
      return `(${expr.args.map((a) => exprToQuint(a, ctx)).join(" and ")})`;
    case "or":
      return `(${expr.args.map((a) => exprToQuint(a, ctx)).join(" or ")})`;
    case "not":
      return `not(${exprToQuint(expr.arg, ctx)})`;
    case "implies":
      return `((${exprToQuint(expr.antecedent, ctx)}) implies (${exprToQuint(expr.consequent, ctx)}))`;
    case "iff":
      return `((${exprToQuint(expr.left, ctx)}) == (${exprToQuint(expr.right, ctx)}))`;
    case "inList": {
      const itemStr = exprToQuint(expr.item, ctx);
      const listStr = `Set(${expr.values.map(quintLit).join(", ")})`;
      return `${itemStr}.in(${listStr})`;
    }
    case "isNull":
      return `(${exprToQuint(expr.arg, ctx)} == "__NULL__")`;
    case "isNotNull":
      return `(${exprToQuint(expr.arg, ctx)} != "__NULL__")`;
    case "existsRelated": {
      const storeName = `store_${expr.targetEntity}`;
      const k = `rk_${expr.targetEntity}`;
      const conds = expr.bindings
        .map((b) => `${storeName}.get(${k}).${b.targetField} == ${exprToQuint(b.value, ctx)}`)
        .join(" and ");
      return `${storeName}.keys().exists(${k} => ${conds})`;
    }
    case "forallEntities": {
      const storeName = `store_${expr.entity}`;
      const k = `fk_${expr.varName}`;
      const innerCtx = { ...ctx, entityVarMap: new Map([[expr.varName, `${storeName}.get(${k})`]]) };
      return `${storeName}.keys().forall(${k} => ${exprToQuint(expr.predicate, innerCtx)})`;
    }
    case "existsEntity": {
      const storeName = `store_${expr.entity}`;
      const k = `ek_${expr.varName}`;
      const innerCtx = { ...ctx, entityVarMap: new Map([[expr.varName, `${storeName}.get(${k})`]]) };
      return `${storeName}.keys().exists(${k} => ${exprToQuint(expr.predicate, innerCtx)})`;
    }
    case "allRelatedSatisfy": {
      const storeName = `store_${expr.entity}`;
      const k = `ak_${expr.varName}`;
      const innerCtx = { ...ctx, entityVarMap: new Map([[expr.varName, `${storeName}.get(${k})`]]) };
      return `${storeName}.keys().forall(${k} => ${exprToQuint(expr.predicate, innerCtx)})`;
    }
  }
}

function inputDomainExpr(f: FieldDef, cmd: CommandDef, ir: NormalizedIR): string {
  if (f.name === "orgId") return `Set("org1", "org2")`;
  if (f.name === "ownerId" || f.name === "userId") return `Set("user1", "user2", "outsider1")`;
  if (f.name === "revisionId") return `Set("rev1", "rev2")`;
  if (f.name === "id" || f.name === cmd.targetIdInput) return `Set("ent1", "ent2", "missing1")`;
  if (f.name === "expectedVersion") return `Set(1, 2, 3, 4, 5, 6, 7, 99)`;
  if (f.name === "checksRequired") return `Set(1, 2)`;
  const ft = f.type;
  if (ft.kind === "EnumRef") {
    const en = ir.enums.find((e) => e.name === ft.enumName)!;
    return `Set(${en.values.map((v) => JSON.stringify(v)).join(", ")})`;
  }
  switch (ft.primitive) {
    case "Integer":
      return `Set(1, 2)`;
    case "Boolean":
      return `Set(true, false)`;
    case "Timestamp":
      return `Set("2026-11-26T12:00:00Z")`;
    case "Digest":
      return `Set("dig_1", "dig_2")`;
    default:
      return `Set("val_1", "val_2")`;
  }
}

function actorRolesForDomain(ir: NormalizedIR): string[] {
  const roleEnum = ir.enums.find((e) => e.name.toLowerCase().includes("role"));
  if (roleEnum) return [...roleEnum.values];
  return ["owner", "admin", "outsider"];
}

export function projectQuint(ir: NormalizedIR): string {
  const lines: string[] = [];
  const entityMap = new Map(ir.entities.map((e) => [e.name, e]));

  lines.push(`// Generated deterministically by @ulysses/compiler v${ir.compilerVersion}`);
  lines.push(`// Domain: ${ir.domainName} v${ir.domainVersion}`);
  lines.push(`// SourceDigest: ${ir.sourceDigest}`);
  lines.push(`module ${ir.domainName} {`);

  // Types
  for (const ent of ir.entities) {
    const recFields = ent.fields.map((f) => `${f.name}: ${fieldQuintType(f)}`).join(", ");
    lines.push(`  type ${ent.name}Rec = { ${recFields} }`);
  }
  lines.push(`  type Actor = { id: str, role: str, orgId: str }`);
  lines.push(`  type PayloadSig = { cmd: str, targetId: str, argA: str, argB: str, argC: str, numA: int }`);
  lines.push(`  type IdemReceipt = { payloadSig: PayloadSig, outcome: str }`);
  lines.push(`  type LastCall = {`);
  lines.push(`    stepIndex: int,`);
  lines.push(`    command: str,`);
  lines.push(`    actorId: str,`);
  lines.push(`    actorRole: str,`);
  lines.push(`    actorOrgId: str,`);
  lines.push(`    idempotencyKey: str,`);
  lines.push(`    targetId: str,`);
  lines.push(`    expectedVersion: int,`);
  lines.push(`    payloadSig: PayloadSig,`);
  lines.push(`    outcome: str`);
  lines.push(`  }`);
  lines.push("");

  // State variables
  for (const ent of ir.entities) {
    lines.push(`  var store_${ent.name}: str -> ${ent.name}Rec`);
  }
  lines.push(`  var idemCache: str -> IdemReceipt`);
  lines.push(`  var auditCount: int`);
  lines.push(`  var stepIndex: int`);
  lines.push(`  var lastCall: LastCall`);
  lines.push("");

  // Pure helpers for frame preservation
  const storeVars = ir.entities.map((e) => `store_${e.name}`);

  // Init: seed valid base fixture entities (Org/User/Membership or SourceRevision) in org1/org2
  lines.push(`  action init = all {`);
  for (const ent of ir.entities) {
    if (ent.name === "Organization") {
      lines.push(
        `    store_Organization' = Map("org1" -> { id: "org1", name: "Org One" }, "org2" -> { id: "org2", name: "Org Two" }),`
      );
    } else if (ent.name === "User") {
      lines.push(
        `    store_User' = Map("user1" -> { id: "user1", email: "u1@org1.test" }, "user2" -> { id: "user2", email: "u2@org2.test" }, "outsider1" -> { id: "outsider1", email: "out@ext.test" }),`
      );
    } else if (ent.name === "Membership") {
      lines.push(
        `    store_Membership' = Map("mem1" -> { id: "mem1", userId: "user1", orgId: "org1", role: "owner" }, "mem2" -> { id: "mem2", userId: "user2", orgId: "org2", role: "owner" }),`
      );
    } else if (ent.name === "SourceRevision") {
      lines.push(
        `    store_SourceRevision' = Map("rev1" -> { id: "rev1", orgId: "org1", revisionTag: "v1.0.0", sourceDigest: "dig_1", version: 1 }, "rev2" -> { id: "rev2", orgId: "org2", revisionTag: "v2.0.0", sourceDigest: "dig_2", version: 1 }),`
      );
    } else {
      lines.push(`    store_${ent.name}' = Map(),`);
    }
  }
  lines.push(`    idemCache' = Map(),`);
  lines.push(`    auditCount' = 0,`);
  lines.push(`    stepIndex' = 0,`);
  lines.push(
    `    lastCall' = { stepIndex: -1, command: "init", actorId: "", actorRole: "", actorOrgId: "", idempotencyKey: "", targetId: "", expectedVersion: 0, payloadSig: { cmd: "init", targetId: "", argA: "", argB: "", argC: "", numA: 0 }, outcome: "Committed" }`
  );
  lines.push(`  }`);
  lines.push("");

  const roles = actorRolesForDomain(ir);

  // Total command actions with strict outcome precedence
  for (const cmd of ir.commands) {
    const ent = entityMap.get(cmd.targetEntity)!;
    const targetStore = `store_${ent.name}`;
    const idField = cmd.targetIdInput ?? "id";

    lines.push(`  action ${cmd.name} = {`);
    lines.push(`    nondet actorId = oneOf(Set("user1", "user2", "outsider1"))`);
    lines.push(`    nondet actorRole = oneOf(Set(${roles.map((r) => JSON.stringify(r)).join(", ")}))`);
    lines.push(`    nondet actorOrgId = oneOf(Set("org1", "org2"))`);
    lines.push(`    nondet idemKey = oneOf(Set("k1", "k2", "k3", "k4", "k5"))`);
    for (const inp of cmd.inputs) {
      lines.push(`    nondet in_${inp.name} = oneOf(${inputDomainExpr(inp, cmd, ir)})`);
    }
    lines.push(`    val actor = { id: actorId, role: actorRole, orgId: actorOrgId }`);
    const strInputs = cmd.inputs.filter((i) => i.name !== idField && fieldQuintType(i) === "str");
    const intInput = cmd.inputs.find((i) => fieldQuintType(i) === "int");
    const argA = strInputs[0] ? `in_${strInputs[0].name}` : `""`;
    const argB = strInputs[1] ? `in_${strInputs[1].name}` : `""`;
    const argC = strInputs[2] ? `in_${strInputs[2].name}` : `""`;
    const numA = intInput ? `in_${intInput.name}` : `0`;
    const expectedVerExpr = cmd.inputs.some((i) => i.name === "expectedVersion")
      ? `in_expectedVersion`
      : `0`;
    lines.push(`    val targetId = in_${idField}`);
    lines.push(
      `    val payloadSig = { cmd: "${cmd.name}", targetId: targetId, argA: ${argA}, argB: ${argB}, argC: ${argC}, numA: ${numA} }`
    );
    lines.push(`    val recExists = ${targetStore}.keys().contains(targetId)`);

    if (cmd.mode === "create") {
      const dummyFields = ent.fields.map((f) => `${f.name}: ${fieldZeroValue(f)}`).join(", ");
      lines.push(`    val cur = if (recExists) ${targetStore}.get(targetId) else { ${dummyFields} }`);
      const authExpr = exprToQuint(cmd.authorize, {
        targetVar: "cur",
        actorVar: "actor",
        inputPrefix: "in_",
        storePrefix: "store_",
        entityMap,
      });
      const precondsExpr =
        cmd.preconditions.length === 0
          ? "true"
          : cmd.preconditions
              .map((p) =>
                exprToQuint(p.guard, {
                  targetVar: "cur",
                  actorVar: "actor",
                  inputPrefix: "in_",
                  storePrefix: "store_",
                  entityMap,
                })
              )
              .join(" and ");

      lines.push(`    val isAuth = ${authExpr}`);
      lines.push(`    val hasIdem = idemCache.keys().contains(idemKey)`);
      lines.push(`    val idemMatch = hasIdem and (idemCache.get(idemKey).payloadSig == payloadSig)`);
      lines.push(`    val precondOk = not(recExists) and (${precondsExpr})`);
      lines.push(`    val outcome =`);
      lines.push(`      if (not(isAuth)) "Unauthorized"`);
      lines.push(`      else if (hasIdem and not(idemMatch)) "IdempotencyConflict"`);
      lines.push(`      else if (hasIdem and idemMatch) "IdempotencyReplay"`);
      lines.push(`      else if (not(precondOk)) "ConstraintViolation"`);
      lines.push(`      else "Committed"`);
    } else {
      const dummyFields = ent.fields.map((f) => `${f.name}: ${fieldZeroValue(f)}`).join(", ");
      lines.push(`    val cur = if (recExists) ${targetStore}.get(targetId) else { ${dummyFields} }`);
      const authExpr = exprToQuint(cmd.authorize, {
        targetVar: "cur",
        actorVar: "actor",
        inputPrefix: "in_",
        storePrefix: "store_",
        entityMap,
      });
      const versionOkExpr = cmd.versionChecked ? `(cur.version == in_expectedVersion)` : `true`;
      const lifecycleOkExpr = cmd.lifecycle
        ? `cur.${cmd.lifecycle.statusField}.in(Set(${cmd.lifecycle.allowedFrom.map((s) => JSON.stringify(s)).join(", ")}))`
        : `true`;
      const precondsExpr =
        cmd.preconditions.length === 0
          ? "true"
          : cmd.preconditions
              .map((p) =>
                exprToQuint(p.guard, {
                  targetVar: "cur",
                  actorVar: "actor",
                  inputPrefix: "in_",
                  storePrefix: "store_",
                  entityMap,
                })
              )
              .join(" and ");

      lines.push(`    val isAuth = if (recExists) (${authExpr}) else true`);
      lines.push(`    val hasIdem = idemCache.keys().contains(idemKey)`);
      lines.push(`    val idemMatch = hasIdem and (idemCache.get(idemKey).payloadSig == payloadSig)`);
      lines.push(`    val verOk = ${versionOkExpr}`);
      lines.push(`    val lifeOk = ${lifecycleOkExpr}`);
      lines.push(`    val precondOk = ${precondsExpr}`);
      lines.push(`    val outcome =`);
      lines.push(`      if (recExists and not(isAuth)) "Unauthorized"`);
      lines.push(`      else if (hasIdem and not(idemMatch)) "IdempotencyConflict"`);
      lines.push(`      else if (hasIdem and idemMatch) "IdempotencyReplay"`);
      lines.push(`      else if (not(recExists)) "NotFound"`);
      lines.push(`      else if (not(verOk)) "VersionConflict"`);
      lines.push(`      else if (not(lifeOk)) "InvalidTransition"`);
      lines.push(`      else if (not(precondOk)) "ConstraintViolation"`);
      lines.push(`      else "Committed"`);
    }

    // Build updated record for Committed outcome
    const effectOverrides = new Map(cmd.effects.map((eff) => [eff.field, eff.value]));
    const updatedFields = ent.fields.map((f) => {
      const override = effectOverrides.get(f.name);
      if (override) {
        const valExpr = exprToQuint(override, {
          targetVar: "cur",
          actorVar: "actor",
          inputPrefix: "in_",
          storePrefix: "store_",
          entityMap,
        });
        return `${f.name}: ${valExpr}`;
      }
      return `${f.name}: cur.${f.name}`;
    });
    lines.push(`    val nextRec = { ${updatedFields.join(", ")} }`);
    lines.push(`    all {`);
    for (const sv of storeVars) {
      if (sv === targetStore) {
        lines.push(
          `      ${sv}' = if (outcome == "Committed") ${sv}.put(targetId, nextRec) else ${sv},`
        );
      } else {
        lines.push(`      ${sv}' = ${sv},`);
      }
    }
    lines.push(
      `      idemCache' = if (outcome == "Committed") idemCache.put(idemKey, { payloadSig: payloadSig, outcome: outcome }) else idemCache,`
    );
    lines.push(
      `      auditCount' = if (outcome == "Committed") auditCount + 1 else auditCount,`
    );
    lines.push(`      stepIndex' = stepIndex + 1,`);
    lines.push(
      `      lastCall' = { stepIndex: stepIndex, command: "${cmd.name}", actorId: actorId, actorRole: actorRole, actorOrgId: actorOrgId, idempotencyKey: idemKey, targetId: targetId, expectedVersion: ${expectedVerExpr}, payloadSig: payloadSig, outcome: outcome }`
    );
    lines.push(`    }`);
    lines.push(`  }`);
    lines.push("");
  }

  // Step action (any command)
  lines.push(`  action step = any {`);
  lines.push(ir.commands.map((c) => `    ${c.name}`).join(",\n"));
  lines.push(`  }`);
  lines.push("");

  // Invariants
  const quintInvs = ir.invariants.filter((inv) => inv.verifyIn.includes("Quint"));
  for (const inv of quintInvs) {
    const storeName = `store_${inv.targetEntity}`;
    const body =
      inv.formula.op === "forallEntities" || inv.formula.op === "existsEntity"
        ? exprToQuint(inv.formula, {
            targetVar: "x",
            actorVar: "actor",
            inputPrefix: "in_",
            storePrefix: "store_",
            entityMap,
          })
        : `${storeName}.keys().forall(inv_k => ${exprToQuint(inv.formula, {
            targetVar: `${storeName}.get(inv_k)`,
            actorVar: "actor",
            inputPrefix: "in_",
            storePrefix: "store_",
            entityMap,
          })})`;
    lines.push(`  val inv_${inv.name}: bool = ${body}`);
  }
  lines.push(
    `  val allInvariants: bool = ${quintInvs.map((i) => `inv_${i.name}`).join(" and ") || "true"}`
  );
  lines.push("");

  // Reachability / non-vacuity observations
  for (const cmd of ir.commands) {
    lines.push(
      `  val obs_${cmd.name}_committed: bool = (lastCall.command == "${cmd.name}" and lastCall.outcome == "Committed")`
    );
  }
  lines.push(`  val obs_any_rejection: bool = (lastCall.outcome != "Committed" and stepIndex > 0)`);
  lines.push(`}`);
  lines.push("");

  return lines.join("\n");
}
