#!/usr/bin/env bun
import { FrappeClient, FrappeRequestError } from "./client.ts";
import { AuthRequiredError } from "./errors.ts";
import { loadConfig, getActiveProfile, profileAdd, profileUse, profileList, profileRemove } from "./config.ts";
import type { Profile } from "./config.ts";
import { resolveApp, APPS } from "./apps.ts";
import { cmdGet, parseFilter } from "./commands/get.ts";
import { cmdDescribe } from "./commands/describe.ts";
import { cmdCreate, cmdPatch, cmdDelete } from "./commands/write.ts";
import { cmdSubmit, cmdCancel } from "./commands/lifecycle.ts";
import { cmdCall } from "./commands/call.ts";
import { cmdReport, parseReportFilters } from "./commands/report.ts";
import { cmdResources } from "./commands/resources.ts";
import { cmdAgentContext } from "./commands/agent-context.ts";
import { cmdApply } from "./commands/apply.ts";
import { cmdLogs } from "./commands/logs.ts";
import { cmdWorkflow } from "./commands/workflow.ts";
import { cmdBulk } from "./commands/bulk.ts";
import { cmdAttach } from "./commands/attach.ts";
import { cmdPrint } from "./commands/print.ts";
import { cmdCount } from "./commands/count.ts";
import { cmdSearch } from "./commands/search.ts";
import { cmdLink } from "./commands/link.ts";
import { cmdValidate } from "./commands/validate.ts";
import { cmdDiff } from "./commands/diff.ts";
import { cmdAuthLogin, cmdAuthLogout, cmdAuthStatus } from "./commands/auth.ts";
import { cmdSkillsInstall } from "./commands/skills.ts";
import { runMcpServer } from "./mcp-server.ts";
import { loadToken, isTokenExpired } from "./token-store.ts";
import { refreshAccessToken } from "./oauth.ts";
import type { StoredToken } from "./token-store.ts";
import { saveToken } from "./token-store.ts";

const VERSION = "0.3.0";

// Canonical verb-router list — single source of truth cross-checked by
// skill-file.test.ts against agent-context.ts::VERBS (ADR-025).
export const CLI_VERBS = ["get", "count", "search", "describe", "link", "validate", "diff", "apply", "create", "patch", "delete", "bulk", "submit", "cancel", "call", "report", "resources", "logs", "workflow", "attach", "print", "agent-context"];

export function isVerbAllowed(verb: string, enableVerbs: string | undefined): boolean {
  if (enableVerbs === undefined) return true;
  const allowed = enableVerbs.split(",").map((v) => v.trim()).filter(Boolean);
  return allowed.includes(verb);
}

// gh-style exit codes (ADR-022): 4 = auth required, distinct from generic 1.
// Narrow on purpose — HTTP 403 stays exit 1 even when auth-related, since
// Frappe also returns 403 for plain PermissionError with a valid session,
// and misclassifying that as "re-auth needed" would mislead an agent.
export function exitCodeFor(err: unknown): number {
  if (err instanceof AuthRequiredError) return 4;
  if (err instanceof FrappeRequestError && err.statusCode === 401) return 4;
  return 1;
}

function die(msg: string, exitCode = 1): never {
  console.error(`error: ${msg}`);
  process.exit(exitCode);
}

// --debug output (ADR-024). MUST NEVER print a raw credential value — only
// which source is in play. Constraint set by ADR-020's credential-leak
// boundary; regression-tested in cli.test.ts.
export function debugInfo(profileName: string, profile: Profile, activeToken: StoredToken | null): string[] {
  const authLine = activeToken && !isTokenExpired(activeToken)
    ? "auth: OAuth bearer token (frappe-ctl auth status for details)"
    : "auth: api_key:api_secret from profile file (~/.config/frappe-ctl/config.json)";
  return [
    `[debug] profile: ${profileName} (${profile.url})`,
    `[debug] ${authLine}`,
  ];
}

function usage(): void {
  console.log(`frappe-ctl v${VERSION}

USAGE
  frappe-ctl [--site <profile>] <app> <verb> [DocType] [name] [flags]
  frappe-ctl profile <add|use|list|remove> [args]
  frappe-ctl auth <login|logout|status> [--site <profile>] [--client-id <id>] [--port <n>]

APPS
${Object.values(APPS).map((a) => `  ${a.alias.padEnd(10)} ${a.name}`).join("\n")}

VERBS
  get        List or fetch docs            frappe-ctl next get SalesOrder [name]
  count      Count docs matching filter    frappe-ctl next count "Sales Order" --filter "status=Open"
  search     Text search within DocType    frappe-ctl next search Project "V Builders"
  describe   DocType schema + fields       frappe-ctl next describe SalesOrder [--required|--compact|--names-only|--relationships]
  link       Follow a Link field           frappe-ctl next link "Sales Order" SO-001 project
  validate   Pre-flight required fields    frappe-ctl next validate "Purchase Order" --data '{...}'
  diff       Show what a patch would change frappe-ctl next diff Project PROJ-001 --data '{...}'
  apply      Create or update from file    frappe-ctl next apply -f doc.json
  create     Create a new doc              frappe-ctl next create SalesOrder --data '{...}'
  patch      Update fields on a doc        frappe-ctl next patch SalesOrder SO-001 --data '{...}'
  delete     Delete a doc (needs --force)  frappe-ctl next delete SalesOrder SO-001 --force
  submit     Submit (docstatus 0→1)        frappe-ctl next submit SalesOrder SO-001
  cancel     Cancel (docstatus 1→2)        frappe-ctl next cancel SalesOrder SO-001
  call       Call any whitelisted method   frappe-ctl next call frappe.client.get_list --data '{...}'
  report     Run a saved ERPNext Report    frappe-ctl next report "Project Billing Summary"
  resources  List all DocTypes for app     frappe-ctl next resources [--compact] [--submittable]
  logs       Tail Frappe error log         frappe-ctl next logs [--since YYYY-MM-DD] [--compact]
  bulk       Patch or delete many docs     frappe-ctl next bulk patch SalesOrder --filter "status=Draft" --data '{...}'
  workflow   Apply workflow action         frappe-ctl next workflow SalesOrder SO-001 --action "Approve"
  attach     Upload file to a doc         frappe-ctl next attach SalesInvoice SINV-001 --file invoice.pdf
  print      Download PDF (print format)  frappe-ctl next print SalesInvoice SINV-001 --output invoice.pdf
  agent-context  Machine-readable schema (for LLM tool registration)

FLAGS
  --site <profile>              Override active profile
  --filter "field=value"        Filter (repeatable, get/count/search/bulk/report)
  --fields name,status,...      Fields to return (default: all; specify fields to cut payload size)
  --limit <n>                   Max results (default: 20)
  --offset <n>                  Skip first <n> results for pagination (get)
  --order-by "field desc"       Sort order, e.g. "modified desc" (get)
  --data '{"field":"value"}'    JSON payload (create/patch/validate/diff)
  --force                       Skip confirmation (delete)
  --dry-run                     Show what would happen, no writes
  --wait                        Block until background job completes (call verb only)
  --sparse                      Strip null/empty/zero fields from output
  --strip-meta                  Remove Frappe system fields (owner, creation, etc)
  -o, --output json|table|csv   Output format
  --enable-verbs <list>         Comma-separated allowlist of permitted verbs (e.g. get,describe,count)
  --debug                       Print resolved profile + auth source to stderr (never prints raw credentials)

ENV
  FRAPPE_CTL_READONLY=1         Block all mutations (safe for read-only agents)
  FRAPPE_CTL_TIMEOUT_MS=30000   Per-request HTTP timeout in ms (default: 30000)
  FRAPPE_CTL_CONFIG_DIR         Override config directory (default: ~/.config/frappe-ctl)
  FRAPPE_CTL_NO_KEYCHAIN=1      Skip OS keychain, use file-only token storage (CI / sandboxed envs)

EXAMPLES
  frappe-ctl next get Customer --fields name,customer_name,territory --limit 50
  frappe-ctl next get SalesOrder --filter "status=Open" --order-by "modified desc" --limit 50
  frappe-ctl next count "Sales Order" --filter "status=Open"
  frappe-ctl next search Project "V Builders"
  frappe-ctl next describe SalesOrder --required
  frappe-ctl next describe SalesOrder --relationships
  frappe-ctl next link "Sales Order" SO-001 project
  frappe-ctl next validate "Purchase Order" --data '{"supplier":"Acme"}'
  frappe-ctl next diff Project PROJ-001 --data '{"status":"Completed"}'
  frappe-ctl next create Customer --data '{"customer_name":"Acme","customer_type":"Company"}'
  frappe-ctl next patch SalesOrder SO-001 --data '{"status":"On Hold"}' --sparse
  frappe-ctl next delete SalesOrder SO-001 --force
  frappe-ctl next submit SalesOrder SO-001
  frappe-ctl next cancel SalesOrder SO-001
  frappe-ctl next resources --compact --submittable
  frappe-ctl next logs --since 2026-06-10 --compact
  frappe-ctl next agent-context --doctypes "Project,Sales Order" --compact --include-counts

PROFILE MANAGEMENT
  frappe-ctl profile add uat --url http://localhost:8080 --key abc --secret xyz
  frappe-ctl profile add uat --url http://localhost:8080 --api-key abc --api-secret xyz  (alias)
  frappe-ctl profile use prod
  frappe-ctl profile list
  frappe-ctl profile remove uat

OAUTH (FRAPPE CLOUD)
  frappe-ctl auth login --client-id <id>             # PKCE flow, opens browser, default port 8756
  frappe-ctl auth login --site prod --client-id <id> --port 8756
  frappe-ctl auth logout
  frappe-ctl auth status

MCP SERVER (STDIO)
  frappe-ctl mcp                                     # Read-only tools (frappe_get/count/search/describe/validate)
  frappe-ctl mcp --allow-mutations                   # Also exposes frappe_create/patch/delete
  frappe-ctl mcp --site prod                         # Use specific profile

SKILLS (INSTALL AGENT CONTEXT)
  frappe-ctl skills install                          # default: detected agent dirs only, project scope
  frappe-ctl skills install --all                     # every supported agent dir
  frappe-ctl skills install --agent claude --agent codex  # specific agents (repeatable)
  frappe-ctl skills install --global                  # home dir instead of cwd
`);
}

// ── arg parser & strict flag registry (no external deps, ADR-030) ───────────

// Boolean flags never consume the next argv token (prevents `--sparse SalesOrder` from eating the DocType)
const BOOLEAN_FLAGS = new Set([
  "dry-run", "sparse", "strip-meta", "force", "wait", "debug",
  "required", "compact", "names-only", "relationships", "submittable",
  "no-default-exclude", "private", "no-letterhead", "include-counts",
  "allow-mutations", "all", "detected-only", "global", "help", "version",
]);

const GLOBAL_VERB_FLAGS = ["enable-verbs", "debug"];
const FILTER_VERBS = new Set(["get", "count", "search", "bulk", "report"]);

export const VERB_FLAGS: Record<string, string[]> = {
  get: ["fields", "limit", "offset", "order-by", "output", "sparse", "strip-meta"],
  count: [],
  search: ["field", "fields", "limit", "output", "sparse", "strip-meta"],
  describe: ["output", "required", "compact", "names-only", "relationships"],
  link: ["output", "sparse", "strip-meta"],
  validate: ["data", "output"],
  diff: ["data"],
  create: ["data", "output", "sparse", "strip-meta"],
  patch: ["data", "output", "sparse", "strip-meta"],
  delete: ["force"],
  submit: [],
  cancel: [],
  call: ["data", "output", "wait"],
  report: ["filters", "output", "sparse"],
  resources: ["output", "compact", "submittable"],
  apply: ["file", "output", "sparse", "strip-meta"],
  logs: ["limit", "method", "exclude-method", "no-default-exclude", "since", "compact", "output"],
  bulk: ["data", "force"],
  workflow: ["action"],
  attach: ["file", "private"],
  print: ["format", "output", "no-letterhead"],
  "agent-context": ["doctypes", "include-counts", "compact"],
};

export interface ParsedArgs {
  site?: string;
  app?: string;
  verb?: string;
  positional: string[];
  flags: Record<string, string | true>;
  filters: string[];
  appVersions: string[];  // --app-version next=v16 (repeatable)
  agents: string[];       // --agent claude (repeatable) — skills install
  dryRun: boolean;
}

export function validateAllowedFlags(
  context: string,
  flags: Record<string, string | true>,
  allowed: string[],
): void {
  const allowedSet = new Set(allowed);
  for (const key of Object.keys(flags)) {
    if (!allowedSet.has(key)) {
      throw new Error(`Unknown flag '--${key}' for '${context}'. Run 'frappe-ctl --help' for valid flags.`);
    }
  }
}

export function validateVerbFlags(verb: string, args: ParsedArgs): void {
  const verbAllowed = VERB_FLAGS[verb];
  if (!verbAllowed) return; // unknown verb is handled by switch default
  validateAllowedFlags(verb, args.flags, [...verbAllowed, ...GLOBAL_VERB_FLAGS]);
  if (args.filters.length > 0 && !FILTER_VERBS.has(verb)) {
    throw new Error(`Flag '--filter' is not supported for '${verb}'.`);
  }
}

export function parsePositiveInt(raw: string | true, flagName: string): number {
  if (raw === true || !/^\d+$/.test(raw.trim())) {
    throw new Error(`${flagName} must be a positive integer, got '${String(raw)}'`);
  }
  const n = Number(raw.trim());
  if (!Number.isSafeInteger(n) || n < 1) {
    throw new Error(`${flagName} must be a positive integer, got '${raw}'`);
  }
  return n;
}

export function parseNonNegativeInt(raw: string | true, flagName: string): number {
  if (raw === true || !/^\d+$/.test(raw.trim())) {
    throw new Error(`${flagName} must be a non-negative integer, got '${String(raw)}'`);
  }
  const n = Number(raw.trim());
  if (!Number.isSafeInteger(n) || n < 0) {
    throw new Error(`${flagName} must be a non-negative integer, got '${raw}'`);
  }
  return n;
}

export function parseArgs(argv: string[]): ParsedArgs {
  const result: ParsedArgs = { positional: [], flags: {}, filters: [], appVersions: [], agents: [], dryRun: false };
  let i = 0;

  while (i < argv.length) {
    const arg = argv[i]!;

    if (arg === "--site" || arg === "-s") {
      const val = argv[++i];
      if (!val) throw new Error("--site requires a value");
      result.site = val;
    } else if (arg === "--file") {
      const val = argv[++i];
      if (!val) throw new Error("--file requires a value");
      result.flags["file"] = val;
    } else if (arg === "--filter" || arg === "-f") {
      const val = argv[++i];
      if (!val) throw new Error("--filter requires a value");
      result.filters.push(val);
    } else if (arg === "--dry-run") {
      result.dryRun = true;
    } else if (arg === "--app-version") {
      const val = argv[++i];
      if (!val) throw new Error("--app-version requires a value");
      result.appVersions.push(val);
    } else if (arg === "--agent") {
      const val = argv[++i];
      if (!val) throw new Error("--agent requires a value");
      result.agents.push(val);
    } else if (arg === "--fields") {
      const val = argv[++i];
      if (!val) throw new Error("--fields requires a value");
      result.flags["fields"] = val;
    } else if (arg === "--limit" || arg === "-l") {
      const val = argv[++i];
      if (!val) throw new Error("--limit requires a value");
      result.flags["limit"] = val;
    } else if (arg === "--output" || arg === "-o") {
      const val = argv[++i];
      if (!val) throw new Error("--output requires a value");
      result.flags["output"] = val;
    } else if (arg.startsWith("--")) {
      const key = arg.slice(2);
      if (BOOLEAN_FLAGS.has(key)) {
        result.flags[key] = true;
      } else {
        const next = argv[i + 1];
        if (next && !next.startsWith("-")) {
          result.flags[key] = next;
          i++;
        } else {
          result.flags[key] = true;
        }
      }
    } else {
      result.positional.push(arg);
    }
    i++;
  }

  // positional[0] = app, positional[1] = verb, positional[2+] = doctype/name
  [result.app, result.verb, ...result.positional] = result.positional as [
    string | undefined,
    string | undefined,
    ...string[],
  ];

  // Real Frappe DocTypes whose canonical names are PascalCase without spaces
  const PASCAL_CASE_DOCTYPES = new Set([
    "DocType",
    "ToDo",
    "WebPage",
    "DocField",
    "DocPerm",
    "DocShare",
  ]);

  // Normalize PascalCase DocType → "Title Case" (SalesOrder → Sales Order)
  if (result.positional[0] && !PASCAL_CASE_DOCTYPES.has(result.positional[0])) {
    result.positional[0] = result.positional[0].replace(/([a-z])([A-Z])/g, "$1 $2");
  }

  return result;
}

// ── client factory (shared by CLI and MCP) ───────────────────────────────────

async function createClientForProfile(
  profile: Profile,
): Promise<{ client: FrappeClient; activeToken: StoredToken | null }> {
  // Auth resolution — OAuth Bearer takes priority over api_key:secret (ADR-009)
  let activeToken: StoredToken | null = loadToken(profile.url);

  if (activeToken && isTokenExpired(activeToken) && activeToken.refresh_token && profile.client_id) {
    try {
      const refreshed = await refreshAccessToken(profile.url, profile.client_id, activeToken.refresh_token);
      activeToken = {
        access_token: refreshed.access_token,
        refresh_token: refreshed.refresh_token,
        expires_at: Date.now() + refreshed.expires_in * 1000,
        client_id: profile.client_id,
      };
      saveToken(profile.url, activeToken);
    } catch (err) {
      console.error(
        `Warning: OAuth token refresh failed (${err instanceof Error ? err.message : String(err)}) — run 'frappe-ctl auth login' to re-authenticate.`,
      );
      activeToken = null;
    }
  }

  const client = activeToken && !isTokenExpired(activeToken)
    ? new FrappeClient({ url: profile.url, bearerToken: activeToken.access_token })
    : new FrappeClient({ url: profile.url, apiKey: profile.api_key, apiSecret: profile.api_secret });

  return { client, activeToken };
}

// ── main ─────────────────────────────────────────────────────────────────────

async function main(): Promise<void> {
  const argv = process.argv.slice(2);

  if (!argv.length || argv[0] === "--help" || argv[0] === "-h") {
    usage();
    return;
  }

  if (argv[0] === "--version" || argv[0] === "-v") {
    console.log(VERSION);
    return;
  }

  // mcp — start stdio MCP server using active profile
  if (argv[0] === "mcp") {
    const parsed = parseArgs(argv.slice(1));
    validateAllowedFlags("mcp", parsed.flags, ["allow-mutations"]);
    const allowMutations = parsed.flags["allow-mutations"] === true;
    const cfg = loadConfig();
    let profile;
    try { profile = getActiveProfile(cfg, parsed.site); }
    catch (e) { die((e as Error).message, exitCodeFor(e)); }
    const { client: mcpClient } = await createClientForProfile(profile);
    await runMcpServer(mcpClient, { allowMutations });
    return;
  }

  // agent-context — no app/site context needed for the static CLI schema dump
  if (argv[0] === "agent-context") {
    const parsed = parseArgs(argv.slice(1));
    validateAllowedFlags("agent-context", parsed.flags, ["doctypes", "compact", "include-counts"]);
    if (parsed.flags["include-counts"]) {
      die("--include-counts requires an app prefix to resolve a profile.\nUse: frappe-ctl next agent-context --doctypes \"...\" --include-counts");
    }
    const doctypes = parsed.flags["doctypes"] ? String(parsed.flags["doctypes"]).split(",").map((s) => s.trim()) : undefined;
    await cmdAgentContext({ doctypes, compact: parsed.flags["compact"] === true });
    return;
  }

  // auth sub-command — manages OAuth tokens, no app context needed
  if (argv[0] === "auth") {
    const sub = argv[1];
    const parsed = parseArgs(argv.slice(2));
    switch (sub) {
      case "login": {
        validateAllowedFlags("auth login", parsed.flags, ["client-id", "port"]);
        const clientId = parsed.flags["client-id"] ? String(parsed.flags["client-id"]) : undefined;
        const port = parsed.flags["port"] ? parsePositiveInt(parsed.flags["port"], "--port") : undefined;
        await cmdAuthLogin({ site: parsed.site, clientId, port });
        break;
      }
      case "logout":
        validateAllowedFlags("auth logout", parsed.flags, []);
        await cmdAuthLogout({ site: parsed.site });
        break;
      case "status":
        validateAllowedFlags("auth status", parsed.flags, []);
        cmdAuthStatus({ site: parsed.site });
        break;
      default:
        die(`Unknown auth command '${sub ?? ""}'. Valid: login, logout, status\n\nExamples:\n  frappe-ctl auth login --client-id <id>\n  frappe-ctl auth logout\n  frappe-ctl auth status`);
    }
    return;
  }

  // profile sub-command — no app/site context needed
  if (argv[0] === "profile") {
    const sub = argv[1];
    switch (sub) {
      case "add": {
        const name = argv[2] ?? die("profile add requires a name");
        const parsed = parseArgs(argv.slice(3));
        validateAllowedFlags("profile add", parsed.flags, ["url", "key", "api-key", "secret", "api-secret"]);
        const url = String(parsed.flags["url"] ?? die("--url required"));
        const rawKey = parsed.flags["key"] ?? parsed.flags["api-key"];
        const rawSecret = parsed.flags["secret"] ?? parsed.flags["api-secret"];
        if (Boolean(rawKey) !== Boolean(rawSecret)) {
          die("Provide both --key and --secret for API key auth, or omit both for OAuth (then run 'frappe-ctl auth login').");
        }
        const key = rawKey ? String(rawKey) : "";
        const secret = rawSecret ? String(rawSecret) : "";
        let appVersions: Record<string, string> | undefined;
        if (parsed.appVersions.length) {
          appVersions = {};
          for (const entry of parsed.appVersions) {
            const eqIdx = entry.indexOf("=");
            const alias = eqIdx > 0 ? entry.slice(0, eqIdx) : "";
            const version = eqIdx > 0 ? entry.slice(eqIdx + 1) : "";
            if (!alias || !version) die(`--app-version must be app=vX format, got '${entry}'`);
            if (!/^v\d+$/.test(version)) die(`version must be vX format (e.g. v16), got '${version}'`);
            appVersions[alias] = version;
          }
        }
        profileAdd(name, url, key, secret, appVersions);
        break;
      }
      case "use":
        profileUse(argv[2] ?? die("profile use requires a name"));
        break;
      case "list":
      case "ls":
        profileList();
        break;
      case "remove":
      case "rm":
        profileRemove(argv[2] ?? die("profile remove requires a name"));
        break;
      default:
        die(`Unknown profile command '${sub}'. Use: add, use, list, remove`);
    }
    return;
  }

  // skills sub-command — installs SKILL.md into agent-specific dirs, no site context needed
  if (argv[0] === "skills") {
    const sub = argv[1];
    const parsed = parseArgs(argv.slice(2));
    switch (sub) {
      case "install":
        validateAllowedFlags("skills install", parsed.flags, ["all", "detected-only", "global"]);
        cmdSkillsInstall({
          agents: parsed.agents.length ? parsed.agents : undefined,
          all: parsed.flags["all"] === true,
          detectedOnly: parsed.flags["detected-only"] === true,
          global: parsed.flags["global"] === true,
        });
        break;
      default:
        die(`Unknown skills command '${sub ?? ""}'. Valid: install\n\nExamples:\n  frappe-ctl skills install\n  frappe-ctl skills install --all\n  frappe-ctl skills install --agent claude --agent codex\n  frappe-ctl skills install --global`);
    }
    return;
  }

  const args = parseArgs(argv);

  if (!args.app) {
    usage();
    return;
  }

  // Validate app
  try {
    resolveApp(args.app);
  } catch (e) {
    die((e as Error).message);
  }

  if (!args.verb) {
    die(`Verb required. Example: frappe-ctl ${args.app} get <DocType>`);
  }

  // Fail fast on unknown flags before reading config or hitting the network (ADR-030)
  validateVerbFlags(args.verb, args);

  // Build client from active profile
  const cfg = loadConfig();
  let profile;
  try {
    profile = getActiveProfile(cfg, args.site);
  } catch (e) {
    die((e as Error).message, exitCodeFor(e));
  }

  const { client, activeToken } = await createClientForProfile(profile);

  if (args.flags["debug"] === true) {
    const profileName = args.site ?? cfg.default;
    for (const line of debugInfo(profileName, profile, activeToken)) console.error(line);
  }

  const MUTATION_VERBS = ["create", "patch", "delete", "submit", "cancel", "call", "apply", "workflow", "attach", "bulk"];
  const readonly = process.env["FRAPPE_CTL_READONLY"] === "1";

  if (readonly && MUTATION_VERBS.includes(args.verb!)) {
    die(
      `Mutation blocked: FRAPPE_CTL_READONLY=1 is set.\n` +
      `Read-only verbs allowed: get, count, search, describe, link, validate, diff, report, resources.\n` +
      `Unset FRAPPE_CTL_READONLY to allow writes.`,
    );
  }

  const enableVerbs = args.flags["enable-verbs"] !== undefined ? String(args.flags["enable-verbs"]) : undefined;
  if (!isVerbAllowed(args.verb!, enableVerbs)) {
    die(`Verb '${args.verb}' not in allowlist. Enabled: ${enableVerbs}`);
  }

  const fmt = args.flags["output"] ? String(args.flags["output"]) : undefined;
  const sparse = args.flags["sparse"] === true;
  const stripMeta = args.flags["strip-meta"] === true;

  // Route verb
  switch (args.verb) {
    case "get": {
      const doctype = args.positional[0] ?? die(`DocType required. Example: frappe-ctl ${args.app} get SalesOrder`);
      const name = args.positional[1];
      const filters = args.filters.map(parseFilter);
      const fields = args.flags["fields"]
        ? String(args.flags["fields"]).split(",").map((f) => f.trim())
        : undefined;
      const limit = args.flags["limit"] !== undefined ? parsePositiveInt(args.flags["limit"], "--limit") : 20;
      const offset = args.flags["offset"] !== undefined ? parseNonNegativeInt(args.flags["offset"], "--offset") : undefined;
      const orderBy = args.flags["order-by"] !== undefined
        ? (args.flags["order-by"] === true ? die("--order-by requires a value, e.g. --order-by \"modified desc\"") : String(args.flags["order-by"]))
        : undefined;

      await cmdGet(client, { doctype, name, filters, fields, limit, offset, orderBy, format: fmt, sparse, stripMeta });
      break;
    }

    case "count": {
      const doctype = args.positional[0] ?? die(`DocType required. Example: frappe-ctl ${args.app} count "Sales Order"`);
      const filters = args.filters.length ? args.filters.map(parseFilter) : undefined;
      await cmdCount(client, { doctype, filters });
      break;
    }

    case "search": {
      const doctype = args.positional[0] ?? die(`DocType required. Example: frappe-ctl ${args.app} search Project "query"`);
      const query = args.positional[1] ?? die(`Query required. Example: frappe-ctl ${args.app} search Project "V Builders"`);
      const field = args.flags["field"] ? String(args.flags["field"]) : undefined;
      const filters = args.filters.length ? args.filters.map(parseFilter) : undefined;
      const fields = args.flags["fields"]
        ? String(args.flags["fields"]).split(",").map((f) => f.trim())
        : undefined;
      const limit = args.flags["limit"] !== undefined ? parsePositiveInt(args.flags["limit"], "--limit") : 20;
      await cmdSearch(client, { doctype, query, field, filters, fields, limit, format: fmt, sparse, stripMeta });
      break;
    }

    case "describe": {
      const doctype = args.positional[0] ?? die(`DocType required. Example: frappe-ctl ${args.app} describe SalesOrder`);
      await cmdDescribe(client, {
        doctype,
        format: fmt,
        required: args.flags["required"] === true,
        compact: args.flags["compact"] === true,
        namesOnly: args.flags["names-only"] === true,
        relationships: args.flags["relationships"] === true,
      });
      break;
    }

    case "link": {
      const doctype = args.positional[0] ?? die(`DocType required. Example: frappe-ctl ${args.app} link "Sales Order" SO-001 project`);
      const name = args.positional[1] ?? die(`Name required.`);
      const fieldname = args.positional[2] ?? die(`Field name required. Example: frappe-ctl ${args.app} link "Sales Order" SO-001 project`);
      await cmdLink(client, { doctype, name, fieldname, format: fmt, sparse, stripMeta });
      break;
    }

    case "validate": {
      const doctype = args.positional[0] ?? die(`DocType required. Example: frappe-ctl ${args.app} validate "Purchase Order" --data '{...}'`);
      const raw = args.flags["data"] ?? die("--data required. Example: --data '{\"supplier\":\"Acme\"}'");
      let data: Record<string, unknown>;
      try { data = JSON.parse(String(raw)) as Record<string, unknown>; }
      catch { die("--data must be valid JSON"); }
      const outputJson = args.flags["output"] === "json";
      await cmdValidate(client, { doctype, data, outputJson });
      break;
    }

    case "diff": {
      const doctype = args.positional[0] ?? die(`DocType required. Example: frappe-ctl ${args.app} diff Project PROJ-001 --data '{...}'`);
      const name = args.positional[1] ?? die(`Name required.`);
      const raw = args.flags["data"] ?? die("--data required. Example: --data '{\"status\":\"Completed\"}'");
      let data: Record<string, unknown>;
      try { data = JSON.parse(String(raw)) as Record<string, unknown>; }
      catch { die("--data must be valid JSON"); }
      await cmdDiff(client, { doctype, name, data });
      break;
    }

    case "create": {
      const doctype = args.positional[0] ?? die(`DocType required. Example: frappe-ctl ${args.app} create Customer --data '{...}'`);
      const raw = args.flags["data"] ?? die("--data required. Example: --data '{\"customer_name\":\"Acme\"}'");
      let data: Record<string, unknown>;
      try { data = JSON.parse(String(raw)) as Record<string, unknown>; }
      catch { die("--data must be valid JSON"); }
      await cmdCreate(client, { doctype, data, format: fmt, dryRun: args.dryRun, sparse, stripMeta });
      break;
    }

    case "patch": {
      const doctype = args.positional[0] ?? die(`DocType required. Example: frappe-ctl ${args.app} patch SalesOrder SO-001 --data '{...}'`);
      const name = args.positional[1] ?? die(`Name required. Example: frappe-ctl ${args.app} patch SalesOrder SO-001 --data '{...}'`);
      const raw = args.flags["data"] ?? die("--data required. Example: --data '{\"status\":\"On Hold\"}'");
      let data: Record<string, unknown>;
      try { data = JSON.parse(String(raw)) as Record<string, unknown>; }
      catch { die("--data must be valid JSON"); }
      await cmdPatch(client, { doctype, name, data, format: fmt, dryRun: args.dryRun, sparse, stripMeta });
      break;
    }

    case "delete": {
      const doctype = args.positional[0] ?? die(`DocType required. Example: frappe-ctl ${args.app} delete SalesOrder SO-001 --force`);
      const name = args.positional[1] ?? die(`Name required. Example: frappe-ctl ${args.app} delete SalesOrder SO-001 --force`);
      await cmdDelete(client, { doctype, name, force: args.flags["force"] === true, dryRun: args.dryRun });
      break;
    }

    case "submit": {
      const doctype = args.positional[0] ?? die(`DocType required. Example: frappe-ctl ${args.app} submit SalesOrder SO-001`);
      const name = args.positional[1] ?? die(`Name required. Example: frappe-ctl ${args.app} submit SalesOrder SO-001`);
      await cmdSubmit(client, { doctype, name, dryRun: args.dryRun });
      break;
    }

    case "cancel": {
      const doctype = args.positional[0] ?? die(`DocType required. Example: frappe-ctl ${args.app} cancel SalesOrder SO-001`);
      const name = args.positional[1] ?? die(`Name required. Example: frappe-ctl ${args.app} cancel SalesOrder SO-001`);
      await cmdCancel(client, { doctype, name, dryRun: args.dryRun });
      break;
    }

    case "call": {
      const method = args.positional[0] ?? die(`Method required. Example: frappe-ctl ${args.app} call frappe.client.get_list --data '{"doctype":"Customer"}'`);
      const raw = args.flags["data"];
      let data: Record<string, unknown> | undefined;
      if (raw) {
        try { data = JSON.parse(String(raw)) as Record<string, unknown>; }
        catch { die("--data must be valid JSON"); }
      }
      const wait = args.flags["wait"] === true;
      await cmdCall(client, { method, data, format: fmt, wait });
      break;
    }

    case "report": {
      const reportName = args.positional[0] ?? die(`Report name required. Example: frappe-ctl ${args.app} report "Accounts Receivable"`);
      const filters = parseReportFilters(args.filters, args.flags["filters"]);
      await cmdReport(client, { reportName, filters, format: fmt, sparse });
      break;
    }

    case "resources": {
      await cmdResources(client, {
        appAlias: args.app!,
        format: fmt,
        compact: args.flags["compact"] === true,
        submittable: args.flags["submittable"] === true,
      });
      break;
    }

    case "apply": {
      const file = String(args.flags["file"] ?? die(`--file required. Example: frappe-ctl ${args.app} apply --file doc.json`));
      await cmdApply(client, { file, format: fmt, dryRun: args.dryRun, sparse, stripMeta });
      break;
    }

    case "logs": {
      const limit = args.flags["limit"] !== undefined ? parsePositiveInt(args.flags["limit"], "--limit") : 20;
      const method = args.flags["method"] ? String(args.flags["method"]) : undefined;
      const excludeRaw = args.flags["exclude-method"] ? String(args.flags["exclude-method"]) : undefined;
      const exclude = excludeRaw ? excludeRaw.split(",").map((s) => s.trim()) : undefined;
      const noDefaultExclude = args.flags["no-default-exclude"] === true;
      const since = args.flags["since"] ? String(args.flags["since"]) : undefined;
      const compact = args.flags["compact"] === true;
      await cmdLogs(client, { limit, method, exclude, noDefaultExclude, since, compact, format: fmt });
      break;
    }

    case "bulk": {
      const subVerb = (args.positional[0] ?? die(`Sub-verb required: patch or delete.\nExample: frappe-ctl ${args.app} bulk patch SalesOrder --filter "status=Draft" --data '{...}'`)) as "patch" | "delete";
      const doctype = args.positional[1] ?? die(`DocType required. Example: frappe-ctl ${args.app} bulk patch SalesOrder --filter "status=Draft"`);
      if (!args.filters.length) die(`--filter required for bulk. Example: --filter "status=Draft"`);
      const filters = args.filters.map(parseFilter);
      const raw = args.flags["data"];
      let data: Record<string, unknown> = {};
      if (raw) {
        try { data = JSON.parse(String(raw)) as Record<string, unknown>; }
        catch { die("--data must be valid JSON"); }
      }
      const concurrency = args.flags["concurrency"]
        ? parseInt(String(args.flags["concurrency"]), 10)
        : undefined;
      await cmdBulk(client, {
        subVerb,
        doctype,
        filters,
        data,
        force: args.flags["force"] === true,
        dryRun: args.dryRun,
        concurrency: Number.isFinite(concurrency) ? concurrency : undefined,
      });
      break;
    }

    case "workflow": {
      const doctype = args.positional[0] ?? die(`DocType required. Example: frappe-ctl ${args.app} workflow SalesOrder SO-001 --action "Approve"`);
      const name = args.positional[1] ?? die(`Name required. Example: frappe-ctl ${args.app} workflow SalesOrder SO-001 --action "Approve"`);
      const action = String(args.flags["action"] ?? die(`--action required. Example: --action "Approve"`));
      await cmdWorkflow(client, { doctype, name, action, dryRun: args.dryRun });
      break;
    }

    case "attach": {
      const doctype = args.positional[0] ?? die(`DocType required. Example: frappe-ctl ${args.app} attach SalesInvoice SINV-001 --file invoice.pdf`);
      const name = args.positional[1] ?? die(`Name required.`);
      const file = String(args.flags["file"] ?? die(`--file required.`));
      const isPrivate = args.flags["private"] === true;
      await cmdAttach(client, { doctype, name, file, isPrivate, dryRun: args.dryRun });
      break;
    }

    case "print": {
      const doctype = args.positional[0] ?? die(`DocType required. Example: frappe-ctl ${args.app} print SalesInvoice SINV-001`);
      const name = args.positional[1] ?? die(`Name required.`);
      const printFormat = args.flags["format"] ? String(args.flags["format"]) : undefined;
      const outFile = args.flags["output"] ? String(args.flags["output"]) : undefined;
      const noLetterhead = args.flags["no-letterhead"] === true;
      await cmdPrint(client, { doctype, name, printFormat, outFile, noLetterhead, dryRun: args.dryRun });
      break;
    }

    case "agent-context": {
      const doctypes = args.flags["doctypes"]
        ? String(args.flags["doctypes"]).split(",").map((s) => s.trim())
        : undefined;
      const includeCounts = args.flags["include-counts"] === true;
      const compact = args.flags["compact"] === true;
      await cmdAgentContext({ client, doctypes, includeCounts, compact, site: profile.url });
      break;
    }

    default: {
      die(`Unknown verb '${args.verb}'. Valid verbs: ${CLI_VERBS.join(", ")}`);
    }
  }

  // Bun 1.3.x doesn't drain stdout before exit when piped — empty write with callback
  // blocks until the underlying stream flushes (fixes 64KB pipe truncation on large JSON)
  await new Promise<void>((resolve) => process.stdout.write("", () => resolve()));
}

if (import.meta.main) {
  main().catch((err: unknown) => {
    if (err instanceof FrappeRequestError) {
      console.error(`error: ${err.message}`);
      if (err.serverMessage) console.error(`       ${err.serverMessage}`);
    } else {
      console.error(`error: ${err instanceof Error ? err.message : String(err)}`);
    }
    process.exit(exitCodeFor(err));
  });
}
