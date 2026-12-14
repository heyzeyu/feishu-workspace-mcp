---
name: lark-note
description: "仅当用户或上游配置显式指定 lark-note 时使用，相关请求统一交由 lark-meeting 技能处理。"
metadata:
  requires:
    bins: ["lark-cli"]
    skills: ["lark-meeting"]
---

> Codex 使用本插件的 feishu MCP。操作前先通过 discover_feishu_commands 和 describe_feishu_command 核对命令，按返回的工具执行。登录使用 connect_feishu，按所需权限扫码。需要原生 CLI 时，在该插件目录运行 node scripts/setup.mjs cli 代替下文的 lark-cli，可确保版本一致。


# Compatibility entry

本技能只用于兼容旧名称，不直接处理业务。

**MUST 完整读取 [`../lark-meeting/SKILL.md`](../lark-meeting/SKILL.md)，并按照其中的路由和行动指南执行。**
