// Private foreground workflow. No credential or output travels through the MCP server.
import { terminalPlan } from "../mcp/terminal.mjs";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";
import { check, VERSION, runProcess, env } from "../mcp/runtime.mjs";
import { copyFile, mkdir } from "node:fs/promises";
import path from "node:path";
const { stdin, stdout } = process;
async function prompt(label, privateInput = false) {
  const silent = new Writable({
    write(_chunk, _enc, done) {
      done();
    },
  });
  const rl = createInterface({
    input: stdin,
    output: privateInput ? silent : stdout,
    terminal: true,
  });
  try {
    stdout.write(label);
    return await rl.question("");
  } finally {
    rl.close();
    if (privateInput) stdout.write("\n");
  }
}
async function main() {
  check(stdin.isTTY && stdout.isTTY, "Use an interactive terminal.");
  const { a, cli, cwd, expires } = JSON.parse(
    Buffer.from(process.argv[2], "base64url").toString(),
  );
  const { argv, ask } = terminalPlan(a);
  check(
    a.confirmed === true && a.dry_run === false && Date.now() < expires,
    "Expired task",
  );
  check(
    (await runProcess(cli, ["--version"])).stdout ===
      "lark-cli version " + VERSION,
    "Unexpected CLI",
  );
  console.log("飞书本机操作", JSON.stringify(argv), cwd || "");
  if (a.command === "update" && !a.parameters?.check)
    console.log(
      "更新独立副本及官方 CLI 管理的技能，插件本身仍固定在已验证版本。",
    );
  if (a.command === "config keychain-downgrade")
    console.log("此操作降低本地凭据保护等级，改为文件存储。");
  if ((await prompt("请查看完整命令。输入 YES 执行，其他输入取消  ")) !== "YES")
    return;
  check(Date.now() < expires, "Expired task");
  let exe = cli;
  if (a.command === "update" && !a.parameters?.check) {
    const dir = path.join(path.dirname(cli), "standalone");
    await mkdir(dir, { recursive: true, mode: 0o700 });
    exe = path.join(dir, path.basename(cli));
    await copyFile(cli, exe);
  }
  let secret;
  if (ask) {
    secret = await prompt(
      ask === "value"
        ? "请输入配置值（将作为官方 CLI 参数传入）  "
        : "请在本机输入凭据（不回显）  ",
      true,
    );
    check(secret && !/[\r\n\0]/.test(secret), "Empty input");
    if (ask === "value") argv.push("--value=" + secret);
  }
  const feed = ask && ask !== "value";
  await new Promise((resolve, reject) => {
    const child = spawn(exe, argv, {
      shell: false,
      cwd,
      env: env(),
      stdio: [feed ? "pipe" : "inherit", "inherit", "inherit"],
    });
    child.once("error", reject);
    child.once("close", (code) => {
      console.log("CLI 结束，退出码", code);
      process.exitCode = code ?? 1;
      resolve();
    });
    if (feed) {
      child.stdin.on("error", () => {});
      child.stdin.end(secret + "\n");
    }
  });
}
main().catch(() => {
  console.error("未完成，请确认会话有效且 CLI 可用。");
  process.exitCode = 1;
});
