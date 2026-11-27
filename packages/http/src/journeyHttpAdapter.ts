import type { CommandOutcome, JourneyDef, LiteralValue } from "../../spec/src/index.js";
import type { NormalizedIR } from "../../kernel/src/index.js";
import { outcomeToHttpStatus } from "./server.js";

export interface HttpJourneyStepResult {
  readonly stepName: string;
  readonly command: string;
  readonly expectedOutcome: CommandOutcome;
  readonly actualOutcome: CommandOutcome | null;
  readonly expectedStatus: number;
  readonly actualStatus: number;
  readonly passed: boolean;
  readonly entity: Record<string, LiteralValue> | null;
  readonly auditId: string | null;
  readonly error?: string;
}

export interface HttpJourneyResult {
  readonly journeyName: string;
  readonly passed: boolean;
  readonly stepsExecuted: number;
  readonly failures: readonly string[];
  readonly steps: readonly HttpJourneyStepResult[];
}

interface HttpCommandResponsePayload {
  readonly commandName?: string;
  readonly outcome?: CommandOutcome;
  readonly entity?: Record<string, LiteralValue> | null;
  readonly auditId?: string | null;
  readonly error?: string;
}

/**
 * Executes a compiled JourneyDef over real HTTP requests against a running
 * Ulysses HTTP server and verifies HTTP status + CommandOutcome parity.
 */
export async function executeJourneyOverHttp(
  baseUrl: string,
  journey: JourneyDef
): Promise<HttpJourneyResult> {
  const normalizedBaseUrl = baseUrl.replace(/\/+$/, "");
  const failures: string[] = [];
  const stepResults: HttpJourneyStepResult[] = [];

  for (const step of journey.steps) {
    const expectedStatus = outcomeToHttpStatus(step.expectedOutcome);
    const url = `${normalizedBaseUrl}/commands/${encodeURIComponent(step.command)}`;

    const response = await fetch(url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-actor-id": step.actorId,
        "x-actor-role": step.actorRole,
        "x-actor-org-id": step.actorOrgId,
        "x-idempotency-key": `${journey.name}:${step.idempotencyKey}`,
      },
      body: JSON.stringify(step.input),
    });

    const payload = (await response.json()) as HttpCommandResponsePayload;
    const actualOutcome = payload.outcome ?? null;
    const actualStatus = response.status;

    const statusMatches = actualStatus === expectedStatus;
    const outcomeMatches = actualOutcome === step.expectedOutcome;
    const passed = statusMatches && outcomeMatches;

    if (!passed) {
      failures.push(
        `Step '${step.stepName}' (${step.command}): expected status ${expectedStatus} & outcome '${step.expectedOutcome}', got status ${actualStatus} & outcome '${String(actualOutcome)}'${payload.error ? ` (${payload.error})` : ""}.`
      );
    }

    stepResults.push({
      stepName: step.stepName,
      command: step.command,
      expectedOutcome: step.expectedOutcome,
      actualOutcome,
      expectedStatus,
      actualStatus,
      passed,
      entity: payload.entity ?? null,
      auditId: payload.auditId ?? null,
      ...(payload.error ? { error: payload.error } : {}),
    });
  }

  return {
    journeyName: journey.name,
    passed: failures.length === 0,
    stepsExecuted: journey.steps.length,
    failures,
    steps: stepResults,
  };
}

/**
 * Generates deterministic Playwright-ready TypeScript test helper source
 * binding UI `data-ulysses-cmd` selectors to compiled `J` journeys (v0.5 browser conformance hook).
 */
export function generatePlaywrightBindings(ir: NormalizedIR): string {
  const lines: string[] = [];
  lines.push(`// Generated deterministically by @ulysses/http v${ir.compilerVersion} (v0.5 browser conformance hook)`);
  lines.push(`// Domain: ${ir.domainName} v${ir.domainVersion}`);
  lines.push(`// SourceDigest: ${ir.sourceDigest}`);
  lines.push("");
  lines.push(`export const ULYSSES_DOMAIN_META = {`);
  lines.push(`  domainName: ${JSON.stringify(ir.domainName)},`);
  lines.push(`  domainVersion: ${JSON.stringify(ir.domainVersion)},`);
  lines.push(`  sourceDigest: ${JSON.stringify(ir.sourceDigest)},`);
  lines.push(`} as const;`);
  lines.push("");
  lines.push(`export interface PlaywrightLocatorLike {`);
  lines.push(`  fill(value: string): Promise<void>;`);
  lines.push(`  click(): Promise<void>;`);
  lines.push(`  check?(): Promise<void>;`);
  lines.push(`  uncheck?(): Promise<void>;`);
  lines.push(`  selectOption?(value: string): Promise<unknown>;`);
  lines.push(`  textContent(): Promise<string | null>;`);
  lines.push(`  getAttribute(name: string): Promise<string | null>;`);
  lines.push(`  waitFor?(options?: { state?: "attached" | "detached" | "visible" | "hidden" }): Promise<void>;`);
  lines.push(`}`);
  lines.push("");
  lines.push(`export interface PlaywrightPageLike {`);
  lines.push(`  locator(selector: string): PlaywrightLocatorLike;`);
  lines.push(`}`);
  lines.push("");
  lines.push(`export function ulyssesCmdSelector(commandName: string): string {`);
  lines.push(`  return \`[data-ulysses-cmd="\${commandName}"]\`;`);
  lines.push(`}`);
  lines.push("");
  lines.push(`export function ulyssesFieldSelector(commandName: string, fieldName: string): string {`);
  lines.push(`  return \`[data-ulysses-cmd="\${commandName}"] [data-ulysses-field="\${fieldName}"]\`;`);
  lines.push(`}`);
  lines.push("");
  lines.push(`export const ULYSSES_COMMAND_SELECTORS = {`);
  for (const cmd of ir.commands) {
    lines.push(`  ${JSON.stringify(cmd.name)}: {`);
    lines.push(`    root: '[data-ulysses-cmd="${cmd.name}"]',`);
    lines.push(`    submit: '[data-ulysses-cmd="${cmd.name}"] [data-ulysses-submit]',`);
    lines.push(`    outcome: '[data-ulysses-cmd="${cmd.name}"] [data-ulysses-outcome]',`);
    lines.push(`    fields: {`);
    for (const inp of cmd.inputs) {
      lines.push(
        `      ${JSON.stringify(inp.name)}: '[data-ulysses-cmd="${cmd.name}"] [data-ulysses-field="${inp.name}"]',`
      );
    }
    lines.push(`    },`);
    lines.push(`  },`);
  }
  lines.push(`} as const;`);
  lines.push("");
  lines.push(`export type UlyssesCommandName = keyof typeof ULYSSES_COMMAND_SELECTORS;`);
  lines.push("");
  lines.push(`export interface JourneyUiStepBinding {`);
  lines.push(`  readonly stepName: string;`);
  lines.push(`  readonly command: UlyssesCommandName;`);
  lines.push(`  readonly selector: string;`);
  lines.push(`  readonly actor: { readonly id: string; readonly role: string; readonly orgId: string };`);
  lines.push(`  readonly idempotencyKey: string;`);
  lines.push(`  readonly input: Record<string, string | number | boolean | null>;`);
  lines.push(`  readonly expectedOutcome: string;`);
  lines.push(`  readonly expectedHttpStatus: number;`);
  lines.push(`}`);
  lines.push("");
  lines.push(`export interface JourneyUiBinding {`);
  lines.push(`  readonly journeyName: string;`);
  lines.push(`  readonly description: string;`);
  lines.push(`  readonly tags: readonly string[];`);
  lines.push(`  readonly steps: readonly JourneyUiStepBinding[];`);
  lines.push(`}`);
  lines.push("");
  lines.push(`export const ULYSSES_JOURNEY_BINDINGS: readonly JourneyUiBinding[] = [`);
  for (const j of ir.journeys) {
    lines.push(`  {`);
    lines.push(`    journeyName: ${JSON.stringify(j.name)},`);
    lines.push(`    description: ${JSON.stringify(j.description)},`);
    lines.push(`    tags: ${JSON.stringify(j.tags)},`);
    lines.push(`    steps: [`);
    for (const step of j.steps) {
      lines.push(`      {`);
      lines.push(`        stepName: ${JSON.stringify(step.stepName)},`);
      lines.push(`        command: ${JSON.stringify(step.command)},`);
      lines.push(`        selector: '[data-ulysses-cmd="${step.command}"]',`);
      lines.push(
        `        actor: { id: ${JSON.stringify(step.actorId)}, role: ${JSON.stringify(step.actorRole)}, orgId: ${JSON.stringify(step.actorOrgId)} },`
      );
      lines.push(`        idempotencyKey: ${JSON.stringify(`${j.name}:${step.idempotencyKey}`)},`);
      lines.push(`        input: ${JSON.stringify(step.input)},`);
      lines.push(`        expectedOutcome: ${JSON.stringify(step.expectedOutcome)},`);
      lines.push(`        expectedHttpStatus: ${outcomeToHttpStatus(step.expectedOutcome)},`);
      lines.push(`      },`);
    }
    lines.push(`    ],`);
    lines.push(`  },`);
  }
  lines.push(`] as const;`);
  lines.push("");
  lines.push(`export async function invokeCommandViaSelector(`);
  lines.push(`  page: PlaywrightPageLike,`);
  lines.push(`  step: JourneyUiStepBinding`);
  lines.push(`): Promise<{ readonly observedOutcome: string | null }> {`);
  lines.push(`  const cmdSelectors = ULYSSES_COMMAND_SELECTORS[step.command];`);
  lines.push(`  const fieldMap = cmdSelectors.fields as Record<string, string>;`);
  lines.push(`  for (const [fieldName, value] of Object.entries(step.input)) {`);
  lines.push(`    const fieldSelector = fieldMap[fieldName];`);
  lines.push(`    if (!fieldSelector || value === null) continue;`);
  lines.push(`    await page.locator(fieldSelector).fill(String(value));`);
  lines.push(`  }`);
  lines.push(`  await page.locator(cmdSelectors.submit).click();`);
  lines.push(`  const outcomeLocator = page.locator(cmdSelectors.outcome);`);
  lines.push(`  const attrOutcome = await outcomeLocator.getAttribute("data-ulysses-outcome");`);
  lines.push(`  const observedOutcome = attrOutcome ?? (await outcomeLocator.textContent());`);
  lines.push(`  return { observedOutcome };`);
  lines.push(`}`);
  lines.push("");
  lines.push(`export async function runJourneyInPlaywright(`);
  lines.push(`  page: PlaywrightPageLike,`);
  lines.push(`  journeyName: string`);
  lines.push(`): Promise<void> {`);
  lines.push(`  const binding = ULYSSES_JOURNEY_BINDINGS.find((j) => j.journeyName === journeyName);`);
  lines.push(`  if (!binding) {`);
  lines.push(`    throw new Error(\`Unknown Ulysses journey '\${journeyName}'.\`);`);
  lines.push(`  }`);
  lines.push(`  for (const step of binding.steps) {`);
  lines.push(`    const { observedOutcome } = await invokeCommandViaSelector(page, step);`);
  lines.push(`    if (observedOutcome !== step.expectedOutcome) {`);
  lines.push(`      throw new Error(`);
  lines.push(`        \`Browser journey '\${journeyName}' step '\${step.stepName}' expected outcome '\${step.expectedOutcome}', got '\${String(observedOutcome)}'.\``);
  lines.push(`      );`);
  lines.push(`    }`);
  lines.push(`  }`);
  lines.push(`}`);

  return lines.join("\n");
}
