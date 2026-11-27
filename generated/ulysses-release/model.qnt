// Generated deterministically by @ulysses/compiler v0.3.0
// Domain: UlyssesRelease v1.0.0
// SourceDigest: 31621795aa27d8724f7165588dfb1f03d56a2f5c81cd1b6622640ed42f1eb043
module UlyssesRelease {
  type ReleasePipelineRec = { id: str, orgId: str, revisionId: str, sourceDigest: str, artifactDigest: str, evidenceDigest: str, packageDigest: str, artifactStatus: str, checksPassed: int, checksRequired: int, packageStatus: str, releaseStatus: str, version: int }
  type SourceRevisionRec = { id: str, orgId: str, revisionTag: str, sourceDigest: str, version: int }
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

  var store_ReleasePipeline: str -> ReleasePipelineRec
  var store_SourceRevision: str -> SourceRevisionRec
  var idemCache: str -> IdemReceipt
  var auditCount: int
  var stepIndex: int
  var lastCall: LastCall

  action init = all {
    store_ReleasePipeline' = Map(),
    store_SourceRevision' = Map("rev1" -> { id: "rev1", orgId: "org1", revisionTag: "v1.0.0", sourceDigest: "dig_1", version: 1 }, "rev2" -> { id: "rev2", orgId: "org2", revisionTag: "v2.0.0", sourceDigest: "dig_2", version: 1 }),
    idemCache' = Map(),
    auditCount' = 0,
    stepIndex' = 0,
    lastCall' = { stepIndex: -1, command: "init", actorId: "", actorRole: "", actorOrgId: "", idempotencyKey: "", targetId: "", expectedVersion: 0, payloadSig: { cmd: "init", targetId: "", argA: "", argB: "", argC: "", numA: 0 }, outcome: "Committed" }
  }

  action buildPackage = {
    nondet actorId = oneOf(Set("user1", "user2", "outsider1"))
    nondet actorRole = oneOf(Set("maintainer", "verifier", "release_bot", "observer"))
    nondet actorOrgId = oneOf(Set("org1", "org2"))
    nondet idemKey = oneOf(Set("k1", "k2", "k3", "k4", "k5"))
    nondet in_id = oneOf(Set("ent1", "ent2", "missing1"))
    nondet in_expectedVersion = oneOf(Set(1, 2, 3, 4, 5, 6, 7, 99))
    nondet in_packageDigest = oneOf(Set("dig_1", "dig_2"))
    val actor = { id: actorId, role: actorRole, orgId: actorOrgId }
    val targetId = in_id
    val payloadSig = { cmd: "buildPackage", targetId: targetId, argA: in_packageDigest, argB: "", argC: "", numA: in_expectedVersion }
    val recExists = store_ReleasePipeline.keys().contains(targetId)
    val cur = if (recExists) store_ReleasePipeline.get(targetId) else { id: "__NULL__", orgId: "__NULL__", revisionId: "__NULL__", sourceDigest: "__NULL__", artifactDigest: "__NULL__", evidenceDigest: "__NULL__", packageDigest: "__NULL__", artifactStatus: "__NONE__", checksPassed: 0, checksRequired: 0, packageStatus: "__NONE__", releaseStatus: "__NONE__", version: 0 }
    val isAuth = if (recExists) (((actor.orgId == cur.orgId) and actor.role.in(Set("maintainer", "release_bot")))) else true
    val hasIdem = idemCache.keys().contains(idemKey)
    val idemMatch = hasIdem and (idemCache.get(idemKey).payloadSig == payloadSig)
    val verOk = (cur.version == in_expectedVersion)
    val lifeOk = true
    val precondOk = (cur.artifactStatus == "generated") and (cur.checksPassed >= cur.checksRequired)
    val outcome =
      if (recExists and not(isAuth)) "Unauthorized"
      else if (hasIdem and not(idemMatch)) "IdempotencyConflict"
      else if (hasIdem and idemMatch) "IdempotencyReplay"
      else if (not(recExists)) "NotFound"
      else if (not(verOk)) "VersionConflict"
      else if (not(lifeOk)) "InvalidTransition"
      else if (not(precondOk)) "ConstraintViolation"
      else "Committed"
    val nextRec = { id: cur.id, orgId: cur.orgId, revisionId: cur.revisionId, sourceDigest: cur.sourceDigest, artifactDigest: cur.artifactDigest, evidenceDigest: cur.evidenceDigest, packageDigest: in_packageDigest, artifactStatus: cur.artifactStatus, checksPassed: cur.checksPassed, checksRequired: cur.checksRequired, packageStatus: "built", releaseStatus: cur.releaseStatus, version: (cur.version + 1) }
    all {
      store_ReleasePipeline' = if (outcome == "Committed") store_ReleasePipeline.put(targetId, nextRec) else store_ReleasePipeline,
      store_SourceRevision' = store_SourceRevision,
      idemCache' = if (outcome == "Committed") idemCache.put(idemKey, { payloadSig: payloadSig, outcome: outcome }) else idemCache,
      auditCount' = if (outcome == "Committed") auditCount + 1 else auditCount,
      stepIndex' = stepIndex + 1,
      lastCall' = { stepIndex: stepIndex, command: "buildPackage", actorId: actorId, actorRole: actorRole, actorOrgId: actorOrgId, idempotencyKey: idemKey, targetId: targetId, expectedVersion: in_expectedVersion, payloadSig: payloadSig, outcome: outcome }
    }
  }

  action editSource = {
    nondet actorId = oneOf(Set("user1", "user2", "outsider1"))
    nondet actorRole = oneOf(Set("maintainer", "verifier", "release_bot", "observer"))
    nondet actorOrgId = oneOf(Set("org1", "org2"))
    nondet idemKey = oneOf(Set("k1", "k2", "k3", "k4", "k5"))
    nondet in_id = oneOf(Set("ent1", "ent2", "missing1"))
    nondet in_expectedVersion = oneOf(Set(1, 2, 3, 4, 5, 6, 7, 99))
    nondet in_newSourceDigest = oneOf(Set("dig_1", "dig_2"))
    val actor = { id: actorId, role: actorRole, orgId: actorOrgId }
    val targetId = in_id
    val payloadSig = { cmd: "editSource", targetId: targetId, argA: in_newSourceDigest, argB: "", argC: "", numA: in_expectedVersion }
    val recExists = store_ReleasePipeline.keys().contains(targetId)
    val cur = if (recExists) store_ReleasePipeline.get(targetId) else { id: "__NULL__", orgId: "__NULL__", revisionId: "__NULL__", sourceDigest: "__NULL__", artifactDigest: "__NULL__", evidenceDigest: "__NULL__", packageDigest: "__NULL__", artifactStatus: "__NONE__", checksPassed: 0, checksRequired: 0, packageStatus: "__NONE__", releaseStatus: "__NONE__", version: 0 }
    val isAuth = if (recExists) (((actor.orgId == cur.orgId) and actor.role.in(Set("maintainer")))) else true
    val hasIdem = idemCache.keys().contains(idemKey)
    val idemMatch = hasIdem and (idemCache.get(idemKey).payloadSig == payloadSig)
    val verOk = (cur.version == in_expectedVersion)
    val lifeOk = true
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
    val nextRec = { id: cur.id, orgId: cur.orgId, revisionId: cur.revisionId, sourceDigest: in_newSourceDigest, artifactDigest: "__NULL__", evidenceDigest: "__NULL__", packageDigest: "__NULL__", artifactStatus: "stale", checksPassed: 0, checksRequired: cur.checksRequired, packageStatus: "invalidated", releaseStatus: "revoked", version: (cur.version + 1) }
    all {
      store_ReleasePipeline' = if (outcome == "Committed") store_ReleasePipeline.put(targetId, nextRec) else store_ReleasePipeline,
      store_SourceRevision' = store_SourceRevision,
      idemCache' = if (outcome == "Committed") idemCache.put(idemKey, { payloadSig: payloadSig, outcome: outcome }) else idemCache,
      auditCount' = if (outcome == "Committed") auditCount + 1 else auditCount,
      stepIndex' = stepIndex + 1,
      lastCall' = { stepIndex: stepIndex, command: "editSource", actorId: actorId, actorRole: actorRole, actorOrgId: actorOrgId, idempotencyKey: idemKey, targetId: targetId, expectedVersion: in_expectedVersion, payloadSig: payloadSig, outcome: outcome }
    }
  }

  action generateArtifacts = {
    nondet actorId = oneOf(Set("user1", "user2", "outsider1"))
    nondet actorRole = oneOf(Set("maintainer", "verifier", "release_bot", "observer"))
    nondet actorOrgId = oneOf(Set("org1", "org2"))
    nondet idemKey = oneOf(Set("k1", "k2", "k3", "k4", "k5"))
    nondet in_id = oneOf(Set("ent1", "ent2", "missing1"))
    nondet in_expectedVersion = oneOf(Set(1, 2, 3, 4, 5, 6, 7, 99))
    nondet in_artifactDigest = oneOf(Set("dig_1", "dig_2"))
    val actor = { id: actorId, role: actorRole, orgId: actorOrgId }
    val targetId = in_id
    val payloadSig = { cmd: "generateArtifacts", targetId: targetId, argA: in_artifactDigest, argB: "", argC: "", numA: in_expectedVersion }
    val recExists = store_ReleasePipeline.keys().contains(targetId)
    val cur = if (recExists) store_ReleasePipeline.get(targetId) else { id: "__NULL__", orgId: "__NULL__", revisionId: "__NULL__", sourceDigest: "__NULL__", artifactDigest: "__NULL__", evidenceDigest: "__NULL__", packageDigest: "__NULL__", artifactStatus: "__NONE__", checksPassed: 0, checksRequired: 0, packageStatus: "__NONE__", releaseStatus: "__NONE__", version: 0 }
    val isAuth = if (recExists) (((actor.orgId == cur.orgId) and actor.role.in(Set("maintainer", "release_bot")))) else true
    val hasIdem = idemCache.keys().contains(idemKey)
    val idemMatch = hasIdem and (idemCache.get(idemKey).payloadSig == payloadSig)
    val verOk = (cur.version == in_expectedVersion)
    val lifeOk = true
    val precondOk = (in_artifactDigest != "__NULL__")
    val outcome =
      if (recExists and not(isAuth)) "Unauthorized"
      else if (hasIdem and not(idemMatch)) "IdempotencyConflict"
      else if (hasIdem and idemMatch) "IdempotencyReplay"
      else if (not(recExists)) "NotFound"
      else if (not(verOk)) "VersionConflict"
      else if (not(lifeOk)) "InvalidTransition"
      else if (not(precondOk)) "ConstraintViolation"
      else "Committed"
    val nextRec = { id: cur.id, orgId: cur.orgId, revisionId: cur.revisionId, sourceDigest: cur.sourceDigest, artifactDigest: in_artifactDigest, evidenceDigest: "__NULL__", packageDigest: "__NULL__", artifactStatus: "generated", checksPassed: 0, checksRequired: cur.checksRequired, packageStatus: "unbuilt", releaseStatus: "pending", version: (cur.version + 1) }
    all {
      store_ReleasePipeline' = if (outcome == "Committed") store_ReleasePipeline.put(targetId, nextRec) else store_ReleasePipeline,
      store_SourceRevision' = store_SourceRevision,
      idemCache' = if (outcome == "Committed") idemCache.put(idemKey, { payloadSig: payloadSig, outcome: outcome }) else idemCache,
      auditCount' = if (outcome == "Committed") auditCount + 1 else auditCount,
      stepIndex' = stepIndex + 1,
      lastCall' = { stepIndex: stepIndex, command: "generateArtifacts", actorId: actorId, actorRole: actorRole, actorOrgId: actorOrgId, idempotencyKey: idemKey, targetId: targetId, expectedVersion: in_expectedVersion, payloadSig: payloadSig, outcome: outcome }
    }
  }

  action grantRelease = {
    nondet actorId = oneOf(Set("user1", "user2", "outsider1"))
    nondet actorRole = oneOf(Set("maintainer", "verifier", "release_bot", "observer"))
    nondet actorOrgId = oneOf(Set("org1", "org2"))
    nondet idemKey = oneOf(Set("k1", "k2", "k3", "k4", "k5"))
    nondet in_id = oneOf(Set("ent1", "ent2", "missing1"))
    nondet in_expectedVersion = oneOf(Set(1, 2, 3, 4, 5, 6, 7, 99))
    val actor = { id: actorId, role: actorRole, orgId: actorOrgId }
    val targetId = in_id
    val payloadSig = { cmd: "grantRelease", targetId: targetId, argA: "", argB: "", argC: "", numA: in_expectedVersion }
    val recExists = store_ReleasePipeline.keys().contains(targetId)
    val cur = if (recExists) store_ReleasePipeline.get(targetId) else { id: "__NULL__", orgId: "__NULL__", revisionId: "__NULL__", sourceDigest: "__NULL__", artifactDigest: "__NULL__", evidenceDigest: "__NULL__", packageDigest: "__NULL__", artifactStatus: "__NONE__", checksPassed: 0, checksRequired: 0, packageStatus: "__NONE__", releaseStatus: "__NONE__", version: 0 }
    val isAuth = if (recExists) (((actor.orgId == cur.orgId) and actor.role.in(Set("release_bot")))) else true
    val hasIdem = idemCache.keys().contains(idemKey)
    val idemMatch = hasIdem and (idemCache.get(idemKey).payloadSig == payloadSig)
    val verOk = (cur.version == in_expectedVersion)
    val lifeOk = cur.releaseStatus.in(Set("pending", "revoked"))
    val precondOk = ((cur.artifactStatus == "generated") and (cur.artifactDigest != "__NULL__")) and ((cur.checksPassed >= cur.checksRequired) and (cur.evidenceDigest != "__NULL__")) and ((cur.packageStatus == "built") and (cur.packageDigest != "__NULL__"))
    val outcome =
      if (recExists and not(isAuth)) "Unauthorized"
      else if (hasIdem and not(idemMatch)) "IdempotencyConflict"
      else if (hasIdem and idemMatch) "IdempotencyReplay"
      else if (not(recExists)) "NotFound"
      else if (not(verOk)) "VersionConflict"
      else if (not(lifeOk)) "InvalidTransition"
      else if (not(precondOk)) "ConstraintViolation"
      else "Committed"
    val nextRec = { id: cur.id, orgId: cur.orgId, revisionId: cur.revisionId, sourceDigest: cur.sourceDigest, artifactDigest: cur.artifactDigest, evidenceDigest: cur.evidenceDigest, packageDigest: cur.packageDigest, artifactStatus: cur.artifactStatus, checksPassed: cur.checksPassed, checksRequired: cur.checksRequired, packageStatus: cur.packageStatus, releaseStatus: "granted", version: (cur.version + 1) }
    all {
      store_ReleasePipeline' = if (outcome == "Committed") store_ReleasePipeline.put(targetId, nextRec) else store_ReleasePipeline,
      store_SourceRevision' = store_SourceRevision,
      idemCache' = if (outcome == "Committed") idemCache.put(idemKey, { payloadSig: payloadSig, outcome: outcome }) else idemCache,
      auditCount' = if (outcome == "Committed") auditCount + 1 else auditCount,
      stepIndex' = stepIndex + 1,
      lastCall' = { stepIndex: stepIndex, command: "grantRelease", actorId: actorId, actorRole: actorRole, actorOrgId: actorOrgId, idempotencyKey: idemKey, targetId: targetId, expectedVersion: in_expectedVersion, payloadSig: payloadSig, outcome: outcome }
    }
  }

  action initPipeline = {
    nondet actorId = oneOf(Set("user1", "user2", "outsider1"))
    nondet actorRole = oneOf(Set("maintainer", "verifier", "release_bot", "observer"))
    nondet actorOrgId = oneOf(Set("org1", "org2"))
    nondet idemKey = oneOf(Set("k1", "k2", "k3", "k4", "k5"))
    nondet in_id = oneOf(Set("ent1", "ent2", "missing1"))
    nondet in_orgId = oneOf(Set("org1", "org2"))
    nondet in_revisionId = oneOf(Set("rev1", "rev2"))
    nondet in_sourceDigest = oneOf(Set("dig_1", "dig_2"))
    nondet in_checksRequired = oneOf(Set(1, 2))
    val actor = { id: actorId, role: actorRole, orgId: actorOrgId }
    val targetId = in_id
    val payloadSig = { cmd: "initPipeline", targetId: targetId, argA: in_orgId, argB: in_revisionId, argC: in_sourceDigest, numA: in_checksRequired }
    val recExists = store_ReleasePipeline.keys().contains(targetId)
    val cur = if (recExists) store_ReleasePipeline.get(targetId) else { id: "__NULL__", orgId: "__NULL__", revisionId: "__NULL__", sourceDigest: "__NULL__", artifactDigest: "__NULL__", evidenceDigest: "__NULL__", packageDigest: "__NULL__", artifactStatus: "__NONE__", checksPassed: 0, checksRequired: 0, packageStatus: "__NONE__", releaseStatus: "__NONE__", version: 0 }
    val isAuth = ((actor.orgId == in_orgId) and actor.role.in(Set("maintainer", "release_bot")))
    val hasIdem = idemCache.keys().contains(idemKey)
    val idemMatch = hasIdem and (idemCache.get(idemKey).payloadSig == payloadSig)
    val precondOk = not(recExists) and (store_SourceRevision.keys().exists(rk_SourceRevision => store_SourceRevision.get(rk_SourceRevision).id == in_revisionId and store_SourceRevision.get(rk_SourceRevision).orgId == in_orgId) and (in_checksRequired >= 1))
    val outcome =
      if (not(isAuth)) "Unauthorized"
      else if (hasIdem and not(idemMatch)) "IdempotencyConflict"
      else if (hasIdem and idemMatch) "IdempotencyReplay"
      else if (not(precondOk)) "ConstraintViolation"
      else "Committed"
    val nextRec = { id: in_id, orgId: in_orgId, revisionId: in_revisionId, sourceDigest: in_sourceDigest, artifactDigest: "__NULL__", evidenceDigest: "__NULL__", packageDigest: "__NULL__", artifactStatus: "missing", checksPassed: 0, checksRequired: in_checksRequired, packageStatus: "unbuilt", releaseStatus: "pending", version: 1 }
    all {
      store_ReleasePipeline' = if (outcome == "Committed") store_ReleasePipeline.put(targetId, nextRec) else store_ReleasePipeline,
      store_SourceRevision' = store_SourceRevision,
      idemCache' = if (outcome == "Committed") idemCache.put(idemKey, { payloadSig: payloadSig, outcome: outcome }) else idemCache,
      auditCount' = if (outcome == "Committed") auditCount + 1 else auditCount,
      stepIndex' = stepIndex + 1,
      lastCall' = { stepIndex: stepIndex, command: "initPipeline", actorId: actorId, actorRole: actorRole, actorOrgId: actorOrgId, idempotencyKey: idemKey, targetId: targetId, expectedVersion: 0, payloadSig: payloadSig, outcome: outcome }
    }
  }

  action recordVerificationFail = {
    nondet actorId = oneOf(Set("user1", "user2", "outsider1"))
    nondet actorRole = oneOf(Set("maintainer", "verifier", "release_bot", "observer"))
    nondet actorOrgId = oneOf(Set("org1", "org2"))
    nondet idemKey = oneOf(Set("k1", "k2", "k3", "k4", "k5"))
    nondet in_id = oneOf(Set("ent1", "ent2", "missing1"))
    nondet in_expectedVersion = oneOf(Set(1, 2, 3, 4, 5, 6, 7, 99))
    val actor = { id: actorId, role: actorRole, orgId: actorOrgId }
    val targetId = in_id
    val payloadSig = { cmd: "recordVerificationFail", targetId: targetId, argA: "", argB: "", argC: "", numA: in_expectedVersion }
    val recExists = store_ReleasePipeline.keys().contains(targetId)
    val cur = if (recExists) store_ReleasePipeline.get(targetId) else { id: "__NULL__", orgId: "__NULL__", revisionId: "__NULL__", sourceDigest: "__NULL__", artifactDigest: "__NULL__", evidenceDigest: "__NULL__", packageDigest: "__NULL__", artifactStatus: "__NONE__", checksPassed: 0, checksRequired: 0, packageStatus: "__NONE__", releaseStatus: "__NONE__", version: 0 }
    val isAuth = if (recExists) (((actor.orgId == cur.orgId) and actor.role.in(Set("verifier")))) else true
    val hasIdem = idemCache.keys().contains(idemKey)
    val idemMatch = hasIdem and (idemCache.get(idemKey).payloadSig == payloadSig)
    val verOk = (cur.version == in_expectedVersion)
    val lifeOk = true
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
    val nextRec = { id: cur.id, orgId: cur.orgId, revisionId: cur.revisionId, sourceDigest: cur.sourceDigest, artifactDigest: cur.artifactDigest, evidenceDigest: "__NULL__", packageDigest: "__NULL__", artifactStatus: cur.artifactStatus, checksPassed: 0, checksRequired: cur.checksRequired, packageStatus: "invalidated", releaseStatus: "revoked", version: (cur.version + 1) }
    all {
      store_ReleasePipeline' = if (outcome == "Committed") store_ReleasePipeline.put(targetId, nextRec) else store_ReleasePipeline,
      store_SourceRevision' = store_SourceRevision,
      idemCache' = if (outcome == "Committed") idemCache.put(idemKey, { payloadSig: payloadSig, outcome: outcome }) else idemCache,
      auditCount' = if (outcome == "Committed") auditCount + 1 else auditCount,
      stepIndex' = stepIndex + 1,
      lastCall' = { stepIndex: stepIndex, command: "recordVerificationFail", actorId: actorId, actorRole: actorRole, actorOrgId: actorOrgId, idempotencyKey: idemKey, targetId: targetId, expectedVersion: in_expectedVersion, payloadSig: payloadSig, outcome: outcome }
    }
  }

  action recordVerificationPass = {
    nondet actorId = oneOf(Set("user1", "user2", "outsider1"))
    nondet actorRole = oneOf(Set("maintainer", "verifier", "release_bot", "observer"))
    nondet actorOrgId = oneOf(Set("org1", "org2"))
    nondet idemKey = oneOf(Set("k1", "k2", "k3", "k4", "k5"))
    nondet in_id = oneOf(Set("ent1", "ent2", "missing1"))
    nondet in_expectedVersion = oneOf(Set(1, 2, 3, 4, 5, 6, 7, 99))
    nondet in_evidenceDigest = oneOf(Set("dig_1", "dig_2"))
    val actor = { id: actorId, role: actorRole, orgId: actorOrgId }
    val targetId = in_id
    val payloadSig = { cmd: "recordVerificationPass", targetId: targetId, argA: in_evidenceDigest, argB: "", argC: "", numA: in_expectedVersion }
    val recExists = store_ReleasePipeline.keys().contains(targetId)
    val cur = if (recExists) store_ReleasePipeline.get(targetId) else { id: "__NULL__", orgId: "__NULL__", revisionId: "__NULL__", sourceDigest: "__NULL__", artifactDigest: "__NULL__", evidenceDigest: "__NULL__", packageDigest: "__NULL__", artifactStatus: "__NONE__", checksPassed: 0, checksRequired: 0, packageStatus: "__NONE__", releaseStatus: "__NONE__", version: 0 }
    val isAuth = if (recExists) (((actor.orgId == cur.orgId) and actor.role.in(Set("verifier")))) else true
    val hasIdem = idemCache.keys().contains(idemKey)
    val idemMatch = hasIdem and (idemCache.get(idemKey).payloadSig == payloadSig)
    val verOk = (cur.version == in_expectedVersion)
    val lifeOk = true
    val precondOk = (cur.artifactStatus == "generated") and (cur.checksPassed < cur.checksRequired)
    val outcome =
      if (recExists and not(isAuth)) "Unauthorized"
      else if (hasIdem and not(idemMatch)) "IdempotencyConflict"
      else if (hasIdem and idemMatch) "IdempotencyReplay"
      else if (not(recExists)) "NotFound"
      else if (not(verOk)) "VersionConflict"
      else if (not(lifeOk)) "InvalidTransition"
      else if (not(precondOk)) "ConstraintViolation"
      else "Committed"
    val nextRec = { id: cur.id, orgId: cur.orgId, revisionId: cur.revisionId, sourceDigest: cur.sourceDigest, artifactDigest: cur.artifactDigest, evidenceDigest: in_evidenceDigest, packageDigest: cur.packageDigest, artifactStatus: cur.artifactStatus, checksPassed: (cur.checksPassed + 1), checksRequired: cur.checksRequired, packageStatus: cur.packageStatus, releaseStatus: cur.releaseStatus, version: (cur.version + 1) }
    all {
      store_ReleasePipeline' = if (outcome == "Committed") store_ReleasePipeline.put(targetId, nextRec) else store_ReleasePipeline,
      store_SourceRevision' = store_SourceRevision,
      idemCache' = if (outcome == "Committed") idemCache.put(idemKey, { payloadSig: payloadSig, outcome: outcome }) else idemCache,
      auditCount' = if (outcome == "Committed") auditCount + 1 else auditCount,
      stepIndex' = stepIndex + 1,
      lastCall' = { stepIndex: stepIndex, command: "recordVerificationPass", actorId: actorId, actorRole: actorRole, actorOrgId: actorOrgId, idempotencyKey: idemKey, targetId: targetId, expectedVersion: in_expectedVersion, payloadSig: payloadSig, outcome: outcome }
    }
  }

  action step = any {
    buildPackage,
    editSource,
    generateArtifacts,
    grantRelease,
    initPipeline,
    recordVerificationFail,
    recordVerificationPass
  }

  val inv_MonotonicPipelineVersion: bool = store_ReleasePipeline.keys().forall(inv_k => (store_ReleasePipeline.get(inv_k).version >= 1))
  val inv_PackageRequiresPassingEvidence: bool = store_ReleasePipeline.keys().forall(inv_k => (((store_ReleasePipeline.get(inv_k).packageStatus == "built")) implies (((store_ReleasePipeline.get(inv_k).artifactStatus == "generated") and (store_ReleasePipeline.get(inv_k).checksPassed >= store_ReleasePipeline.get(inv_k).checksRequired) and (store_ReleasePipeline.get(inv_k).artifactDigest != "__NULL__") and (store_ReleasePipeline.get(inv_k).evidenceDigest != "__NULL__")))))
  val inv_PipelineBoundToTenantRevision: bool = store_ReleasePipeline.keys().forall(fk_rp => store_SourceRevision.keys().exists(rk_SourceRevision => store_SourceRevision.get(rk_SourceRevision).id == store_ReleasePipeline.get(fk_rp).revisionId and store_SourceRevision.get(rk_SourceRevision).orgId == store_ReleasePipeline.get(fk_rp).orgId))
  val inv_ReleaseRequiresBuiltAndCurrent: bool = store_ReleasePipeline.keys().forall(inv_k => (((store_ReleasePipeline.get(inv_k).releaseStatus == "granted")) implies (((store_ReleasePipeline.get(inv_k).artifactStatus == "generated") and (store_ReleasePipeline.get(inv_k).packageStatus == "built") and (store_ReleasePipeline.get(inv_k).checksPassed >= store_ReleasePipeline.get(inv_k).checksRequired) and (store_ReleasePipeline.get(inv_k).packageDigest != "__NULL__")))))
  val allInvariants: bool = inv_MonotonicPipelineVersion and inv_PackageRequiresPassingEvidence and inv_PipelineBoundToTenantRevision and inv_ReleaseRequiresBuiltAndCurrent

  val obs_buildPackage_committed: bool = (lastCall.command == "buildPackage" and lastCall.outcome == "Committed")
  val obs_editSource_committed: bool = (lastCall.command == "editSource" and lastCall.outcome == "Committed")
  val obs_generateArtifacts_committed: bool = (lastCall.command == "generateArtifacts" and lastCall.outcome == "Committed")
  val obs_grantRelease_committed: bool = (lastCall.command == "grantRelease" and lastCall.outcome == "Committed")
  val obs_initPipeline_committed: bool = (lastCall.command == "initPipeline" and lastCall.outcome == "Committed")
  val obs_recordVerificationFail_committed: bool = (lastCall.command == "recordVerificationFail" and lastCall.outcome == "Committed")
  val obs_recordVerificationPass_committed: bool = (lastCall.command == "recordVerificationPass" and lastCall.outcome == "Committed")
  val obs_any_rejection: bool = (lastCall.outcome != "Committed" and stepIndex > 0)
}
