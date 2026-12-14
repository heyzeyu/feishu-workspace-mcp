import { readFileSync } from "node:fs";
import { check, only, parse, VERSION } from "./runtime.mjs";
export const catalog = JSON.parse(
  readFileSync(new URL("./catalog.json", import.meta.url)),
);
if (catalog.version !== VERSION) throw Error("Catalog version mismatch");
export const entries = new Map(catalog.commands.map((c) => [c.name, c]));
export const byName = (name) => {
  const row = entries.get(name);
  check(row, "Unknown command. Use discover_feishu_commands.");
  return row;
};
const domainNames =
  "应用管理 审批 应用开发 考勤 多维表格 日历 通讯录 云文档 云空间 事件 消息与群聊 邮箱 Markdown 思维笔记 妙记 会议纪要 OKR 电子表格 幻灯片 任务 视频会议 画板 知识库".split(
    " ",
  );
const names = Object.fromEntries(
  catalog.domains.map((x, i) => [x, domainNames[i]]),
);
export const modes = {
  project: "run_feishu_local_operation",
  management: "run_feishu_local_operation",
  mcp: "Use read_feishu_command or write_feishu_command according to effect.",
  local: "open_feishu_terminal",
  connection: "connect_feishu",
  diagnostic: "read_feishu_command",
  reference: "read_feishu_command",
  openapi: "call_feishu_openapi",
  stream: "listen_feishu_events",
};
export const page = (xs, { limit = 20, offset = 0 }) => {
  check(
    Number.isSafeInteger(limit) &&
      limit >= 1 &&
      limit <= 60 &&
      Number.isSafeInteger(offset) &&
      offset >= 0,
    "Use limit 1–60 and nonnegative offset",
  );
  return {
    total: xs.length,
    offset,
    next_offset: offset + limit < xs.length ? offset + limit : null,
    items: xs.slice(offset, offset + limit),
  };
};
export function discover(args) {
  only(args, ["domain", "query", "risk", "mode", "effect", "offset", "limit"]);
  check(typeof (args.query ?? "") === "string", "Expected query text");
  const q = (args.query || "").toLowerCase().trim().split(/\s+/);
  const matches = catalog.commands.filter(
    (c) =>
      ["domain", "risk", "mode", "effect"].every(
        (k) => !args[k] || args[k] === c[k],
      ) &&
      q.every((w) =>
        [c.name, c.description, c.title, c.summary, names[c.domain]]
          .join(" ")
          .toLowerCase()
          .includes(w),
      ),
  );
  const domains = {};
  for (const r of matches) domains[r.domain] = (domains[r.domain] || 0) + 1;
  return {
    version: VERSION,
    domains,
    ...page(
      matches.map(
        ({ name, domain, type, title, description, mode, effect, risk }) => ({
          command: name,
          domain,
          type,
          summary: title || description.slice(0, 155),
          mode,
          effect,
          risk,
        }),
      ),
      args,
    ),
  };
}
export async function describe(args, invoke) {
  only(args, ["command", "detail", "flag_name", "example", "offset", "limit"]);
  const c = byName(args.command);
  const { name, mode, effect, risk } = c;
  let tool = mode === "mcp" ? effect + "_feishu_command" : modes[mode];
  const response = { command: name, mode, effect, risk, tool };
  const detail = args.detail || "contract";
  if (detail === "contract") {
    const { inputSchema, flags, ...rest } = c;
    const params = Object.fromEntries(
      Object.entries(flags).filter(
        ([k, s]) =>
          ![
            "as",
            "yes",
            "format",
            "jq",
            "dry-run",
            "print-schema",
            "print-example",
            "print-output-schema",
            "flag-name",
          ].includes(k) && !(k === "json" && s.kind === "bool"),
      ),
    );
    return {
      ...rest,
      ...response,
      parameters: params,
      composite_schema: !!flags["print-schema"],
      example_available: !!flags["print-example"],
      output_schema: !!flags["print-output-schema"],
      supports_native_preview: !!flags["dry-run"],
      ...(inputSchema ? { inputSchema } : {}),
      ...(mode === "local"
        ? { terminal_help: "node scripts/setup.mjs cli " + name + " --help" }
        : {}),
      notes:
        "Use exact parameter keys without --. JSON values may be objects. Profile and identity are separate. --yes is controlled by confirmed. Use detail=help for usage constraints.",
    };
  }
  let argv = name.split(" ");
  if (detail === "help") argv.push("--help");
  else if (detail === "schema" && c.type === "api") argv = ["schema", ...argv];
  else if (detail === "schema" && c.flags["print-schema"]) {
    argv.push("--print-schema");
    if (args.flag_name !== undefined) {
      check(
        typeof args.flag_name === "string" &&
          /^[\w.-]{1,240}$/.test(args.flag_name),
        "Invalid flag path",
      );
      argv.push("--flag-name=" + args.flag_name);
    }
  } else if (detail === "example" && c.flags["print-example"]) {
    check(
      typeof args.example === "string" && /^[\w-]{1,50}$/.test(args.example),
      "Use a named chart type",
    );
    argv.push("--print-example=" + args.example);
  } else if (detail === "output" && c.flags["print-output-schema"]) {
    // Mail validates live scopes and IDs before printing static field help.
    // Resolve that help from the matching CLI build without opening a mailbox.
    const refs = JSON.parse(
      readFileSync(new URL("./mail-output.json", import.meta.url), "utf8"),
    );
    const data = refs.schemas[refs.commands[name]];
    check(refs.version === VERSION && data, "Regenerate mail field references");
    return { ...response, detail, data };
  } else check(false, "Unsupported detail for this command");
  const value = (await invoke(argv)).stdout;
  if (value.length < 100000) return { ...response, detail, data: parse(value) };
  return {
    ...response,
    detail,
    unit: "chunk of 24000 characters",
    ...page(value.match(/[\s\S]{1,24000}/gu), {
      offset: args.offset,
      limit: Math.min(4, args.limit ?? 3),
    }),
  };
}
