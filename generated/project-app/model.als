// Generated deterministically by @ulysses/compiler v0.3.0
// Domain: ProjectApp v2.0.0
// SourceDigest: f057703c53fe152ef6282a563e6f254cd5d69d4d250969cf3ab33ef98719390d
module ProjectApp

sig UUID {}
sig StringVal {}
sig TimestampVal {}
sig DigestVal {}
abstract sig BoolVal {}
one sig BoolTrue, BoolFalse extends BoolVal {}

abstract sig ActorRole {}
one sig Enum_owner, Enum_admin, Enum_member, Enum_outsider extends ActorRole {}

abstract sig ProjectStatus {}
one sig Enum_draft, Enum_active, Enum_completed, Enum_archived extends ProjectStatus {}

sig Membership {
  id: one UUID,
  userId: one UUID,
  orgId: one UUID,
  role: one ActorRole
}

sig Organization {
  id: one UUID,
  name: one StringVal
}

sig Project {
  id: one UUID,
  orgId: one UUID,
  ownerId: one UUID,
  name: one StringVal,
  status: one ProjectStatus,
  version: one Int,
  archivedAt: lone TimestampVal
}

sig User {
  id: one UUID,
  email: one StringVal
}

fact PK_Membership {
  all disj a, b: Membership | a.id != b.id
}

fact UQ_uq_memberships_user_org {
  all disj a, b: Membership | not (a.userId = b.userId and a.orgId = b.orgId)
}

fact FK_fk_membership_user {
  all e: Membership | some t: User | t.id = e.userId
}

fact FK_fk_membership_org {
  all e: Membership | some t: Organization | t.id = e.orgId
}

fact PK_Organization {
  all disj a, b: Organization | a.id != b.id
}

fact PK_Project {
  all disj a, b: Project | a.id != b.id
}

fact FK_fk_project_owner_membership {
  all e: Project | some t: Membership | t.userId = e.ownerId and t.orgId = e.orgId
}

fact PK_User {
  all disj a, b: User | a.id != b.id
}

assert OwnerBelongsToOrganization {
  (all p: Project | (some rel_membership: Membership | rel_membership.userId = p.ownerId and rel_membership.orgId = p.orgId))
}
check OwnerBelongsToOrganization for 5

assert TenantIsolation {
  (all p: Project | (some p.orgId))
}
check TenantIsolation for 5

pred NonVacuityWitness {
  some Membership
  some Organization
  some Project
  some User
}
run NonVacuityWitness for 4
