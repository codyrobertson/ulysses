import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { Either, Schema } from "effect";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ProjectAppDomain } from "../../../domains/project-app/src/index.js";
import { compileDomain } from "../../compiler/src/index.js";
import {
  buildSchemaMap,
  createUlyssesHttpServer,
  executeJourneyOverHttp,
  generatePlaywrightBindings,
} from "../src/index.js";

const DB_URL = "postgresql://ulysses:ulysses@127.0.0.1:5432/ulysses_http";

async function resetAndSeedProjectApp(pool: Pool, schemaSql: string): Promise<void> {
  await pool.query(`
    DROP TABLE IF EXISTS projects, memberships, users, organizations,
      ulysses_audit_events, ulysses_idempotency_receipts, ulysses_schema_migrations CASCADE;
  `);
  await pool.query(schemaSql);

  await pool.query(`
    INSERT INTO organizations (id, name) VALUES
      ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'Journey Org A'),
      ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'Journey Org B')
  `);

  await pool.query(`
    INSERT INTO users (id, email) VALUES
      ('11111111-1111-4111-8111-111111111111', 'owner@journeya.test'),
      ('55555555-5555-4555-8555-555555555555', 'owner@journeyb.test'),
      ('99999999-9999-4999-8999-999999999999', 'nonmember@ext.test')
  `);

  await pool.query(`
    INSERT INTO memberships (id, user_id, org_id, role) VALUES
      ('cccccccc-cccc-4ccc-8ccc-cccccccccccc', '11111111-1111-4111-8111-111111111111', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'owner'),
      ('dddddddd-dddd-4ddd-8ddd-dddddddddddd', '55555555-5555-4555-8555-555555555555', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'owner')
  `);
}

async function startServer(server: Server): Promise<string> {
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });
  const addr = server.address() as AddressInfo;
  return `http://127.0.0.1:${addr.port}`;
}

async function stopServer(server: Server): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    server.close((err) => (err ? reject(err) : resolve()));
  });
}

describe("@ulysses/http server & journey adapter", () => {
  const compiled = compileDomain(ProjectAppDomain);
  let pool: Pool;
  let server: Server;
  let baseUrl: string;

  beforeAll(async () => {
    pool = new Pool({ connectionString: DB_URL });
    await resetAndSeedProjectApp(pool, compiled.bundle.postgresSql);
    server = createUlyssesHttpServer(compiled.ir, pool, compiled.manifest);
    baseUrl = await startServer(server);
  });

  afterAll(async () => {
    await stopServer(server);
    await pool.end();
  });

  it("serves GET /health and GET /manifest accurately", async () => {
    const healthRes = await fetch(`${baseUrl}/health`);
    expect(healthRes.status).toBe(200);
    const healthJson = await healthRes.json();
    expect(healthJson).toEqual({
      ok: true,
      domain: compiled.ir.domainName,
      version: compiled.ir.domainVersion,
      sourceDigest: compiled.ir.sourceDigest,
    });

    const manifestRes = await fetch(`${baseUrl}/manifest`);
    expect(manifestRes.status).toBe(200);
    const manifestJson = await manifestRes.json();
    expect(manifestJson).toEqual(compiled.manifest);
  });

  it("builds Effect Schema validators for every command and rejects malformed requests with 400", async () => {
    const schemaMap = buildSchemaMap(compiled.ir);
    expect(schemaMap.size).toBe(compiled.ir.commands.length);

    const archiveSchema = schemaMap.get("archiveProject")!;
    expect(
      Either.isRight(
        Schema.decodeUnknownEither(archiveSchema)({
          id: "22222222-2222-4222-8222-222222222222",
          expectedVersion: 1,
          archivedAt: null,
        })
      )
    ).toBe(true);

    // 1. Missing required field -> 400
    const missingFieldRes = await fetch(`${baseUrl}/commands/createProject`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-actor-id": "11111111-1111-4111-8111-111111111111",
        "x-actor-role": "owner",
        "x-actor-org-id": "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        "x-idempotency-key": "schema-err-1",
      },
      body: JSON.stringify({
        id: "22222222-2222-4222-8222-222222222222",
        orgId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        ownerId: "11111111-1111-4111-8111-111111111111",
        // missing name
      }),
    });
    expect(missingFieldRes.status).toBe(400);
    const missingBody = (await missingFieldRes.json()) as { error: string };
    expect(missingBody.error).toContain("Schema validation failed");

    // 2. Non-integer expectedVersion -> 400
    const badIntRes = await fetch(`${baseUrl}/commands/activateProject`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-actor-id": "11111111-1111-4111-8111-111111111111",
        "x-actor-role": "owner",
        "x-actor-org-id": "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        "x-idempotency-key": "schema-err-2",
      },
      body: JSON.stringify({
        id: "22222222-2222-4222-8222-222222222222",
        expectedVersion: 1.5,
      }),
    });
    expect(badIntRes.status).toBe(400);

    // 3. Invalid JSON body -> 400
    const badJsonRes = await fetch(`${baseUrl}/commands/createProject`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-actor-id": "11111111-1111-4111-8111-111111111111",
        "x-actor-role": "owner",
        "x-actor-org-id": "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        "x-idempotency-key": "schema-err-3",
      },
      body: "{bad-json",
    });
    expect(badJsonRes.status).toBe(400);

    // 4. Missing actor/idempotency headers -> 400
    const missingHeaderRes = await fetch(`${baseUrl}/commands/createProject`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(missingHeaderRes.status).toBe(400);
  });

  it("executes HappyPathProjectLifecycle end-to-end over HTTP and exposes rows via GET /entities/projects", async () => {
    await resetAndSeedProjectApp(pool, compiled.bundle.postgresSql);
    const happyJourney = compiled.ir.journeys.find(
      (j) => j.name === "HappyPathProjectLifecycle"
    )!;
    expect(happyJourney).toBeDefined();

    const result = await executeJourneyOverHttp(baseUrl, happyJourney);
    expect(result.failures).toEqual([]);
    expect(result.passed).toBe(true);
    expect(result.stepsExecuted).toBe(4);
    expect(result.steps.every((s) => s.actualStatus === 200)).toBe(true);

    const entitiesRes = await fetch(`${baseUrl}/entities/projects`);
    expect(entitiesRes.status).toBe(200);
    const entitiesJson = (await entitiesRes.json()) as { rows: Array<Record<string, unknown>> };
    expect(entitiesJson.rows).toHaveLength(1);
    expect(entitiesJson.rows[0]).toMatchObject({
      id: "22222222-2222-4222-8222-222222222222",
      name: "Ulysses Core",
      status: "archived",
      version: 4,
    });

    const unknownEntityRes = await fetch(`${baseUrl}/entities/nonexistent_table`);
    expect(unknownEntityRes.status).toBe(404);
  });

  it("executes AdversarialPrecedenceAndIsolation end-to-end over HTTP with exact status + outcome parity", async () => {
    await resetAndSeedProjectApp(pool, compiled.bundle.postgresSql);
    const advJourney = compiled.ir.journeys.find(
      (j) => j.name === "AdversarialPrecedenceAndIsolation"
    )!;
    expect(advJourney).toBeDefined();

    const result = await executeJourneyOverHttp(baseUrl, advJourney);
    expect(result.failures).toEqual([]);
    expect(result.passed).toBe(true);
    expect(result.stepsExecuted).toBe(9);

    const statusByStep = Object.fromEntries(
      result.steps.map((s) => [s.stepName, s.actualStatus])
    );
    expect(statusByStep).toEqual({
      "reject-non-member-owner": 422,
      "create-valid": 200,
      "idempotent-exact-replay": 200,
      "idempotent-payload-conflict": 409,
      "reject-cross-tenant-actor": 403,
      "reject-not-found": 404,
      "reject-stale-version": 409,
      "archive-from-draft": 200,
      "reject-transition-from-archived": 422,
    });
  });

  it("generates deterministic Playwright bindings mapping data-ulysses-cmd selectors to J journeys", () => {
    const out1 = generatePlaywrightBindings(compiled.ir);
    const out2 = generatePlaywrightBindings(compiled.ir);
    expect(out1).toBe(out2);

    for (const cmd of compiled.ir.commands) {
      expect(out1).toContain(`[data-ulysses-cmd="${cmd.name}"]`);
    }
    expect(out1).toContain("HappyPathProjectLifecycle");
    expect(out1).toContain("AdversarialPrecedenceAndIsolation");
    expect(out1).toContain("runJourneyInPlaywright");
    expect(out1).toContain(compiled.ir.sourceDigest);
  });
});
