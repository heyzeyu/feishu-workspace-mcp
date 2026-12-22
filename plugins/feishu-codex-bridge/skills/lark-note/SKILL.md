---
name: lark-note
description: "仅当用户或上游配置显式指定 lark-note 时使用，相关请求统一交由 lark-meeting 技能处理。"
metadata:
  requires:
    bins: ["node"]
    skills: ["lark-meeting"]
---

> **Codex 插件适配**　普通查询把本文和引用里的 `lark-cli` 换成 `node "<插件根>/scripts/setup.mjs" cli`，插件根是本文件目录的上两级。命令后显式传 `--as user` 或 `--as bot`，多账号固定 `--profile`。已知用法直接执行，不确定时查该命令的 `--help`。不要使用全局 CLI。
>
> 登录、写入、发送、审批、下载上传、事件、敏感操作、原始 API 或 `MCP_REQUIRED` 请按[飞书入口](../feishu-codex-bridge/SKILL.md)走 MCP。示例中的写命令和脚本只作参数参考，禁止自行追加 `--yes`、切换身份或重放结果未知的写入。

# Compatibility entry

本技能只用于兼容旧名称，不直接处理业务。

**MUST 完整读取 [`../lark-meeting/SKILL.md`](../lark-meeting/SKILL.md)，并按照其中的路由和行动指南执行。**
