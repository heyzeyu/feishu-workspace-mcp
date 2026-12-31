import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, readFile, symlink, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { TOOL_DEFINITIONS, callTool } from "../mcp/server.mjs";
import { catalog, discover, describe } from "../mcp/catalog.mjs";
import { execute, compile } from "../mcp/commands.mjs";
import {
  connection,
  selectScopes,
  officialURL,
  READ_SCOPES,
} from "../mcp/connection.mjs";
import { Problem, redact, runProcess, failure } from "../mcp/runtime.mjs";
import { terminalPlan, launchTerminal } from "../mcp/terminal.mjs";
import { localOperation } from "../mcp/local.mjs";
const write = "write_feishu_command",
  read = "read_feishu_command",
  api = "call_feishu_openapi",
  stream = "listen_feishu_events";
const cells = {
  command: "sheets +cells-set",
  identity: "user",
  parameters: {
    url: "https://example.feishu.cn/sheets/shtSample",
    "sheet-id": "sample",
    range: "B2",
    cells: [[{ value: 2 }]],
  },
};
const chat = {
  command: "im +messages-send",
  identity: "user",
  parameters: { "chat-id": "sample", text: "hi" },
};
const result = (x) => ({ stdout: JSON.stringify(x), stderr: "" });
const noop = async () => {
  assert.fail("Unexpected CLI execution");
};
test("complete inventory and stable paging", () => {
  assert.equal(TOOL_DEFINITIONS.length, 18);
  assert.equal(catalog.events.length, 26);
  assert.equal(catalog.domains.length, 23);
  assert.equal(discover({}).total, 834);
  assert.equal(discover({ domain: "sheets" }).total, 98);
  assert.equal(discover({ domain: "base" }).total, 117);
  assert.equal(discover({ mode: "mcp" }).total, 783);
  assert.equal(discover({ mode: "local" }).total, 17);
  assert(
    discover({ query: "回填" }).items.some(
      (x) => x.command === "sheets +cells-set",
    ),
  );
  assert.equal(discover({ query: "sheets", limit: 1 }).next_offset, 1);
  assert.throws(() => discover({ offset: -1 }));
  assert.throws(() => discover({ limit: 1000 }));
});
test("contracts include scopes, identity, flags and nested schemas", async () => {
  const d = await describe({ command: "sheets +cells-set" }, noop);
  assert.equal(d.tool, write);
  assert(d.composite_schema);
  assert(d.scopes.common.includes("sheets:spreadsheet:write_only"));
  const r = await describe(
    { command: "sheets +cells-set", detail: "schema", flag_name: "cells" },
    async (v) => {
      assert.deepEqual(v, [
        "sheets",
        "+cells-set",
        "--print-schema",
        "--flag-name=cells",
      ]);
      return result({ type: "array" });
    },
  );
  assert.equal(r.data.type, "array");
  const t = await describe({ command: "approval tasks approve" }, noop);
  assert(t.inputSchema.properties.data);
  assert.equal(t.risk, "high-risk-write");
  await assert.rejects(
    describe(
      {
        command: "sheets +cells-set",
        detail: "schema",
        flag_name: "../../oops",
      },
      noop,
    ),
  );
});
test("all mail output references work offline without IDs or mailbox access", async () => {
  const entries = catalog.commands.filter(c => c.flags["print-output-schema"]);
  assert.equal(entries.length, 4);
  for (const { name: command } of entries) {
    const r = await describe({ command, detail: "output" }, noop);
    if (command === "mail +watch") {
      assert(r.data.event && r.data.full && r.data.minimal);
    } else {
      assert(r.data.fields.message_id && r.data.fields.subject);
    }
    assert(!r.data.identity);
  }
  await assert.rejects(describe({ command: "im +chat-list", detail: "output" }, noop));
});
test("empty chat and thread pages preserve cursors and explain when to continue", async () => {
  for (const [command, selector] of [
    ["im +chat-messages-list", { "chat-id": "oc_sample" }],
    ["im +threads-messages-list", { thread: "omt_sample" }],
  ]) {
    let calls = 0;
    const args = {
      command,
      identity: "user",
      parameters: { ...selector, "page-token": "first" },
    };
    const page = { messages: [], has_more: true, page_token: "second" };
    const readPage = (data) =>
      execute(read, args, async () => {
        calls++;
        return result({ ok: true, identity: "user", data });
      });
    const empty = await readPage(page);
    assert.equal(calls, 1);
    assert.deepEqual(empty.result.data, page);
    assert.match(empty.pagination_hint, /Continue/);
    for (const page_token of ["", "first", null]) {
      const stopped = await readPage({ ...page, page_token });
      assert.match(stopped.pagination_hint, /incomplete/);
    }
    const last = await readPage({ messages: [], has_more: false });
    assert.equal(last.pagination_hint, undefined);
    const normal = await readPage({ ...page, messages: [{ message_id: "om_sample" }] });
    assert.equal(normal.pagination_hint, undefined);
  }
});
test("pure preview cannot start processes or submit", async () => {
  const r = await execute(write, { ...chat, dry_run: true }, noop);
  assert.equal(r.submitted, false);
  assert.equal(r.preview, "local_only");
  assert(r.confirmation_required);
});
test("structured argv and string arrays preserve semantics", () => {
  const v = compile(write, cells);
  assert(v.argv.includes('--cells=[[{"value":2}]]'));
  assert(!v.argv.includes("--yes"));
  const p = {
    command: "sheets +cells-get",
    identity: "user",
    parameters: { range: "B1", include: "value,formula" },
  };
  assert.deepEqual(
    compile(read, p).argv,
    compile(read, {
      ...p,
      parameters: { ...p.parameters, include: ["value", "formula"] },
    }).argv,
  );
  assert(
    compile(write, {
      ...chat,
      confirmed: true,
      parameters: { ...chat.parameters, text: "--profile=bad" },
    }).argv.includes("--text=--profile=bad"),
  );
  assert(
    compile(write, {
      command: "base +record-batch-update",
      identity: "user",
      parameters: {
        "base-token": "dummy",
        "table-id": "tblSample",
        json: { update_records: { a: { b: 1 } } },
      },
    }).argv.some((v) => v.startsWith("--json={")),
  );
});
test("read/write, global arguments, account and secret boundaries", () => {
  assert.throws(() => compile(read, cells));
  assert.throws(() => compile(write, { ...cells, identity: "any" }));
  for (const k of [
    "as",
    "profile",
    "yes",
    "--yes",
    "jq",
    "format",
    "debug",
    "access_token",
    "secret",
    "dry-run",
    "print-schema",
    "from-clipboard",
  ])
    assert.throws(
      () =>
        compile(write, {
          ...cells,
          parameters: { ...cells.parameters, [k]: true },
        }),
      k,
    );
  assert.throws(() => compile(write, { ...chat, confirmed: "true" }));
  assert.throws(() =>
    compile(read, { command: "config remove", identity: "user" }),
  );
  assert.throws(() => compile(write, { ...cells, profile: "--option" }));
  assert.throws(() =>
    compile(read, {
      command: "apps +env-list",
      identity: "user",
      parameters: { "app-id": "x", "include-values": true },
    }),
  );
});
test("confirm high-risk writes and external actions only explicitly", () => {
  assert.throws(
    () => compile(write, chat),
    (e) => e.code === "CONFIRMATION_REQUIRED",
  );
  assert(!compile(write, { ...chat, confirmed: true }).argv.includes("--yes"));
  const a = {
    command: "im messages delete",
    identity: "user",
    parameters: { "message-id": "om_example" },
  };
  assert.throws(
    () => compile(write, a),
    (e) => e.code === "CONFIRMATION_REQUIRED",
  );
  assert.equal(compile(write, { ...a, confirmed: true }).argv.at(-1), "--yes");
  assert(
    !compile(write, {
      ...a,
      confirmed: true,
      dry_run: true,
      native_preview: true,
    }).argv.includes("--yes"),
  );
});
test("read back every mutation, do not replay unknowns", async () => {
  const r = await execute(write, cells, async () => result({ ok: true }));
  assert.equal(r.mutation.verification, "read_back_required");
  let n = 0;
  await assert.rejects(
    execute(write, cells, async () => {
      n++;
      throw new Problem("TIMEOUT", "timeout");
    }),
    (e) => e.code === "MUTATION_OUTCOME_UNKNOWN",
  );
  assert.equal(n, 1);
  await assert.rejects(
    execute(write, cells, async () => {
      throw new Problem("CONFIRMATION_REQUIRED", "stop");
    }),
    (e) => e.code === "CONFIRMATION_REQUIRED",
  );
});
// Exercise the CLI's two error channels without touching Feishu or a login.
const fakeExit = (exit, stdout = "", stderr = "", options) =>
  runProcess(
    process.execPath,
    [
      "-e",
      "process.stdout.write(process.argv[1]); process.stderr.write(process.argv[2]); process.exitCode = Number(process.argv[3])",
      stdout,
      stderr,
      String(exit),
    ],
    options,
  );
const botSend = {
  ...chat,
  identity: "bot",
  confirmed: true,
  parameters: { "user-id": "ou_sample", text: "hi" },
};
const botDenial = {
  ok: false,
  identity: "bot",
  error: {
    type: "api",
    subtype: "unknown",
    code: 230013,
    message: "Bot has NO availability to this user.",
    hint: "omit-this-hint",
  },
};
test("bot availability rejection survives the CLI and MCP without a retry", async () => {
  let calls = 0;
  const r = await callTool(write, botSend, {
    run: async (argv) => {
      calls++;
      assert(argv.includes("--as=bot"));
      return fakeExit(
        1,
        "",
        "[identity: bot]\n" + JSON.stringify(botDenial, null, 2),
      );
    },
  });
  assert(r.isError);
  const { error } = JSON.parse(r.content[0].text);
  assert.equal(error.code, "BOT_RECIPIENT_UNAVAILABLE");
  assert.equal(error.api_code, 230013);
  assert.equal(error.delivery, "rejected");
  assert.match(error.message, /availability scope/);
  assert.doesNotMatch(r.content[0].text, /omit-this-hint|ou_sample/);
  assert.equal(calls, 1);
});
test("only a definitive single bot send rejection changes the outcome", async () => {
  const err = JSON.stringify(botDenial);
  for (const [args, stdout, stderr] of [
    [{ ...chat, confirmed: true }, "", err],
    [cells, "", err],
    [botSend, "", "timeout 230013"],
    [botSend, "", err.replace("230013", "99991400")],
    [botSend, "", err.replace('"api"', '"network"')],
    [botSend, err, ""],
    [botSend, '{"ok":false,"data":{"partial":true}}', err],
    [botSend, "", JSON.stringify({ ...botDenial, data: { partial: true } })],
  ]) {
    let calls = 0;
    await assert.rejects(
      execute(write, args, () => {
        calls++;
        return fakeExit(1, stdout, stderr);
      }),
      (e) => e.code === "MUTATION_OUTCOME_UNKNOWN",
    );
    assert.equal(calls, 1);
  }
});
test("send previews never imply access and a send requires a message receipt", async () => {
  const args = { ...botSend, dry_run: true };
  const local = await execute(write, args, noop);
  const native = await execute(
    write,
    { ...args, native_preview: true },
    async () => result({ dry_run: true }),
  );
  for (const p of [local, native]) {
    assert.equal(p.submitted, false);
    assert.equal(p.recipient_access, "not_checked");
    assert.match(p.preview_hint, /availability/);
  }
  for (const response of [
    "",
    { ok: true },
    { ok: true, data: { message_id: " " } },
  ])
    await assert.rejects(
      execute(write, botSend, async () => result(response)),
      (e) =>
        e.code === "MUTATION_OUTCOME_UNKNOWN" &&
        e.info.cause.code === "MISSING_MESSAGE_RECEIPT",
    );
  const receipt = await execute(write, botSend, async () =>
    result({ ok: true, data: { message_id: "om_sample" } }),
  );
  assert.equal(receipt.mutation.verification, "read_back_required");
});
test("auth check returns the exact granted / missing split for the chosen profile", async () => {
  const args = {
    command: "auth check",
    profile: "work",
    parameters: { scope: "im:message, im:message.send_as_user im:message" },
  };
  const r = await callTool(read, args, {
    run: async (argv, options) => {
      assert.deepEqual(argv, [
        "--profile=work",
        "auth",
        "check",
        "--json",
        "--scope=im:message im:message.send_as_user",
      ]);
      return fakeExit(
        1,
        JSON.stringify({
          ok: false,
          granted: ["im:message"],
          missing: ["im:message.send_as_user"],
          suggestion: "omit-this-hint",
        }),
        "",
        options,
      );
    },
  });
  assert(r.isError);
  const { error } = JSON.parse(r.content[0].text);
  assert.equal(error.code, "MISSING_SCOPES");
  assert.deepEqual(error.granted_scopes, ["im:message"]);
  assert.deepEqual(error.missing_scopes, ["im:message.send_as_user"]);
  assert.doesNotMatch(r.content[0].text, /omit-this-hint/);
  const wrong = await callTool(
    read,
    { ...args, identity: "bot" },
    { run: noop },
  );
  assert.equal(
    JSON.parse(wrong.content[0].text).error.code,
    "INVALID_ARGUMENT",
  );
});
test("app scope comparison uses only an explicit user inventory and preserves the CLI result", async () => {
  for (const [inventory, expected] of [
    [
      { tokenType: "user", userScopes: ["im:message"] },
      ["im:message.send_as_user"],
    ],
    [
      {
        tokenType: "user",
        userScopes: ["im:message", "im:message.send_as_user"],
      },
      [],
    ],
    [{ scopes: ["im:message:send_as_bot"] }, undefined],
  ]) {
    const r = await callTool(
      read,
      { command: "auth scopes", profile: "work" },
      {
        run: async (argv) => {
          assert.deepEqual(argv, [
            "--profile=work",
            "auth",
            "scopes",
            "--json",
          ]);
          return result(inventory);
        },
      },
    );
    const data = JSON.parse(r.content[0].text);
    assert.deepEqual(data.result, inventory);
    assert.deepEqual(data.message_send?.user.missing_app_scopes, expected);
  }
});
test("scope predicate distinguishes absent login, all missing and opaque failures", async () => {
  const opts = { scopeCheck: ["im:message"] };
  const body = { ok: false, missing: ["im:message"] };
  for (const [extra, code] of [
    [{ granted: null }, "MISSING_SCOPES"],
    [{ error: "not_logged_in" }, "AUTH_REQUIRED"],
    [{ error: "no_token" }, "AUTH_REQUIRED"],
    [{ granted: [], missing: ["unrequested:scope"] }, "CLI_ERROR"],
    [{ granted: ["im:message"] }, "CLI_ERROR"],
    [{}, "CLI_ERROR"],
  ]) {
    await assert.rejects(
      fakeExit(1, JSON.stringify({ ...body, ...extra }), "", opts),
      (e) => e.code === code,
    );
  }
  await assert.rejects(
    fakeExit(1, JSON.stringify({ ...body, granted: [] })),
    (e) => e.code === "CLI_ERROR",
  );
});
test("raw OpenAPI requests stay on business paths with bounded pages", async () => {
  const a = {
    method: "GET",
    path: "/open-apis/calendar/v4/calendars",
    identity: "user",
  };
  assert.equal((await execute(api, a, noop)).preview, "local_only");
  for (const v of [
    "https://example.org",
    "/open-apis/../x",
    "/open-apis/abc%2Fxyz",
    "/open-apis/auth/v3/token",
    "/open-apis/x?debug=true",
    "//example",
  ])
    assert.throws(() => compile(api, { ...a, path: v }));
  assert.throws(() => compile(api, { ...a, dry_run: false }));
  assert.throws(() => compile(api, { ...a, parameters: { "page-limit": 0 } }));
});
test("bounded event key and mail adapters", () => {
  const a = {
    command: "event consume",
    identity: "bot",
    event_key: "im.message.receive_v1",
  };
  assert(compile(stream, a).argv.includes("--timeout=15s"));
  assert.throws(() => compile(stream, { ...a, seconds: 400 }));
  assert.throws(() => compile(stream, { ...a, event_key: "missing" }));
  assert.throws(() => compile(stream, { ...a, dry_run: false }));
  assert.throws(() =>
    compile(read, { command: "mail +watch", identity: "user" }),
  );
});
test("isolated local files, no overwrite or symlink input", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "feishu-test-"));
  process.env.FEISHU_BRIDGE_FILES_DIR = root;
  t.after(async () => {
    delete process.env.FEISHU_BRIDGE_FILES_DIR;
    await rm(root, { recursive: true, force: true });
  });
  await writeFile(path.join(root, "demo.csv"), "original");
  await symlink("demo.csv", path.join(root, "link.csv"));
  for (const s of ["/tmp/f", "../escape", "link.csv", ".hidden"])
    await assert.rejects(execute(write, { ...cells, input_files: [s] }, noop));
  const r = await execute(
    write,
    { ...cells, input_files: ["demo.csv"] },
    async (_, { cwd }) => {
      assert.equal(
        await readFile(path.join(cwd, "demo.csv"), "utf8"),
        "original",
      );
      await writeFile(path.join(cwd, "out.csv"), "ok");
      return result({ ok: true });
    },
  );
  assert(r.local_files[0].verified_nonempty);
  assert.equal(await readFile(path.join(root, "demo.csv"), "utf8"), "original");
  assert.throws(() =>
    compile(write, { ...cells, parameters: { cells: "@other.json" } }),
  );
  assert.throws(() =>
    compile(write, {
      ...cells,
      parameters: { cells: { value: "file:///etc/hosts" } },
    }),
  );
});
test("one stdin source and sensitive output redaction", () => {
  assert.throws(() => compile(write, { ...cells, stdin: "unused" }));
  assert(
    compile(write, {
      ...cells,
      parameters: { ...cells.parameters, cells: "-" },
      stdin: "[]",
    }).argv.includes("--cells=-"),
  );
  const clean = JSON.stringify(
    redact({
      access_token: "forbidden",
      inner: [{ appSecret: "forbidden", file_token: "preserved" }],
      text: "Bearer forbidden",
    }),
  );
  assert(!clean.includes("forbidden"));
  assert(clean.includes("preserved"));
});
test("CLI exit code 10, timeout and opaque failures", async () => {
  await assert.rejects(
    runProcess(process.execPath, ["-e", "process.exit(10)"]),
    (e) => e.code === "CONFIRMATION_REQUIRED",
  );
  await assert.rejects(
    runProcess(process.execPath, ["-e", "setTimeout(()=>{},4000)"], {
      timeoutMs: 45,
    }),
    (e) => e.code === "TIMEOUT",
  );
  const r = await callTool(
    read,
    { command: "sheets +workbook-info", identity: "user" },
    {
      run: async () => {
        throw Error("not-for-output");
      },
    },
  );
  assert(r.isError);
  assert(!JSON.stringify(r).includes("not-for-output"));
});
test("private workflows preflight without secrets", async () => {
  const p = {
    command: "profile add",
    parameters: { "app-id": "fake", name: "work" },
  };
  assert.equal(terminalPlan(p).ask, "app-secret-stdin");
  assert(!(await launchTerminal(p, noop)).submitted);
  assert.throws(() =>
    terminalPlan({
      ...p,
      parameters: { ...p.parameters, "app-secret": "fake" },
    }),
  );
  await assert.rejects(launchTerminal({ ...p, dry_run: false }, noop));
  await assert.rejects(
    localOperation({ command: "event stop", parameters: { all: true } }, noop),
  );
  await assert.rejects(
    localOperation({ command: "profile use", positionals: ["--debug"] }, noop),
  );
  await assert.rejects(
    localOperation(
      { command: "profile use", positionals: ["work"], dry_run: false },
      noop,
    ),
  );
});
test("never start unrestricted authorization through an empty request", () => {
  assert.deepEqual(selectScopes({}).scopes, READ_SCOPES);
  assert.deepEqual(
    selectScopes({ commands: ["docs +fetch", "sheets +csv-get"] }).scopes,
    READ_SCOPES,
  );
  assert.throws(() => selectScopes({ domains: ["all"] }));
  assert.throws(() => selectScopes({ scopes: ["--recommend"] }));
  for (const u of [
    "https://open.feishu.cn.evil.org",
    "http://accounts.feishu.cn",
    "https://user@accounts.feishu.cn/x",
  ])
    assert.throws(() => officialURL(u));
});
const link = "https://accounts.feishu.cn/verify?example=1";
function harness({ ready = false, initial = false, missing = false } = {}) {
  const calls = [];
  let now = 0,
    opens = 0;
  const invoke = async (v, opt = {}) => {
    calls.push(v);
    if (v[0] === "profile") return result([]);
    if (v[0] === "config") {
      opt.onStderr("  " + link + "\n");
      initial = false;
      return result({});
    }
    if (v[1] === "status") {
      if (initial) throw new Problem("NOT_CONFIGURED", "uninitialized");
      const verified = v.includes("--verify");
      return result({
        identity: ready ? "user" : "bot",
        verified,
        identities: {
          user: {
            status: ready ? "ready" : "missing",
            available: ready,
            verified,
            scope: missing ? READ_SCOPES[0] : READ_SCOPES.join(" "),
            tokenStatus: ready ? "valid" : "missing",
          },
          bot: { status: "ready", available: true, verified },
        },
      });
    }
    if (v.includes("--no-wait"))
      return result({
        verification_url: link,
        device_code: "private-value",
        expires_in: 60,
      });
    if (v.some((t) => t.startsWith("--device-code="))) {
      ready = true;
      return result({
        refresh_token_issued: false,
        no_refresh_token: { message: "expires" },
      });
    }
    throw Error("unexpected invocation");
  };
  const w = connection({
    prepare: async () => {},
    invoke,
    now: () => now,
    openBrowser: async () => {
      opens++;
    },
    makeQR: async () => ({ type: "image", data: "example" }),
  });
  return {
    calls,
    start: (a = {}) => w.call("connect_feishu", a),
    get: (s, a = {}) =>
      w.call("get_feishu_connection", { session_id: s.session_id, ...a }),
    cancel: (s) =>
      w.call("cancel_feishu_connection", { session_id: s.session_id }),
    expire: () => (now = 100000),
    opens: () => opens,
  };
}
const tick = () => new Promise((r) => setImmediate(r));
test("QR login reuses one pending session, no device code in output, explicit completion and online check", async () => {
  const h = harness(),
    s = await h.start();
  assert.equal(s.phase, "awaiting_user");
  assert.equal(h.opens(), 1);
  assert(!JSON.stringify(s).includes("private-value"));
  assert.equal((await h.start()).session_id, s.session_id);
  await h.get(s);
  assert.equal(h.calls.length, 2);
  assert(h.calls[1].includes("--scope=" + READ_SCOPES.join(" ")));
  assert.equal((await h.get(s, { user_completed: true })).phase, "verifying");
  await tick();
  const v = await h.get(s);
  assert.equal(v.phase, "ready");
  assert(v.verified);
  assert.equal(v.auto_refresh, false);
  assert(!v.verification_url);
  assert(h.calls.at(-1).includes("--verify"));
});
test("first-time app setup precedes separate user authorization", async () => {
  const h = harness({ initial: true }),
    s = await h.start();
  await tick();
  assert.equal((await h.get(s)).phase, "awaiting_user");
  assert.equal(h.opens(), 2);
  await h.cancel(s);
});
test("cancel, expiry, bot isolation and permission failure", async () => {
  const h = harness();
  const s = await h.start();
  assert.equal((await h.cancel(s)).phase, "cancelled");
  const s2 = await h.start();
  assert.notEqual(s2.session_id, s.session_id);
  h.expire();
  assert.equal((await h.get(s2)).phase, "expired");
  const b = harness();
  assert.equal((await b.start({ identity: "bot" })).phase, "ready");
  assert(!b.calls.some((v) => v[1] === "login"));
  const a = harness({ ready: true });
  assert((await a.start()).reused);
  const p = harness({ missing: true });
  const u = await p.start();
  await p.get(u, { user_completed: true });
  await tick();
  assert.equal((await p.get(u)).phase, "permissions_missing");
});

test("a missing profile directs the caller to aliases without changing identity", async () => {
  const calls = [];
  const value = await callTool("get_feishu_bridge_status", {profile:"cli_example", verify:true}, {
    run: async argv => {
      calls.push(argv);
      if (argv[0] === "--version") return {stdout:"lark-cli version 1.0.102"};
      throw new Problem("NOT_CONFIGURED", "missing");
    }
  });
  const status = JSON.parse(value.content[0].text);
  assert.equal(status.error.next_tool, "list_feishu_profiles");
  assert.match(status.next_step, /alias/);
  assert.equal(calls.length, 2);
});

test("user scopes, application grants, sharing and uncertain writes have different recovery steps", async () => {
  const scopes = new Problem("MISSING_SCOPES", "missing");
  assert.equal(failure(scopes, "bot").category, "app_scopes");
  assert.equal(failure(scopes, "user").category, "user_scopes");
  assert.equal(failure(new Problem("CLI_ERROR", "Permission denied")).category, "check_resource_access");
  await assert.rejects(execute(write, cells, async () => { throw new Problem("TIMEOUT", "timeout"); }),
    e => failure(e).retry === false && failure(e).command === cells.command && failure(e).identity === "user");
});
