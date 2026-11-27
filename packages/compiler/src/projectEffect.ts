import type { FieldDef } from "@ulysses/spec";
import type { NormalizedIR } from "@ulysses/kernel";

function fieldSchemaExpr(f: FieldDef): string {
  if (f.type.kind === "EnumRef") {
    return `${f.type.enumName}Schema`;
  }
  switch (f.type.primitive) {
    case "Integer":
      return "Schema.Int";
    case "Boolean":
      return "Schema.Boolean";
    default:
      return "Schema.String";
  }
}

export function projectHttpAndSchemaContracts(ir: NormalizedIR): string {
  const lines: string[] = [];
  lines.push(`// Generated deterministically by @ulysses/compiler v${ir.compilerVersion}`);
  lines.push(`// Domain: ${ir.domainName} v${ir.domainVersion}`);
  lines.push(`// SourceDigest: ${ir.sourceDigest}`);
  lines.push(`import { Schema } from "effect";`);
  lines.push("");

  for (const en of ir.enums) {
    lines.push(
      `export const ${en.name}Schema = Schema.Literal(${en.values.map((v) => JSON.stringify(v)).join(", ")});`
    );
    lines.push(`export type ${en.name} = typeof ${en.name}Schema.Type;`);
  }
  lines.push("");

  for (const cmd of ir.commands) {
    lines.push(`export const ${cmd.name}InputSchema = Schema.Struct({`);
    for (const inp of cmd.inputs) {
      const base = fieldSchemaExpr(inp);
      const wrapped = inp.nullable ? `Schema.NullOr(${base})` : base;
      lines.push(`  ${inp.name}: ${wrapped},`);
    }
    lines.push(`});`);
    lines.push(`export type ${cmd.name}Input = typeof ${cmd.name}InputSchema.Type;`);
    lines.push("");
  }

  lines.push(`export const ActorContextSchema = Schema.Struct({`);
  lines.push(`  id: Schema.String,`);
  lines.push(`  role: Schema.String,`);
  lines.push(`  orgId: Schema.String,`);
  lines.push(`});`);
  lines.push(`export type ActorContext = typeof ActorContextSchema.Type;`);

  return lines.join("\n");
}

export function projectEffectContracts(ir: NormalizedIR): string {
  const lines: string[] = [];
  lines.push(`// Generated deterministically by @ulysses/compiler v${ir.compilerVersion}`);
  lines.push(`// Domain: ${ir.domainName} v${ir.domainVersion}`);
  lines.push(`// SourceDigest: ${ir.sourceDigest}`);
  lines.push(`import type { Effect } from "effect";`);
  lines.push(`import type { CommandOutcome } from "@ulysses/spec";`);
  lines.push("");

  lines.push(`export type UlyssesCommandErrorTag = Exclude<CommandOutcome, "Committed" | "IdempotencyReplay"> | "DatabaseFailure";`);
  lines.push("");
  lines.push(`export interface UlyssesDomainError {`);
  lines.push(`  readonly _tag: UlyssesCommandErrorTag;`);
  lines.push(`  readonly message: string;`);
  lines.push(`}`);
  lines.push("");
  lines.push(`export interface DomainExecutionContext {`);
  lines.push(`  readonly executeInAtomicTx: unknown;`);
  lines.push(`}`);
  lines.push("");

  for (const cmd of ir.commands) {
    lines.push(`export interface ${cmd.name}Contract {`);
    lines.push(`  readonly commandName: "${cmd.name}";`);
    lines.push(`  readonly targetEntity: "${cmd.targetEntity}";`);
    lines.push(`  readonly mode: "${cmd.mode}";`);
    lines.push(`  readonly idempotent: ${cmd.idempotent};`);
    lines.push(`  readonly versionChecked: ${cmd.versionChecked};`);
    lines.push(`  readonly run: (input: Record<string, unknown>) => Effect.Effect<Record<string, unknown>, UlyssesDomainError, DomainExecutionContext>;`);
    lines.push(`}`);
    lines.push("");
  }

  return lines.join("\n");
}
