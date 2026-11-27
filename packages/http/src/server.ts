import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { Cause, Effect, Either, Exit, ParseResult, Schema } from "effect";
import type { Pool } from "pg";
import type {
  CommandDef,
  CommandOutcome,
  EnumTypeDef,
  FieldDef,
  LiteralValue,
} from "../../spec/src/index.js";
import type { NormalizedIR, ProvenanceManifest } from "../../kernel/src/index.js";
import {
  executeUlyssesCommand,
  makePgPoolLayer,
  type UlyssesRuntimeError,
} from "../../runtime/src/index.js";

export type CommandInputSchema = Schema.Schema<Record<string, LiteralValue>, unknown>;
export type CommandSchemaMap = ReadonlyMap<string, CommandInputSchema>;

function fieldToEffectSchema(
  field: FieldDef,
  enumMap: ReadonlyMap<string, EnumTypeDef>
): Schema.Schema.AnyNoContext {
  let base: Schema.Schema.AnyNoContext;
  if (field.type.kind === "EnumRef") {
    const enumDef = enumMap.get(field.type.enumName);
    if (!enumDef || enumDef.values.length === 0) {
      throw new Error(`Unknown or empty enum '${field.type.enumName}' for field '${field.name}'.`);
    }
    const literals = enumDef.values as readonly [string, ...string[]];
    base = Schema.Literal(...literals);
  } else {
    switch (field.type.primitive) {
      case "Integer":
        base = Schema.Int;
        break;
      case "Boolean":
        base = Schema.Boolean;
        break;
      case "UUID":
      case "String":
      case "Timestamp":
      case "Digest":
        base = Schema.String;
        break;
    }
  }
  return field.nullable ? Schema.NullOr(base) : base;
}

/**
 * Dynamically builds an Effect Schema.Struct validator for every CommandDef in the compiled IR.
 */
export function buildSchemaMap(ir: NormalizedIR): CommandSchemaMap {
  const enumMap = new Map(ir.enums.map((en) => [en.name, en]));
  const map = new Map<string, CommandInputSchema>();

  for (const cmd of ir.commands) {
    const structFields: Record<string, Schema.Schema.AnyNoContext> = {};
    for (const inp of cmd.inputs) {
      structFields[inp.name] = fieldToEffectSchema(inp, enumMap);
    }
    const schema = Schema.Struct(structFields) as unknown as CommandInputSchema;
    map.set(cmd.name, schema);
  }

  return map;
}

export function outcomeToHttpStatus(outcome: CommandOutcome): number {
  switch (outcome) {
    case "Committed":
    case "IdempotencyReplay":
      return 200;
    case "Unauthorized":
      return 403;
    case "NotFound":
      return 404;
    case "IdempotencyConflict":
    case "VersionConflict":
      return 409;
    case "InvalidTransition":
    case "ConstraintViolation":
      return 422;
  }
}

function sendJson(res: ServerResponse, statusCode: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(body),
  });
  res.end(body);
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

export function createUlyssesHttpServer(
  ir: NormalizedIR,
  pool: Pool,
  manifest: ProvenanceManifest
): Server {
  const schemaMap = buildSchemaMap(ir);
  const commandMap = new Map<string, CommandDef>(ir.commands.map((c) => [c.name, c]));
  const entityByTable = new Map(ir.entities.map((e) => [e.tableName, e]));
  const poolLayer = makePgPoolLayer(pool);

  return createServer(async (req, res) => {
    try {
      const method = (req.method ?? "GET").toUpperCase();
      const pathname = new URL(req.url ?? "/", "http://127.0.0.1").pathname;

      if (method === "GET" && pathname === "/health") {
        sendJson(res, 200, {
          ok: true,
          domain: ir.domainName,
          version: ir.domainVersion,
          sourceDigest: ir.sourceDigest,
        });
        return;
      }

      if (method === "GET" && pathname === "/manifest") {
        sendJson(res, 200, manifest);
        return;
      }

      const entityMatch = /^\/entities\/([^/]+)$/.exec(pathname);
      if (method === "GET" && entityMatch && entityMatch[1]) {
        const tableName = decodeURIComponent(entityMatch[1]);
        const entity = entityByTable.get(tableName);
        if (!entity) {
          sendJson(res, 404, { error: `Unknown entity table '${tableName}'.` });
          return;
        }
        const queryResult = await pool.query(`SELECT * FROM ${entity.tableName}`);
        sendJson(res, 200, { rows: queryResult.rows });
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
          if (failureOpt._tag === "Some") {
            const err: UlyssesRuntimeError = failureOpt.value;
            const status = err._tag === "ValidationFailure" ? 400 : 500;
            sendJson(res, status, { error: err.message, code: err._tag });
            return;
          }
          sendJson(res, 500, {
            error: "Unhandled command execution failure.",
            details: Cause.pretty(exit.cause),
          });
          return;
        }

        const result = exit.value;
        sendJson(res, outcomeToHttpStatus(result.outcome), result);
        return;
      }

      sendJson(res, 404, { error: `Route not found: ${method} ${pathname}` });
    } catch (err) {
      sendJson(res, 500, {
        error: "Internal server error.",
        details: err instanceof Error ? err.message : String(err),
      });
    }
  });
}
