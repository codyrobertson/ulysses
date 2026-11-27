import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ProjectAppDomain } from "../../../domains/project-app/src/index.js";
import { compileDomain } from "../../compiler/src/index.js";
import { generatePlaywrightBindings } from "../../http/src/index.js";
import type { TelemetrySpan } from "../../attestation/src/index.js";
import {
  createInstrumentedWorkbenchServer,
  generateWorkbenchHtml,
  type TelemetrySpansSummary,
} from "../src/index.js";

const DB_URL = "postgresql://ulysses:ulysses@127.0.0.1:5432/ulysses_workbench";

async function resetAndSeedWorkbenchTestDb(pool: Pool, schemaSql: string): Promise<void> {
  await pool.query(`
    DROP TABLE IF EXISTS projects, memberships, users, organizations,
      ulysses_audit_events, ulysses_idempotency_receipts, ulysses_schema_migrations CASCADE;
  `);
  await pool.query(schemaSql);

  await pool.query(`
    INSERT INTO organizations (id, name) VALUES
      ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'Workbench Org A'),
      ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'Workbench Org B')
  `);

  await pool.query(`
    INSERT INTO users (id, email) VALUES
      ('11111111-1111-4111-8111-111111111111', 'owner@workbench-a.test'),
      ('55555555-5555-4555-8555-555555555555', 'owner@workbench-b.test'),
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

describe("@ulysses/workbench", () => {
  const compiled = compileDomain(ProjectAppDomain);

  describe("generateWorkbenchHtml", () => {
    it("deterministically emits data-ulysses-cmd and field selectors matching generatePlaywrightBindings 1-to-1", () => {
      const html1 = generateWorkbenchHtml(compiled.ir, compiled.manifest);
      const html2 = generateWorkbenchHtml(compiled.ir, compiled.manifest);
      expect(html1).toBe(html2);

      const playwrightBindings = generatePlaywrightBindings(compiled.ir);
      const expectedCommands = [
        "createProject",
        "activateProject",
        "completeProject",
        "archiveProject",
      ];

      // Verify exact 1-to-1 match between IR commands, Playwright bindings, and generated HTML
      expect(compiled.ir.commands.map((c) => c.name).sort()).toEqual(
        [...expectedCommands].sort()
      );

      const htmlCmdMatches = [...html1.matchAll(/data-ulysses-cmd="([^"]+)"/g)].map(
        (m) => m[1]
      );
      expect([...htmlCmdMatches].sort()).toEqual([...expectedCommands].sort());

      for (const cmd of compiled.ir.commands) {
        expect(html1).toContain(`data-ulysses-cmd="${cmd.name}"`);
        expect(playwrightBindings).toContain(`[data-ulysses-cmd="${cmd.name}"]`);
        expect(playwrightBindings).toContain(
          `[data-ulysses-cmd="${cmd.name}"] [data-ulysses-submit]`
        );
        expect(playwrightBindings).toContain(
          `[data-ulysses-cmd="${cmd.name}"] [data-ulysses-outcome]`
        );

        for (const inp of cmd.inputs) {
          expect(html1).toContain(`data-ulysses-field="${inp.name}"`);
          expect(playwrightBindings).toContain(
            `[data-ulysses-cmd="${cmd.name}"] [data-ulysses-field="${inp.name}"]`
          );
        }
      }

      expect(html1).toContain("data-ulysses-submit");
      expect(html1).toContain("data-ulysses-outcome");
      expect(html1).toContain(compiled.ir.sourceDigest);
      expect(html1).toContain(compiled.manifest.artifactDigest);
      expect(html1).toContain("data-ulysses-telemetry");
    });
  });

  describe("createInstrumentedWorkbenchServer", () => {
    let pool: Pool;
    let server: Server;
    let baseUrl: string;

    beforeAll(async () => {
      pool = new Pool({ connectionString: DB_URL });
      await resetAndSeedWorkbenchTestDb(pool, compiled.bundle.postgresSql);
      server = createInstrumentedWorkbenchServer(compiled.ir, pool, compiled.manifest);
      baseUrl = await startServer(server);
    });

    afterAll(async () => {
      await stopServer(server);
      await pool.end();
    });

    it("serves Workbench HTML on GET / with all command selectors and sourceDigest, plus /health and /manifest", async () => {
      const rootRes = await fetch(`${baseUrl}/`);
      expect(rootRes.status).toBe(200);
      expect(rootRes.headers.get("content-type")).toContain("text/html");
      const html = await rootRes.text();
      expect(html).toContain(`data-ulysses-cmd="createProject"`);
      expect(html).toContain(`data-ulysses-cmd="activateProject"`);
      expect(html).toContain(`data-ulysses-cmd="completeProject"`);
      expect(html).toContain(`data-ulysses-cmd="archiveProject"`);
      expect(html).toContain(compiled.ir.sourceDigest);

      const healthRes = await fetch(`${baseUrl}/health`);
      expect(healthRes.status).toBe(200);
      expect(await healthRes.json()).toEqual({
        ok: true,
        domain: compiled.ir.domainName,
        version: compiled.ir.domainVersion,
        sourceDigest: compiled.ir.sourceDigest,
      });

      const manifestRes = await fetch(`${baseUrl}/manifest`);
      expect(manifestRes.status).toBe(200);
      expect(await manifestRes.json()).toEqual(compiled.manifest);
    });

    it("executes HappyPathProjectLifecycle over fetch(...) and records 4 OK OTel spans with driftDetected: false", async () => {
      await resetAndSeedWorkbenchTestDb(pool, compiled.bundle.postgresSql);

      const happyJourney = compiled.ir.journeys.find(
        (j) => j.name === "HappyPathProjectLifecycle"
      )!;
      expect(happyJourney).toBeDefined();
      expect(happyJourney.steps).toHaveLength(4);

      for (const step of happyJourney.steps) {
        const res = await fetch(
          `${baseUrl}/commands/${encodeURIComponent(step.command)}`,
          {
            method: "POST",
            headers: {
              "content-type": "application/json",
              "x-actor-id": step.actorId,
              "x-actor-role": step.actorRole,
              "x-actor-org-id": step.actorOrgId,
              "x-idempotency-key": `workbench-${happyJourney.name}:${step.idempotencyKey}`,
            },
            body: JSON.stringify(step.input),
          }
        );

        expect(res.status).toBe(200);
        const body = (await res.json()) as {
          commandName: string;
          outcome: string;
          auditId: string | null;
          entity: Record<string, unknown> | null;
        };
        expect(body.commandName).toBe(step.command);
        expect(body.outcome).toBe(step.expectedOutcome);
        expect(body.auditId).toBeTruthy();
      }

      // Verify live PostgreSQL entity table state via GET /entities/projects
      const entitiesRes = await fetch(`${baseUrl}/entities/projects`);
      expect(entitiesRes.status).toBe(200);
      const entitiesBody = (await entitiesRes.json()) as {
        rows: Array<Record<string, unknown>>;
      };
      expect(entitiesBody.rows).toHaveLength(1);
      expect(entitiesBody.rows[0]).toMatchObject({
        id: "22222222-2222-4222-8222-222222222222",
        name: "Ulysses Core",
        status: "archived",
        version: 4,
      });

      // Verify GET /telemetry/spans shows 4 OK OTel spans with driftDetected: false
      const spansRes = await fetch(`${baseUrl}/telemetry/spans`);
      expect(spansRes.status).toBe(200);
      const telemetry = (await spansRes.json()) as TelemetrySpansSummary;

      expect(telemetry.driftDetected).toBe(false);
      expect(telemetry.zeroDrift).toBe(true);
      expect(telemetry.violationCount).toBe(0);
      expect(telemetry.violations).toEqual([]);
      expect(telemetry.spanCount).toBe(4);
      expect(telemetry.okCount).toBe(4);
      expect(telemetry.errorCount).toBe(0);
      expect(telemetry.spans).toHaveLength(4);

      expect(
        telemetry.spans.every((s: TelemetrySpan) => s.status.code === "OK")
      ).toBe(true);
      expect(
        telemetry.spans.every(
          (s: TelemetrySpan) => s.attributes["ulysses.drift.detected"] === false
        )
      ).toBe(true);
      expect(
        telemetry.spans.map(
          (s: TelemetrySpan) => s.attributes["ulysses.command.name"]
        )
      ).toEqual([
        "createProject",
        "activateProject",
        "completeProject",
        "archiveProject",
      ]);

      // Verify OTLP export format also contains all 4 spans
      const otlpRes = await fetch(`${baseUrl}/telemetry/spans?format=otlp`);
      expect(otlpRes.status).toBe(200);
      const otlp = (await otlpRes.json()) as {
        resourceSpans: Array<{
          scopeSpans: Array<{ spans: unknown[] }>;
        }>;
      };
      expect(otlp.resourceSpans[0]?.scopeSpans[0]?.spans).toHaveLength(4);
    });

    it("rejects malformed command payloads with HTTP 400", async () => {
      const badRes = await fetch(`${baseUrl}/commands/activateProject`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-actor-id": "11111111-1111-4111-8111-111111111111",
          "x-actor-role": "owner",
          "x-actor-org-id": "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
          "x-idempotency-key": "workbench-bad-payload-1",
        },
        body: JSON.stringify({
          id: "22222222-2222-4222-8222-222222222222",
          expectedVersion: "not-an-integer",
        }),
      });
      expect(badRes.status).toBe(400);
    });
  });
});
