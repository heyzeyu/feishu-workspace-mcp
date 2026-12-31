import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
  mkdtemp,
  readFile,
  writeFile,
  stat,
  mkdir,
  rename,
  rm,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
export const VERSION = "1.0.102";
const assets = {
  "darwin-x64": [
    "lark-cli-1.0.102-darwin-amd64.tar.gz",
    "440860ca07e4fecbe0e236b5b02dd3348156dd8294bf87c8b0b85fbc31fe1382",
  ],
  "darwin-arm64": [
    "lark-cli-1.0.102-darwin-arm64.tar.gz",
    "617b9463383cf9b66ec45f5c9b14c4b5a159481083b7e081cc9e38ce2e5e61e9",
  ],
  "linux-x64": [
    "lark-cli-1.0.102-linux-amd64.tar.gz",
    "4cc1d7b6b9c24421ee6a4e16341928640e3d007251b55437c0070e4d53b3d28a",
  ],
  "linux-arm64": [
    "lark-cli-1.0.102-linux-arm64.tar.gz",
    "09a7b2a0d0bb22ba578203ced14b98eadbbb0a92b7940818f39f585319d64e8b",
  ],
  "linux-riscv64": [
    "lark-cli-1.0.102-linux-riscv64.tar.gz",
    "6431b86aacf3e4edea80a76177967a88b58ada2b5899b0825d6384fda4e54b70",
  ],
  "win32-x64": [
    "lark-cli-1.0.102-windows-amd64.zip",
    "d8a1fcc6ab2e6b082c98d63ffaf9fb109575d8bcbf445475af8965de6efe570e",
  ],
  "win32-arm64": [
    "lark-cli-1.0.102-windows-arm64.zip",
    "55d55a02e0e4797b4c824a67111a54156b962b02923e48f242d214df20e2c5b7",
  ],
};
export const FILE = process.platform === "win32" ? "lark-cli.exe" : "lark-cli";
const home =
  process.platform === "darwin"
    ? path.join(os.homedir(), "Library", "Caches")
    : process.env.LOCALAPPDATA ||
      process.env.XDG_CACHE_HOME ||
      path.join(os.homedir(), ".cache");
export const bin = path.join(
  process.env.FEISHU_BRIDGE_CACHE_DIR || path.join(home, "feishu-codex-bridge"),
  VERSION,
  FILE,
);
export const executable = () => process.env.LARK_CLI_PATH || bin;
export const digest = (x) => createHash("sha256").update(x).digest("hex");
export const isObject = (o) =>
  o !== null && typeof o === "object" && !Array.isArray(o);
export class Problem extends Error {
  constructor(code, message, info = {}) {
    super(message);
    this.code = code;
    this.info = info;
  }
}
export function check(x, message, code = "INVALID_ARGUMENT") {
  if (!x) throw new Problem(code, message);
}
export function only(obj, fields) {
  check(isObject(obj), "Expected a JSON object");
  for (const k of Object.keys(obj))
    check(fields.includes(k), "Unsupported field: " + k);
}
export function redact(v) {
  if (Array.isArray(v)) return v.map(redact);
  if (isObject(v))
    return Object.fromEntries(
      Object.entries(v).map(([k, x]) => [
        k,
        /^(?:(?:access|tenant_access|user_access|app_access|refresh|webhook)[_-]?token|app[_-]?secret|client[_-]?secret|device[_-]?code|authorization|cookie|set-cookie|password|secret|secret[_-]?key|api[_-]?key|private[_-]?key|verification_uri_complete|verification_url|webhook_url)$/i.test(
          k,
        )
          ? "[hidden]"
          : redact(x),
      ]),
    );
  if (typeof v === "string")
    return v
      .replace(/Bearer\s+[^\s"']+/gi, "Bearer [hidden]")
      .replace(
        /((?:access[_-]?token|refresh[_-]?token|app[_-]?secret|client[_-]?secret|device[_-]?code|api[_-]?key|password|authorization|cookie)\b["'\\]*\s*[:=]\s*["'\\]*)([^"'\s,;}\\]+)/gi,
        "$1[hidden]",
      )
      .replace(
        /https:\/\/[^\s"']+\?(?=[^\s"']*(?:user_code|device_code|access_token|refresh_token)=)[^\s"']+/gi,
        "[private link]",
      );
  return v;
}
export function parse(x) {
  try {
    return JSON.parse(x);
  } catch {
    return x;
  }
}
function recovery(e, identity) {
  if (e.code === "NOT_CONFIGURED")
    return { category: "profile", next_tool: "list_feishu_profiles", retry: false,
      next_step: "Check the configured profile alias. An app ID may differ from the profile name. Keep the original account." };
  if (e.code === "MUTATION_OUTCOME_UNKNOWN")
    return { category: "unknown_write", retry: false,
      next_step: "Keep the original profile and identity. Check the target, message history or job receipt before taking further action." };
  if (e.code === "MISSING_SCOPES") {
    if (identity === "user") return { category: "user_scopes", retry: false,
      next_step: "Check this profile's granted user scopes and app grants. Request only the missing user scopes after verifying app grants." };
    if (identity === "bot") return { category: "app_scopes", retry: false,
      next_step: "Check the published app's bot scopes and tenant approval. Personal login cannot grant bot scopes." };
    return { category: "scopes", retry: false, next_step: "Check which identity ran the command and compare missing scopes with app grants." };
  }
  if (e.code === "CLI_ERROR" && (["permission_denied", "forbidden", "no_permission", "resource_forbidden"].includes(e.info?.subtype) ||
      e.info?.api_code === 403 || /no permission|permission denied|forbidden|无权访问|权限不足/i.test(e.message)))
    return { category: "check_resource_access", retry: false,
      next_step: "Check the same identity's file or space sharing and role, then verify app access. A missing scope is not established." };
  return {};
}
export function failure(e, identity) {
  if (e instanceof Problem)
    return redact({
      code: e.code,
      message: e.message,
      ...e.info,
      ...recovery(e, e.info?.identity ?? identity),
      ...(e.code === "CLI_MISSING" ? { next_tool: "connect_feishu" } : {}),
    });
  return {
    code: "LOCAL_ERROR",
    message:
      "Local operation failed. Check the CLI, permissions and file paths.",
  };
}
export function env() {
  const out = {
    ...process.env,
    NO_COLOR: "1",
    TERM: "dumb",
    LARKSUITE_CLI_NO_UPDATE_NOTIFIER: "1",
    LARKSUITE_CLI_NO_SKILLS_NOTIFIER: "1",
  };
  for (const k of Object.keys(out))
    if (/^FEISHU_BRIDGE_SECRET_/.test(k)) delete out[k];
  return out;
}
// lark-cli auth check exits 1 with the predicate result on stdout. Only
// accept an exact partition of the requested scopes, never CLI suggestions.
function scopeCheckError(stdout, requested) {
  const r = parse(stdout);
  if (r?.ok !== false || !Array.isArray(r.missing) || !r.missing.length) return;
  const granted = r.granted ?? [];
  if (!Array.isArray(granted)) return;
  const reported = new Set([...granted, ...r.missing]);
  if (
    reported.size !== granted.length + r.missing.length ||
    reported.size !== requested.length ||
    !requested.every((scope) => reported.has(scope))
  )
    return;
  if (["not_logged_in", "no_token"].includes(r.error) && !granted.length)
    return new Problem("AUTH_REQUIRED", "No personal login for this profile.", {
      identity: "user",
      subtype: r.error,
    });
  if (r.error !== undefined || !Object.hasOwn(r, "granted")) return;
  return new Problem(
    "MISSING_SCOPES",
    "Personal token lacks scopes. Check auth scopes for this profile before requesting user consent.",
    { identity: "user", granted_scopes: granted, missing_scopes: r.missing },
  );
}
export function runProcess(
  exe,
  args,
  {
    cwd,
    timeoutMs = 105000,
    stdin = "",
    signal,
    max = 5 * 1024 * 1024,
    streamMs,
    onStderr,
    hide = false,
    scopeCheck,
  } = {},
) {
  return new Promise((resolve, reject) => {
    const p = spawn(exe, args, {
      cwd,
      windowsHide: true,
      env: env(),
      stdio: "pipe",
      shell: false,
    });
    let problem,
      size = 0,
      ended = false,
      soft = false,
      kill;
    const stdout = [],
      stderr = [];
    const stop = (e) => {
      if (ended) return;
      problem ||= e;
      p.kill("SIGTERM");
      kill ||= setTimeout(() => p.kill("SIGKILL"), 2200);
      kill.unref();
    };
    const abort = () => stop(new Problem("CANCELLED", "Cancelled"));
    const timer = setTimeout(
      () => stop(new Problem("TIMEOUT", "CLI time limit exceeded")),
      timeoutMs,
    );
    const limited =
      streamMs &&
      setTimeout(() => {
        soft = true;
        stop(null);
      }, streamMs);
    if (signal?.aborted) abort();
    else signal?.addEventListener("abort", abort, { once: true });
    p.on("error", () => {
      problem = new Problem(
        "CLI_MISSING",
        "Could not start the pinned CLI or required helper. Use connect_feishu.",
      );
    });
    for (const [s, target] of [
      [p.stdout, stdout],
      [p.stderr, stderr],
    ])
      s.on("data", (buf) => {
        size += buf.length;
        if (size > max) {
          stop(
            new Problem(
              "OUTPUT_LIMIT",
              "Output too large. Reduce the requested range.",
            ),
          );
          return;
        }
        target.push(buf);
        if (onStderr && target === stderr) {
          try {
            onStderr(Buffer.concat(stderr).toString());
          } catch (e) {
            stop(e);
          }
        }
      });
    p.stdin.on("error", () => {});
    p.stdin.end(stdin);
    p.on("close", (exit, sig) => {
      ended = true;
      clearTimeout(kill);
      clearTimeout(timer);
      clearTimeout(limited);
      signal?.removeEventListener("abort", abort);
      if (problem) return reject(problem);
      const out = Buffer.concat(stdout).toString().trim(),
        err = Buffer.concat(stderr).toString().trim();
      if (exit === 0 || (soft && sig === "SIGTERM"))
        return resolve({ stdout: out, stderr: err, limited: soft });
      if (scopeCheck && exit === 1 && !hide && !err) {
        const denied = scopeCheckError(out, scopeCheck);
        if (denied) return reject(denied);
      }
      const envelope = [err, out]
        .map((t) => parse(t.slice(Math.max(0, t.indexOf("{")))))
        .find((t) => isObject(t?.error));
      const detail = envelope?.error ?? {};
      // Typed failures arrive on stderr. Stdout may carry partial results,
      // so never treat its contents as proof of a rejected mutation.
      const apiCode =
        !hide &&
        !out &&
        envelope?.ok === false &&
        !Object.hasOwn(envelope, "data") &&
        Number.isSafeInteger(detail.code)
          ? detail.code
          : undefined;
      const info = {
        exit,
        api_code: apiCode,
        subtype: detail.subtype,
        kind: detail.type,
        missing_scopes: detail.missing_scopes,
        console_url: detail.console_url,
        action: detail.action,
        risk: detail.risk,
      };
      const code =
        exit === 10
          ? "CONFIRMATION_REQUIRED"
          : detail.subtype === "not_configured"
            ? "NOT_CONFIGURED"
            : detail.missing_scopes
              ? "MISSING_SCOPES"
              : "CLI_ERROR";
      if (hide) {
        delete info.console_url;
        delete info.action;
      }
      reject(
        new Problem(
          code,
          hide
            ? "Official authorization command failed. Check app setup, permissions and network."
            : redact(String(detail.message || "CLI failed").slice(0, 1400)),
          redact(info),
        ),
      );
    });
  });
}
export function run(argv, opts) {
  return runProcess(executable(), argv, opts);
}
let checked, preparing;
export async function ensure(install = false) {
  const file = executable(),
    s = await stat(file).catch(() => null);
  if (!s) {
    if (!install || process.env.LARK_CLI_PATH)
      throw new Problem(
        "CLI_MISSING",
        "Run connect_feishu to prepare the CLI or check LARK_CLI_PATH.",
      );
    preparing ||= installCLI().finally(() => {
      preparing = null;
    });
    await preparing;
    return ensure();
  }
  const key = [file, s.size, s.mtimeMs, s.ino].join(":");
  if (key !== checked) {
    const result = await run(["--version"], { timeoutMs: 10000 });
    check(
      result.stdout === "lark-cli version " + VERSION,
      "Expected official lark-cli " + VERSION + ". Check LARK_CLI_PATH.",
      "CLI_VERSION_MISMATCH",
    );
    checked = key;
  }
  return file;
}
export async function installCLI(archive) {
  const asset = assets[process.platform + "-" + process.arch];
  check(
    asset,
    "Unsupported platform. Configure LARK_CLI_PATH for the pinned build.",
  );
  const parent = path.dirname(bin);
  await mkdir(parent, { recursive: true, mode: 0o700 });
  const tmp = await mkdtemp(path.join(parent, ".setup-"));
  try {
    let bytes;
    if (archive) bytes = await readFile(archive);
    else {
      const res = await fetch(
        "https://github.com/larksuite/cli/releases/download/v" +
          VERSION +
          "/" +
          asset[0],
        { signal: AbortSignal.timeout(100000) },
      );
      check(
        res.ok,
        "Could not fetch the official CLI archive",
        "DOWNLOAD_FAILED",
      );
      bytes = Buffer.from(await res.arrayBuffer());
    }
    check(
      digest(bytes) === asset[1],
      "Official archive checksum mismatch",
      "INTEGRITY_FAILURE",
    );
    const packed = path.join(tmp, asset[0]);
    await writeFile(packed, bytes, { mode: 0o600 });
    await runProcess("tar", ["-xf", packed, "-C", tmp, FILE], {
      timeoutMs: 30000,
    });
    const actual = await runProcess(path.join(tmp, FILE), ["--version"], {
      timeoutMs: 10000,
    });
    check(
      actual.stdout === "lark-cli version " + VERSION,
      "Unexpected CLI version",
    );
    await rename(path.join(tmp, FILE), bin);
    checked = null;
    return bin;
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
}
export function profileArgs(profile) {
  if (profile === undefined) return [];
  check(
    typeof profile === "string" &&
      /^[\p{L}\p{N}_][\p{L}\p{N}_.@ -]{0,119}$/u.test(profile),
    "Select an exact profile name from list_feishu_profiles.",
  );
  return ["--profile=" + profile];
}
