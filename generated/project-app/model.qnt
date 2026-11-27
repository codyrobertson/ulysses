// Generated deterministically by @ulysses/compiler v0.3.0
// Domain: ProjectApp v2.0.0
// SourceDigest: f057703c53fe152ef6282a563e6f254cd5d69d4d250969cf3ab33ef98719390d
module ProjectApp {
  type MembershipRec = { id: str, userId: str, orgId: str, role: str }
  type OrganizationRec = { id: str, name: str }
  type ProjectRec = { id: str, orgId: str, ownerId: str, name: str, status: str, version: int, archivedAt: str }
  type UserRec = { id: str, email: str }
  type Actor = { id: str, role: str, orgId: str }
  type PayloadSig = { cmd: str, targetId: str, argA: str, argB: str, argC: str, numA: int }
  type IdemReceipt = { payloadSig: PayloadSig, outcome: str }
  type LastCall = {
    stepIndex: int,
    command: str,
    actorId: str,
    actorRole: str,
    actorOrgId: str,
    idempotencyKey: str,
    targetId: str,
    expectedVersion: int,
    payloadSig: PayloadSig,
    outcome: str
  }

  var store_Membership: str -> MembershipRec
  var store_Organization: str -> OrganizationRec
  var store_Project: str -> ProjectRec
  var store_User: str -> UserRec
  var idemCache: str -> IdemReceipt
  var auditCount: int
  var stepIndex: int
  var lastCall: LastCall

  action init = all {
    store_Membership' = Map("mem1" -> { id: "mem1", userId: "user1", orgId: "org1", role: "owner" }, "mem2" -> { id: "mem2", userId: "user2", orgId: "org2", role: "owner" }),
    store_Organization' = Map("org1" -> { id: "org1", name: "Org One" }, "org2" -> { id: "org2", name: "Org Two" }),
    store_Project' = Map(),
    store_User' = Map("user1" -> { id: "user1", email: "u1@org1.test" }, "user2" -> { id: "user2", email: "u2@org2.test" }, "outsider1" -> { id: "outsider1", email: "out@ext.test" }),
    idemCache' = Map(),
    auditCount' = 0,
    stepIndex' = 0,
    lastCall' = { stepIndex: -1, command: "init", actorId: "", actorRole: "", actorOrgId: "", idempotencyKey: "", targetId: "", expectedVersion: 0, payloadSig: { cmd: "init", targetId: "", argA: "", argB: "", argC: "", numA: 0 }, outcome: "Committed" }
  }

  action activateProject = {
    nondet actorId = oneOf(Set("user1", "user2", "outsider1"))
    nondet actorRole = oneOf(Set("owner", "admin", "member", "outsider"))
    nondet actorOrgId = oneOf(Set("org1", "org2"))
    nondet idemKey = oneOf(Set("k1", "k2", "k3", "k4", "k5"))
    nondet in_id = oneOf(Set("ent1", "ent2", "missing1"))
    nondet in_expectedVersion = oneOf(Set(1, 2, 3, 4, 5, 6, 7, 99))
    val actor = { id: actorId, role: actorRole, orgId: actorOrgId }
    val targetId = in_id
    val payloadSig = { cmd: "activateProject", targetId: targetId, argA: "", argB: "", argC: "", numA: in_expectedVersion }
    val recExists = store_Project.keys().contains(targetId)
    val cur = if (recExists) store_Project.get(targetId) else { id: "__NULL__", orgId: "__NULL__", ownerId: "__NULL__", name: "__NULL__", status: "__NONE__", version: 0, archivedAt: "__NULL__" }
    val isAuth = if (recExists) (((actor.orgId == cur.orgId) and actor.role.in(Set("owner", "admin")))) else true
    val hasIdem = idemCache.keys().contains(idemKey)
    val idemMatch = hasIdem and (idemCache.get(idemKey).payloadSig == payloadSig)
    val verOk = (cur.version == in_expectedVersion)
    val lifeOk = cur.status.in(Set("draft"))
    val precondOk = true
    val outcome =
      if (recExists and not(isAuth)) "Unauthorized"
      else if (hasIdem and not(idemMatch)) "IdempotencyConflict"
      else if (hasIdem and idemMatch) "IdempotencyReplay"
      else if (not(recExists)) "NotFound"
      else if (not(verOk)) "VersionConflict"
      else if (not(lifeOk)) "InvalidTransition"
      else if (not(precondOk)) "ConstraintViolation"
      else "Committed"
    val nextRec = { id: cur.id, orgId: cur.orgId, ownerId: cur.ownerId, name: cur.name, status: "active", version: (cur.version + 1), archivedAt: cur.archivedAt }
    all {
      store_Membership' = store_Membership,
      store_Organization' = store_Organization,
      store_Project' = if (outcome == "Committed") store_Project.put(targetId, nextRec) else store_Project,
      store_User' = store_User,
      idemCache' = if (outcome == "Committed") idemCache.put(idemKey, { payloadSig: payloadSig, outcome: outcome }) else idemCache,
      auditCount' = if (outcome == "Committed") auditCount + 1 else auditCount,
      stepIndex' = stepIndex + 1,
      lastCall' = { stepIndex: stepIndex, command: "activateProject", actorId: actorId, actorRole: actorRole, actorOrgId: actorOrgId, idempotencyKey: idemKey, targetId: targetId, expectedVersion: in_expectedVersion, payloadSig: payloadSig, outcome: outcome }
    }
  }

  action archiveProject = {
    nondet actorId = oneOf(Set("user1", "user2", "outsider1"))
    nondet actorRole = oneOf(Set("owner", "admin", "member", "outsider"))
    nondet actorOrgId = oneOf(Set("org1", "org2"))
    nondet idemKey = oneOf(Set("k1", "k2", "k3", "k4", "k5"))
    nondet in_id = oneOf(Set("ent1", "ent2", "missing1"))
    nondet in_expectedVersion = oneOf(Set(1, 2, 3, 4, 5, 6, 7, 99))
    nondet in_archivedAt = oneOf(Set("2026-11-26T12:00:00Z"))
    val actor = { id: actorId, role: actorRole, orgId: actorOrgId }
    val targetId = in_id
    val payloadSig = { cmd: "archiveProject", targetId: targetId, argA: in_archivedAt, argB: "", argC: "", numA: in_expectedVersion }
    val recExists = store_Project.keys().contains(targetId)
    val cur = if (recExists) store_Project.get(targetId) else { id: "__NULL__", orgId: "__NULL__", ownerId: "__NULL__", name: "__NULL__", status: "__NONE__", version: 0, archivedAt: "__NULL__" }
    val isAuth = if (recExists) (((actor.orgId == cur.orgId) and actor.role.in(Set("owner", "admin")))) else true
    val hasIdem = idemCache.keys().contains(idemKey)
    val idemMatch = hasIdem and (idemCache.get(idemKey).payloadSig == payloadSig)
    val verOk = (cur.version == in_expectedVersion)
    val lifeOk = cur.status.in(Set("draft", "active", "completed"))
    val precondOk = (in_archivedAt != "__NULL__")
    val outcome =
      if (recExists and not(isAuth)) "Unauthorized"
      else if (hasIdem and not(idemMatch)) "IdempotencyConflict"
      else if (hasIdem and idemMatch) "IdempotencyReplay"
      else if (not(recExists)) "NotFound"
      else if (not(verOk)) "VersionConflict"
      else if (not(lifeOk)) "InvalidTransition"
      else if (not(precondOk)) "ConstraintViolation"
      else "Committed"
    val nextRec = { id: cur.id, orgId: cur.orgId, ownerId: cur.ownerId, name: cur.name, status: "archived", version: (cur.version + 1), archivedAt: in_archivedAt }
    all {
      store_Membership' = store_Membership,
      store_Organization' = store_Organization,
      store_Project' = if (outcome == "Committed") store_Project.put(targetId, nextRec) else store_Project,
      store_User' = store_User,
      idemCache' = if (outcome == "Committed") idemCache.put(idemKey, { payloadSig: payloadSig, outcome: outcome }) else idemCache,
      auditCount' = if (outcome == "Committed") auditCount + 1 else auditCount,
      stepIndex' = stepIndex + 1,
      lastCall' = { stepIndex: stepIndex, command: "archiveProject", actorId: actorId, actorRole: actorRole, actorOrgId: actorOrgId, idempotencyKey: idemKey, targetId: targetId, expectedVersion: in_expectedVersion, payloadSig: payloadSig, outcome: outcome }
    }
  }

  action completeProject = {
    nondet actorId = oneOf(Set("user1", "user2", "outsider1"))
    nondet actorRole = oneOf(Set("owner", "admin", "member", "outsider"))
    nondet actorOrgId = oneOf(Set("org1", "org2"))
    nondet idemKey = oneOf(Set("k1", "k2", "k3", "k4", "k5"))
    nondet in_id = oneOf(Set("ent1", "ent2", "missing1"))
    nondet in_expectedVersion = oneOf(Set(1, 2, 3, 4, 5, 6, 7, 99))
    val actor = { id: actorId, role: actorRole, orgId: actorOrgId }
    val targetId = in_id
    val payloadSig = { cmd: "completeProject", targetId: targetId, argA: "", argB: "", argC: "", numA: in_expectedVersion }
    val recExists = store_Project.keys().contains(targetId)
    val cur = if (recExists) store_Project.get(targetId) else { id: "__NULL__", orgId: "__NULL__", ownerId: "__NULL__", name: "__NULL__", status: "__NONE__", version: 0, archivedAt: "__NULL__" }
    val isAuth = if (recExists) (((actor.orgId == cur.orgId) and actor.role.in(Set("owner", "admin")))) else true
    val hasIdem = idemCache.keys().contains(idemKey)
    val idemMatch = hasIdem and (idemCache.get(idemKey).payloadSig == payloadSig)
    val verOk = (cur.version == in_expectedVersion)
    val lifeOk = cur.status.in(Set("active"))
    val precondOk = true
    val outcome =
      if (recExists and not(isAuth)) "Unauthorized"
      else if (hasIdem and not(idemMatch)) "IdempotencyConflict"
      else if (hasIdem and idemMatch) "IdempotencyReplay"
      else if (not(recExists)) "NotFound"
      else if (not(verOk)) "VersionConflict"
      else if (not(lifeOk)) "InvalidTransition"
      else if (not(precondOk)) "ConstraintViolation"
      else "Committed"
    val nextRec = { id: cur.id, orgId: cur.orgId, ownerId: cur.ownerId, name: cur.name, status: "completed", version: (cur.version + 1), archivedAt: cur.archivedAt }
    all {
      store_Membership' = store_Membership,
      store_Organization' = store_Organization,
      store_Project' = if (outcome == "Committed") store_Project.put(targetId, nextRec) else store_Project,
      store_User' = store_User,
      idemCache' = if (outcome == "Committed") idemCache.put(idemKey, { payloadSig: payloadSig, outcome: outcome }) else idemCache,
      auditCount' = if (outcome == "Committed") auditCount + 1 else auditCount,
      stepIndex' = stepIndex + 1,
      lastCall' = { stepIndex: stepIndex, command: "completeProject", actorId: actorId, actorRole: actorRole, actorOrgId: actorOrgId, idempotencyKey: idemKey, targetId: targetId, expectedVersion: in_expectedVersion, payloadSig: payloadSig, outcome: outcome }
    }
  }

  action createProject = {
    nondet actorId = oneOf(Set("user1", "user2", "outsider1"))
    nondet actorRole = oneOf(Set("owner", "admin", "member", "outsider"))
    nondet actorOrgId = oneOf(Set("org1", "org2"))
    nondet idemKey = oneOf(Set("k1", "k2", "k3", "k4", "k5"))
    nondet in_id = oneOf(Set("ent1", "ent2", "missing1"))
    nondet in_orgId = oneOf(Set("org1", "org2"))
    nondet in_ownerId = oneOf(Set("user1", "user2", "outsider1"))
    nondet in_name = oneOf(Set("val_1", "val_2"))
    val actor = { id: actorId, role: actorRole, orgId: actorOrgId }
    val targetId = in_id
    val payloadSig = { cmd: "createProject", targetId: targetId, argA: in_orgId, argB: in_ownerId, argC: in_name, numA: 0 }
    val recExists = store_Project.keys().contains(targetId)
    val cur = if (recExists) store_Project.get(targetId) else { id: "__NULL__", orgId: "__NULL__", ownerId: "__NULL__", name: "__NULL__", status: "__NONE__", version: 0, archivedAt: "__NULL__" }
    val isAuth = ((actor.orgId == in_orgId) and actor.role.in(Set("owner", "admin")))
    val hasIdem = idemCache.keys().contains(idemKey)
    val idemMatch = hasIdem and (idemCache.get(idemKey).payloadSig == payloadSig)
    val precondOk = not(recExists) and (store_Membership.keys().exists(rk_Membership => store_Membership.get(rk_Membership).userId == in_ownerId and store_Membership.get(rk_Membership).orgId == in_orgId))
    val outcome =
      if (not(isAuth)) "Unauthorized"
      else if (hasIdem and not(idemMatch)) "IdempotencyConflict"
      else if (hasIdem and idemMatch) "IdempotencyReplay"
      else if (not(precondOk)) "ConstraintViolation"
      else "Committed"
    val nextRec = { id: in_id, orgId: in_orgId, ownerId: in_ownerId, name: in_name, status: "draft", version: 1, archivedAt: "__NULL__" }
    all {
      store_Membership' = store_Membership,
      store_Organization' = store_Organization,
      store_Project' = if (outcome == "Committed") store_Project.put(targetId, nextRec) else store_Project,
      store_User' = store_User,
      idemCache' = if (outcome == "Committed") idemCache.put(idemKey, { payloadSig: payloadSig, outcome: outcome }) else idemCache,
      auditCount' = if (outcome == "Committed") auditCount + 1 else auditCount,
      stepIndex' = stepIndex + 1,
      lastCall' = { stepIndex: stepIndex, command: "createProject", actorId: actorId, actorRole: actorRole, actorOrgId: actorOrgId, idempotencyKey: idemKey, targetId: targetId, expectedVersion: 0, payloadSig: payloadSig, outcome: outcome }
    }
  }

  action step = any {
    activateProject,
    archiveProject,
    completeProject,
    createProject
  }

  val inv_ArchivedIsTerminal: bool = store_Project.keys().forall(inv_k => (((store_Project.get(inv_k).status == "archived")) implies ((store_Project.get(inv_k).archivedAt != "__NULL__"))))
  val inv_ArchivedTimestampSync: bool = store_Project.keys().forall(inv_k => (((store_Project.get(inv_k).status == "archived")) == ((store_Project.get(inv_k).archivedAt != "__NULL__"))))
  val inv_MonotonicVersion: bool = store_Project.keys().forall(inv_k => (store_Project.get(inv_k).version >= 1))
  val inv_OwnerBelongsToOrganization: bool = store_Project.keys().forall(fk_p => store_Membership.keys().exists(rk_Membership => store_Membership.get(rk_Membership).userId == store_Project.get(fk_p).ownerId and store_Membership.get(rk_Membership).orgId == store_Project.get(fk_p).orgId))
  val inv_TenantIsolation: bool = store_Project.keys().forall(fk_p => (store_Project.get(fk_p).orgId != "__NULL__"))
  val allInvariants: bool = inv_ArchivedIsTerminal and inv_ArchivedTimestampSync and inv_MonotonicVersion and inv_OwnerBelongsToOrganization and inv_TenantIsolation

  val obs_activateProject_committed: bool = (lastCall.command == "activateProject" and lastCall.outcome == "Committed")
  val obs_archiveProject_committed: bool = (lastCall.command == "archiveProject" and lastCall.outcome == "Committed")
  val obs_completeProject_committed: bool = (lastCall.command == "completeProject" and lastCall.outcome == "Committed")
  val obs_createProject_committed: bool = (lastCall.command == "createProject" and lastCall.outcome == "Committed")
  val obs_any_rejection: bool = (lastCall.outcome != "Committed" and stepIndex > 0)
}
