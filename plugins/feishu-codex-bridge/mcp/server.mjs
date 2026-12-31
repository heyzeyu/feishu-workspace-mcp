#!/usr/bin/env node

import { staged } from "./files.mjs";
import { workspace, runCli, tools } from "./workspace.mjs";
import { failure, Problem, parse, redact, profileArgs } from "./runtime.mjs";
const backend = workspace();
export { runCli };
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import path from "node:path";

const SERVER_NAME = "feishu-codex-bridge";
const SERVER_VERSION = "0.3.4";
const DEFAULT_PROTOCOL_VERSION = "2025-11-25";
const SUPPORTED_PROTOCOL_VERSIONS = new Set([
  "2025-11-25",
  "2025-06-18",
  "2025-03-26",
  "2024-11-05",
  "2024-10-07",
]);
const TOOL_OUTPUT_LIMIT_CHARS = 250_000;
const DEFAULT_SHEET_MAX_CHARS = 50_000;
const MAX_SHEET_CHARS = 200_000;
const OFFICIAL_DOC_DOMAINS = [
  "feishu.cn",
  "larksuite.com",
  "larkoffice.com",
  "doubao.com",
];
const CELL_INFO_CATEGORIES = new Set([
  "value",
  "formula",
  "style",
  "comment",
  "data_validation",
  "conditional_format",
  "truncation",
]);

const existing = [
  {
    name: "get_feishu_bridge_status",
    title: "Check Feishu bridge status",
    description:
      "Check whether the pinned official lark-cli is available and whether a local user or bot identity is configured. This is local-only unless a later API tool is called.",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
    annotations: readOnlyAnnotations(),
  },
  {
    name: "inspect_feishu_resource",
    title: "Inspect a Feishu resource",
    description:
      "Resolve an official Feishu/Lark document URL with the configured user identity to its canonical type, title, URL, and token. Wiki URLs are resolved to the underlying resource.",
    inputSchema: {
      type: "object",
      properties: {
        url: {
          type: "string",
          description:
            "Full HTTPS Feishu/Lark document URL, including /wiki/ links.",
        },
      },
      required: ["url"],
      additionalProperties: false,
    },
    annotations: readOnlyAnnotations(),
  },
  {
    name: "get_spreadsheet_info",
    title: "Get spreadsheet structure",
    description:
      "Read workbook metadata with the configured user identity and list all sheets with stable sheet IDs, names, resource types, visibility, and physical row/column counts. Call this before reading sheet cells.",
    inputSchema: {
      type: "object",
      properties: {
        url: {
          type: "string",
          description: "Full HTTPS Feishu/Lark spreadsheet or wiki URL.",
        },
      },
      required: ["url"],
      additionalProperties: false,
    },
    annotations: readOnlyAnnotations(),
  },
  {
    name: "read_spreadsheet_csv",
    title: "Read spreadsheet values",
    description:
      "Read displayed sheet values as the official CLI JSON envelope containing annotated_csv, coordinate mappings, actual_range, and has_more. Prefer a bounded A1 range; long numeric IDs should instead use read_spreadsheet_cells.",
    inputSchema: {
      type: "object",
      properties: {
        url: {
          type: "string",
          description: "Full HTTPS Feishu/Lark spreadsheet or wiki URL.",
        },
        sheet_id: {
          type: "string",
          description:
            "Stable sheet ID from get_spreadsheet_info. Exactly one sheet selector is required.",
        },
        sheet_name: {
          type: "string",
          description:
            "Visible sheet name. Exactly one sheet selector is required.",
        },
        range: {
          type: "string",
          description:
            "Optional A1 range without a sheet prefix, for example A1:F30. Omit to read the used range.",
        },
        max_chars: {
          type: "integer",
          minimum: 1000,
          maximum: 200000,
          default: 50000,
          description:
            "Bound the CLI result size. Follow has_more with another range when truncated.",
        },
        skip_hidden: {
          type: "boolean",
          default: false,
          description: "Skip hidden rows and columns when true.",
        },
      },
      required: ["url"],
      oneOf: [{ required: ["sheet_id"] }, { required: ["sheet_name"] }],
      additionalProperties: false,
    },
    annotations: readOnlyAnnotations(),
  },
  {
    name: "read_spreadsheet_cells",
    title: "Read precise spreadsheet cells",
    description:
      "Read a bounded A1 range with raw values and optional formula, style, comment, validation, or truncation metadata. Use returned row_indices and col_indices instead of inferring coordinates from array indexes.",
    inputSchema: {
      type: "object",
      properties: {
        url: {
          type: "string",
          description: "Full HTTPS Feishu/Lark spreadsheet or wiki URL.",
        },
        sheet_id: {
          type: "string",
          description:
            "Stable sheet ID from get_spreadsheet_info. Exactly one sheet selector is required.",
        },
        sheet_name: {
          type: "string",
          description:
            "Visible sheet name. Exactly one sheet selector is required.",
        },
        range: {
          type: "string",
          description:
            "Required bounded A1 range without a sheet prefix, for example A1:F10.",
        },
        include: {
          type: "array",
          items: {
            type: "string",
            enum: [
              "value",
              "formula",
              "style",
              "comment",
              "data_validation",
              "truncation",
              "conditional_format",
            ],
          },
          uniqueItems: true,
          minItems: 1,
          maxItems: 7,
          default: ["value"],
          description: "Cell information categories to return.",
        },
        max_chars: {
          type: "integer",
          minimum: 1000,
          maximum: 200000,
          default: 50000,
          description: "Bound the CLI result size.",
        },
        skip_hidden: {
          type: "boolean",
          default: false,
          description: "Skip hidden rows and columns when true.",
        },
      },
      required: ["url", "range"],
      oneOf: [{ required: ["sheet_id"] }, { required: ["sheet_name"] }],
      additionalProperties: false,
    },
    annotations: readOnlyAnnotations(),
  },
  {
    name: "read_document",
    title: "Read a Feishu document",
    description:
      "Read all or a bounded portion of a Feishu/Lark document. Supports wiki URLs, outlines, sections, ranges, and keyword search. Use the smallest scope that satisfies the request.",
    inputSchema: {
      type: "object",
      properties: {
        url: {
          type: "string",
          description:
            "Full HTTPS /docx/ or /wiki/ URL, optionally with a share anchor.",
        },
        doc_format: {
          type: "string",
          enum: ["xml", "markdown", "im-markdown"],
          default: "markdown",
        },
        detail: {
          type: "string",
          enum: ["simple", "with-ids", "full"],
          default: "simple",
        },
        scope: {
          type: "string",
          enum: ["outline", "range", "keyword", "section"],
          description: "Omit only when the whole document is required.",
        },
        keyword: {
          type: "string",
          description:
            "Keyword or RE2 expression; required for keyword scope. Use | for OR.",
        },
        start_block_id: {
          type: "string",
          description: "Start/anchor block ID for section or range scope.",
        },
        end_block_id: {
          type: "string",
          description:
            "End block ID for range scope; -1 means through the end.",
        },
        context_before: {
          type: "integer",
          minimum: 0,
          maximum: 20,
          default: 0,
        },
        context_after: {
          type: "integer",
          minimum: 0,
          maximum: 20,
          default: 0,
        },
        max_depth: {
          type: "integer",
          minimum: -1,
          maximum: 20,
          description:
            "Outline heading depth or subtree depth; -1 means unlimited.",
        },
      },
      required: ["url"],
      additionalProperties: false,
    },
    annotations: readOnlyAnnotations(),
  },
];

for (const item of existing) {
  item.inputSchema.properties.profile = {
    type: "string",
    description: "Optional explicit named profile.",
  };
  if (item.name === "get_feishu_bridge_status") {
    item.inputSchema.properties.verify = {
      type: "boolean",
      default: false,
      description: "Verify online, never starts a login.",
    };
    item.description =
      "Check CLI, user/bot login, renewal, expiry and personal message-send scopes. Local unless verify=true. Recipient access and delivery are not tested. Compare auth scopes for app grants.";
  }
}
export const TOOL_DEFINITIONS = [...existing, ...tools];

function readOnlyAnnotations() {
  return {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: true,
  };
}

class ValidationError extends Error {
  constructor(message) {
    super(message);
    this.name = "ValidationError";
  }
}

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function rejectUnknownArguments(args, allowed) {
  for (const key of Object.keys(args)) {
    if (!allowed.has(key)) {
      throw new ValidationError(`Unsupported argument: ${key}`);
    }
  }
}

function requirePlainArguments(value) {
  if (value === undefined) return {};
  if (!isPlainObject(value)) {
    throw new ValidationError("Tool arguments must be a JSON object.");
  }
  return value;
}

export function validateOfficialUrl(value) {
  if (typeof value !== "string" || value.trim() === "") {
    throw new ValidationError("url must be a non-empty string.");
  }
  const candidate = value.trim();
  if (candidate.length > 4096 || /[\u0000-\u001F\u007F]/u.test(candidate)) {
    throw new ValidationError(
      "url is too long or contains control characters.",
    );
  }

  let parsed;
  try {
    parsed = new URL(candidate);
  } catch {
    throw new ValidationError("url must be a valid absolute HTTPS URL.");
  }

  const hostname = parsed.hostname.toLowerCase();
  const officialHost = OFFICIAL_DOC_DOMAINS.some(
    (domain) => hostname === domain || hostname.endsWith(`.${domain}`),
  );
  if (
    parsed.protocol !== "https:" ||
    parsed.username !== "" ||
    parsed.password !== "" ||
    parsed.port !== "" ||
    !officialHost
  ) {
    throw new ValidationError(
      "url must use HTTPS on an official Feishu/Lark document domain with no credentials or custom port.",
    );
  }
  return candidate;
}

function validateText(
  value,
  label,
  { maxLength = 256, allowMinusOne = false } = {},
) {
  if (typeof value !== "string" || value.trim() === "") {
    throw new ValidationError(`${label} must be a non-empty string.`);
  }
  const candidate = value.trim();
  if (
    candidate.length > maxLength ||
    /[\u0000-\u001F\u007F]/u.test(candidate) ||
    (!allowMinusOne && candidate === "-1")
  ) {
    throw new ValidationError(`${label} is invalid.`);
  }
  return candidate;
}

export function validateA1Range(value, { required = true } = {}) {
  if (value === undefined || value === null || value === "") {
    if (!required) return undefined;
    throw new ValidationError("range is required.");
  }
  if (typeof value !== "string") {
    throw new ValidationError("range must be a string.");
  }
  const candidate = value.trim().toUpperCase();
  const cell = "[A-Z]{1,4}[1-9][0-9]*";
  const columnSpan = "[A-Z]{1,4}:[A-Z]{1,4}";
  const rowSpan = "[1-9][0-9]*:[1-9][0-9]*";
  const pattern = new RegExp(
    `^(?:${cell}(?::${cell})?|${columnSpan}|${rowSpan})$`,
  );
  if (candidate.length > 64 || !pattern.test(candidate)) {
    throw new ValidationError(
      "range must be an A1 range without a sheet prefix, such as A1, A1:F30, A:C, or 1:20.",
    );
  }
  return candidate;
}

function validateInteger(value, label, { min, max, defaultValue } = {}) {
  if (value === undefined) return defaultValue;
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new ValidationError(
      `${label} must be an integer from ${min} to ${max}.`,
    );
  }
  return value;
}

function validateBoolean(value, label, defaultValue = false) {
  if (value === undefined) return defaultValue;
  if (typeof value !== "boolean") {
    throw new ValidationError(`${label} must be a boolean.`);
  }
  return value;
}

function appendSheetSelector(argv, args) {
  const hasId = args.sheet_id !== undefined;
  const hasName = args.sheet_name !== undefined;
  if (hasId === hasName) {
    throw new ValidationError("Provide exactly one of sheet_id or sheet_name.");
  }
  if (hasId) {
    const sheetId = validateText(args.sheet_id, "sheet_id", { maxLength: 128 });
    if (!/^[A-Za-z0-9_-]+$/u.test(sheetId)) {
      throw new ValidationError("sheet_id contains unsupported characters.");
    }
    argv.push("--sheet-id", sheetId);
  } else {
    argv.push(
      "--sheet-name",
      validateText(args.sheet_name, "sheet_name", { maxLength: 256 }),
    );
  }
}

function appendOutputControls(argv, args) {
  const maxChars = validateInteger(args.max_chars, "max_chars", {
    min: 1000,
    max: MAX_SHEET_CHARS,
    defaultValue: DEFAULT_SHEET_MAX_CHARS,
  });
  argv.push("--max-chars", String(maxChars));
  if (validateBoolean(args.skip_hidden, "skip_hidden")) {
    argv.push("--skip-hidden");
  }
  argv.push("--format", "json");
}

export function buildCliInvocation(toolName, rawArguments) {
  const args = requirePlainArguments(rawArguments);

  switch (toolName) {
    case "inspect_feishu_resource": {
      rejectUnknownArguments(args, new Set(["url"]));
      return [
        "drive",
        "+inspect",
        "--url",
        validateOfficialUrl(args.url),
        "--as",
        "user",
        "--format",
        "json",
      ];
    }
    case "get_spreadsheet_info": {
      rejectUnknownArguments(args, new Set(["url"]));
      return [
        "sheets",
        "+workbook-info",
        "--url",
        validateOfficialUrl(args.url),
        "--as",
        "user",
        "--format",
        "json",
      ];
    }
    case "read_spreadsheet_csv": {
      rejectUnknownArguments(
        args,
        new Set([
          "url",
          "sheet_id",
          "sheet_name",
          "range",
          "max_chars",
          "skip_hidden",
        ]),
      );
      const argv = [
        "sheets",
        "+csv-get",
        "--url",
        validateOfficialUrl(args.url),
      ];
      appendSheetSelector(argv, args);
      const range = validateA1Range(args.range, { required: false });
      if (range) argv.push("--range", range);
      argv.push("--as", "user");
      appendOutputControls(argv, args);
      return argv;
    }
    case "read_spreadsheet_cells": {
      rejectUnknownArguments(
        args,
        new Set([
          "url",
          "sheet_id",
          "sheet_name",
          "range",
          "include",
          "max_chars",
          "skip_hidden",
        ]),
      );
      const argv = [
        "sheets",
        "+cells-get",
        "--url",
        validateOfficialUrl(args.url),
      ];
      appendSheetSelector(argv, args);
      argv.push("--range", validateA1Range(args.range));
      const include = args.include === undefined ? ["value"] : args.include;
      if (
        !Array.isArray(include) ||
        include.length < 1 ||
        include.length > CELL_INFO_CATEGORIES.size
      ) {
        throw new ValidationError(
          "include must be a non-empty array of supported categories.",
        );
      }
      const uniqueInclude = [...new Set(include)];
      if (
        uniqueInclude.length !== include.length ||
        uniqueInclude.some(
          (item) => typeof item !== "string" || !CELL_INFO_CATEGORIES.has(item),
        )
      ) {
        throw new ValidationError(
          "include contains duplicate or unsupported categories.",
        );
      }
      argv.push("--include", uniqueInclude.join(","));
      argv.push("--as", "user");
      appendOutputControls(argv, args);
      return argv;
    }
    case "read_document": {
      rejectUnknownArguments(
        args,
        new Set([
          "url",
          "doc_format",
          "detail",
          "scope",
          "keyword",
          "start_block_id",
          "end_block_id",
          "context_before",
          "context_after",
          "max_depth",
        ]),
      );
      const docFormat = args.doc_format ?? "markdown";
      const detail = args.detail ?? "simple";
      if (!["xml", "markdown", "im-markdown"].includes(docFormat)) {
        throw new ValidationError(
          "doc_format must be xml, markdown, or im-markdown.",
        );
      }
      if (!["simple", "with-ids", "full"].includes(detail)) {
        throw new ValidationError("detail must be simple, with-ids, or full.");
      }
      const argv = [
        "docs",
        "+fetch",
        "--doc",
        validateOfficialUrl(args.url),
        "--doc-format",
        docFormat,
        "--detail",
        detail,
      ];
      const scope = args.scope;
      if (
        scope !== undefined &&
        !["outline", "range", "keyword", "section"].includes(scope)
      ) {
        throw new ValidationError(
          "scope must be outline, range, keyword, or section.",
        );
      }
      if (scope) argv.push("--scope", scope);

      const keyword =
        args.keyword === undefined
          ? undefined
          : validateText(args.keyword, "keyword", { maxLength: 1000 });
      const startBlockId =
        args.start_block_id === undefined
          ? undefined
          : validateText(args.start_block_id, "start_block_id", {
              maxLength: 256,
            });
      const endBlockId =
        args.end_block_id === undefined
          ? undefined
          : validateText(args.end_block_id, "end_block_id", {
              maxLength: 256,
              allowMinusOne: true,
            });

      if (scope === "keyword" && keyword === undefined) {
        throw new ValidationError("keyword is required when scope is keyword.");
      }
      if (scope === "section" && startBlockId === undefined) {
        throw new ValidationError(
          "start_block_id is required when scope is section.",
        );
      }
      if (
        scope === "range" &&
        startBlockId === undefined &&
        endBlockId === undefined
      ) {
        throw new ValidationError(
          "start_block_id or end_block_id is required when scope is range.",
        );
      }
      if (!scope && (keyword || startBlockId || endBlockId)) {
        throw new ValidationError("Set scope when using keyword or block IDs.");
      }
      if (keyword && scope !== "keyword") {
        throw new ValidationError(
          "keyword can only be used with keyword scope.",
        );
      }
      if (startBlockId) argv.push("--start-block-id", startBlockId);
      if (endBlockId) argv.push("--end-block-id", endBlockId);

      const contextBefore = validateInteger(
        args.context_before,
        "context_before",
        {
          min: 0,
          max: 20,
          defaultValue: 0,
        },
      );
      const contextAfter = validateInteger(
        args.context_after,
        "context_after",
        {
          min: 0,
          max: 20,
          defaultValue: 0,
        },
      );
      if (
        (contextBefore || contextAfter) &&
        !["keyword", "range", "section"].includes(scope)
      ) {
        throw new ValidationError(
          "context_before/context_after require keyword, range, or section scope.",
        );
      }
      if (contextBefore) argv.push("--context-before", String(contextBefore));
      if (contextAfter) argv.push("--context-after", String(contextAfter));

      if (args.max_depth !== undefined) {
        const maxDepth = validateInteger(args.max_depth, "max_depth", {
          min: -1,
          max: 20,
        });
        if (!scope) throw new ValidationError("max_depth requires a scope.");
        argv.push("--max-depth", String(maxDepth));
      }
      argv.push("--as", "user", "--format", "json");
      return argv;
    }
    default:
      throw new ValidationError(`Unknown tool: ${toolName}`);
  }
}

export async function callTool(toolName, rawArguments, dependencies = {}) {
  const run = dependencies.run || runCli;
  const active =
    dependencies.workspace ||
    (dependencies.run ? workspace({ invoke: run }) : backend);
  try {
    const a = requirePlainArguments(rawArguments);
    let value;
    if (existing.slice(1).some((x) => x.name === toolName)) {
      const { profile, ...args } = a;
      const argv = [
        ...profileArgs(profile),
        ...buildCliInvocation(toolName, args),
      ];
      const load = async cwd => {
        const output = await run(argv, cwd ? { cwd } : undefined);
        const response = redact(parse(output.stdout));
        if (response?.ok === false)
          throw new Problem("CLI_ERROR", "Read failed", { detail: response.error });
        return { response };
      };
      // Some HTML blocks create doc-fetch-resources even for an ordinary fetch.
      const result = toolName === "read_document" ? await staged([], load) : await load();
      value = result.response;
      if (result.local_files) {
        value = value && typeof value === "object" && !Array.isArray(value)
          ? { ...value, local_files: result.local_files } : { result: value, local_files: result.local_files };
      }
    } else value = await active.call(toolName, a);
    const image = ["connect_feishu", "get_feishu_connection"].includes(toolName)
      ? value?._image
      : undefined;
    if (image) delete value._image;
    const text = typeof value === "string" ? value : JSON.stringify(value);
    if (text.length > TOOL_OUTPUT_LIMIT_CHARS) {
      if (value?.mutation?.submitted)
        throw new Problem(
          "MUTATION_OUTCOME_UNKNOWN",
          "Receipt too large. Verify target before any retry.",
        );
      throw new Problem(
        "OUTPUT_LIMIT",
        "Use a smaller page, range or section. No partial JSON returned.",
      );
    }
    return {
      isError: false,
      content: [
        { type: "text", text: text || "(no output)" },
        ...(image ? [image] : []),
      ],
    };
  } catch (e) {
    const error =
      e instanceof ValidationError
        ? { code: "INVALID_ARGUMENT", message: e.message }
        : failure(e, rawArguments?.identity);
    return {
      isError: true,
      content: [{ type: "text", text: JSON.stringify({ error }) }],
    };
  }
}

function jsonRpcError(id, code, message) {
  return {
    jsonrpc: "2.0",
    id: id ?? null,
    error: { code, message },
  };
}

export async function handleMessage(message, dependencies = {}) {
  if (
    !isPlainObject(message) ||
    message.jsonrpc !== "2.0" ||
    typeof message.method !== "string"
  ) {
    return jsonRpcError(message?.id, -32600, "Invalid Request");
  }

  const isNotification = message.id === undefined;
  if (isNotification) {
    if (
      message.method === "notifications/initialized" ||
      message.method === "notifications/cancelled"
    ) {
      return null;
    }
    return null;
  }

  switch (message.method) {
    case "initialize": {
      const requestedVersion = message.params?.protocolVersion;
      const protocolVersion = SUPPORTED_PROTOCOL_VERSIONS.has(requestedVersion)
        ? requestedVersion
        : DEFAULT_PROTOCOL_VERSION;
      return {
        jsonrpc: "2.0",
        id: message.id,
        result: {
          protocolVersion,
          capabilities: {
            tools: { listChanged: false },
          },
          serverInfo: {
            name: SERVER_NAME,
            version: SERVER_VERSION,
          },
          instructions:
            "For ordinary reads use the plugin Skills and node scripts/setup.mjs cli with explicit --as. MCP handles connection, files, writes, events, raw API and fallback reads. Discover only unknown commands. Keep identity, verify writes, never replay uncertain results.",
        },
      };
    }
    case "ping":
      return { jsonrpc: "2.0", id: message.id, result: {} };
    case "tools/list":
      return {
        jsonrpc: "2.0",
        id: message.id,
        result: { tools: TOOL_DEFINITIONS },
      };
    case "tools/call": {
      if (
        !isPlainObject(message.params) ||
        typeof message.params.name !== "string"
      ) {
        return jsonRpcError(
          message.id,
          -32602,
          "Invalid tools/call parameters",
        );
      }
      const result = await callTool(
        message.params.name,
        message.params.arguments,
        dependencies,
      );
      return { jsonrpc: "2.0", id: message.id, result };
    }
    default:
      return jsonRpcError(message.id, -32601, "Method not found");
  }
}

export function startServer({
  input = process.stdin,
  output = process.stdout,
  diagnostic = process.stderr,
} = {}) {
  const lines = createInterface({ input, crlfDelay: Infinity });
  let queue = Promise.resolve();

  lines.on("line", (line) => {
    if (line.trim() === "") return;
    if (Buffer.byteLength(line) > 2500000) {
      output.write(
        JSON.stringify(jsonRpcError(null, -32600, "Request too large")) + "\n",
      );
      return;
    }
    queue = queue
      .then(async () => {
        let message;
        try {
          message = JSON.parse(line);
        } catch {
          output.write(
            `${JSON.stringify(jsonRpcError(null, -32700, "Parse error"))}\n`,
          );
          return;
        }
        const response = await handleMessage(message);
        if (response !== null) output.write(`${JSON.stringify(response)}\n`);
      })
      .catch((error) => {
        diagnostic.write("Feishu MCP error\n");
        output.write(
          `${JSON.stringify(jsonRpcError(null, -32603, "Internal error"))}\n`,
        );
      });
  });

  lines.on("close", () => queue.finally(() => backend.close()));
  input.on("error", (error) => {
    diagnostic.write("Feishu MCP error\n");
  });
}

const currentFile = fileURLToPath(import.meta.url);
const invokedFile = process.argv[1] ? path.resolve(process.argv[1]) : "";
if (currentFile === invokedFile) {
  startServer();
}
