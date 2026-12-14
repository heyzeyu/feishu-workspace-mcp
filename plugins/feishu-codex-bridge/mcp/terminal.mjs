import { mkdtemp, writeFile, realpath, rm, stat } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import os from "node:os";
import { byName } from "./catalog.mjs";
import { profileArgs, runProcess, ensure, check, only } from "./runtime.mjs";
import { relative, under } from "./files.mjs";
const APP_INPUTS = {
  "apps +env-set": "value",
  "profile add": "app-secret-stdin",
  "config tenant-access-token set": "stdin",
};
export function terminalPlan(a) {
  only(a, [
    "command",
    "project",
    "profile",
    "positionals",
    "parameters",
    "dry_run",
    "confirmed",
  ]);
  const c = byName(a.command),
    p = a.parameters ?? {},
    pos = a.positionals ?? [];
  check(
    c.mode === "local" && Array.isArray(pos),
    "Use this entry only for private terminal workflows",
  );
  const name = c.name;
  only(
    p,
    Object.keys(c.flags).filter(
      (n) =>
        ![
          "value",
          "project-path",
          "app-secret-stdin",
          "jq",
          "format",
          "json",
          "as",
          "dry-run",
          "yes",
        ].includes(n),
    ),
  );
  if (name === "config set")
    check(
      pos.length === 2 &&
        pos[0] === "dpop" &&
        ["required", "preferred", "disabled"].includes(pos[1]),
      "Use dpop and a documented policy",
    );
  else if (name === "config strict-mode" || name === "config risk-control")
    check(
      pos.length === 0 ||
        (pos.length === 1 &&
          (name === "config strict-mode"
            ? ["bot", "user", "off"]
            : ["on", "off", "default"]
          ).includes(pos[0])),
      "Unknown policy",
    );
  else check(!pos.length, "No positionals");
  const argv = [...profileArgs(a.profile), ...name.split(" "), ...pos];
  if (c.type === "shortcut") argv.push("--as=user");
  if (name === "apps +env-pull") {
    relative(a.project);
    argv.push("--project-path=.");
  } else check(!a.project, "Project only for env-pull");
  const ask = APP_INPUTS[name];
  for (const [k, f] of Object.entries(c.flags)) {
    if (f.required && k !== ask) check(Object.hasOwn(p, k), "Missing --" + k);
  }
  for (const [k, v] of Object.entries(p)) {
    const f = c.flags[k];
    for (const s of f.kind === "stringArray" && Array.isArray(v) ? v : [v]) {
      const x =
        typeof s === "object" && s !== null && k === "scope"
          ? JSON.stringify(s)
          : s;
      check(
        f.kind === "bool"
          ? typeof x === "boolean"
          : typeof x === "string" &&
              x.length <= 3000 &&
              !/[\0-\x1f\x7f]/.test(x) &&
              (!x.startsWith("@") ||
                (k === "name" && /^@[\w.-]+\/[\w.-]+$/.test(x))),
        "Use a non-secret literal value",
      );
      argv.push("--" + k + "=" + x);
    }
  }
  if (ask === "app-secret-stdin") argv.push("--app-secret-stdin");
  if (
    (c.risk === "high-risk-write" && c.flags.yes) ||
    (name === "apps +env-set" && p.environment === "online")
  )
    argv.push("--yes");
  return { argv, ask, project: a.project };
}
function quote(s) {
  return "'" + s.replaceAll("'", "'\\''") + "'";
}
export async function launchTerminal(a, open = runProcess) {
  const plan = terminalPlan(a);
  if (a.dry_run !== false)
    return {
      preview: "local_only",
      submitted: false,
      command: a.command,
      argv: plan.argv,
      private_input: plan.ask,
      project: a.project,
    };
  check(
    a.confirmed === true,
    "Local workflow requires precise confirmation",
    "CONFIRMATION_REQUIRED",
  );
  const cli = await ensure();
  let cwd;
  if (plan.project) {
    const base = await realpath(
      process.env.FEISHU_BRIDGE_PROJECTS_DIR || under(),
    );
    cwd = path.join(base, relative(plan.project));
    check(
      (await stat(cwd)).isDirectory() && (await realpath(cwd)) === cwd,
      "Invalid project directory",
    );
  }
  const payload = Buffer.from(
    JSON.stringify({ a, cli, cwd, expires: Date.now() + 300000 }),
  ).toString("base64url");
  const entry = fileURLToPath(
    new URL("../scripts/terminal.mjs", import.meta.url),
  );
  if (process.platform === "darwin") {
    const dir = await mkdtemp(path.join(os.tmpdir(), "Feishu-"));
    const file = path.join(dir, "Feishu.command");
    // The shell command consists solely of fixed local paths and a base64url envelope; never accept shell syntax.
    const cleanup = () =>
      rm(dir, { recursive: true, force: true }).catch(() => {});
    try {
      await writeFile(
        file,
        '#!/bin/sh\n/bin/rm -f "$0"\nexec ' +
          quote(process.execPath) +
          " " +
          quote(entry) +
          " " +
          payload +
          "\n",
        { mode: 0o700, flag: "wx" },
      );
      await open("/usr/bin/open", ["-a", "Terminal", file], {
        hide: true,
        timeoutMs: 5000,
      });
      setTimeout(cleanup, 300000).unref();
    } catch (e) {
      await cleanup();
      throw e;
    }
  } else if (process.platform === "linux") {
    const { spawn } = await import("node:child_process");
    await new Promise((resolve, reject) => {
      const child = spawn(
        "x-terminal-emulator",
        ["-e", process.execPath, entry, payload],
        { detached: true, stdio: "ignore" },
      );
      child.once("error", reject);
      child.once("spawn", () => {
        child.unref();
        resolve();
      });
    });
  } else if (process.platform === "win32") {
    await open("wt.exe", ["new-tab", process.execPath, entry, payload], {
      hide: true,
      timeoutMs: 6000,
    });
  } else check(false, "Run the local CLI wrapper in a supported terminal");
  return {
    command: a.command,
    terminal_requested: true,
    submitted: false,
    next: "Review and confirm locally. Output stays in the terminal. Verify completion separately.",
  };
}
