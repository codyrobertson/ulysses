import { createHash } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { Cause, Effect, Either, Exit, ParseResult, Schema } from "effect";
import type { Pool } from "pg";
import type { CommandDef, EntityDef, LiteralValue } from "../../spec/src/index.js";
import type { NormalizedIR, ProvenanceManifest } from "../../kernel/src/index.js";
import {
  executeUlyssesCommand,
  makePgPoolLayer,
  type UlyssesRuntimeError,
} from "../../runtime/src/index.js";
import {
  buildSchemaMap,
  createUlyssesHttpServer,
  outcomeToHttpStatus,
} from "../../http/src/index.js";
import {
  createTelemetrySpan,
  finishTelemetrySpan,
  formatSpanAsOtlpJson,
  sampleAndCheckRuntimeInvariants,
  type DriftCheckResult,
  type DriftSampleOptions,
  type EntitiesStateSnapshot,
  type EntityRow,
  type InvariantDriftViolation,
  type TelemetrySpan,
} from "../../attestation/src/index.js";
import { generateWorkbenchHtml } from "./uiGenerator.js";

export interface RecordedTelemetryRecord {
  readonly span: TelemetrySpan;
  readonly driftCheck: DriftCheckResult;
}

export interface TelemetrySpansSummary {
  readonly domain: string;
  readonly version: string;
  readonly sourceDigest: string;
  readonly artifactDigest: string;
  readonly spanCount: number;
  readonly okCount: number;
  readonly errorCount: number;
  readonly driftDetected: boolean;
  readonly zeroDrift: boolean;
  readonly violationCount: number;
  readonly violations: readonly InvariantDriftViolation[];
  readonly spans: readonly TelemetrySpan[];
  readonly otlp: unknown;
}

export interface InstrumentedWorkbenchOptions {
  readonly driftSampleOptions?: DriftSampleOptions;
}

function toSnakeCase(name: string): string {
  return name
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/[-\s]+/g, "_")
    .toLowerCase();
}

function rowToEntityRecord(
  ent: EntityDef,
  row: Record<string, unknown>
): EntityRow {
  const rec: Record<string, LiteralValue> = {};
  for (const f of ent.fields) {
    const col = toSnakeCase(f.name);
    const val = row[col];
    if (val === undefined || val === null) {
      rec[f.name] = null;
    } else if (val instanceof Date) {
      rec[f.name] = val.toISOString();
    } else {
      rec[f.name] = val as LiteralValue;
    }
  }
  return rec;
}

async function queryLiveEntitiesSnapshot(
  ir: NormalizedIR,
  pool: Pool
): Promise<EntitiesStateSnapshot> {
  const snapshot: Record<string, EntityRow[]> = {};
  for (const ent of ir.entities) {
    const res = await pool.query(`SELECT * FROM ${ent.tableName}`);
    snapshot[ent.name] = res.rows.map((row) =>
      rowToEntityRecord(ent, row as Record<string, unknown>)
    );
  }
  return snapshot;
}

function sendJson(res: ServerResponse, statusCode: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(body),
  });
  res.end(body);
}

function sendHtml(res: ServerResponse, statusCode: number, html: string): void {
  res.writeHead(statusCode, {
    "content-type": "text/html; charset=utf-8",
    "content-length": Buffer.byteLength(html),
  });
  res.end(html);
}

async function readRequestBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : (chunk as Buffer));
  }
  return Buffer.concat(chunks).toString("utf8");
}

function readHeader(req: IncomingMessage, name: string): string | null {
  const raw = req.headers[name.toLowerCase()];
  if (typeof raw === "string" && raw.trim().length > 0) {
    return raw.trim();
  }
  if (Array.isArray(raw) && raw.length > 0 && typeof raw[0] === "string" && raw[0].trim().length > 0) {
    return raw[0].trim();
  }
  return null;
}

function hexId(seed: string, bytesLen: number): string {
  return createHash("sha256")
    .update(seed)
    .digest("hex")
    .slice(0, bytesLen * 2);
}

/**
 * Creates an instrumented Ulysses Workbench HTTP server that:
 * - Serves the deterministic Workbench UI on GET /
 * - Serves recorded OTel spans + zero-drift summary on GET /telemetry/spans
 * - Wraps every POST /commands/:commandName execution in an OTel TelemetrySpan
 *   and runs live PostgreSQL invariant drift sampling via @ulysses/attestation
 * - Delegates GET /health, GET /manifest, GET /entities/:tableName (and 404s)
 *   to @ulysses/http's createUlyssesHttpServer
 */
export function createInstrumentedWorkbenchServer(
  ir: NormalizedIR,
  pool: Pool,
  manifest: ProvenanceManifest,
  options?: InstrumentedWorkbenchOptions
): Server {
  const baseServer = createUlyssesHttpServer(ir, pool, manifest);
  const schemaMap = buildSchemaMap(ir);
  const commandMap = new Map<string, CommandDef>(ir.commands.map((c) => [c.name, c]));
  const poolLayer = makePgPoolLayer(pool);
  const workbenchHtml = generateWorkbenchHtml(ir, manifest);

  const recorded: RecordedTelemetryRecord[] = [];
  let lastNs = 0n;
  let spanSeq = 0;

  const nextNowNs = (): string => {
    const candidate = BigInt(Date.now()) * 1_000_000n;
    lastNs = candidate > lastNs ? candidate : lastNs + 1n;
    return lastNs.toString();
  };

  return createServer(async (req, res) => {
    try {
      const method = (req.method ?? "GET").toUpperCase();
      const urlObj = new URL(req.url ?? "/", "http://127.0.0.1");
      const pathname = urlObj.pathname;

      if (method === "GET" && pathname === "/") {
        sendHtml(res, 200, workbenchHtml);
        return;
      }

      if (method === "GET" && pathname === "/telemetry/spans") {
        const spans = recorded.map((r) => r.span);
        const violations = recorded.flatMap((r) => r.driftCheck.violations);
        const okCount = spans.filter((s) => s.status.code === "OK").length;
        const errorCount = spans.filter((s) => s.status.code === "ERROR").length;
        const driftDetected =
          recorded.some((r) => !r.driftCheck.clean) ||
          spans.some((s) => s.attributes["ulysses.drift.detected"] === true);

        if (urlObj.searchParams.get("format") === "otlp") {
          const otlpText = formatSpanAsOtlpJson(spans);
          res.writeHead(200, {
            "content-type": "application/json; charset=utf-8",
            "content-length": Buffer.byteLength(otlpText),
          });
          res.end(otlpText);
          return;
        }

        const summary: TelemetrySpansSummary = {
          domain: ir.domainName,
          version: ir.domainVersion,
          sourceDigest: ir.sourceDigest,
          artifactDigest: manifest.artifactDigest,
          spanCount: spans.length,
          okCount,
          errorCount,
          driftDetected,
          zeroDrift: !driftDetected,
          violationCount: violations.length,
          violations,
          spans,
          otlp: JSON.parse(formatSpanAsOtlpJson(spans)),
        };
        sendJson(res, 200, summary);
        return;
      }

      const cmdMatch = /^\/commands\/([^/]+)$/.exec(pathname);
      if (method === "POST" && cmdMatch && cmdMatch[1]) {
        const commandName = decodeURIComponent(cmdMatch[1]);
        const cmd = commandMap.get(commandName);
        const schema = schemaMap.get(commandName);
        if (!cmd || !schema) {
          sendJson(res, 404, { error: `Unknown command '${commandName}'.` });
          return;
        }

        const actorId = readHeader(req, "x-actor-id");
        const actorRole = readHeader(req, "x-actor-role");
        const actorOrgId = readHeader(req, "x-actor-org-id");
        const idempotencyKey = readHeader(req, "x-idempotency-key");

        const missingHeaders: string[] = [];
        if (!actorId) missingHeaders.push("x-actor-id");
        if (!actorRole) missingHeaders.push("x-actor-role");
        if (!actorOrgId) missingHeaders.push("x-actor-org-id");
        if (!idempotencyKey) missingHeaders.push("x-idempotency-key");
        if (missingHeaders.length > 0) {
          sendJson(res, 400, {
            error: `Missing required header(s): ${missingHeaders.join(", ")}.`,
          });
          return;
        }

        const rawBody = await readRequestBody(req);
        let parsedJson: unknown;
        try {
          parsedJson = JSON.parse(rawBody);
        } catch (err) {
          sendJson(res, 400, {
            error: "Invalid JSON request body.",
            details: err instanceof Error ? err.message : String(err),
          });
          return;
        }

        if (parsedJson === null || typeof parsedJson !== "object" || Array.isArray(parsedJson)) {
          sendJson(res, 400, {
            error: "Request body must be a JSON object.",
          });
          return;
        }

        const decoded = Schema.decodeUnknownEither(schema)(parsedJson);
        if (Either.isLeft(decoded)) {
          sendJson(res, 400, {
            error: "Schema validation failed.",
            details: ParseResult.TreeFormatter.formatErrorSync(decoded.left),
          });
          return;
        }

        const seq = ++spanSeq;
        const startNs = nextNowNs();
        const spanSeed = `${ir.sourceDigest}:${cmd.name}:${seq}:${startNs}`;
        const span = createTelemetrySpan({
          name: `ulysses.command.${cmd.name}`,
          kind: "SERVER",
          traceId: hexId(`trace:${spanSeed}`, 16),
          spanId: hexId(`span:${spanSeed}`, 8),
          startTimeUnixNano: startNs,
          attributes: {
            "ulysses.command.name": cmd.name,
            "ulysses.command.mode": cmd.mode,
            "ulysses.target.entity": cmd.targetEntity,
            "ulysses.actor.id": actorId!,
            "ulysses.actor.role": actorRole!,
            "ulysses.actor.org_id": actorOrgId!,
            "ulysses.idempotency_key": idempotencyKey!,
          },
        });

        const exit = await Effect.runPromiseExit(
          executeUlyssesCommand(ir, {
            commandName: cmd.name,
            actor: {
              id: actorId!,
              role: actorRole!,
              orgId: actorOrgId!,
            },
            idempotencyKey: idempotencyKey!,
            input: decoded.right,
          }).pipe(Effect.provide(poolLayer))
        );

        if (Exit.isFailure(exit)) {
          const failureOpt = Cause.failureOption(exit.cause);
          const errMsg =
            failureOpt._tag === "Some"
              ? failureOpt.value.message
              : Cause.pretty(exit.cause);
          const status =
            failureOpt._tag === "Some" && failureOpt.value._tag === "ValidationFailure"
              ? 400
              : 500;
          const code =
            failureOpt._tag === "Some"
              ? (failureOpt.value as UlyssesRuntimeError)._tag
              : "UnhandledFailure";

          span.attributes["ulysses.error.code"] = code;
          span.attributes["ulysses.command.http_status"] = status;
          const liveSnapshot = await queryLiveEntitiesSnapshot(ir, pool).catch(() => ({}));
          const driftCheck = sampleAndCheckRuntimeInvariants(ir, span, liveSnapshot, {
            nowUnixNano: nextNowNs,
            ...(options?.driftSampleOptions ?? {}),
          });
          finishTelemetrySpan(span, { code: "ERROR", message: errMsg }, nextNowNs());
          recorded.push({ span, driftCheck });

          if (failureOpt._tag === "Some") {
            sendJson(res, status, { error: errMsg, code });
            return;
          }
          sendJson(res, 500, {
            error: "Unhandled command execution failure.",
            details: errMsg,
          });
          return;
        }

        const result = exit.value;
        const httpStatus = outcomeToHttpStatus(result.outcome);
        span.attributes["ulysses.command.outcome"] = result.outcome;
        span.attributes["ulysses.command.http_status"] = httpStatus;
        if (result.auditId) {
          span.attributes["ulysses.audit_id"] = result.auditId;
        }

        const liveSnapshot = await queryLiveEntitiesSnapshot(ir, pool);
        const driftCheck = sampleAndCheckRuntimeInvariants(ir, span, liveSnapshot, {
          nowUnixNano: nextNowNs,
          ...(options?.driftSampleOptions ?? {}),
        });
        finishTelemetrySpan(span, undefined, nextNowNs());
        recorded.push({ span, driftCheck });

        sendJson(res, httpStatus, result);
        return;
      }

      // Delegate /health, /manifest, /entities/:tableName, and 404 fallback to @ulysses/http
      baseServer.emit("request", req, res);
    } catch (err) {
      sendJson(res, 500, {
        error: "Internal server error.",
        details: err instanceof Error ? err.message : String(err),
      });
    }
  });
}
