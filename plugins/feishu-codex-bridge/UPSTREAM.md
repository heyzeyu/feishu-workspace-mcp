# 上游来源与复现

飞书官方 [larksuite/cli v1.0.101](https://github.com/larksuite/cli/tree/v1.0.101) 的提交为 ed1250820a5838b150a94488a8ecde50a0bdf009。下载包的 SHA-256 来自官方 Release 文件元数据，按平台固定在 mcp/runtime.mjs。CLI 和业务凭据均不随插件分发。

skills/lark-* 来源为上述标签的 skills 目录。维护者用 `python3 scripts/sync-skills.py 上游源码/skills` 重建。适配包括清理元数据、将依赖改为 Node、添加 CLI 与 MCP 分工说明、调整共享规则和话题消息示例的默认格式。上游 MIT 许可见 THIRD_PARTY_LICENSES/larksuite-cli-MIT.txt。插件自身的 feishu-codex-bridge 路由技能独立维护。

将 scripts/export.go 复制到对应标签源代码的临时子目录 exporter/main.go，在上游根目录运行 go run ./exporter，将 stdout 写入 metadata.json。回到本插件目录执行 python3 scripts/build-catalog.py 官方CLI路径 metadata.json路径，再运行 node scripts/verify.mjs --native。生成器交叉核对官方命令树、快捷命令、原生 Schema 和每条公开命令的帮助。中文检索名保存在 scripts/titles.json。

构建脚本还会在隔离配置下运行固定版本 CLI 的 `--print-output-schema`，以占位 ID 导出四个邮件命令的字段说明到 `mcp/mail-output.json`。这些说明来自 CLI 内置的静态定义。生成时会核对命令清单和共享字段的一致性。

## 飞书图标

assets/feishu.png 取自飞书 macOS 官方客户端应用包 Resources/app.icns 内的 512 × 512 PNG 原始图层（ic09）。SHA-256 为 0be7e382c113701ea14e471e75af495950d3c154af4418afc5d7240824b9453c。图标及商标归原权利人所有，仅用于标识所连接的服务。本插件由第三方维护。

## 分发工具

打包脚本和分发测试改编自 [DingTalk Workspace MCP](https://github.com/heyzeyu/dingtalk-workspace-mcp/tree/b57eec7c8d4db13b68eee47d52a255dcc8b98dd0)，原许可全文见 [DingTalk Bridge Contributors 的 MIT 声明](THIRD_PARTY_LICENSES/dingtalk-workspace-mcp-MIT.txt)。此处增加了飞书授权链接和凭据检查，并固定上游技能随附的测试图片与飞书图标的校验值。
