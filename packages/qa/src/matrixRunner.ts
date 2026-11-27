import { Effect } from "effect";
import type { Pool } from "pg";
import type { CommandOutcome, LiteralValue } from "@ulysses/spec";
import type { NormalizedIR } from "@ulysses/kernel";
import { executeUlyssesCommand, makePgPoolLayer } from "@ulysses/runtime";
import { SYMBOLIC_TO_UUID } from "./itfReplay.js";

export interface MatrixCaseResult {
  readonly command: string;
  readonly targetOutcome: CommandOutcome;
  readonly actualOutcome: CommandOutcome;
  readonly passed: boolean;
}

/**
 * Exercises the synthesized Outcome-Precedence QA Matrix for ProjectApp commands
 * against live PostgreSQL 16 + Effect runtime.
 */
export async function runProjectAppMatrixAgainstPostgres(
  ir: NormalizedIR,
  pool: Pool,
  resetAndSeed: (p: Pool) => Promise<void>
): Promise<readonly MatrixCaseResult[]> {
  const results: MatrixCaseResult[] = [];
  const org1 = SYMBOLIC_TO_UUID.org1;
  const org2 = SYMBOLIC_TO_UUID.org2;
  const user1 = SYMBOLIC_TO_UUID.user1;
  const user2 = SYMBOLIC_TO_UUID.user2;
  const outsider = SYMBOLIC_TO_UUID.outsider1;

  const invoke = (
    commandName: string,
    actor: { id: string; role: string; orgId: string },
    idempotencyKey: string,
    input: Record<string, LiteralValue>
  ) =>
    Effect.runPromise(
      executeUlyssesCommand(ir, { commandName, actor, idempotencyKey, input }).pipe(
        Effect.provide(makePgPoolLayer(pool))
      )
    );

  const check = async (
    command: string,
    targetOutcome: CommandOutcome,
    actor: { id: string; role: string; orgId: string },
    key: string,
    input: Record<string, LiteralValue>
  ) => {
    const res = await invoke(command, actor, key, input);
    results.push({
      command,
      targetOutcome,
      actualOutcome: res.outcome,
      passed: res.outcome === targetOutcome,
    });
  };

  // --- 1. createProject ---
  await resetAndSeed(pool);
  const pCreate = "aaaa0000-0000-4000-8000-000000000001";
  await check("createProject", "Unauthorized", { id: user2, role: "owner", orgId: org2 }, "m-cp-1", {
    id: pCreate, orgId: org1, ownerId: user1, name: "A",
  });
  await check("createProject", "ConstraintViolation", { id: user1, role: "owner", orgId: org1 }, "m-cp-2", {
    id: pCreate, orgId: org1, ownerId: outsider, name: "A",
  });
  await check("createProject", "Committed", { id: user1, role: "owner", orgId: org1 }, "m-cp-3", {
    id: pCreate, orgId: org1, ownerId: user1, name: "A",
  });
  await check("createProject", "IdempotencyReplay", { id: user1, role: "owner", orgId: org1 }, "m-cp-3", {
    id: pCreate, orgId: org1, ownerId: user1, name: "A",
  });
  await check("createProject", "IdempotencyConflict", { id: user1, role: "owner", orgId: org1 }, "m-cp-3", {
    id: pCreate, orgId: org1, ownerId: user1, name: "B",
  });

  // --- 2. activateProject ---
  await resetAndSeed(pool);
  const pAct = "aaaa0000-0000-4000-8000-000000000002";
  await invoke("createProject", { id: user1, role: "owner", orgId: org1 }, "m-act-seed", {
    id: pAct, orgId: org1, ownerId: user1, name: "Act",
  });
  await check("activateProject", "Unauthorized", { id: user2, role: "owner", orgId: org2 }, "m-act-1", {
    id: pAct, expectedVersion: 1,
  });
  await check("activateProject", "NotFound", { id: user1, role: "owner", orgId: org1 }, "m-act-2", {
    id: "aaaa0000-0000-4000-8000-000000000999", expectedVersion: 1,
  });
  await check("activateProject", "VersionConflict", { id: user1, role: "owner", orgId: org1 }, "m-act-3", {
    id: pAct, expectedVersion: 99,
  });
  await check("activateProject", "Committed", { id: user1, role: "owner", orgId: org1 }, "m-act-4", {
    id: pAct, expectedVersion: 1,
  });
  await check("activateProject", "IdempotencyReplay", { id: user1, role: "owner", orgId: org1 }, "m-act-4", {
    id: pAct, expectedVersion: 1,
  });
  await check("activateProject", "IdempotencyConflict", { id: user1, role: "owner", orgId: org1 }, "m-act-4", {
    id: pAct, expectedVersion: 2,
  });
  await check("activateProject", "InvalidTransition", { id: user1, role: "owner", orgId: org1 }, "m-act-5", {
    id: pAct, expectedVersion: 2,
  });

  // --- 3. completeProject ---
  await resetAndSeed(pool);
  const pComp = "aaaa0000-0000-4000-8000-000000000003";
  await invoke("createProject", { id: user1, role: "owner", orgId: org1 }, "m-comp-seed1", {
    id: pComp, orgId: org1, ownerId: user1, name: "Comp",
  });
  // Still draft -> InvalidTransition
  await check("completeProject", "InvalidTransition", { id: user1, role: "owner", orgId: org1 }, "m-comp-1", {
    id: pComp, expectedVersion: 1,
  });
  await invoke("activateProject", { id: user1, role: "owner", orgId: org1 }, "m-comp-seed2", {
    id: pComp, expectedVersion: 1,
  });
  await check("completeProject", "Unauthorized", { id: user2, role: "owner", orgId: org2 }, "m-comp-2", {
    id: pComp, expectedVersion: 2,
  });
  await check("completeProject", "NotFound", { id: user1, role: "owner", orgId: org1 }, "m-comp-3", {
    id: "aaaa0000-0000-4000-8000-000000000999", expectedVersion: 2,
  });
  await check("completeProject", "VersionConflict", { id: user1, role: "owner", orgId: org1 }, "m-comp-4", {
    id: pComp, expectedVersion: 99,
  });
  await check("completeProject", "Committed", { id: user1, role: "owner", orgId: org1 }, "m-comp-5", {
    id: pComp, expectedVersion: 2,
  });
  await check("completeProject", "IdempotencyReplay", { id: user1, role: "owner", orgId: org1 }, "m-comp-5", {
    id: pComp, expectedVersion: 2,
  });
  await check("completeProject", "IdempotencyConflict", { id: user1, role: "owner", orgId: org1 }, "m-comp-5", {
    id: pComp, expectedVersion: 3,
  });

  // --- 4. archiveProject ---
  await resetAndSeed(pool);
  const pArch = "aaaa0000-0000-4000-8000-000000000004";
  await invoke("createProject", { id: user1, role: "owner", orgId: org1 }, "m-arch-seed", {
    id: pArch, orgId: org1, ownerId: user1, name: "Arch",
  });
  await check("archiveProject", "Unauthorized", { id: user2, role: "owner", orgId: org2 }, "m-arch-1", {
    id: pArch, expectedVersion: 1, archivedAt: "2026-11-26T12:00:00Z",
  });
  await check("archiveProject", "NotFound", { id: user1, role: "owner", orgId: org1 }, "m-arch-2", {
    id: "aaaa0000-0000-4000-8000-000000000999", expectedVersion: 1, archivedAt: "2026-11-26T12:00:00Z",
  });
  await check("archiveProject", "VersionConflict", { id: user1, role: "owner", orgId: org1 }, "m-arch-3", {
    id: pArch, expectedVersion: 99, archivedAt: "2026-11-26T12:00:00Z",
  });
  await check("archiveProject", "ConstraintViolation", { id: user1, role: "owner", orgId: org1 }, "m-arch-4", {
    id: pArch, expectedVersion: 1, archivedAt: null,
  });
  await check("archiveProject", "Committed", { id: user1, role: "owner", orgId: org1 }, "m-arch-5", {
    id: pArch, expectedVersion: 1, archivedAt: "2026-11-26T12:00:00Z",
  });
  await check("archiveProject", "IdempotencyReplay", { id: user1, role: "owner", orgId: org1 }, "m-arch-5", {
    id: pArch, expectedVersion: 1, archivedAt: "2026-11-26T12:00:00Z",
  });
  await check("archiveProject", "IdempotencyConflict", { id: user1, role: "owner", orgId: org1 }, "m-arch-5", {
    id: pArch, expectedVersion: 2, archivedAt: "2026-11-26T12:00:00Z",
  });
  await check("archiveProject", "InvalidTransition", { id: user1, role: "owner", orgId: org1 }, "m-arch-6", {
    id: pArch, expectedVersion: 2, archivedAt: "2026-11-26T12:00:00Z",
  });

  return results;
}
