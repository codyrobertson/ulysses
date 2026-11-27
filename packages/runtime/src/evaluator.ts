import type { CommandDef, Expr, LiteralValue } from "@ulysses/spec";

export interface EvalEnv {
  readonly actor: { readonly id: string; readonly role: string; readonly orgId: string };
  readonly input: Record<string, LiteralValue>;
  readonly target: Record<string, LiteralValue> | null;
  readonly entityVars: Record<string, Record<string, LiteralValue>>;
  readonly lookupRelated: (
    entityName: string,
    bindings: readonly { readonly targetField: string; readonly value: LiteralValue }[]
  ) => boolean;
}

export function evalExpr(expr: Expr, env: EvalEnv): LiteralValue {
  switch (expr.op) {
    case "lit":
      return expr.value;
    case "actor":
      return (env.actor as Record<string, LiteralValue>)[expr.field] ?? null;
    case "input":
      return env.input[expr.field] ?? null;
    case "target":
      return env.target ? (env.target[expr.field] ?? null) : null;
    case "entityVar": {
      const rec = env.entityVars[expr.varName];
      return rec ? (rec[expr.field] ?? null) : null;
    }
    case "eq":
      return evalExpr(expr.left, env) === evalExpr(expr.right, env);
    case "neq":
      return evalExpr(expr.left, env) !== evalExpr(expr.right, env);
    case "gt":
      return Number(evalExpr(expr.left, env)) > Number(evalExpr(expr.right, env));
    case "gte":
      return Number(evalExpr(expr.left, env)) >= Number(evalExpr(expr.right, env));
    case "lt":
      return Number(evalExpr(expr.left, env)) < Number(evalExpr(expr.right, env));
    case "lte":
      return Number(evalExpr(expr.left, env)) <= Number(evalExpr(expr.right, env));
    case "add":
      return Number(evalExpr(expr.left, env)) + Number(evalExpr(expr.right, env));
    case "sub":
      return Number(evalExpr(expr.left, env)) - Number(evalExpr(expr.right, env));
    case "and":
      return expr.args.every((a) => Boolean(evalExpr(a, env)));
    case "or":
      return expr.args.some((a) => Boolean(evalExpr(a, env)));
    case "not":
      return !Boolean(evalExpr(expr.arg, env));
    case "implies":
      return !Boolean(evalExpr(expr.antecedent, env)) || Boolean(evalExpr(expr.consequent, env));
    case "iff":
      return Boolean(evalExpr(expr.left, env)) === Boolean(evalExpr(expr.right, env));
    case "inList": {
      const v = evalExpr(expr.item, env);
      return expr.values.includes(v);
    }
    case "isNull":
      return evalExpr(expr.arg, env) === null;
    case "isNotNull":
      return evalExpr(expr.arg, env) !== null;
    case "existsRelated":
      return env.lookupRelated(
        expr.targetEntity,
        expr.bindings.map((b) => ({
          targetField: b.targetField,
          value: evalExpr(b.value, env),
        }))
      );
    default:
      throw new Error(`Unsupported runtime expr op '${expr.op}' in single-step command evaluation.`);
  }
}

export function applyCommandEffects(
  cmd: CommandDef,
  env: EvalEnv
): Record<string, LiteralValue> {
  const next: Record<string, LiteralValue> = env.target ? { ...env.target } : {};
  for (const eff of cmd.effects) {
    next[eff.field] = evalExpr(eff.value, env);
  }
  return next;
}
