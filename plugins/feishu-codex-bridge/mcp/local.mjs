import { realpath, readdir, stat, lstat } from "node:fs/promises";
import path from "node:path";
import { under, relative } from "./files.mjs";
import { byName } from "./catalog.mjs";
import {
  check,
  only,
  parse,
  redact,
  Problem,
  profileArgs,
  failure,
} from "./runtime.mjs";

// Persistent local project operations must never run in a throw-away upload folder.
async function checkTree(root, drive, depth = 0, budget = { n: 0 }) {
  check(depth < 40, "Directory nesting too deep");
  for (const e of await readdir(root, { withFileTypes: true })) {
    check(
      ++budget.n <= 30000,
      "Large project. Use the native terminal entry point.",
    );
    check(
      !e.isSymbolicLink() && (e.isDirectory() || e.isFile()),
      "Project cannot contain links or devices",
    );
    if (drive)
      check(
        !/^(?:\.git|\.ssh|\.aws|\.env(?:\..*)?|\.npmrc|\.lark-cli|.*\.(?:pem|key|p12))$/i.test(
          e.name,
        ),
        "Use a dedicated sync folder without credentials or repositories",
      );
    if (e.isDirectory())
      await checkTree(path.join(root, e.name), drive, depth + 1, budget);
  }
}
function localValue(x) {
  check(
    typeof x === "string" &&
      x.length > 0 &&
      x.length <= 512 &&
      !/[\x00-\x1f]/.test(x) &&
      !x.startsWith("@"),
    "Expected literal local option",
  );
  return x;
}
export async function localOperation(a, invoke) {
  only(a, [
    "command",
    "profile",
    "project",
    "parameters",
    "positionals",
    "identity",
    "confirmed",
    "dry_run",
    "native_preview",
  ]);
  const c = byName(a.command),
    p = a.parameters ?? {},
    pos = a.positionals ?? [],
    dry = a.dry_run ?? true;
  const project = c.mode === "project";
  check(
    project || c.mode === "management",
    "Not a project or management command",
  );
  check(
    typeof dry === "boolean" && Array.isArray(pos),
    "Invalid operation options",
  );
  check(
    !a.native_preview || (dry && c.flags["dry-run"]),
    "Preview this command locally instead",
  );
  const argv = [...profileArgs(a.profile), ...c.name.split(" ")];
  const n = c.name;
  if (project) {
    check(c.identities.includes(a.identity), "Select supported identity");
    relative(a.project);
    check(!pos.length, "No positionals");
    argv.push("--as=" + a.identity, "--format=json");
  } else {
    check(
      !a.identity && !a.project,
      "No project or identity for profile and local commands",
    );
    const counts = {
      "config default-as": [0, 1],
      "profile use": [1],
      "profile rename": [2],
      "profile remove": [1],
    };
    check(
      (counts[n] || [0]).includes(pos.length),
      "Unexpected number of positionals",
    );
    if (n === "config default-as" && pos.length)
      check(
        ["auto", "user", "bot"].includes(pos[0]),
        "Invalid default identity",
      );
    for (const arg of pos) {
      profileArgs(arg);
      check(typeof arg === "string", "Expected profile name");
      argv.push(arg);
    }
    if (c.flags.json) argv.push("--json");
  }
  const blocked = [
    "yes",
    "format",
    "as",
    "dry-run",
    "jq",
    "json",
    "all",
    "force",
    "app-id-stdin",
    "app-secret-stdin",
  ];
  only(
    p,
    Object.keys(c.flags).filter((k) => !blocked.includes(k)),
  );
  for (const [k, s] of Object.entries(c.flags))
    if (s.required) check(Object.hasOwn(p, k), "Missing --" + k);
  for (const [k, v] of Object.entries(p)) {
    if (c.flags[k].kind === "bool")
      check(typeof v === "boolean", "Expected boolean");
    else if (
      k === "name" &&
      typeof v === "string" &&
      /^@[\w.-]+\/[\w.-]+$/.test(v)
    ) {
    } else localValue(v);
    if (["dir", "source-path", "local-dir", "project-path"].includes(k))
      relative(v);
    if (k === "name" || k === "version")
      check(
        !v.includes("..") && !/[\\:]/.test(v) && !v.startsWith("/"),
        "Use an official plugin identifier",
      );
    argv.push("--" + k + "=" + v);
  }
  if (n === "apps +init")
    check(
      p.dir && !p["source-path"],
      "Use a new relative dir. For merging existing sources use the terminal workflow.",
    );
  if (n === "apps +plugin-install" || n === "apps +plugin-uninstall")
    check(
      /^(@[\w.-]+\/)?[\w.-]+$/.test(p.name || ""),
      "Choose a single plugin",
    );
  const header = {
    command: n,
    project: a.project,
    parameters: p,
    positionals: pos,
    profile: a.profile,
    dry_run: dry,
  };
  if (dry && !a.native_preview)
    return { ...header, submitted: false, preview: "local_only" };
  if (!dry)
    check(
      a.confirmed === true,
      "Confirm the precise project or account operation.",
      "CONFIRMATION_REQUIRED",
    );
  if (dry) argv.push("--dry-run");
  else if (p["delete-remote"] || p["delete-local"]) argv.push("--yes");
  let cwd;
  if (project) {
    const root = await realpath(
      process.env.FEISHU_BRIDGE_PROJECTS_DIR || under(),
    );
    cwd = path.join(root, relative(a.project));
    check(
      (await realpath(cwd)) === cwd && (await stat(cwd)).isDirectory(),
      "Use a real project directory",
    );
    await checkTree(cwd, c.domain === "drive");
    if (c.domain === "drive") {
      const dir = path.join(cwd, relative(p["local-dir"]));
      check(
        (await stat(dir)).isDirectory() && (await realpath(dir)) === dir,
        "Use a dedicated subdirectory for Drive",
      );
    } else if (n === "apps +init")
      check(
        await lstat(path.join(cwd, relative(p.dir))).then(
          () => false,
          (e) => e.code === "ENOENT",
        ),
        "Use a new target directory",
      );
  }
  try {
    const result = parse(
      (await invoke(argv, { cwd, timeoutMs: 180000 })).stdout,
    );
    if (result?.ok === false)
      throw new Problem("CLI_ERROR", "CLI rejected local operation");
    return {
      ...header,
      result: redact(result),
      ...(!dry && c.effect === "write"
        ? { mutation: { submitted: true, verification: "read_back_required" } }
        : {}),
    };
  } catch (e) {
    if (!dry && c.effect === "write")
      throw new Problem(
        "MUTATION_OUTCOME_UNKNOWN",
        "Check local and remote state before any retry.",
        { cause: failure(e) },
      );
    throw e;
  }
}
