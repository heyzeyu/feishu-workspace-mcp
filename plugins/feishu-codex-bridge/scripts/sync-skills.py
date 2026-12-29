"""Import the reviewed skills/ tree of the pinned larksuite/cli release."""
from pathlib import Path
import argparse
import re

ROOT = Path(__file__).resolve().parents[1] / "skills"
ROUTE = """\
> **Codex 插件适配**　普通查询把本文和引用里的 `lark-cli` 换成 `node "<插件根>/scripts/setup.mjs" cli`，插件根是本文件目录的上两级。命令后显式传 `--as user` 或 `--as bot`，多账号固定 `--profile`。已知用法直接执行，不确定时查该命令的 `--help`。不要使用全局 CLI。
>
> 登录、写入、发送、审批、下载上传、事件、敏感操作、原始 API 或 `MCP_REQUIRED` 请按[飞书入口](../feishu-codex-bridge/SKILL.md)走 MCP。示例中的写命令和脚本只作参数参考，禁止自行追加 `--yes`、切换身份或重放结果未知的写入。"""
def adapt(text):
    _, head, body = text.split("---\n", 2)
    head = re.sub(r"(?m)^version:.*\n", "", head)
    head = re.sub(r"(?m)^description:.*$", lambda m: m[0].replace("<", "〈").replace(">", "〉"), head)
    head = re.sub(r'bins: \[\s*"lark-cli"\s*\]', 'bins: ["node"]', head)
    head = head.replace('cliHelp: "lark-cli ', 'cliHelp: "node scripts/setup.mjs cli ').replace('; lark-cli ', '; node scripts/setup.mjs cli ')
    body = body.replace("执行前读对应 reference 或跑 `--help`，别猜 flag 盲调。", "已知命令直接读取。参数不确定时查对应 reference 或该命令 `--help`。")
    return "---\n" + head + "---\n\n" + ROUTE + "\n\n" + body.lstrip("\n")

if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path, help="Official skills directory at version 1.0.102")
    src = parser.parse_args().source.resolve(strict=True)
    if len(list(src.glob("lark-*/SKILL.md"))) != 25:
        raise SystemExit("Check the pinned release and review the skill list.")
    for file in sorted(src.glob("lark-*/**/*")):
        if file.is_symlink() or any(p.startswith(".") for p in file.relative_to(src).parts):
            raise SystemExit("Unexpected upstream symlink or hidden path")
        if not file.is_file():
            continue
        dst = ROOT / file.relative_to(src)
        dst.parent.mkdir(parents=True, exist_ok=True)
        if file.name == "SKILL.md":
            dst.write_text(adapt(file.read_text(encoding="utf-8")), encoding="utf-8")
        elif file.name == "lark-im-threads-messages-list.md":
            dst.write_text(file.read_text(encoding="utf-8").replace("by default, table output", "by default, JSON output"), encoding="utf-8")
        else:
            dst.write_bytes(file.read_bytes())
