import type { CommandDef, EntityDef, EnumTypeDef, FieldDef } from "../../spec/src/index.js";
import type { NormalizedIR, ProvenanceManifest } from "../../kernel/src/index.js";

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function safeJsonScript(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026");
}

function toSnakeCase(name: string): string {
  return name
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/[-\s]+/g, "_")
    .toLowerCase();
}

function describeFieldType(field: FieldDef): string {
  if (field.type.kind === "EnumRef") {
    return `Enum(${field.type.enumName})${field.nullable ? "?" : ""}`;
  }
  return `${field.type.primitive}${field.nullable ? "?" : ""}`;
}

function renderFieldInput(
  cmdName: string,
  field: FieldDef,
  enumMap: ReadonlyMap<string, EnumTypeDef>
): string {
  const inputId = `ulysses-${cmdName}-${field.name}`;
  const isInt = field.type.kind === "Primitive" && field.type.primitive === "Integer";
  const isBool = field.type.kind === "Primitive" && field.type.primitive === "Boolean";
  const isEnum = field.type.kind === "EnumRef";
  const enumDef = isEnum && field.type.kind === "EnumRef" ? enumMap.get(field.type.enumName) : undefined;
  const datalistId = enumDef ? `datalist-${cmdName}-${field.name}` : null;

  const fieldTypeTag =
    field.type.kind === "EnumRef" ? `Enum:${field.type.enumName}` : field.type.primitive;

  const placeholder = isEnum && enumDef
    ? enumDef.values.join(" | ")
    : field.type.kind === "Primitive" && field.type.primitive === "UUID"
      ? "00000000-0000-4000-8000-000000000000"
      : field.type.kind === "Primitive" && field.type.primitive === "Timestamp"
        ? "2026-11-26T12:00:00Z"
        : isBool
          ? "true | false"
          : isInt
            ? "1"
            : field.name;

  const inputType = isInt ? "number" : "text";
  const stepAttr = isInt ? ' step="1"' : "";
  const listAttr = datalistId ? ` list="${escapeHtml(datalistId)}"` : "";
  const requiredAttr = field.nullable ? "" : " required";

  const datalistHtml =
    datalistId && enumDef
      ? `<datalist id="${escapeHtml(datalistId)}">${enumDef.values
          .map((v) => `<option value="${escapeHtml(v)}"></option>`)
          .join("")}</datalist>`
      : "";

  return `
    <label class="field-row" for="${escapeHtml(inputId)}">
      <span class="field-meta">
        <span class="field-name">${escapeHtml(field.name)}</span>
        <span class="field-type">${escapeHtml(describeFieldType(field))}</span>
      </span>
      <input
        id="${escapeHtml(inputId)}"
        name="${escapeHtml(field.name)}"
        type="${inputType}"${stepAttr}${listAttr}${requiredAttr}
        placeholder="${escapeHtml(placeholder)}"
        data-ulysses-field="${escapeHtml(field.name)}"
        data-field-type="${escapeHtml(fieldTypeTag)}"
        data-nullable="${field.nullable ? "true" : "false"}"
      />
      ${datalistHtml}
    </label>`;
}

function renderCommandForm(
  cmd: CommandDef,
  enumMap: ReadonlyMap<string, EnumTypeDef>
): string {
  const fieldsHtml = cmd.inputs
    .map((inp) => renderFieldInput(cmd.name, inp, enumMap))
    .join("\n");

  const lifecycleBadge = cmd.lifecycle
    ? `<span class="pill pill-lifecycle">${escapeHtml(cmd.lifecycle.allowedFrom.join(" | "))} &rarr; ${escapeHtml(cmd.lifecycle.toStatus)}</span>`
    : "";

  const versionBadge = cmd.versionChecked
    ? `<span class="pill pill-version">OCC versionChecked</span>`
    : "";

  const idempotentBadge = cmd.idempotent
    ? `<span class="pill pill-idem">idempotent</span>`
    : "";

  return `
    <form class="card cmd-card" data-ulysses-cmd="${escapeHtml(cmd.name)}" data-cmd-mode="${escapeHtml(cmd.mode)}" data-target-entity="${escapeHtml(cmd.targetEntity)}">
      <div class="card-head">
        <div>
          <h3 class="cmd-title">${escapeHtml(cmd.name)}</h3>
          <div class="cmd-sub">Target: <code>${escapeHtml(cmd.targetEntity)}</code></div>
        </div>
        <div class="pill-group">
          <span class="pill pill-mode">${escapeHtml(cmd.mode)}</span>
          ${idempotentBadge}
          ${versionBadge}
          ${lifecycleBadge}
        </div>
      </div>
      <div class="fields-grid">
        ${fieldsHtml || '<div class="empty-note">No input fields</div>'}
      </div>
      <div class="cmd-actions">
        <button type="submit" class="btn-primary" data-ulysses-submit>Execute ${escapeHtml(cmd.name)}</button>
        <span class="outcome-badge" data-ulysses-outcome>Idle</span>
      </div>
      <pre class="cmd-response" data-cmd-response>Ready</pre>
    </form>`;
}

function renderEntityTable(ent: EntityDef): string {
  const headersHtml = ent.fields
    .map((f) => {
      const tags: string[] = [];
      if (f.primaryKey) tags.push("PK");
      if (f.isTenantKey) tags.push("TENANT");
      if (f.isStatus) tags.push("STATUS");
      if (f.isVersion) tags.push("VER");
      const tagStr = tags.length > 0 ? ` <span class="col-tag">${tags.join("/")}</span>` : "";
      return `<th>${escapeHtml(f.name)}${tagStr}</th>`;
    })
    .join("");

  return `
    <section class="card entity-card" data-ulysses-entity="${escapeHtml(ent.name)}" data-ulysses-table="${escapeHtml(ent.tableName)}">
      <div class="card-head">
        <div>
          <h3>${escapeHtml(ent.name)}</h3>
          <div class="cmd-sub">Table: <code>${escapeHtml(ent.tableName)}</code></div>
        </div>
        <button type="button" class="btn-secondary" data-refresh-entity="${escapeHtml(ent.tableName)}">Refresh</button>
      </div>
      <div class="table-wrap">
        <table>
          <thead><tr>${headersHtml}</tr></thead>
          <tbody data-ulysses-entity-rows="${escapeHtml(ent.tableName)}">
            <tr><td colspan="${ent.fields.length}" class="muted">Loading rows...</td></tr>
          </tbody>
        </table>
      </div>
    </section>`;
}

/**
 * Pure deterministic HTML generator producing a self-contained interactive Ulysses Workbench UI
 * for any compiled NormalizedIR and ProvenanceManifest.
 */
export function generateWorkbenchHtml(
  ir: NormalizedIR,
  manifest: ProvenanceManifest
): string {
  const enumMap = new Map(ir.enums.map((en) => [en.name, en]));
  const firstStep = ir.journeys[0]?.steps[0];
  const defaultActorId = firstStep?.actorId ?? "11111111-1111-4111-8111-111111111111";
  const defaultActorRole = firstStep?.actorRole ?? "owner";
  const defaultActorOrgId = firstStep?.actorOrgId ?? "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

  const commandsHtml = ir.commands
    .map((cmd) => renderCommandForm(cmd, enumMap))
    .join("\n");

  const entitiesHtml = ir.entities
    .map((ent) => renderEntityTable(ent))
    .join("\n");

  const invariantsHtml = ir.invariants
    .map(
      (inv) => `
      <div class="inv-row">
        <div class="inv-head">
          <strong>${escapeHtml(inv.name)}</strong>
          <span class="pill">${escapeHtml(inv.category)}</span>
          <span class="pill">target: ${escapeHtml(inv.targetEntity)}</span>
        </div>
        <div class="inv-desc">${escapeHtml(inv.description)}</div>
        <div class="inv-loci">Verify: <code>${escapeHtml(inv.verifyIn.join(", "))}</code> &middot; Enforce: <code>${escapeHtml(inv.enforceAt.join(", "))}</code></div>
      </div>`
    )
    .join("\n");

  const workbenchMeta = {
    domainName: ir.domainName,
    domainVersion: ir.domainVersion,
    sourceDigest: manifest.sourceDigest,
    artifactDigest: manifest.artifactDigest,
    entities: ir.entities.map((ent) => ({
      name: ent.name,
      tableName: ent.tableName,
      fields: ent.fields.map((f) => ({
        name: f.name,
        snakeName: toSnakeCase(f.name),
      })),
    })),
    commands: ir.commands.map((cmd) => ({
      name: cmd.name,
      inputs: cmd.inputs.map((inp) => ({
        name: inp.name,
        nullable: Boolean(inp.nullable),
        kind: inp.type.kind === "Primitive" ? inp.type.primitive : "EnumRef",
      })),
    })),
    journeys: ir.journeys.map((j) => ({
      name: j.name,
      description: j.description,
      steps: j.steps,
    })),
  };

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Ulysses Workbench &mdash; ${escapeHtml(ir.domainName)} v${escapeHtml(ir.domainVersion)}</title>
  <style>
    :root {
      --bg: #0b1020;
      --panel: #131a2e;
      --panel-alt: #18223a;
      --border: #263354;
      --text: #e6ecf8;
      --muted: #93a3c7;
      --accent: #5ea0ff;
      --ok: #2bd47d;
      --warn: #f5b942;
      --err: #ff6b7a;
      --mono: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
      --sans: Inter, system-ui, -apple-system, Segoe UI, Roboto, sans-serif;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 24px;
      background: var(--bg);
      color: var(--text);
      font-family: var(--sans);
      line-height: 1.45;
    }
    code, pre { font-family: var(--mono); }
    .container { max-width: 1380px; margin: 0 auto; display: flex; flex-direction: column; gap: 20px; }
    .topbar {
      display: flex;
      flex-wrap: wrap;
      justify-content: space-between;
      align-items: flex-start;
      gap: 16px;
      padding: 20px;
      background: var(--panel);
      border: 1px solid var(--border);
      border-radius: 12px;
    }
    h1 { margin: 0; font-size: 1.5rem; letter-spacing: -0.02em; }
    h2 { margin: 0 0 12px 0; font-size: 1.15rem; color: var(--text); }
    h3 { margin: 0; font-size: 1rem; }
    .subtitle { color: var(--muted); font-size: 0.9rem; margin-top: 4px; }
    .digest-grid {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
      margin-top: 10px;
    }
    .digest-badge {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 4px 10px;
      border-radius: 999px;
      background: var(--panel-alt);
      border: 1px solid var(--border);
      font-size: 0.78rem;
    }
    .digest-label { color: var(--muted); font-weight: 600; }
    .digest-val { color: var(--accent); word-break: break-all; }
    .pill-group { display: flex; flex-wrap: wrap; gap: 6px; }
    .pill {
      display: inline-flex;
      align-items: center;
      padding: 2px 8px;
      border-radius: 999px;
      font-size: 0.74rem;
      font-weight: 600;
      background: var(--panel-alt);
      border: 1px solid var(--border);
      color: var(--muted);
    }
    .pill-mode { color: #8ec5ff; border-color: #2f5185; }
    .pill-idem { color: #7be0ad; border-color: #245e43; }
    .pill-version { color: #ffd078; border-color: #6b5222; }
    .pill-lifecycle { color: #d5a6ff; border-color: #543778; }
    .card {
      background: var(--panel);
      border: 1px solid var(--border);
      border-radius: 12px;
      padding: 16px;
      display: flex;
      flex-direction: column;
      gap: 12px;
    }
    .card-head {
      display: flex;
      justify-content: space-between;
      align-items: flex-start;
      gap: 12px;
      flex-wrap: wrap;
    }
    .cmd-sub { color: var(--muted); font-size: 0.82rem; margin-top: 2px; }
    .actor-bar {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(210px, 1fr));
      gap: 12px;
      align-items: end;
    }
    .grid-2 {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(400px, 1fr));
      gap: 16px;
    }
    .fields-grid { display: flex; flex-direction: column; gap: 8px; }
    .field-row { display: flex; flex-direction: column; gap: 4px; font-size: 0.84rem; }
    .field-meta { display: flex; justify-content: space-between; color: var(--muted); }
    .field-name { color: var(--text); font-weight: 600; }
    .field-type { font-family: var(--mono); font-size: 0.76rem; }
    input, select {
      width: 100%;
      padding: 8px 10px;
      border-radius: 8px;
      border: 1px solid var(--border);
      background: #0c1224;
      color: var(--text);
      font-family: var(--mono);
      font-size: 0.84rem;
    }
    input:focus, select:focus { outline: 2px solid var(--accent); border-color: transparent; }
    button {
      cursor: pointer;
      border-radius: 8px;
      border: 1px solid transparent;
      padding: 8px 14px;
      font-weight: 600;
      font-size: 0.85rem;
    }
    .btn-primary { background: var(--accent); color: #061126; }
    .btn-primary:hover { filter: brightness(1.08); }
    .btn-secondary {
      background: var(--panel-alt);
      color: var(--text);
      border-color: var(--border);
    }
    .cmd-actions {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
    }
    .outcome-badge {
      padding: 4px 10px;
      border-radius: 999px;
      font-family: var(--mono);
      font-size: 0.8rem;
      font-weight: 700;
      background: var(--panel-alt);
      border: 1px solid var(--border);
      color: var(--muted);
    }
    .outcome-ok { color: var(--ok); border-color: #246646; background: rgba(43, 212, 125, 0.1); }
    .outcome-err { color: var(--err); border-color: #6b2935; background: rgba(255, 107, 122, 0.1); }
    .cmd-response {
      margin: 0;
      padding: 10px;
      border-radius: 8px;
      background: #090e1c;
      border: 1px solid var(--border);
      color: var(--muted);
      font-size: 0.76rem;
      max-height: 160px;
      overflow: auto;
      white-space: pre-wrap;
      word-break: break-word;
    }
    .table-wrap { overflow-x: auto; }
    table { width: 100%; border-collapse: collapse; font-size: 0.82rem; }
    th, td {
      text-align: left;
      padding: 8px 10px;
      border-bottom: 1px solid var(--border);
      font-family: var(--mono);
      white-space: nowrap;
    }
    th { color: var(--muted); font-weight: 600; background: var(--panel-alt); }
    .col-tag {
      font-size: 0.68rem;
      padding: 1px 5px;
      border-radius: 4px;
      background: #233256;
      color: #9ec5ff;
    }
    .telemetry-summary {
      display: flex;
      flex-wrap: wrap;
      gap: 12px;
      align-items: center;
    }
    .metric-box {
      padding: 8px 12px;
      border-radius: 8px;
      background: var(--panel-alt);
      border: 1px solid var(--border);
      font-size: 0.82rem;
    }
    .metric-label { color: var(--muted); margin-right: 6px; }
    .metric-value { font-family: var(--mono); font-weight: 700; }
    .inv-row {
      padding: 10px 12px;
      border-radius: 8px;
      background: var(--panel-alt);
      border: 1px solid var(--border);
      display: flex;
      flex-direction: column;
      gap: 4px;
    }
    .inv-head { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
    .inv-desc { font-size: 0.86rem; color: var(--text); }
    .inv-loci { font-size: 0.78rem; color: var(--muted); }
    .muted { color: var(--muted); }
    .empty-note { color: var(--muted); font-size: 0.84rem; }
  </style>
</head>
<body>
  <div class="container">
    <header class="topbar" data-ulysses-provenance>
      <div>
        <h1>Ulysses Workbench &mdash; ${escapeHtml(ir.domainName)} <span class="pill">v${escapeHtml(ir.domainVersion)}</span></h1>
        <div class="subtitle">
          Compiler v${escapeHtml(ir.compilerVersion)} &middot; ${ir.entities.length} Entities &middot; ${ir.commands.length} Commands &middot; ${ir.invariants.length} Invariants &middot; ${ir.obligations.length} Obligations
        </div>
        <div class="digest-grid">
          <span class="digest-badge">
            <span class="digest-label">sourceDigest</span>
            <code class="digest-val" data-ulysses-digest="source">${escapeHtml(manifest.sourceDigest)}</code>
          </span>
          <span class="digest-badge">
            <span class="digest-label">artifactDigest</span>
            <code class="digest-val" data-ulysses-digest="artifact">${escapeHtml(manifest.artifactDigest)}</code>
          </span>
          <span class="digest-badge">
            <span class="digest-label">postgresSql</span>
            <code class="digest-val" data-ulysses-digest="postgresSql">${escapeHtml(manifest.individualDigests.postgresSql)}</code>
          </span>
          <span class="digest-badge">
            <span class="digest-label">httpContracts</span>
            <code class="digest-val" data-ulysses-digest="httpContractsTs">${escapeHtml(manifest.individualDigests.httpContractsTs)}</code>
          </span>
        </div>
      </div>
      <div class="pill-group">
        <button type="button" class="btn-secondary" id="refresh-all-btn">Refresh Live State</button>
      </div>
    </header>

    <section class="card" aria-label="Actor Context">
      <div class="card-head">
        <div>
          <h2>Actor &amp; Idempotency Context</h2>
          <div class="cmd-sub">Headers sent with every <code>POST /commands/:commandName</code> invocation</div>
        </div>
      </div>
      <div class="actor-bar">
        <label class="field-row">
          <span class="field-meta"><span class="field-name">x-actor-id</span><span class="field-type">UUID</span></span>
          <input id="actor-id" type="text" value="${escapeHtml(defaultActorId)}" />
        </label>
        <label class="field-row">
          <span class="field-meta"><span class="field-name">x-actor-role</span><span class="field-type">String</span></span>
          <input id="actor-role" type="text" value="${escapeHtml(defaultActorRole)}" />
        </label>
        <label class="field-row">
          <span class="field-meta"><span class="field-name">x-actor-org-id</span><span class="field-type">UUID</span></span>
          <input id="actor-org-id" type="text" value="${escapeHtml(defaultActorOrgId)}" />
        </label>
        <label class="field-row">
          <span class="field-meta"><span class="field-name">x-idempotency-key</span><span class="field-type">auto if blank</span></span>
          <input id="idempotency-key" type="text" value="" placeholder="workbench-key-1 (leave blank to auto-generate)" />
        </label>
      </div>
    </section>

    <section>
      <h2>Commands</h2>
      <div class="grid-2">
        ${commandsHtml}
      </div>
    </section>

    <section>
      <h2>Live Entity State</h2>
      <div class="grid-2">
        ${entitiesHtml}
      </div>
    </section>

    <section class="card" id="telemetry-panel" data-ulysses-telemetry>
      <div class="card-head">
        <div>
          <h2>Live OTel Drift Telemetry</h2>
          <div class="cmd-sub">Polled from <code>GET /telemetry/spans</code> after every command execution</div>
        </div>
        <button type="button" class="btn-secondary" id="refresh-telemetry-btn">Refresh Spans</button>
      </div>
      <div class="telemetry-summary">
        <span class="outcome-badge outcome-ok" data-ulysses-drift-status>ZERO DRIFT</span>
        <span class="metric-box"><span class="metric-label">Spans</span><span class="metric-value" id="tel-span-count">0</span></span>
        <span class="metric-box"><span class="metric-label">OK</span><span class="metric-value" id="tel-ok-count">0</span></span>
        <span class="metric-box"><span class="metric-label">Error</span><span class="metric-value" id="tel-err-count">0</span></span>
        <span class="metric-box"><span class="metric-label">Violations</span><span class="metric-value" id="tel-violation-count">0</span></span>
      </div>
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Span Name</th>
              <th>Status</th>
              <th>Command</th>
              <th>Outcome</th>
              <th>Drift Detected</th>
              <th>Invariants Checked</th>
              <th>Entities Checked</th>
              <th>Trace ID</th>
            </tr>
          </thead>
          <tbody id="telemetry-spans-body">
            <tr><td colspan="8" class="muted">No spans recorded yet</td></tr>
          </tbody>
        </table>
      </div>
    </section>

    <section class="card" aria-label="Invariants">
      <h2>Formal Invariants (${ir.invariants.length})</h2>
      ${invariantsHtml}
    </section>
  </div>

  <script type="application/json" id="ulysses-workbench-meta">${safeJsonScript(workbenchMeta)}</script>
  <script>
    (function () {
      const metaEl = document.getElementById("ulysses-workbench-meta");
      const meta = JSON.parse(metaEl ? metaEl.textContent || "{}" : "{}");
      let autoSeq = 0;

      function parseInputValue(inputEl) {
        const raw = inputEl.value;
        const nullable = inputEl.getAttribute("data-nullable") === "true";
        const fieldType = inputEl.getAttribute("data-field-type") || "String";
        if (nullable && raw.trim() === "") {
          return null;
        }
        if (fieldType === "Integer") {
          const parsed = Number(raw);
          return Number.isFinite(parsed) ? Math.trunc(parsed) : raw;
        }
        if (fieldType === "Boolean") {
          if (raw.trim().toLowerCase() === "true") return true;
          if (raw.trim().toLowerCase() === "false") return false;
          return raw;
        }
        return raw;
      }

      async function refreshEntityTable(entityMeta) {
        const tbody = document.querySelector('[data-ulysses-entity-rows="' + entityMeta.tableName + '"]');
        if (!tbody) return;
        try {
          const res = await fetch("/entities/" + encodeURIComponent(entityMeta.tableName));
          const data = await res.json();
          const rows = Array.isArray(data.rows) ? data.rows : [];
          if (rows.length === 0) {
            tbody.innerHTML = '<tr><td colspan="' + entityMeta.fields.length + '" class="muted">0 rows</td></tr>';
            return;
          }
          tbody.innerHTML = rows.map(function (row) {
            const cells = entityMeta.fields.map(function (f) {
              const val = row[f.snakeName] !== undefined ? row[f.snakeName] : row[f.name];
              const str = val === null || val === undefined ? "NULL" : String(val);
              const td = document.createElement("td");
              td.textContent = str;
              return td.outerHTML;
            }).join("");
            return "<tr>" + cells + "</tr>";
          }).join("");
        } catch (err) {
          tbody.innerHTML = '<tr><td colspan="' + entityMeta.fields.length + '" class="muted">Error loading rows</td></tr>';
        }
      }

      async function refreshAllEntities() {
        await Promise.all((meta.entities || []).map(refreshEntityTable));
      }

      async function refreshTelemetry() {
        try {
          const res = await fetch("/telemetry/spans");
          const data = await res.json();
          const statusBadge = document.querySelector("[data-ulysses-drift-status]");
          if (statusBadge) {
            if (data.driftDetected) {
              statusBadge.textContent = "DRIFT DETECTED";
              statusBadge.className = "outcome-badge outcome-err";
            } else {
              statusBadge.textContent = "ZERO DRIFT";
              statusBadge.className = "outcome-badge outcome-ok";
            }
          }
          document.getElementById("tel-span-count").textContent = String(data.spanCount ?? 0);
          document.getElementById("tel-ok-count").textContent = String(data.okCount ?? 0);
          document.getElementById("tel-err-count").textContent = String(data.errorCount ?? 0);
          document.getElementById("tel-violation-count").textContent = String(data.violationCount ?? 0);

          const tbody = document.getElementById("telemetry-spans-body");
          const spans = Array.isArray(data.spans) ? data.spans : [];
          if (spans.length === 0) {
            tbody.innerHTML = '<tr><td colspan="8" class="muted">No spans recorded yet</td></tr>';
            return;
          }
          tbody.innerHTML = spans.map(function (span) {
            const attrs = span.attributes || {};
            const cols = [
              span.name,
              span.status ? span.status.code : "UNSET",
              attrs["ulysses.command.name"] || "-",
              attrs["ulysses.command.outcome"] || "-",
              String(Boolean(attrs["ulysses.drift.detected"])),
              String(attrs["ulysses.invariants.checked"] ?? 0),
              String(attrs["ulysses.entities.checked"] ?? 0),
              span.traceId || "-",
            ];
            return "<tr>" + cols.map(function (c) {
              const td = document.createElement("td");
              td.textContent = String(c);
              return td.outerHTML;
            }).join("") + "</tr>";
          }).join("");
        } catch (_err) {
          // ignore transient fetch errors
        }
      }

      async function refreshAll() {
        await Promise.all([refreshAllEntities(), refreshTelemetry()]);
      }

      document.querySelectorAll("form[data-ulysses-cmd]").forEach(function (formEl) {
        formEl.addEventListener("submit", async function (event) {
          event.preventDefault();
          const cmdName = formEl.getAttribute("data-ulysses-cmd");
          const outcomeEl = formEl.querySelector("[data-ulysses-outcome]");
          const respEl = formEl.querySelector("[data-cmd-response]");
          const payload = {};
          formEl.querySelectorAll("[data-ulysses-field]").forEach(function (fieldEl) {
            const fname = fieldEl.getAttribute("data-ulysses-field");
            if (fname) {
              payload[fname] = parseInputValue(fieldEl);
            }
          });

          const actorId = document.getElementById("actor-id").value.trim();
          const actorRole = document.getElementById("actor-role").value.trim();
          const actorOrgId = document.getElementById("actor-org-id").value.trim();
          const customKey = document.getElementById("idempotency-key").value.trim();
          const idemKey = customKey || ("workbench-" + cmdName + "-" + (++autoSeq));

          try {
            const res = await fetch("/commands/" + encodeURIComponent(cmdName), {
              method: "POST",
              headers: {
                "content-type": "application/json",
                "x-actor-id": actorId,
                "x-actor-role": actorRole,
                "x-actor-org-id": actorOrgId,
                "x-idempotency-key": idemKey,
              },
              body: JSON.stringify(payload),
            });
            const data = await res.json();
            const outcomeText = data.outcome || ("HTTP_" + res.status);
            if (outcomeEl) {
              outcomeEl.setAttribute("data-ulysses-outcome", outcomeText);
              outcomeEl.textContent = outcomeText;
              outcomeEl.className = "outcome-badge " + (res.ok ? "outcome-ok" : "outcome-err");
            }
            if (respEl) {
              respEl.textContent = JSON.stringify({ status: res.status, ...data }, null, 2);
            }
            await refreshAll();
          } catch (err) {
            if (outcomeEl) {
              outcomeEl.setAttribute("data-ulysses-outcome", "NetworkError");
              outcomeEl.textContent = "NetworkError";
              outcomeEl.className = "outcome-badge outcome-err";
            }
            if (respEl) {
              respEl.textContent = String(err);
            }
          }
        });
      });

      document.querySelectorAll("[data-refresh-entity]").forEach(function (btn) {
        btn.addEventListener("click", function () {
          const tableName = btn.getAttribute("data-refresh-entity");
          const entMeta = (meta.entities || []).find(function (e) { return e.tableName === tableName; });
          if (entMeta) refreshEntityTable(entMeta);
        });
      });

      const refreshAllBtn = document.getElementById("refresh-all-btn");
      if (refreshAllBtn) refreshAllBtn.addEventListener("click", refreshAll);

      const refreshTelBtn = document.getElementById("refresh-telemetry-btn");
      if (refreshTelBtn) refreshTelBtn.addEventListener("click", refreshTelemetry);

      refreshAll();
    })();
  </script>
</body>
</html>
`;
}
