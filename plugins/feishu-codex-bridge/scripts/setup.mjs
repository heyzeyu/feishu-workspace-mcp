import { ensure, installCLI, VERSION, failure } from "../mcp/runtime.mjs";
import { spawn } from "node:child_process";
const [command, ...args] = process.argv.slice(2);
try {
  if (command === "install") {
    await installCLI(args[0]);
    console.log("Installed and verified official lark-cli " + VERSION);
  } else if (command === "cli" && args.length) {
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
      "Usage: node scripts/setup.mjs install [official-archive] | cli <official arguments>",
    );
  }
} catch (e) {
  console.error(failure(e).message);
  process.exitCode = 1;
}
