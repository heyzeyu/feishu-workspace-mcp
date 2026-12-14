// Isolated, synthetic document and spreadsheet locators only. Never submit requests.
import { handleMessage } from "../mcp/server.mjs";
import { VERSION } from "../mcp/runtime.mjs";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
// Only the standalone test runner uses a synthetic, isolated CLI profile.
// The bridge keeps normal authorization checks for every user invocation.
const dir = mkdtempSync(join(tmpdir(), "feishu-smoke-"));
process.once("exit", () => rmSync(dir, { recursive: true, force: true }));
for (const k of Object.keys(process.env))
  if (k.startsWith("LARKSUITE_CLI_")) delete process.env[k];
Object.assign(process.env, {
  LARKSUITE_CLI_CONFIG_DIR: dir,
  LARKSUITE_CLI_APP_ID: "dry-run",
  LARKSUITE_CLI_APP_SECRET: "dry-run",
  FEISHU_BRIDGE_FILES_DIR: dir,
});
const book = {
    url: "https://example.feishu.cn/sheets/shtExampleOnlyForOfflinePreview",
  },
  s = { ...book, "sheet-id": "abc123" },
  target = { ...s, range: "C2:E2" };
const doc = {
  doc: "https://example.feishu.cn/docx/docxExampleOnlyForOfflinePreview",
};
const rows = [2, 5].map((n) => ({
  sheet_id: "abc123",
  range: "C" + n + ":D" + n,
  cells: [[{ value: "验收" }, { value: "行" + n }]],
}));
const samples = [
  ["read", "sheets +workbook-info", book],
  ["read", "sheets +csv-get", target],
  ["read", "sheets +cells-get", { ...target, include: "value,formula" }],
  [
    "write",
    "sheets +cells-set",
    {
      ...target,
      cells: [[{ value: "样例" }, { value: 2 }, { value: "ok" }]],
      "allow-overwrite": false,
    },
  ],
  [
    "write",
    "sheets +cells-set",
    { ...book, writes: rows, "allow-overwrite": false },
  ],
  [
    "read",
    "docs +fetch",
    { ...doc, "doc-format": "markdown", scope: "outline" },
  ],
  [
    "read",
    "sheets spreadsheets get",
    { "spreadsheet-token": "shtExampleOnlyForOfflinePreview" },
  ],
  [
    "write",
    "base +record-batch-update",
    {
      "base-token": "bascnDummyPreviewOnly",
      "table-id": "tblExampleOnly",
      json: { update_records: { recExampleOnly: { field: "Preview" } } },
    },
  ],
  ["read", "calendar +agenda", {}],
  [
    "write",
    "im +messages-send",
    { "chat-id": "oc_example_only_offline_preview", text: "offline preview" },
  ],
];
let failed = 0;
for (const [op, command, parameters] of samples) {
  const name = op + "_feishu_command";
  const r = await handleMessage({
    jsonrpc: "2.0",
    id: 1,
    method: "tools/call",
    params: {
      name,
      arguments: {
        command,
        identity: "user",
        parameters,
        dry_run: true,
        native_preview: true,
      },
    },
  });
  const t = JSON.parse(r.result.content[0].text);
  if (r.result.isError) {
    console.log(
      command,
      t.error.code,
      t.error.subtype || t.error.cause?.subtype || "",
    );
    failed++;
    continue;
  }
  assert(t.result.dry_run === true && t.submitted === false);
  if (command === "sheets +cells-set") {
    const input = t.result.data.tool_input;
    if (parameters.writes)
      assert.deepEqual(
        input.operations.map((o) => o.input.range),
        ["C2:D2", "C5:D5"],
      );
    else assert.equal(input.range, "C2:E2");
  }
  console.log(command, "dry-run ok");
}
console.log({ version: VERSION, passed: samples.length - failed, failed });
if (failed) process.exitCode = 1;
