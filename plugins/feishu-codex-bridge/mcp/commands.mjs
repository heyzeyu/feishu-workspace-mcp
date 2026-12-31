import { byName, catalog } from "./catalog.mjs";
import {
  isObject,
  only,
  check,
  parse,
  redact,
  Problem,
  failure,
  profileArgs,
} from "./runtime.mjs";
import { relative, staged } from "./files.mjs";

const reserved = new Set([
  "as",
  "yes",
  "format",
  "jq",
  "help",
  "dry-run",
  "profile",
  "print-schema",
  "print-example",
  "print-output-schema",
  "flag-name",
  "from-clipboard",
  "allow-sensitive",
  "include-values",
]);
const pathKeys = new Set([
  "file",
  "attach",
  "image",
  "audio",
  "video",
  "video-cover",
  "output",
  "output-path",
  "output-name",
  "output-dir",
  "body-file",
  "patch-file",
  "icon-file",
  "template-content-file",
  "set-template-content-file",
  "file-name",
]);
const dangerous =
  /^(?:im (?:\+messages-(?:send|edit|reply)|messages |reactions |chats |chat\.|images create|files create)|mail (?:\+(?:send|forward|reply|draft-send|share-to-chat)|.*(?:send|forward|reply))|approval |vc \+meeting-|drive (?:\+(?:.*comment|.*reply|member-|apply-permission)|(?:permission|file\.comment))|wiki (?:\+member-|members )|base \+(?:.*share-|workflow-enable|form-submit|button-rule-bind|record-share-link-create)|apps \+(?:.*publish|automation-|release-|env-|.*delete|openapi-key-|member-|role-|db-|lark-integration-)|calendar (?:\+(?:create|update|delete|rsvp|transfer|join-event)|event|calendars )|task (?:comments |\+(?:comment|assign|followers)|members )|.*\+(?:delete|.*-delete|history-revert)|application )/;
export function needsConfirmation(c, params) {
  return (
    c.risk === "high-risk-write" ||
    c.mode === "openapi" ||
    c.mode === "stream" ||
    (c.effect === "write" &&
      (dangerous.test(c.name) ||
        params["confirm-send"] ||
        params.force ||
        params["allow-anonymous"] ||
        params.command === "overwrite" ||
        params.command === "block_delete" ||
        params.overwrite === true ||
        /(?:comment|invite|reply|reactions|permissions|urgent|handover|assign|share|notify|transfer|publish|member|message|approval|remind|external)/.test(
          c.name,
        ) ||
        params.attendees !== undefined ||
        params.members !== undefined))
  );
}
export function guardValue(value, depth = 0) {
  check(depth < 48, "Input nesting exceeds 48 levels");
  if (Array.isArray(value))
    return value.forEach((v) => guardValue(v, depth + 1));
  if (isObject(value)) {
    for (const [k, v] of Object.entries(value)) {
      check(
        !/^(?:__proto__|constructor|prototype|app_?secret|access_?token|tenant_access_token|user_access_token|refresh_?token|client_?secret|authorization|cookie|device_code|private_?key|password)$/i.test(
          k,
        ),
        "Do not pass credentials or reserved fields",
      );
      guardValue(v, depth + 1);
    }
  } else if (typeof value === "string") {
    check(!value.includes("\0"), "NUL in input");

    const norm = value.replaceAll("\\", "/");
    check(
      !/(?:^|[\/\s@("'=])\.\.(?:\/|$)|(?:^|[\s"'(@=])(?:file:\/|~\/|\/(?:private\/)?(?:tmp|var\/folders|Users|home|etc|root|proc|dev|Volumes)(?:\/|$)|[a-z]:\/)/i.test(
        norm,
      ),
      "Outside paths and traversal are not accepted. Stage a relative input_files entry.",
    );
    if (/^\s*[\[{]/.test(value)) {
      const x = parse(value);
      if (typeof x === "object") guardValue(x, depth + 1);
    }
  }
}
function encode(spec, x, name) {
  if (spec.kind === "bool")
    check(typeof x === "boolean", name + " expects a boolean");
  if (spec.kind === "int" || spec.kind === "intSlice")
    check(Number.isSafeInteger(x), name + " expects an integer");
  if (spec.kind === "float64")
    check(Number.isFinite(x), name + " expects a number");
  if (spec.kind === "duration")
    check(
      typeof x === "string" && /^[\d.]+(?:ms|s|m|h)$/.test(x),
      "Invalid duration",
    );
  check(x != null, "Omit null flags");
  let v = typeof x === "string" ? x : JSON.stringify(x);
  check(
    typeof v === "string" && Buffer.byteLength(v) < 125000,
    "Single value too large. Use stdin or @file.",
  );
  if (spec.enum?.length)
    check(spec.enum.includes(v), "Invalid option for " + name);
  if (spec.kind === "stringSlice" && /[",\r\n]/.test(v))
    v = '"' + v.replaceAll('"', '""') + '"';
  return v;
}
const rawRoute = (args) => {
  check(
    ["GET", "POST", "PUT", "DELETE", "PATCH"].includes(args.method),
    "Unsupported HTTP method",
  );
  check(
    typeof args.path === "string" &&
      /^\/open-apis\/[A-Za-z0-9._~:+/-]+$/.test(args.path) &&
      !/(?:\/\.{1,2}(?:\/|$)|\/\/|\/(?:auth|authen|oauth|passport|tenant_access_token|app_access_token|oidc)(?:\/|$))/i.test(
        args.path,
      ),
    "Only business /open-apis/ paths without query, credentials or redirects",
  );
  return ["api", args.method, args.path];
};
function checkedEvent(c, a, params) {
  const timeout = a.seconds ?? 15;
  check(
    Number.isInteger(timeout) && timeout >= 1 && timeout <= 30,
    "Use seconds 1–30",
  );
  if (c.name === "mail +watch") {
    check(
      a.max_events === undefined,
      "Mail watch is time-bounded. Omit max_events.",
    );
    check(!a.event_key, "Mail watch has no event_key");
    return [];
  }
  const event = catalog.events.find((r) => r.key === a.event_key);
  check(
    event?.auth_types.includes(a.identity),
    "Select an event key and supported identity from event list",
  );
  check(
    a.max_events === undefined ||
      (Number.isInteger(a.max_events) &&
        a.max_events >= 1 &&
        a.max_events <= 20),
    "Use max_events 1–20",
  );
  check(
    !("timeout" in params || "max-events" in params),
    "Use top-level seconds and max_events",
  );
  return [
    event.key,
    "--timeout=" + timeout + "s",
    "--max-events=" + (a.max_events ?? 10),
  ];
}
export function compile(tool, a) {
  const raw = tool === "call_feishu_openapi",
    stream = tool === "listen_feishu_events",
    write = tool === "write_feishu_command";
  const allowed = [
    "identity",
    "profile",
    "parameters",
    "stdin",
    "input_files",
    "dry_run",
    "native_preview",
    "confirmed",
    "secret_refs",
  ];
  only(a, [
    ...allowed,
    ...(raw ? ["method", "path"] : ["command"]),
    ...(stream ? ["event_key", "max_events", "seconds"] : []),
  ]);
  const c = byName(raw ? "api" : a.command);
  check(
    raw
      ? c.mode === "openapi"
      : stream
        ? c.mode === "stream"
        : c.mode === "mcp" && c.effect === (write ? "write" : "read"),
    "Wrong tool for command. Inspect mode and effect first.",
  );
  check(
    ["bot", "user"].includes(a.identity) &&
      (!c.identities || c.identities.includes(a.identity)),
    "Choose a supported user or bot identity",
  );
  for (const k of ["dry_run", "native_preview", "confirmed"])
    check(
      a[k] === undefined || typeof a[k] === "boolean",
      k + " must be boolean",
    );
  const params = a.parameters ?? {};
  check(isObject(params), "parameters must be an object");
  check(
    a.input_files === undefined || Array.isArray(a.input_files),
    "input_files must be an array",
  );
  const files = new Set((a.input_files || []).map(relative));
  const dry = a.dry_run ?? (raw || stream);
  check(!a.native_preview || dry, "native_preview requires dry_run=true");
  if (a.native_preview) check(c.flags["dry-run"], "Native preview unavailable");
  const argv = [
    ...profileArgs(a.profile),
    ...(raw ? rawRoute(a) : c.name.split(" ")),
    ...(stream ? checkedEvent(c, a, params) : []),
    "--as=" + a.identity,
  ];
  // Native concise IM output is Markdown and rejects an explicit format.
  if ("format" in c.flags && params.concise !== true) argv.push("--format=json");
  check(
    a.stdin === undefined ||
      (typeof a.stdin === "string" &&
        Buffer.byteLength(a.stdin) <= 1024 * 1024),
    "Use at most 1 MiB of stdin",
  );
  let reads = 0;
  guardValue(params);
  if (a.stdin) guardValue(a.stdin);
  const refs = a.secret_refs ?? {};
  only(refs, c.name === "vc +meeting-join" ? ["password"] : []);
  for (const [k, v] of Object.entries(refs)) {
    check(
      typeof v === "string" && /^FEISHU_BRIDGE_SECRET_[A-Z0-9_]+$/.test(v),
      "Use a configured secret reference",
    );
    if (!dry) {
      check(process.env[v], "Missing configured secret");
      argv.push("--" + k + "=" + process.env[v]);
    }
  }
  for (const [k, val] of Object.entries(params)) {
    const spec = c.flags[k];
    check(
      Object.hasOwn(c.flags, k) &&
        !reserved.has(k) &&
        k !== "password" &&
        !(k === "json" && spec.kind === "bool"),
      "Unsupported or controlled flag: " + k,
    );
    if (k === "overwrite" && val === true)
      check(
        ["whiteboard +update", "docs +whiteboard-update"].includes(c.name),
        "Choose a new output path",
      );
    if (k === "page-limit")
      check(Number.isInteger(val) && val >= 1 && val <= 10, "Use 1–10 pages");
    if (k === "page-delay")
      check(
        Number.isInteger(val) && val >= 0 && val <= 5000,
        "Page delay out of range",
      );
    const repeat = ["stringSlice", "stringArray", "intSlice"].includes(
      spec.kind,
    );
    const list =
      repeat && Array.isArray(val)
        ? val
        : spec.kind === "stringSlice" &&
            typeof val === "string" &&
            val.includes(",")
          ? val.split(",")
          : [val];
    check(list.length > 0, "Empty repeated parameter " + k);
    for (const x of list) {
      let v = encode(spec, x, k);
      if (
        v.startsWith("@") &&
        (spec.input?.includes("file") ||
          c.type === "api" ||
          raw ||
          /(@file|@path)/i.test(spec.help))
      ) {
        check(
          files.has(relative(v.slice(1))),
          "List each @file in input_files",
        );
      } else if (
        v === "-" &&
        (spec.input?.includes("stdin") ||
          ["data", "params", "file"].includes(k) ||
          /stdin/i.test(spec.help))
      )
        reads++;
      else if (
        pathKeys.has(k) ||
        (k === "path" && c.name === "apps +html-publish")
      ) {
        const remote = c.domain === "im" && /^(?:img_|file_)[\w-]+$/.test(v);
        if (!remote) {
          const file = relative(v);
          if (
            ![
              "output",
              "output-dir",
              "output-path",
              "output-name",
              "file-name",
            ].includes(k)
          )
            check(
              files.has(file) ||
                (k === "path" &&
                  [...files].some((n) => n.startsWith(file + "/"))),
              "List local inputs explicitly in input_files",
            );
          else check(!files.has(file), "Output overlaps an input");
        }
      }
      argv.push("--" + k + "=" + v);
    }
  }
  if (
    params["page-all"] &&
    !Object.hasOwn(params, "page-limit") &&
    c.flags["page-limit"]
  )
    argv.push("--page-limit=10");
  check(
    reads === (a.stdin === undefined ? 0 : 1),
    'Exactly one eligible "-" flag must match stdin',
  );
  for (const [key, s] of Object.entries(c.flags))
    if (s.required && !reserved.has(key))
      check(
        Object.hasOwn(params, key) || Object.hasOwn(refs, key),
        "Missing --" + key,
      );
  if (c.inputSchema) {
    const ps = c.inputSchema.properties?.params;
    if (!["-", "@"].includes(String(params.params || "")[0])) {
      const values =
        typeof params.params === "string"
          ? parse(params.params)
          : params.params;
      for (const k of ps?.required || []) {
        const flagged =
          ps.properties?.[k]?.flag?.replace(/^--/, "") ||
          k.replaceAll("_", "-");
        check(
          Object.hasOwn(params, flagged) ||
            (isObject(values) && Object.hasOwn(values, k)),
          "Missing parameter " + k,
        );
      }
    }
    if (c.inputSchema.required?.includes("data"))
      check(Object.hasOwn(params, "data"), "Missing --data");
    const data = params.data;
    if (
      data !== undefined &&
      !(typeof data === "string" && (data === "-" || data.startsWith("@")))
    ) {
      const obj = typeof data === "string" ? parse(data) : data;
      for (const key of c.inputSchema.properties.data?.required || [])
        check(
          isObject(obj) && Object.hasOwn(obj, key),
          "Missing data field " + key,
        );
    }
  }
  const confirm = !!needsConfirmation(c, params);
  if (!dry && confirm)
    check(
      a.confirmed === true,
      "This action requires explicit user confirmation of the target and effect. Preview with dry_run first.",
      "CONFIRMATION_REQUIRED",
    );
  if (!dry && c.risk === "high-risk-write") argv.push("--yes");
  if (dry && a.native_preview) argv.push("--dry-run");
  check(
    argv.reduce((sum, v) => sum + Buffer.byteLength(v), 0) < 200000,
    "Use stdin for large requests",
  );
  return { c, argv, dry, confirm, stream, raw };
}
function resultOf(out, stream) {
  let result = parse(out.stdout);
  if (stream && typeof result === "string" && result.trim())
    result = result.split(/\r?\n/).map(parse);
  if (result?.ok === false)
    throw new Problem("CLI_ERROR", "CLI returned an error", {
      detail: redact(result.error),
    });
  return result;
}
function messagePageHint(command, page, previousToken) {
  if (
    !["im +chat-messages-list", "im +threads-messages-list"].includes(command) ||
    page?.has_more !== true ||
    !Array.isArray(page.messages) ||
    page.messages.length !== 0
  ) return {};
  const next = page.page_token;
  const canContinue =
    typeof next === "string" && next.length > 0 && next !== previousToken;
  return {
    pagination_hint: canContinue
      ? "Empty page with more history. Continue with result.data.page_token as page-token and keep the same filters. Stop if a cursor repeats."
      : "History is incomplete. The next cursor is missing or unchanged. Stop paging and report the gap.",
  };
}
export async function execute(tool, a, invoke) {
  const { c, argv, dry, confirm, stream, raw } = compile(tool, a);
  const sending = c.name === "im +messages-send";
  const head = {
    command: c.name,
    identity: a.identity,
    risk: c.risk,
    confirmation_required: confirm,
    ...(sending && dry
      ? {
          recipient_access: "not_checked",
          preview_hint:
            a.identity === "bot" && a.parameters?.["user-id"]
              ? "A preview cannot verify that the recipient is in the published app's availability scope."
              : "A preview does not verify chat membership or delivery.",
        }
      : {}),
  };
  if (dry && !a.native_preview)
    return {
      ...head,
      dry_run: true,
      preview: "local_only",
      parameters: redact(a.parameters ?? {}),
      ...(raw ? { method: a.method, path: a.path } : {}),
      ...(stream ? { event_key: a.event_key, seconds: a.seconds ?? 15 } : {}),
      input_files: a.input_files ?? [],
      submitted: false,
    };
  let started = false;
  const mutating = !dry && (raw || c.effect === "write") && !stream;
  try {
    return await staged(a.input_files, async (cwd) => {
      started = true;
      const ms = (a.seconds ?? 15) * 1000;
      const out = await invoke(argv, {
        cwd,
        stdin: a.stdin,
        timeoutMs: stream ? ms + 10000 : 105000,
        streamMs: !dry && c.name === "mail +watch" ? ms : null,
      });
      const data = resultOf(out, stream);
      if (sending && !dry)
        check(
          data?.ok === true &&
            typeof data.data?.message_id === "string" &&
            data.data.message_id.trim().length > 0,
          "No verifiable message receipt.",
          "MISSING_MESSAGE_RECEIPT",
        );
      if (dry && isObject(data?.data) && data.dry_run) delete data.data.context;
      if (dry)
        check(
          data?.dry_run === true || stream,
          "No dry-run marker in CLI response",
          "PREVIEW_NOT_VERIFIED",
        );
      return {
        ...head,
        dry_run: dry,
        ...(dry ? { preview: "native", submitted: false } : {}),
        ...(stream
          ? { window_seconds: a.seconds ?? 15, limited: !!out.limited }
          : {}),
        ...(!dry &&
          messagePageHint(c.name, data?.data, a.parameters?.["page-token"])),
        result: redact(data),
        ...(mutating
          ? {
              mutation: { submitted: true, verification: "read_back_required" },
            }
          : {}),
      };
    });
  } catch (e) {
    // This code rules out message delivery, not earlier media uploads.
    // Never infer a rejection from free text, a timeout or a partial result.
    if (
      sending &&
      mutating &&
      started &&
      a.identity === "bot" &&
      e.code === "CLI_ERROR" &&
      e.info?.kind === "api" &&
      e.info.api_code === 230013
    )
      throw new Problem(
        "BOT_RECIPIENT_UNAVAILABLE",
        "Feishu rejected the message. Check the published app's availability scope, exclusions and recipient status. Personal login cannot change bot access. Do not resend automatically.",
        { identity: "bot", api_code: e.info.api_code, delivery: "rejected" },
      );
    if (
      mutating &&
      started &&
      ![
        "CONFIRMATION_REQUIRED",
        "NOT_CONFIGURED",
        "CLI_MISSING",
        "MISSING_SCOPES",
        "CLI_VERSION_MISMATCH",
      ].includes(e.code) &&
      ![
        "validation",
        "authorization",
        "authentication",
        "config",
        "confirmation",
        "policy",
      ].includes(e.info?.kind)
    )
      throw new Problem(
        "MUTATION_OUTCOME_UNKNOWN",
        "Do not retry. Read back the target or check the job state first.",
        { command: c.name, identity: a.identity, cause: failure(e, a.identity) },
      );
    throw e;
  }
}
