import type {
  CommandDef,
  EntityDef,
  Expr,
  FieldDef,
  InvariantDef,
} from "../../spec/src/index.js";
import { canonicalJson, type NormalizedIR } from "../../kernel/src/index.js";

export type AssumptionKind =
  | "tenantKeyMatch"
  | "producerCommandTransition"
  | "producerInvariant"
  | "producerField"
  | "consumerPreconditionBound"
  | "consumerMonotonicBound";

export interface ContextAssumption {
  readonly id: string;
  readonly description: string;
  readonly kind: AssumptionKind;
  readonly producerEntity?: string;
  readonly producerField?: string;
  readonly producerCommand?: string;
  readonly expectedToStatus?: string;
  readonly producerInvariant?: string;
  readonly consumerEntity?: string;
  readonly consumerField?: string;
  readonly consumerCommand?: string;
  readonly consumerPrecondition?: string;
  readonly consumerRelatedEntity?: string;
  readonly consumerInvariant?: string;
  readonly minValue?: number;
}

export interface ContextGuarantee {
  readonly id: string;
  readonly description: string;
  readonly entity: string;
  readonly fields?: readonly string[];
  readonly command?: string;
  readonly invariants?: readonly string[];
}

export interface ContextInterfaceContract {
  readonly producerDomain: string;
  readonly consumerDomain: string;
  readonly eventType: string;
  readonly producerCommand?: string;
  readonly consumerCommand?: string;
  readonly assumptions: readonly ContextAssumption[];
  readonly guarantees: readonly ContextGuarantee[];
}

export interface ContextCompositionResult {
  readonly compatible: boolean;
  readonly satisfiedAssumptions: string[];
  readonly unmetAssumptions: string[];
  readonly compositionalQuintSpec: string;
}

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

function exprUsesActorTenantCheck(expr: Expr): boolean {
  if (expr.op === "eq") {
    const leftActorOrg = expr.left.op === "actor" && expr.left.field === "orgId";
    const rightActorOrg = expr.right.op === "actor" && expr.right.field === "orgId";
    if (leftActorOrg || rightActorOrg) return true;
  }
  if ("left" in expr && exprUsesActorTenantCheck(expr.left)) return true;
  if ("right" in expr && exprUsesActorTenantCheck(expr.right)) return true;
  if ("arg" in expr && exprUsesActorTenantCheck(expr.arg)) return true;
  if ("args" in expr && expr.args.some(exprUsesActorTenantCheck)) return true;
  if ("antecedent" in expr && exprUsesActorTenantCheck(expr.antecedent)) return true;
  if ("consequent" in expr && exprUsesActorTenantCheck(expr.consequent)) return true;
  return false;
}

function exprUsesExistsRelated(
  expr: Expr,
  targetEntity: string,
  requiredTargetFields: readonly string[]
): boolean {
  if (expr.op === "existsRelated" && expr.targetEntity === targetEntity) {
    const boundFields = new Set(expr.bindings.map((b) => b.targetField));
    return requiredTargetFields.every((rf) => boundFields.has(rf));
  }
  if ("left" in expr && exprUsesExistsRelated(expr.left, targetEntity, requiredTargetFields)) {
    return true;
  }
  if ("right" in expr && exprUsesExistsRelated(expr.right, targetEntity, requiredTargetFields)) {
    return true;
  }
  if ("arg" in expr && exprUsesExistsRelated(expr.arg, targetEntity, requiredTargetFields)) {
    return true;
  }
  if (
    "args" in expr &&
    expr.args.some((a) => exprUsesExistsRelated(a, targetEntity, requiredTargetFields))
  ) {
    return true;
  }
  return false;
}

function findEntity(ir: NormalizedIR, name?: string): EntityDef | undefined {
  if (!name) return undefined;
  return ir.entities.find((e) => e.name === name);
}

function findField(ent: EntityDef | undefined, fieldName?: string): FieldDef | undefined {
  if (!ent || !fieldName) return undefined;
  return ent.fields.find((f) => f.name === fieldName);
}

function findCommand(ir: NormalizedIR, name?: string): CommandDef | undefined {
  if (!name) return undefined;
  return ir.commands.find((c) => c.name === name);
}

function findInvariant(ir: NormalizedIR, name?: string): InvariantDef | undefined {
  if (!name) return undefined;
  return ir.invariants.find((i) => i.name === name);
}

function hasGuaranteeForField(
  contract: ContextInterfaceContract,
  entityName: string,
  fieldName: string
): boolean {
  return contract.guarantees.some(
    (g) => g.entity === entityName && (g.fields?.includes(fieldName) ?? false)
  );
}

function hasGuaranteeForInvariant(
  contract: ContextInterfaceContract,
  entityName: string,
  invariantName: string
): boolean {
  return contract.guarantees.some(
    (g) => g.entity === entityName && (g.invariants?.includes(invariantName) ?? false)
  );
}

function hasGuaranteeForCommand(
  contract: ContextInterfaceContract,
  entityName: string,
  commandName: string
): boolean {
  return contract.guarantees.some(
    (g) => g.entity === entityName && g.command === commandName
  );
}

function sanitizeQuintIdent(raw: string): string {
  return raw.replace(/[^A-Za-z0-9_]/g, "_");
}

function emitCompositionalQuintSpec(
  producerIr: NormalizedIR,
  consumerIr: NormalizedIR,
  contract: ContextInterfaceContract,
  compatible: boolean,
  unmetAssumptions: readonly string[]
): string {
  const modName = sanitizeQuintIdent(
    `${producerIr.domainName}_${consumerIr.domainName}_Composition`
  );
  const producerEntity =
    findEntity(producerIr, "Project") ?? producerIr.entities[producerIr.entities.length - 1];
  const consumerEntity =
    findEntity(consumerIr, "OutboxEvent") ?? consumerIr.entities[consumerIr.entities.length - 1];
  const workerEntity = findEntity(consumerIr, "WorkerNode");

  const producerCmdName = contract.producerCommand ?? "archiveProject";
  const consumerCmdName = contract.consumerCommand ?? "enqueueOutbox";

  const producerFields = producerEntity
    ? producerEntity.fields.map((f) => `${f.name}: ${fieldQuintType(f)}`).join(", ")
    : "id: str, orgId: str, status: str, version: int, archivedAt: str";

  const consumerFields = consumerEntity
    ? consumerEntity.fields.map((f) => `${f.name}: ${fieldQuintType(f)}`).join(", ")
    : "id: str, orgId: str, workerId: str, fencingToken: int, status: str, retryCount: int, version: int";

  const workerFields = workerEntity
    ? workerEntity.fields.map((f) => `${f.name}: ${fieldQuintType(f)}`).join(", ")
    : "id: str, orgId: str, active: bool";

  const producerEntName = producerEntity?.name ?? "Project";
  const consumerEntName = consumerEntity?.name ?? "OutboxEvent";
  const workerEntName = workerEntity?.name ?? "WorkerNode";

  const lines: string[] = [];
  lines.push(`// Compositional Assume-Guarantee Quint 0.34 Specification`);
  lines.push(`// Producer: ${producerIr.domainName} v${producerIr.domainVersion} (${producerIr.sourceDigest.slice(0, 12)})`);
  lines.push(`// Consumer: ${consumerIr.domainName} v${consumerIr.domainVersion} (${consumerIr.sourceDigest.slice(0, 12)})`);
  lines.push(`// EventType: ${contract.eventType} (${producerCmdName} -> ${consumerCmdName})`);
  lines.push(`// ContractCompatible: ${compatible ? "true" : "false"}`);
  if (unmetAssumptions.length > 0) {
    lines.push(`// UnmetAssumptions: ${unmetAssumptions.join(", ")}`);
  }
  lines.push(`module ${modName} {`);
  lines.push(`  type ${producerEntName}Rec = { ${producerFields} }`);
  lines.push(`  type ${consumerEntName}Rec = { ${consumerFields} }`);
  lines.push(`  type ${workerEntName}Rec = { ${workerFields} }`);
  lines.push(
    `  type CoupledArchiveEvent = { projectId: str, orgId: str, archivedAt: str, outboxId: str, workerId: str }`
  );
  lines.push("");

  lines.push(`  var store_${producerEntName}: str -> ${producerEntName}Rec`);
  lines.push(`  var store_${consumerEntName}: str -> ${consumerEntName}Rec`);
  lines.push(`  var store_${workerEntName}: str -> ${workerEntName}Rec`);
  lines.push(`  var emittedEvents: str -> CoupledArchiveEvent`);
  lines.push(`  var stepIndex: int`);
  lines.push("");

  lines.push(`  action init = all {`);
  lines.push(`    store_${producerEntName}' = Map(),`);
  lines.push(`    store_${consumerEntName}' = Map(),`);
  lines.push(
    `    store_${workerEntName}' = Map("w_org1" -> { id: "w_org1", orgId: "org1", active: true }, "w_org2" -> { id: "w_org2", orgId: "org2", active: true }),`
  );
  lines.push(`    emittedEvents' = Map(),`);
  lines.push(`    stepIndex' = 0`);
  lines.push(`  }`);
  lines.push("");

  // Create/activate a project in org1 or org2
  lines.push(`  action createAndActivateProject = {`);
  lines.push(`    nondet pid = oneOf(Set("proj1", "proj2"))`);
  lines.push(`    nondet oid = oneOf(Set("org1", "org2"))`);
  lines.push(`    nondet uid = oneOf(Set("user1", "user2"))`);
  lines.push(`    val canCreate = not(store_${producerEntName}.keys().contains(pid))`);
  lines.push(
    `    val validOwner = ((oid == "org1" and uid == "user1") or (oid == "org2" and uid == "user2"))`
  );
  lines.push(
    `    val newProj = { id: pid, orgId: oid, ownerId: uid, name: "Project", status: "active", version: 1, archivedAt: "__NULL__" }`
  );
  lines.push(`    all {`);
  lines.push(
    `      store_${producerEntName}' = if (canCreate and validOwner) store_${producerEntName}.put(pid, newProj) else store_${producerEntName},`
  );
  lines.push(`      store_${consumerEntName}' = store_${consumerEntName},`);
  lines.push(`      store_${workerEntName}' = store_${workerEntName},`);
  lines.push(`      emittedEvents' = emittedEvents,`);
  lines.push(`      stepIndex' = stepIndex + 1`);
  lines.push(`    }`);
  lines.push(`  }`);
  lines.push("");

  // Coupled atomic saga: archiveProject + enqueueOutbox
  lines.push(`  action archiveProjectAndEnqueueOutbox = {`);
  lines.push(`    nondet pid = oneOf(Set("proj1", "proj2"))`);
  lines.push(`    nondet evId = oneOf(Set("outbox1", "outbox2"))`);
  lines.push(`    nondet wid = oneOf(Set("w_org1", "w_org2"))`);
  lines.push(`    nondet ts = oneOf(Set("2026-11-26T12:00:00Z"))`);
  lines.push(`    val projExists = store_${producerEntName}.keys().contains(pid)`);
  lines.push(
    `    val dummyProj = { id: "", orgId: "", ownerId: "", name: "", status: "__NONE__", version: 0, archivedAt: "__NULL__" }`
  );
  lines.push(`    val curProj = if (projExists) store_${producerEntName}.get(pid) else dummyProj`);
  lines.push(
    `    val canArchive = projExists and curProj.status.in(Set("draft", "active", "completed"))`
  );
  lines.push(
    `    val workerMatchesTenant = store_${workerEntName}.keys().exists(wk => store_${workerEntName}.get(wk).id == wid and store_${workerEntName}.get(wk).orgId == curProj.orgId)`
  );
  lines.push(`    val outboxAvailable = not(store_${consumerEntName}.keys().contains(evId))`);
  lines.push(`    val commitSaga = canArchive and workerMatchesTenant and outboxAvailable`);
  lines.push(
    `    val archivedProj = { id: curProj.id, orgId: curProj.orgId, ownerId: curProj.ownerId, name: curProj.name, status: "archived", version: curProj.version + 1, archivedAt: ts }`
  );
  lines.push(
    `    val enqueuedOutbox = { id: evId, orgId: curProj.orgId, workerId: wid, fencingToken: 0, status: "pending", retryCount: 0, version: 1 }`
  );
  lines.push(
    `    val bridgeEv = { projectId: curProj.id, orgId: curProj.orgId, archivedAt: ts, outboxId: evId, workerId: wid }`
  );
  lines.push(`    all {`);
  lines.push(
    `      store_${producerEntName}' = if (commitSaga) store_${producerEntName}.put(pid, archivedProj) else store_${producerEntName},`
  );
  lines.push(
    `      store_${consumerEntName}' = if (commitSaga) store_${consumerEntName}.put(evId, enqueuedOutbox) else store_${consumerEntName},`
  );
  lines.push(`      store_${workerEntName}' = store_${workerEntName},`);
  lines.push(
    `      emittedEvents' = if (commitSaga) emittedEvents.put(evId, bridgeEv) else emittedEvents,`
  );
  lines.push(`      stepIndex' = stepIndex + 1`);
  lines.push(`    }`);
  lines.push(`  }`);
  lines.push("");

  // Consumer lease & delivery steps
  lines.push(`  action acquireOutboxLease = {`);
  lines.push(`    nondet evId = oneOf(Set("outbox1", "outbox2"))`);
  lines.push(`    nondet wid = oneOf(Set("w_org1", "w_org2"))`);
  lines.push(`    val evExists = store_${consumerEntName}.keys().contains(evId)`);
  lines.push(
    `    val dummyEv = { id: "", orgId: "", workerId: "", fencingToken: 0, status: "__NONE__", retryCount: 0, version: 0 }`
  );
  lines.push(`    val curEv = if (evExists) store_${consumerEntName}.get(evId) else dummyEv`);
  lines.push(
    `    val workerValid = store_${workerEntName}.keys().exists(wk => store_${workerEntName}.get(wk).id == wid and store_${workerEntName}.get(wk).orgId == curEv.orgId)`
  );
  lines.push(`    val canLease = evExists and (curEv.status == "pending") and workerValid`);
  lines.push(
    `    val nextEv = { id: curEv.id, orgId: curEv.orgId, workerId: wid, fencingToken: curEv.fencingToken + 1, status: "leased", retryCount: curEv.retryCount, version: curEv.version + 1 }`
  );
  lines.push(`    all {`);
  lines.push(`      store_${producerEntName}' = store_${producerEntName},`);
  lines.push(
    `      store_${consumerEntName}' = if (canLease) store_${consumerEntName}.put(evId, nextEv) else store_${consumerEntName},`
  );
  lines.push(`      store_${workerEntName}' = store_${workerEntName},`);
  lines.push(`      emittedEvents' = emittedEvents,`);
  lines.push(`      stepIndex' = stepIndex + 1`);
  lines.push(`    }`);
  lines.push(`  }`);
  lines.push("");

  lines.push(`  action markOutboxDelivered = {`);
  lines.push(`    nondet evId = oneOf(Set("outbox1", "outbox2"))`);
  lines.push(`    val evExists = store_${consumerEntName}.keys().contains(evId)`);
  lines.push(
    `    val dummyEv = { id: "", orgId: "", workerId: "", fencingToken: 0, status: "__NONE__", retryCount: 0, version: 0 }`
  );
  lines.push(`    val curEv = if (evExists) store_${consumerEntName}.get(evId) else dummyEv`);
  lines.push(
    `    val canDeliver = evExists and (curEv.status == "leased") and (curEv.fencingToken >= 1)`
  );
  lines.push(
    `    val nextEv = { id: curEv.id, orgId: curEv.orgId, workerId: curEv.workerId, fencingToken: curEv.fencingToken, status: "delivered", retryCount: curEv.retryCount, version: curEv.version + 1 }`
  );
  lines.push(`    all {`);
  lines.push(`      store_${producerEntName}' = store_${producerEntName},`);
  lines.push(
    `      store_${consumerEntName}' = if (canDeliver) store_${consumerEntName}.put(evId, nextEv) else store_${consumerEntName},`
  );
  lines.push(`      store_${workerEntName}' = store_${workerEntName},`);
  lines.push(`      emittedEvents' = emittedEvents,`);
  lines.push(`      stepIndex' = stepIndex + 1`);
  lines.push(`    }`);
  lines.push(`  }`);
  lines.push("");

  lines.push(`  action step = any {`);
  lines.push(`    createAndActivateProject,`);
  lines.push(`    archiveProjectAndEnqueueOutbox,`);
  lines.push(`    acquireOutboxLease,`);
  lines.push(`    markOutboxDelivered`);
  lines.push(`  }`);
  lines.push("");

  // Compositional Safety Invariants
  lines.push(`  val inv_tenantIsolation: bool = store_${consumerEntName}.keys().forall(ek =>`);
  lines.push(`    val ev = store_${consumerEntName}.get(ek)`);
  lines.push(`    val workerOk = store_${workerEntName}.keys().exists(wk =>`);
  lines.push(
    `      store_${workerEntName}.get(wk).id == ev.workerId and store_${workerEntName}.get(wk).orgId == ev.orgId`
  );
  lines.push(`    )`);
  lines.push(
    `    val projOk = emittedEvents.keys().contains(ek) and store_${producerEntName}.keys().contains(emittedEvents.get(ek).projectId) and (store_${producerEntName}.get(emittedEvents.get(ek).projectId).orgId == ev.orgId)`
  );
  lines.push(`    workerOk and projOk`);
  lines.push(`  )`);
  lines.push("");

  lines.push(
    `  val inv_archivedProjectHasOutbox: bool = store_${producerEntName}.keys().forall(pk =>`
  );
  lines.push(`    val p = store_${producerEntName}.get(pk)`);
  lines.push(`    (p.status == "archived") implies (`);
  lines.push(`      p.archivedAt != "__NULL__" and`);
  lines.push(`      emittedEvents.keys().exists(ek =>`);
  lines.push(`        val bev = emittedEvents.get(ek)`);
  lines.push(
    `        bev.projectId == p.id and bev.orgId == p.orgId and store_${consumerEntName}.keys().contains(bev.outboxId) and store_${consumerEntName}.get(bev.outboxId).orgId == p.orgId`
  );
  lines.push(`      )`);
  lines.push(`    )`);
  lines.push(`  )`);
  lines.push("");

  lines.push(
    `  val inv_nonNegativeFenceAndVersion: bool = store_${consumerEntName}.keys().forall(ek =>`
  );
  lines.push(`    val ev = store_${consumerEntName}.get(ek)`);
  lines.push(
    `    (ev.fencingToken >= 0) and (ev.version >= 1) and ((ev.status == "delivered") implies (ev.fencingToken >= 1))`
  );
  lines.push(`  )`);
  lines.push("");

  lines.push(
    `  val inv_archivedTimestampSync: bool = store_${producerEntName}.keys().forall(pk =>`
  );
  lines.push(`    val p = store_${producerEntName}.get(pk)`);
  lines.push(`    ((p.status == "archived") == (p.archivedAt != "__NULL__")) and (p.version >= 1)`);
  lines.push(`  )`);
  lines.push("");

  lines.push(
    `  val allCompositionalInvariants: bool = inv_tenantIsolation and inv_archivedProjectHasOutbox and inv_nonNegativeFenceAndVersion and inv_archivedTimestampSync`
  );
  lines.push("");

  lines.push(
    `  val obs_coupled_archive_enqueue: bool = store_${consumerEntName}.keys().size() > 0 and store_${producerEntName}.keys().exists(pk => store_${producerEntName}.get(pk).status == "archived")`
  );
  lines.push(
    `  val obs_coupled_delivered: bool = store_${consumerEntName}.keys().exists(ek => store_${consumerEntName}.get(ek).status == "delivered")`
  );
  lines.push(`}`);
  lines.push("");

  return lines.join("\n");
}

/**
 * Statically verifies an assume-guarantee ContextInterfaceContract between a
 * producer domain NormalizedIR and a consumer domain NormalizedIR, and emits a
 * valid Quint 0.34 compositional module coupling the two bounded contexts.
 */
export function verifyContextComposition(
  producerIr: NormalizedIR,
  consumerIr: NormalizedIR,
  contract: ContextInterfaceContract
): ContextCompositionResult {
  const satisfiedAssumptions: string[] = [];
  const unmetAssumptions: string[] = [];

  if (producerIr.domainName !== contract.producerDomain) {
    unmetAssumptions.push(
      `producerDomainMismatch: expected '${contract.producerDomain}', got '${producerIr.domainName}'`
    );
  }
  if (consumerIr.domainName !== contract.consumerDomain) {
    unmetAssumptions.push(
      `consumerDomainMismatch: expected '${contract.consumerDomain}', got '${consumerIr.domainName}'`
    );
  }

  // Verify every declared producer guarantee actually exists in producerIr
  const invalidGuaranteeIds = new Set<string>();
  for (const g of contract.guarantees) {
    const ent = findEntity(producerIr, g.entity);
    if (!ent) {
      invalidGuaranteeIds.add(g.id);
      unmetAssumptions.push(`guarantee(${g.id}): unknown producer entity '${g.entity}'`);
      continue;
    }
    for (const fName of g.fields ?? []) {
      if (!findField(ent, fName)) {
        invalidGuaranteeIds.add(g.id);
        unmetAssumptions.push(
          `guarantee(${g.id}): unknown producer field '${g.entity}.${fName}'`
        );
      }
    }
    if (g.command) {
      const cmd = findCommand(producerIr, g.command);
      if (!cmd || cmd.targetEntity !== g.entity) {
        invalidGuaranteeIds.add(g.id);
        unmetAssumptions.push(
          `guarantee(${g.id}): command '${g.command}' missing or does not target '${g.entity}'`
        );
      }
    }
    for (const invName of g.invariants ?? []) {
      const inv = findInvariant(producerIr, invName);
      if (!inv || inv.targetEntity !== g.entity) {
        invalidGuaranteeIds.add(g.id);
        unmetAssumptions.push(
          `guarantee(${g.id}): invariant '${invName}' missing or does not target '${g.entity}'`
        );
      }
    }
  }

  // Verify every consumer assumption statically against producerIr, consumerIr, and contract.guarantees
  for (const assumption of contract.assumptions) {
    let ok = false;

    switch (assumption.kind) {
      case "tenantKeyMatch": {
        const pEntName = assumption.producerEntity ?? "Project";
        const pFieldName = assumption.producerField ?? "orgId";
        const cEntName = assumption.consumerEntity ?? "OutboxEvent";
        const cFieldName = assumption.consumerField ?? "orgId";
        const cCmdName = assumption.consumerCommand ?? contract.consumerCommand ?? "enqueueOutbox";
        const pCmdName = assumption.producerCommand ?? contract.producerCommand ?? "archiveProject";

        const pEnt = findEntity(producerIr, pEntName);
        const pField = findField(pEnt, pFieldName);
        const cEnt = findEntity(consumerIr, cEntName);
        const cField = findField(cEnt, cFieldName);
        const pCmd = findCommand(producerIr, pCmdName);
        const cCmd = findCommand(consumerIr, cCmdName);

        const typesMatch =
          pField !== undefined &&
          cField !== undefined &&
          canonicalJson(pField.type) === canonicalJson(cField.type);
        const bothTenantKeys =
          pField?.isTenantKey === true &&
          !pField.nullable &&
          cField?.isTenantKey === true &&
          !cField.nullable;

        const producerHasTenantInv = producerIr.invariants.some(
          (inv) => inv.targetEntity === pEntName && inv.category === "TenantIsolation"
        );
        const producerCmdTenantScoped = pCmd !== undefined && exprUsesActorTenantCheck(pCmd.authorize);
        const consumerCmdAcceptsTenant =
          cCmd !== undefined &&
          cCmd.inputs.some((i) => i.name === cFieldName) &&
          cCmd.effects.some((eff) => eff.field === cFieldName);
        const guaranteed = hasGuaranteeForField(contract, pEntName, pFieldName);

        ok =
          typesMatch &&
          bothTenantKeys &&
          producerHasTenantInv &&
          producerCmdTenantScoped &&
          consumerCmdAcceptsTenant &&
          guaranteed;
        break;
      }

      case "producerCommandTransition": {
        const pEntName = assumption.producerEntity ?? "Project";
        const pCmdName = assumption.producerCommand ?? contract.producerCommand ?? "archiveProject";
        const pCmd = findCommand(producerIr, pCmdName);
        const pEnt = findEntity(producerIr, pEntName);
        const statusMatches =
          !assumption.expectedToStatus ||
          (pCmd?.lifecycle?.toStatus === assumption.expectedToStatus &&
            pCmd.effects.some(
              (eff) =>
                eff.field === (pCmd.lifecycle?.statusField ?? "status") &&
                eff.value.op === "lit" &&
                eff.value.value === assumption.expectedToStatus
            ));
        const invOk =
          !assumption.producerInvariant ||
          Boolean(
            findInvariant(producerIr, assumption.producerInvariant)?.targetEntity === pEntName &&
              hasGuaranteeForInvariant(contract, pEntName, assumption.producerInvariant)
          );
        const cmdGuaranteed = hasGuaranteeForCommand(contract, pEntName, pCmdName);

        ok =
          pEnt !== undefined &&
          pCmd !== undefined &&
          pCmd.targetEntity === pEntName &&
          statusMatches &&
          invOk &&
          cmdGuaranteed;
        break;
      }

      case "producerInvariant": {
        const pEntName = assumption.producerEntity ?? "Project";
        const invName = assumption.producerInvariant;
        const inv = findInvariant(producerIr, invName);
        const guaranteed = invName ? hasGuaranteeForInvariant(contract, pEntName, invName) : false;
        ok = inv !== undefined && inv.targetEntity === pEntName && guaranteed;
        break;
      }

      case "producerField": {
        const pEntName = assumption.producerEntity ?? "Project";
        const pFieldName = assumption.producerField;
        const pEnt = findEntity(producerIr, pEntName);
        const pField = findField(pEnt, pFieldName);
        const guaranteed = pFieldName
          ? hasGuaranteeForField(contract, pEntName, pFieldName)
          : false;

        let consumerTypeOk = true;
        if (assumption.consumerEntity && assumption.consumerField) {
          const cEnt = findEntity(consumerIr, assumption.consumerEntity);
          const cField = findField(cEnt, assumption.consumerField);
          consumerTypeOk =
            pField !== undefined &&
            cField !== undefined &&
            canonicalJson(pField.type) === canonicalJson(cField.type);
        }
        ok = pField !== undefined && guaranteed && consumerTypeOk;
        break;
      }

      case "consumerPreconditionBound": {
        const pEntName = assumption.producerEntity ?? "Project";
        const pTenantField = assumption.producerField ?? "orgId";
        const cEntName = assumption.consumerEntity ?? "OutboxEvent";
        const cCmdName = assumption.consumerCommand ?? contract.consumerCommand ?? "enqueueOutbox";
        const cPrecondName = assumption.consumerPrecondition ?? "WorkerExistsInTenant";
        const relEntityName = assumption.consumerRelatedEntity ?? "WorkerNode";

        const pEnt = findEntity(producerIr, pEntName);
        const pField = findField(pEnt, pTenantField);
        const cEnt = findEntity(consumerIr, cEntName);
        const cCmd = findCommand(consumerIr, cCmdName);
        const precond = cCmd?.preconditions.find((p) => p.name === cPrecondName);
        const relCheckOk =
          precond !== undefined && exprUsesExistsRelated(precond.guard, relEntityName, ["orgId"]);
        const fkOk =
          cEnt !== undefined &&
          cEnt.foreignKeys.some(
            (fk) => fk.targetEntity === relEntityName && fk.columns.includes("orgId")
          );
        const producerTenantGuaranteed =
          pField !== undefined &&
          !pField.nullable &&
          hasGuaranteeForField(contract, pEntName, pTenantField) &&
          producerIr.invariants.some(
            (inv) => inv.targetEntity === pEntName && inv.category === "TenantIsolation"
          );

        ok = relCheckOk && fkOk && producerTenantGuaranteed;
        break;
      }

      case "consumerMonotonicBound": {
        const cEntName = assumption.consumerEntity ?? "OutboxEvent";
        const cFieldName = assumption.consumerField ?? "fencingToken";
        const cCmdName = assumption.consumerCommand ?? contract.consumerCommand ?? "enqueueOutbox";
        const cInvName = assumption.consumerInvariant ?? "MonotonicFencingToken";
        const minValue = assumption.minValue ?? 0;

        const cEnt = findEntity(consumerIr, cEntName);
        const cField = findField(cEnt, cFieldName);
        const cCmd = findCommand(consumerIr, cCmdName);
        const cInv = findInvariant(consumerIr, cInvName);

        const isIntField =
          cField !== undefined &&
          cField.type.kind === "Primitive" &&
          cField.type.primitive === "Integer";
        const initEffect = cCmd?.effects.find((eff) => eff.field === cFieldName);
        const initLitOk =
          initEffect !== undefined &&
          initEffect.value.op === "lit" &&
          typeof initEffect.value.value === "number" &&
          initEffect.value.value >= minValue;
        const invOk =
          cInv !== undefined &&
          cInv.targetEntity === cEntName &&
          cInv.monotonicField === cFieldName &&
          cInv.enforceAt.includes("PostgresDDL");

        const pEntName = assumption.producerEntity ?? "Project";
        const pCmdName = assumption.producerCommand ?? contract.producerCommand ?? "archiveProject";
        const pCmd = findCommand(producerIr, pCmdName);
        const pVersionSafe =
          pCmd !== undefined &&
          pCmd.versionChecked &&
          producerIr.invariants.some(
            (inv) => inv.targetEntity === pEntName && inv.category === "TemporalMonotonic"
          );

        ok = isIntField && initLitOk && invOk && pVersionSafe;
        break;
      }
    }

    if (ok) {
      satisfiedAssumptions.push(assumption.id);
    } else {
      unmetAssumptions.push(assumption.id);
    }
  }

  const compatible = unmetAssumptions.length === 0 && invalidGuaranteeIds.size === 0;
  const compositionalQuintSpec = emitCompositionalQuintSpec(
    producerIr,
    consumerIr,
    contract,
    compatible,
    unmetAssumptions
  );

  return {
    compatible,
    satisfiedAssumptions,
    unmetAssumptions,
    compositionalQuintSpec,
  };
}

export const PROJECT_ARCHIVE_OUTBOX_CONTRACT: ContextInterfaceContract = {
  producerDomain: "ProjectApp",
  consumerDomain: "OutboxRelay",
  eventType: "ProjectArchived",
  producerCommand: "archiveProject",
  consumerCommand: "enqueueOutbox",
  guarantees: [
    {
      id: "g_project_archive_identity_and_tenant",
      description:
        "ProjectApp guarantees Project.id, Project.orgId (non-null TenantIsolation), Project.status, Project.version, Project.archivedAt, and archiveProject command semantics.",
      entity: "Project",
      fields: ["id", "orgId", "ownerId", "status", "version", "archivedAt"],
      command: "archiveProject",
      invariants: ["TenantIsolation", "ArchivedIsTerminal", "ArchivedTimestampSync", "MonotonicVersion"],
    },
  ],
  assumptions: [
    {
      id: "orgIdMatchesTenant",
      description:
        "Project.orgId is a non-null tenant key guarded by TenantIsolation and matches OutboxEvent.orgId UUID type.",
      kind: "tenantKeyMatch",
      producerEntity: "Project",
      producerField: "orgId",
      producerCommand: "archiveProject",
      consumerEntity: "OutboxEvent",
      consumerField: "orgId",
      consumerCommand: "enqueueOutbox",
    },
    {
      id: "archiveEmitsTerminalArchivedState",
      description:
        "ProjectApp.archiveProject transitions Project to terminal 'archived' status with ArchivedIsTerminal invariant.",
      kind: "producerCommandTransition",
      producerEntity: "Project",
      producerCommand: "archiveProject",
      expectedToStatus: "archived",
      producerInvariant: "ArchivedIsTerminal",
    },
    {
      id: "archivedTimestampSynced",
      description:
        "ProjectApp enforces ArchivedTimestampSync and provides non-null archivedAt on archive.",
      kind: "producerField",
      producerEntity: "Project",
      producerField: "archivedAt",
    },
    {
      id: "workerExistsInTenant",
      description:
        "OutboxRelay.enqueueOutbox enforces WorkerExistsInTenant scoped by the guaranteed Project.orgId tenant key.",
      kind: "consumerPreconditionBound",
      producerEntity: "Project",
      producerField: "orgId",
      consumerEntity: "OutboxEvent",
      consumerCommand: "enqueueOutbox",
      consumerPrecondition: "WorkerExistsInTenant",
      consumerRelatedEntity: "WorkerNode",
    },
    {
      id: "nonNegativeFence",
      description:
        "OutboxRelay initializes fencingToken >= 0 under MonotonicFencingToken while ProjectApp.archiveProject is version-checked.",
      kind: "consumerMonotonicBound",
      producerEntity: "Project",
      producerCommand: "archiveProject",
      consumerEntity: "OutboxEvent",
      consumerField: "fencingToken",
      consumerCommand: "enqueueOutbox",
      consumerInvariant: "MonotonicFencingToken",
      minValue: 0,
    },
  ],
};
