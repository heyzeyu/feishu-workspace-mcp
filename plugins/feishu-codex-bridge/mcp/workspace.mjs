import {
  VERSION,
  run,
  ensure,
  parse,
  check,
  isObject,
  only,
  Problem,
  profileArgs,
  redact,
  failure,
} from "./runtime.mjs";
import { connection, status } from "./connection.mjs";
import { byName, catalog, discover, describe, page } from "./catalog.mjs";
import { launchTerminal } from "./terminal.mjs";
import { localOperation } from "./local.mjs";
import { execute } from "./commands.mjs";

const str = (description) => ({ type: "string", description }),
  bool = (description) => ({ type: "boolean", description }),
  strings = (description) => ({
    type: "array",
    items: { type: "string" },
    description,
  });
const flagSet = {
  type: "object",
  additionalProperties: true,
  description:
    "Use exact official flag names without --. Pass JSON and arrays as native values. Never send credentials.",
};
const profile = str(
  "Named profile from list_feishu_profiles. Defaults to the active one. Never switch profiles implicitly.",
);
const identity = {
  type: "string",
  enum: ["user", "bot"],
  description:
    "user = personal resources, bot = application. Do not fall back silently.",
};
const command = str(
  "Exact public command, for example sheets +cells-set or calendar events get. No shell or flags.",
);
const paging = {
  offset: { type: "integer", minimum: 0 },
  limit: { type: "integer", minimum: 1, maximum: 60 },
};
const authID = str("Opaque session_id from connect_feishu.");
const common = {
  identity,
  profile,
  parameters: flagSet,
  stdin: str('Only for a documented "-" input. One source, up to 1 MiB.'),
  input_files: strings(
    "Explicit files to stage from Downloads or FEISHU_BRIDGE_FILES_DIR. Use relative paths.",
  ),
  dry_run: bool(
    "Pure local validation by default when true. Defaults to false for typed commands.",
  ),
  native_preview: bool(
    "Use only together with dry_run=true to also ask the CLI to build its request. This can access local credentials and metadata.",
  ),
};
const confirmed = bool(
  "Only true for explicit user authorization covering the exact target, contents and effects. Never bypass a CLI confirmation request.",
);
const business = { command, ...common };
const tool = (
  name,
  description,
  properties,
  required = [],
  read = false,
  local = false,
) => ({
  name,
  description,
  inputSchema: {
    type: "object",
    properties,
    additionalProperties: false,
    required,
  },
  annotations: {
    readOnlyHint: read,
    destructiveHint: !read,
    idempotentHint: read,
    openWorldHint: !local,
  },
});
export const tools = [
  tool(
    "connect_feishu",
    "Prepare pinned lark-cli, reuse verified identity or open official QR setup. Only with user permission. Defaults to two read scopes (documents and spreadsheets). Prefer commands or exact scopes. Never request all by default.",
    {
      identity,
      profile,
      commands: strings(
        "Resolve exact required user scopes for these commands.",
      ),
      scopes: strings("Exact additional user scopes."),
      domains: strings("Business domains only if needed."),
      exclude: strings("Explicitly excluded scopes."),
      all_domains_confirmed: bool(
        "User explicitly requested all domains and reviewed scope breadth.",
      ),
      setup_only: bool("Install or check pinned CLI without OAuth."),
      open_browser: bool("Open verified Feishu page locally, default true."),
      reauthorize: bool(
        "Only force a fresh user login when explicitly requested.",
      ),
    },
  ),
  tool(
    "get_feishu_connection",
    "Resume login only after the user confirms the scan. Poll preparing_app or verifying every 3 seconds. For awaiting_app or awaiting_user show returned official link then QR and hand back to the user.",
    {
      session_id: authID,
      user_completed: bool("Only when user confirms this personal QR scan."),
      reopen_browser: bool("Reopen the same official page."),
    },
    ["session_id"],
  ),
  tool(
    "cancel_feishu_connection",
    "Cancel this pending flow without removing credentials.",
    { session_id: authID },
    ["session_id"],
  ),
  tool(
    "list_feishu_profiles",
    "List configured profiles and local readiness. Does not verify a token.",
    {},
    [],
    true,
    true,
  ),
  tool(
    "discover_feishu_commands",
    "Search all official CLI domains, including Sheets, Base, docs, contacts, messaging, mail, calendar, approvals, meetings, task, files, events and local workflows. Returns names and routing, not access proof.",
    {
      domain: str("e.g. sheets, base, im, docs, approval or drive"),
      query: str("Keyword, command, Chinese label"),
      risk: str("read, write or high-risk-write"),
      effect: str("read or write"),
      mode: str(
        "mcp, stream, reference, connection, openapi, diagnostic or local",
      ),
      ...paging,
    },
    [],
    true,
    true,
  ),
  tool(
    "describe_feishu_command",
    "Get exact native types, parameters, identity, scopes, risk and execution tool. Use detail=help for usage, schema for API or nested shortcut flags.",
    {
      command,
      detail: {
        type: "string",
        enum: ["contract", "help", "schema", "example", "output"],
      },
      flag_name: str("Optional dotted path for shortcut --print-schema."),
      example: str("Chart type for --print-example"),
      ...paging,
    },
    ["command"],
    true,
    true,
  ),
  tool(
    "read_feishu_command",
    "Fallback read, file operation or diagnostic. For routine queries prefer the plugin CLI. Describe only unfamiliar flags. Pass identity for business commands. Use positionals for reference lookups only. File downloads use a new local output folder.",
    {
      ...business,
      positionals: strings("For schema, skills list/read or event schema."),
    },
    ["command"],
    false,
  ),
  tool(
    "write_feishu_command",
    "Run a structured Feishu write only within explicit intent. dry_run=true previews locally. External communications, sensitive actions and high-risk writes require confirmation. Verify by reading back. Never retry unknown outcomes.",
    {
      ...business,
      confirmed,
      secret_refs: {
        type: "object",
        properties: {
          password: str("Server variable name for meeting password."),
        },
        additionalProperties: false,
      },
    },
    ["command", "identity"],
  ),
  tool(
    "listen_feishu_events",
    "Bounded official event consume or mail +watch. Explicit listening intent required. Defaults to preview. Use event list and event schema first.",
    {
      ...common,
      command: { type: "string", enum: ["event consume", "mail +watch"] },
      event_key: str("Exact EventKey"),
      seconds: { type: "integer", minimum: 1, maximum: 30 },
      max_events: { type: "integer", minimum: 1, maximum: 20 },
      confirmed,
    },
    ["command", "identity"],
  ),
  tool(
    "open_feishu_terminal",
    "Private workflows for credential handling, CLI maintenance and sensitive settings. Preview by default. Never put credentials in parameters. With explicit authorization and dry_run=false opens a private local terminal which requires review before execution. A launched terminal is not a completed action.",
    {
      command,
      profile,
      project: str("Local project for env-pull only."),
      parameters: flagSet,
      positionals: strings("Policy settings only."),
      dry_run: bool("Default true."),
      confirmed,
    },
    ["command"],
  ),
  tool(
    "run_feishu_local_operation",
    "Explicit project sync, local app installation, profile changes, event stop or logout. Local preview by default. For project mode pass an existing folder relative to FEISHU_BRIDGE_PROJECTS_DIR or Downloads. Do not change identities without instruction.",
    {
      command,
      profile,
      identity,
      project: str("Dedicated project folder."),
      parameters: flagSet,
      positionals: strings(
        "Exact names for profile management or config default-as.",
      ),
      confirmed,
      dry_run: bool("Default true."),
      native_preview: bool("For project commands only."),
    },
    ["command"],
  ),
  tool(
    "call_feishu_openapi",
    "Official /open-apis business endpoints only. Prefer typed commands. Defaults to local preview. Execution requires explicit endpoint, method, payload and impact approval and confirmed=true, dry_run=false.",
    {
      ...common,
      method: {
        type: "string",
        enum: ["GET", "POST", "PUT", "PATCH", "DELETE"],
      },
      path: str("Path starting with /open-apis/, no origin or query"),
      confirmed,
    },
    ["method", "path", "identity"],
  ),
];
export async function runCli(argv, options) {
  await ensure();
  return run(argv, options);
}
async function profiles(invoke) {
  const values = parse((await invoke(["profile", "list"])).stdout);
  check(Array.isArray(values), "Profile query failed");
  return {
    profiles: values.map(({ name, brand, active, effective, tokenStatus }) => ({
      name,
      brand,
      active,
      effective,
      token_status: tokenStatus,
    })),
  };
}
const sendScopes = byName("im +messages-send").scopes;
const missingUserSendScopes = (grants) =>
  sendScopes.user.filter((scope) => !grants.includes(scope));

async function diagnostic(a, invoke) {
  only(a, ["command", "parameters", "profile", "positionals", "identity"]);
  const c = byName(a.command),
    p = a.parameters || {},
    pos = a.positionals || [];
  check(
    Array.isArray(pos) &&
      pos.every(
        (k) =>
          typeof k === "string" &&
          /^[\w.+/-]+$/.test(k) &&
          !k.startsWith("-") &&
          !k.startsWith("/") &&
          !k.includes(".."),
      ),
    "Invalid reference arguments",
  );
  only(
    p,
    Object.keys(c.flags).filter(
      (k) => !["json", "format", "help", "jq"].includes(k),
    ),
  );
  if (c.name === "profile list") {
    check(!pos.length, "No positionals");
    return profiles(invoke);
  }
  if (c.name === "auth status" || c.name === "whoami") {
    check(
      !pos.length && (!("verify" in p) || typeof p.verify === "boolean"),
      "Unexpected auth option",
    );
    const s = await status(invoke, a.profile, p.verify === true);
    if (c.name === "whoami") {
      const r = parse(
        (await invoke([...profileArgs(a.profile), "whoami"])).stdout,
      );
      return {
        ...s,
        identity: r.identity ?? s.identity,
        selected_as: r.defaultAs,
      };
    }
    return s;
  }
  if (c.name === "event list" && !pos.length) {
    const matches = catalog.events.filter(
      (r) => !p.domain || r.key.startsWith(p.domain + "."),
    );
    return { total: matches.length, events: matches };
  }
  if (c.name === "event schema")
    check(
      pos.length === 1 && catalog.events.some((e) => e.key === pos[0]),
      "Use one key from event list",
    );
  else if (c.name === "schema") {
    check(
      pos.length === 1 &&
        catalog.commands.some(
          (t) =>
            t.type === "api" &&
            (t.name.replaceAll(" ", ".") === pos[0] ||
              t.name.startsWith(pos[0] + " ")),
        ),
      "Use one domain or dotted API method. For all commands use discover_feishu_commands.",
    );
  } else if (c.name.startsWith("skills "))
    check(
      pos.length <= 2 && (c.name === "skills list" || pos.length > 0),
      "Use a known skill name and optional relative path",
    );
  else check(!pos.length, "No positionals");
  const argv = [...profileArgs(a.profile), ...a.command.split(" "), ...pos];
  if (c.flags.json) argv.push("--json");
  let scopeCheck;
  if (c.name === "auth check") {
    check(
      a.identity === undefined || a.identity === "user",
      "auth check inspects the personal token only.",
    );
    check(
      typeof p.scope === "string" &&
        /^[\w:., -]+$/.test(p.scope) &&
        /\w/.test(p.scope),
      "Provide personal scopes",
    );
    scopeCheck = [...new Set(p.scope.split(/[, ]+/).filter(Boolean))];
  }
  for (const [k, v] of Object.entries(p)) {
    check(
      typeof v === (c.flags[k].kind === "bool" ? "boolean" : "string"),
      "Unexpected parameter type",
    );
    const value = k === "scope" && scopeCheck ? scopeCheck.join(" ") : v;
    argv.push("--" + k + "=" + value);
  }
  const options = scopeCheck ? { scopeCheck } : undefined;
  const result = parse((await invoke(argv, options)).stdout);
  if (
    c.name === "auth scopes" &&
    result?.tokenType === "user" &&
    Array.isArray(result.userScopes)
  )
    return {
      command: a.command,
      result: redact(result),
      message_send: {
        user: { missing_app_scopes: missingUserSendScopes(result.userScopes) },
      },
    };
  if (c.name === "config show")
    return {
      brand: result.brand,
      profile: result.profile,
      dpopMode: result.dpopMode,
      language: result.lang,
      appConfigured: !!result.appId,
    };
  if (c.name === "auth list" && Array.isArray(result))
    return {
      users: result.map(({ name, userName, status, tokenStatus, active }) => ({
        name: name || userName,
        status,
        tokenStatus,
        active,
      })),
    };
  return { command: a.command, result: redact(result) };
}
export async function bridgeStatus(a, invoke) {
  only(a, ["profile", "verify"]);
  check(
    a.verify === undefined || typeof a.verify === "boolean",
    "verify must be boolean",
  );
  const r = {
    bridge: {
      name: "feishu-codex-bridge",
      version: "0.3.4",
      mode: "workspace",
      commands: catalog.commands.length,
    },
    cli: { expected_version: VERSION, installed: false },
    auth: { configured: false },
  };
  try {
    const v = (await invoke(["--version"])).stdout;
    r.cli.installed = true;
    r.cli.version = v;
    r.cli.matches_expected_version = v === "lark-cli version " + VERSION;
    const s = await status(invoke, a.profile, a.verify === true);
    r.auth = {
      ...s,
      effective_identity: s.identity,
      configured: s.user.available,
      granted_count: s.grants.length,
    };
    delete r.auth.grants;
    r.message_send = {
      user: {
        required_scopes: sendScopes.user,
        missing_token_scopes: s.user.available
          ? missingUserSendScopes(s.grants)
          : null,
      },
      bot: { required_scopes: sendScopes.bot, recipient_access: "not_checked" },
      delivery_verified: false,
    };
    if (s.user.available) return r;
  } catch (e) {
    r.error = failure(e);
    if (r.error.next_step) {
      r.next_step = r.error.next_step;
      return r;
    }
  }
  r.next_step =
    "Use connect_feishu with the required scopes or commands. Do not assume bot access grants personal access.";
  return r;
}
export function workspace({
  invoke = runCli,
  prepare = () => ensure(true),
  ...hooks
} = {}) {
  const conn = connection({ invoke, prepare, ...hooks });
  async function call(name, a = {}) {
    check(isObject(a), "Expected arguments object");
    if (name === "get_feishu_bridge_status") return bridgeStatus(a, invoke);
    if (name === "open_feishu_terminal") return launchTerminal(a);
    if (name === "run_feishu_local_operation") return localOperation(a, invoke);
    if (name === "list_feishu_profiles") {
      only(a, []);
      return profiles(invoke);
    }
    if (name === "discover_feishu_commands") return discover(a);
    if (name === "describe_feishu_command") return describe(a, invoke);
    if (
      [
        "connect_feishu",
        "get_feishu_connection",
        "cancel_feishu_connection",
      ].includes(name)
    )
      return conn.call(name, a);
    if (
      name === "read_feishu_command" &&
      ["reference", "diagnostic"].includes(byName(a.command).mode)
    )
      return diagnostic(a, invoke);
    check(
      [
        "read_feishu_command",
        "write_feishu_command",
        "listen_feishu_events",
        "call_feishu_openapi",
      ].includes(name),
      "Unknown tool",
    );
    return execute(name, a, invoke);
  }
  return { call, close: conn.close };
}
