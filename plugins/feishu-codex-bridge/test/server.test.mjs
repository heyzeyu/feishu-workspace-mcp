import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  TOOL_DEFINITIONS,
  buildCliInvocation,
  callTool,
  handleMessage,
  validateA1Range,
  validateOfficialUrl,
} from "../mcp/server.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const SERVER = path.join(ROOT, "mcp", "server.mjs");

test("keeps the six read-only tools and adds workspace tools", () => {
  assert.deepEqual(
    TOOL_DEFINITIONS.slice(0, 6).map((tool) => tool.name),
    [
      "get_feishu_bridge_status",
      "inspect_feishu_resource",
      "get_spreadsheet_info",
      "read_spreadsheet_csv",
      "read_spreadsheet_cells",
      "read_document",
    ],
  );
  for (const tool of TOOL_DEFINITIONS.slice(0, 6)) {
    assert.equal(tool.annotations.readOnlyHint, true);
    assert.equal(tool.annotations.destructiveHint, false);
  }
});

test("accepts official Feishu wiki URLs and rejects lookalikes", () => {
  const url = "https://example.feishu.cn/wiki/test-wiki-token";
  assert.equal(validateOfficialUrl(url), url);
  assert.throws(
    () => validateOfficialUrl("https://my.feishu.cn.evil.example/wiki/token"),
    /official Feishu\/Lark/,
  );
  assert.throws(
    () => validateOfficialUrl("http://my.feishu.cn/wiki/token"),
    /official Feishu\/Lark/,
  );
  assert.throws(
    () => validateOfficialUrl("https://user:password@my.feishu.cn/wiki/token"),
    /official Feishu\/Lark/,
  );
});

test("normalizes bounded A1 ranges and rejects sheet prefixes", () => {
  assert.equal(validateA1Range("a1:f30"), "A1:F30");
  assert.equal(validateA1Range("A:C"), "A:C");
  assert.equal(validateA1Range("1:20"), "1:20");
  assert.throws(
    () => validateA1Range("Sheet1!A1:F30"),
    /without a sheet prefix/,
  );
  assert.throws(() => validateA1Range("A0:B2"), /must be an A1 range/);
});

test("builds fixed spreadsheet CLI arguments without a shell", () => {
  assert.deepEqual(
    buildCliInvocation("read_spreadsheet_csv", {
      url: "https://example.feishu.cn/wiki/test-wiki-token",
      sheet_name: "数据明细; touch /tmp/not-run",
      range: "a1:c10",
      max_chars: 25000,
      skip_hidden: true,
    }),
    [
      "sheets",
      "+csv-get",
      "--url",
      "https://example.feishu.cn/wiki/test-wiki-token",
      "--sheet-name",
      "数据明细; touch /tmp/not-run",
      "--range",
      "A1:C10",
      "--as",
      "user",
      "--max-chars",
      "25000",
      "--skip-hidden",
      "--format",
      "json",
    ],
  );
});

test("requires exactly one sheet selector", () => {
  const base = {
    url: "https://my.feishu.cn/sheets/shtExample",
    range: "A1:C10",
  };
  assert.throws(
    () => buildCliInvocation("read_spreadsheet_cells", base),
    /exactly one/,
  );
  assert.throws(
    () =>
      buildCliInvocation("read_spreadsheet_cells", {
        ...base,
        sheet_id: "abc123",
        sheet_name: "Sheet1",
      }),
    /exactly one/,
  );
});

test("validates document scope dependencies", () => {
  const url = "https://my.feishu.cn/docx/docExample";
  assert.throws(
    () => buildCliInvocation("read_document", { url, scope: "keyword" }),
    /keyword is required/,
  );
  assert.throws(
    () => buildCliInvocation("read_document", { url, scope: "section" }),
    /start_block_id is required/,
  );
  assert.deepEqual(
    buildCliInvocation("read_document", {
      url,
      scope: "keyword",
      keyword: "部署|发布",
      context_after: 2,
    }),
    [
      "docs",
      "+fetch",
      "--doc",
      url,
      "--doc-format",
      "markdown",
      "--detail",
      "simple",
      "--scope",
      "keyword",
      "--context-after",
      "2",
      "--as",
      "user",
      "--format",
      "json",
    ],
  );
  assert.deepEqual(
    buildCliInvocation("read_document", {
      url,
      scope: "section",
      start_block_id: "blkTitle",
      context_before: 1,
    }),
    [
      "docs",
      "+fetch",
      "--doc",
      url,
      "--doc-format",
      "markdown",
      "--detail",
      "simple",
      "--scope",
      "section",
      "--start-block-id",
      "blkTitle",
      "--context-before",
      "1",
      "--as",
      "user",
      "--format",
      "json",
    ],
  );
});

test("returns validation and CLI failures as MCP tool errors", async () => {
  const invalid = await callTool("inspect_feishu_resource", {
    url: "https://evil.example/x",
  });
  assert.equal(invalid.isError, true);
  assert.match(invalid.content[0].text, /official Feishu\/Lark/);

  const failed = await callTool(
    "get_spreadsheet_info",
    { url: "https://my.feishu.cn/sheets/shtExample" },
    {
      run: async () => {
        throw new Error("access_token=topsecret remote failed");
      },
    },
  );
  assert.equal(failed.isError, true);
  assert.doesNotMatch(failed.content[0].text, /topsecret/);
});

test("handles initialize, ping, tools/list, and tools/call", async () => {
  const initialize = await handleMessage({
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: { protocolVersion: "2025-11-25" },
  });
  assert.equal(initialize.result.protocolVersion, "2025-11-25");
  assert.equal(initialize.result.serverInfo.name, "feishu-codex-bridge");

  const marchProtocol = await handleMessage({
    jsonrpc: "2.0",
    id: "march",
    method: "initialize",
    params: { protocolVersion: "2025-03-26" },
  });
  assert.equal(marchProtocol.result.protocolVersion, "2025-03-26");

  const ping = await handleMessage({ jsonrpc: "2.0", id: 2, method: "ping" });
  assert.deepEqual(ping.result, {});

  const list = await handleMessage({
    jsonrpc: "2.0",
    id: 3,
    method: "tools/list",
  });
  assert.equal(list.result.tools.length, TOOL_DEFINITIONS.length);

  const call = await handleMessage(
    {
      jsonrpc: "2.0",
      id: 4,
      method: "tools/call",
      params: {
        name: "inspect_feishu_resource",
        arguments: { url: "https://my.feishu.cn/wiki/example" },
      },
    },
    {
      run: async (argv) => ({
        stdout: JSON.stringify({ ok: true, argv }),
        stderr: "",
      }),
    },
  );
  assert.equal(call.result.isError, false);
  assert.match(call.result.content[0].text, /\"\+inspect\"/);
});

test("reports pinned CLI and parsed local auth status", async () => {
  const calls = [];
  const status = await callTool(
    "get_feishu_bridge_status",
    {},
    {
      run: async (argv) => {
        calls.push(argv);
        if (argv[0] === "--version") {
          return { stdout: "lark-cli version 1.0.101", stderr: "" };
        }
        return {
          stdout: JSON.stringify({
            appId: "cli_private_identifier",
            identity: "user",
            brand: "feishu",
            defaultAs: "auto",
            identities: {
              user: {
                status: "ready",
                available: true,
                openId: "ou_private_identifier",
                userName: "Private User",
                scope: "sheets:spreadsheet:readonly",
              },
              bot: { status: "not_configured", available: false },
            },
          }),
          stderr: "",
        };
      },
    },
  );
  assert.equal(status.isError, false);
  const payload = JSON.parse(status.content[0].text);
  assert.equal(payload.cli.matches_expected_version, true);
  assert.equal(payload.auth.configured, true);
  assert.equal(payload.auth.user.status, "ready");
  assert.equal(payload.auth.bot.available, false);
  assert.doesNotMatch(
    status.content[0].text,
    /cli_private_identifier|ou_private_identifier|Private User/,
  );
  assert.deepEqual(calls, [["--version"], ["auth", "status", "--json"]]);
});

test("serves newline-delimited JSON-RPC over stdio with a fake CLI", async (t) => {
  const tempDir = await mkdtemp(path.join(os.tmpdir(), "feishu-bridge-test-"));
  t.after(async () => rm(tempDir, { recursive: true, force: true }));
  const fakeCli = path.join(tempDir, "fake-lark-cli.mjs");
  await writeFile(
    fakeCli,
    `#!/usr/bin/env node\nconsole.log(process.argv[2]==="--version"?"lark-cli version 1.0.101":JSON.stringify({ok:true, argv:process.argv.slice(2)}));\n`,
    "utf8",
  );
  await chmod(fakeCli, 0o755);

  const child = spawn(process.execPath, [SERVER], {
    cwd: ROOT,
    env: { ...process.env, LARK_CLI_PATH: fakeCli },
    stdio: ["pipe", "pipe", "pipe"],
  });
  t.after(() => child.kill("SIGTERM"));

  const responses = [];
  let stdoutBuffer = "";
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk) => {
    stdoutBuffer += chunk;
    const lines = stdoutBuffer.split("\n");
    stdoutBuffer = lines.pop();
    for (const line of lines) {
      if (line) responses.push(JSON.parse(line));
    }
  });

  child.stdin.write(
    `${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} })}\n`,
  );
  child.stdin.write(
    `${JSON.stringify({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: {
        name: "inspect_feishu_resource",
        arguments: { url: "https://my.feishu.cn/wiki/example" },
      },
    })}\n`,
  );

  const deadline = Date.now() + 3000;
  while (responses.length < 2 && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.equal(responses.length, 2);
  assert.equal(responses[0].result.serverInfo.name, "feishu-codex-bridge");
  assert.match(responses[1].result.content[0].text, /\"drive\"/);
  assert.equal(responses[1].result.isError, false);
});
