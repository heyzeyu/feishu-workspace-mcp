import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, writeFile, readFile, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { canRead, plan } from "../scripts/read.mjs";
const setup = fileURLToPath(new URL("../scripts/setup.mjs", import.meta.url));

import { callTool } from "../mcp/server.mjs";
import { isolatedRead } from "../scripts/read-args.mjs";
import { catalog } from "../mcp/catalog.mjs";
import { compile, execute } from "../mcp/commands.mjs";

test("cli runs only declared reads with a supported identity", () => {
  const allowed = catalog.commands.filter(canRead);
  assert.ok(allowed.length > 200);
  for (const item of catalog.commands) {
    const args = [...item.name.split(" "), "--as", item.identities?.[0] || "user"];
    if (canRead(item)) {
      assert.equal(item.effect, "read");
      assert.equal(item.mode, "mcp");
      assert.equal(plan(args).reference, false);
    } else assert.throws(() => plan(args));
  }
  const query = ["im", "+messages-search", "--query", "中文含 空格", "--as", "bot", "--profile", "工作"];
  assert.deepEqual(plan(query).argv, ["im", "+messages-search", "--query=中文含 空格", "--as=bot", "--profile=工作"]);
  assert.equal(plan([...query, "--page-all"]).argv.at(-1), "--page-limit=10");
  assert.equal(plan(["im", "+messages-send", "--help"]).reference, true);
  assert.equal(plan(["schema", "sheets.spreadsheets.get"]).reference, true);
});

test("reject writes, raw commands, local paths, identity overrides and indirect input", () => {
  for (const cmd of [
    "im +messages-send --as user", "api GET --as bot", "auth login", "drive +download --as user",
    "docs +fetch --doc @file --as user", "docs +fetch --doc ../input --as user",
    "docs +fetch --doc doc", "docs +fetch --doc sample --as auto", "im +messages-search --query --as=user",
    "im +chat-messages-list --as user --download-resources", "im +chat-messages-list --as=user --concise --format=json",
    "sheets +cells-get --as=user --output-path out", "calendar +agenda --as user --as bot",
    "calendar +agenda --as=user --profile a --profile b", "calendar +agenda --as user --yes",
    "calendar +agenda --as user --jq test", "calendar +agenda --as user --help", "calendar +agenda --as user --",
    "apps +openapi-key-get --as user", "im +messages-search --as user --page-limit=100",
  ]) assert.throws(() => plan(cmd.split(" ")), undefined, cmd);
});

test("normal MCP and direct IM reads preserve JSON or native concise output as requested", async () => {
  for (const [command, target] of [["im +chat-messages-list", "chat-id"], ["im +threads-messages-list", "thread"]]) {
    const parameters = { [target]: "example" };
    const base = { command, identity: "user", parameters };
    assert.ok(compile("read_feishu_command", base).argv.includes("--format=json"));
    const native = plan([...command.split(" "), "--as=user", "--" + target, "example", "--concise"]);
    const result = await execute("read_feishu_command", { ...base, parameters: { ...parameters, concise: true } }, async argv => {
      assert.deepEqual(argv, native.argv);
      assert.equal(argv.some(v => v.startsWith("--format")), false);
      return { stdout: "# compact" };
    });
    assert.equal(result.result, "# compact");
  }
});

test("one-shot launcher works outside plugin cwd, keeps shell characters literal and removes sensitive fields", async t => {
  const root = await mkdtemp(join(tmpdir(), "feishu-read-test-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = join(root, "cli.mjs");
  await writeFile(file, '#!/usr/bin/env node\nconsole.log(process.argv[2]==="--version" ? "lark-cli version 1.0.102" : JSON.stringify({ok:true,argv:process.argv.slice(2),password:"private",leak:!!process.env.FEISHU_BRIDGE_SECRET_MEETING_PASSWORD}));', { mode: 0o700 });
  const args = [setup, "cli", "im", "+messages-search", "--as", "user", "--query", "A | B & C"];
  const out = JSON.parse(execFileSync(process.execPath, args, { cwd: root, env: { PATH: process.env.PATH, LARK_CLI_PATH: file, FEISHU_BRIDGE_SECRET_MEETING_PASSWORD: "fixture" } }));
  assert.deepEqual(out.argv, ["im", "+messages-search", "--as=user", "--query=A | B & C"]);
  assert.equal(out.password, "[hidden]");
  assert.equal(out.leak, false);
});

test("implicit document resources are not left in the plugin cache or reported as missing files", async t => {
  const original = process.env.FEISHU_BRIDGE_FILES_DIR;
  const files = await mkdtemp(join(tmpdir(), "feishu-resource-test-"));
  process.env.FEISHU_BRIDGE_FILES_DIR = files;
  t.after(async () => {
    if (original === undefined) delete process.env.FEISHU_BRIDGE_FILES_DIR;
    else process.env.FEISHU_BRIDGE_FILES_DIR = original;
    await rm(files, { recursive: true, force: true });
  });
  async function fetch(cwd) {
    await mkdir(join(cwd, "doc-fetch-resources"));
    await writeFile(join(cwd, "doc-fetch-resources", "sample.html"), "fixture");
    return { stdout: JSON.stringify({ ok: true, data: { content: "test" } }) };
  }
  await assert.rejects(isolatedRead(fetch), { code: "MCP_REQUIRED" });
  const result = await callTool("read_document", { url: "https://example.feishu.cn/docx/Example" }, {
    run: async (_argv, { cwd }) => fetch(cwd),
  });
  assert.equal(result.isError, false);
  const value = JSON.parse(result.content[0].text);
  assert.equal(value.data.content, "test");
  assert.equal(value.local_files[0].verified_nonempty, true);
  assert.equal(await readFile(value.local_files[0].path, "utf8"), "fixture");
});
