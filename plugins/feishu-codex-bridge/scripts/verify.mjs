import { catalog, describe, discover } from "../mcp/catalog.mjs";
import { compile } from "../mcp/commands.mjs";
import { terminalPlan } from "../mcp/terminal.mjs";
import { TOOL_DEFINITIONS, callTool } from "../mcp/server.mjs";
import { runCli } from "../mcp/workspace.mjs";
import assert from "node:assert/strict";
function example(s, k) {
  if (s.enum?.length) return s.enum[0];
  if (s.kind === "bool") return false;
  if (["int", "intSlice", "float64"].includes(s.kind)) return 1;
  if (s.kind === "duration") return "5s";
  if (k === "local-dir") return "documents";
  if (k === "name") return "example";
  if (k === "range") return "A1:B1";
  if (k === "json") return {};
  if (["path", "file", "image"].includes(k)) return "sample.png";
  return "sample";
}
const verifyNative = process.argv.includes("--native");
const noop = async () => {
  throw Error("Unexpected CLI invocation");
};
const toolNames = new Set(TOOL_DEFINITIONS.map((t) => t.name));
assert.equal(toolNames.size, TOOL_DEFINITIONS.length);
const paths = [],
  seen = new Set();
let direct = 0;
for (let i = 0; i < catalog.commands.length; i += 60)
  for (const r of discover({ offset: i, limit: 60 }).items) seen.add(r.command);
assert.equal(seen.size, catalog.commands.length);
for (const c of catalog.commands) {
  const d = await describe({ command: c.name }, noop);
  assert(toolNames.has(d.tool), c.name + " " + d.tool);
  assert(c.title && seen.has(c.name));
  const args = { command: c.name, parameters: {} };
  let argv = c.name.split(" ");
  const p = args.parameters;
  for (const [n, f] of Object.entries(c.flags))
    if (f.required && n !== "value") p[n] = example(f, n);
  if (c.mode === "mcp") {
    direct++;
    args.identity = c.identities[0];
    args.dry_run = true;
    if (c.inputSchema) {
      const s = c.inputSchema.properties;
      if (s.params?.required?.length)
        p.params = Object.fromEntries(
          s.params.required.map((n) => [n, "sample"]),
        );
      if (c.inputSchema.required?.includes("data"))
        p.data = Object.fromEntries(
          (s.data?.required || []).map((k) => [k, "sample"]),
        );
    }
    if ("file" in p || "image" in p || c.name === "apps +html-publish")
      args.input_files = ["sample.png"];
    const compiled = compile(d.tool, args);
    argv = compiled.argv;
    const preview = await callTool(d.tool, args, { run: noop });
    assert(
      !preview.isError,
      c.name + ": " + preview.content[0].text.slice(0, 200),
    );
    assert.equal(JSON.parse(preview.content[0].text).submitted, false);
    assert(!argv.includes("--yes"));
    assert.throws(() =>
      compile(
        c.effect === "read" ? "write_feishu_command" : "read_feishu_command",
        args,
      ),
    );
    if (c.risk === "high-risk-write") {
      assert.throws(
        () => compile(d.tool, { ...args, dry_run: false }),
        (e) => e.code === "CONFIRMATION_REQUIRED",
      );
      assert.equal(
        compile(d.tool, { ...args, dry_run: false, confirmed: true }).argv.at(
          -1,
        ),
        "--yes",
      );
    }
  } else if (["local", "management", "project"].includes(c.mode)) {
    if (c.mode === "project" || c.name === "apps +env-pull")
      args.project = "example";
    if (c.mode === "project") args.identity = c.identities[0];
    if (c.name === "apps +init") p.dir = "project";
    if (c.name === "apps +plugin-install") p.name = "example";
    if (c.name === "config set") args.positionals = ["dpop", "preferred"];
    if (c.name === "profile use" || c.name === "profile remove")
      args.positionals = ["example"];
    if (c.name === "profile rename") args.positionals = ["old", "example"];
    if (c.mode === "local") argv = terminalPlan(args).argv;
    const result = await callTool(d.tool, args, { run: noop });
    assert(!result.isError, c.name + ": " + result.content[0].text);
    assert.equal(JSON.parse(result.content[0].text).submitted, false);
  }
  // Always help-only. Do not call a business endpoint.
  paths.push({ name: c.name, argv: [...argv, "--help"] });
}
if (verifyNative) {
  let idx = 0;
  await Promise.all(
    Array.from({ length: 4 }, async () => {
      while (idx < paths.length) {
        const { name, argv } = paths[idx++];
        try {
          const result = await runCli(argv);
          assert(result.stdout.includes("lark-cli " + name), name);
        } catch (e) {
          console.error("Help verification failed:", name);
          throw e;
        }
      }
    }),
  );
}
console.log(
  JSON.stringify({
    tools: toolNames.size,
    commands: paths.length,
    domains: catalog.domains.length,
    business: catalog.commands.filter((x) => catalog.domains.includes(x.domain))
      .length,
    compiled: direct,
    native_help: verifyNative ? paths.length : 0,
    events: catalog.events.length,
  }),
);
