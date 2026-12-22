import { ensure, installCLI, VERSION, failure } from "../mcp/runtime.mjs";
import { spawn } from "node:child_process";
const [command, ...args] = process.argv.slice(2);
try {
  if (command === "install") {
    await installCLI(args[0]);
    console.log("Installed and verified official lark-cli " + VERSION);
  } else if (command === "cli" && args.length) {
    const { read } = await import("./read.mjs");
    await read(args);
  } else if (command === "terminal" && args.length && process.stdin.isTTY && process.stdout.isTTY) {
    // Human terminal entry point for local workflows. Never called by MCP.
    const file = await ensure(true);
    const child = spawn(file, args, { stdio: "inherit", shell: false });
    child.on("error", () => {
      process.exitCode = 1;
    });
    child.on("exit", (code) => {
      process.exitCode = code ?? 1;
    });
  } else {
    console.log(
      "Usage: node scripts/setup.mjs install [official-archive] | cli <read command or help>",
    );
  }
} catch (e) {
  console.error(JSON.stringify({ error: e.code === "MCP_REQUIRED" ? { code: e.code, message: e.message } : failure(e) }));
  process.exitCode = 1;
}
