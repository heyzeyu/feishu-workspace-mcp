# 飞书 Workspace 0.3.4

<img src="./assets/feishu.png" width="72" height="72" alt="飞书" />

这是非官方的 Codex 本地插件，基于[飞书官方 CLI 1.0.102](https://github.com/larksuite/cli/releases/tag/v1.0.102)。25 个上游技能与 CLI 固定在同一版本。

## 0.3.4 变更

区分配置名、身份授权和文件访问范围。写入结果不明时先按原身份复核。

## 0.3.3 变更

恢复飞书官方技能适配版中的操作说明和触发条件。入口技能区分本次申请和历史累计授权，并限制权限测试返回的内容。

## 0.3.2 变更

精简技能描述长度，移除多余的输出禁令与模板化话术。

## 0.3.1 变更

升级至官方 lark-cli 1.0.102，同步 25 个官方技能与命令目录。聊天消息搜索采用新版统一分页，连接与业务工具沿用已有入口。

## 0.3.0 变更

插件内的 25 个飞书官方技能改用固定的 lark-cli。已知的普通查询可以直接执行，只有不清楚参数或命令时才需查帮助或目录。保留 18 个 MCP 工具，用于连接、文件、写入、事件、开放平台和兼容读取。修复聊天和话题的 `--concise` 与自动 JSON 格式冲突。

### 在插件目录使用 CLI

```sh
node scripts/setup.mjs cli calendar +agenda --as user
node scripts/setup.mjs cli im +messages-search --query "上线计划" --as user
node scripts/setup.mjs cli im +chat-messages-list --chat-id "$CHAT_ID" --as user --concise
node scripts/setup.mjs cli docs +fetch --help
```

业务查询使用明确的 `--as user` 或 `--as bot`。多账号时在命令后附加相同的 `--profile`。默认保留结构化数据，需要简短消息正文时可单独用 `--concise`，不要同时给出 `--format` 或 `--json`。

脚本与 MCP 共用固定版本和官方登录状态。CLI 入口直接运行官方二进制，复用已有目录校验命令类型和参数范围，不需要启动 MCP 服务或执行 discover/describe。它只接收命令路径、长选项及其值，阻止通用写入、原始接口、敏感参数和文件读写。用管道处理查询结果时仍需检查分页和截断。

当脚本返回 `MCP_REQUIRED`，按原目标和身份使用相应 MCP 工具。此提示不授予任何操作权限。遇到身份或权限错误先检查授权。写入结果未知先查任务或回读目标。官方文档中的写入示例和业务脚本只用于理解参数。安装和升级都无需全局安装另一份 CLI。

## 安装和首次使用

需要 Codex、Node.js 20 或以上版本及 tar。请在仓库根目录（包含隐藏目录 .agents 的那一层）执行安装命令。

~~~sh
codex plugin marketplace add .
codex plugin add feishu-codex-bridge@feishu-local
~~~

新开 Codex 对话，说「连接飞书，只授权云文档和电子表格读取」。插件先检查本机配置，首次按平台下载并校验官方二进制，能复用则复用。需要扫码时默认打开浏览器并在会话中返回官方链接与二维码。首次未配置应用时先完成应用创建，再确认个人访问。扫码后在同一对话说「已确认」。个人身份和机器人身份各自验证，不自动替换。

默认两个业务权限为 docx:document:readonly 和 sheets:spreadsheet:read。官方设备登录附带 offline_access 尝试续期。应用权限、用户同意、文档分享权限缺一不可。解析 Wiki、搜索云空间或写入需要另外的权限。离线状态不说明授权有效。授权流程只在当前 MCP 进程中保有设备码，进程退出或过期后先查登录状态，必要时重新申请。

## 自动续期

使用个人身份发起请求时，官方 CLI 会在访问凭据临近到期或过期且刷新凭据仍有效时自动续期。插件不另存凭据，也不在电脑空闲时定时保活。续期凭据到期、撤销授权或管理员限制可能要求再次扫码。

通过 get_feishu_bridge_status 查看 auth.user.auto_refresh、expires_at 和 refresh_expires_at。verify=true 会在线核验。若验证触发刷新而首次结果仍显示 needs_refresh，插件再核验一次，不重放业务请求。没有可用的刷新凭据时，单凭 offline_access 无法证明可以续期。

同一应用的多次授权可能累积。连接结果会区分本次指定的业务权限数和账号实际持有的业务权限数，并提示差异。按两项权限发起登录不会收回其他历史授权。仅按用户当前指令使用权限。

## MCP 兼容范围

本版逐项核对 834 条公开命令。其中 23 个业务域共 804 条，包括 543 条快捷命令、256 条 API 命令、5 条事件命令。另外 30 条为工具和管理命令。隐藏命令、父分组及别名不重复计数。电子表格 98 条，多维表格 117 条。命令数不代表独立功能数或实测权限。

| 方式 | 数量 | 如何使用 |
| --- | ---: | --- |
| 通用结构化读写 | 783 | 312 条读取，471 条写入或带副作用的操作 |
| 诊断和参考 | 14 | 查看账号、权限、官方帮助、Schema、技能和事件 |
| 连接 | 3 | 应用初始化、个人授权、官方二维码 |
| 监听 | 2 | 事件和邮件限时监听 |
| 开放平台 | 1 | 仅限官方业务路径的原始 API |
| 项目和本机管理 | 14 | 云空间同步、妙搭项目、账号和监听进程管理 |
| 私密终端 | 17 | 密钥、Git 凭据、敏感配置和独立更新等。终端中复核并输入 YES 后才会执行 |

## 聊天和邮件

个人发消息需要同时持有 `im:message` 和 `im:message.send_as_user`。对同一账号配置，先看 `get_feishu_bridge_status` 返回的 `message_send.user.missing_token_scopes`，再看 `auth scopes` 返回的 `message_send.user.missing_app_scopes`。缺失字段或 `null` 表示无法判断。应用未开通时先处理应用权限并发布，应用已开通而个人缺权限时再增量授权。`auth check` 仅核验个人凭据，缺权限时返回 `MISSING_SCOPES` 及已授权和缺失的清单。

机器人发送预览无法验证接收人可用范围。飞书明确返回 `230013` 时，插件报告 `BOT_RECIPIENT_UNAVAILABLE`。请核对应用已发布的可用范围、停用范围及成员状态。缺少消息 ID 或请求超时时返回 `MUTATION_OUTCOME_UNKNOWN`，先核验服务端记录，避免重复发送。

个人身份查询会话列表时，给 `im +chat-list` 传 `types=["group","p2p"]` 可同时获取群聊和单聊。使用 `im +chat-messages-list` 或 `im +threads-messages-list` 时，如果当前页为空，仍需查看 `has_more`。插件会通过 `pagination_hint` 提示继续或停止。翻页时沿用身份和筛选条件，将 `result.data.page_token` 传给 `parameters["page-token"]`。遇到重复或缺失的游标，停止翻页并说明读取不完整。

使用 `describe_feishu_command` 及 `detail="output"` 可离线查看 `mail +message`、`mail +messages`、`mail +thread` 和 `mail +watch` 的输出字段。实际读取邮件或监听事件仍需相应授权。

## 例子

- 「列出这张表的工作表，只查第 2 到 20 行，给我看公式及计算值。」
- 「把接口结果回填到指定行。先给我预览，已有内容不要覆盖。」
- 「在飞书多维表格里找工作流，列出触发条件和启用状态。」
- 「搜索昨天群里提到部署的消息，只整理摘要。」
- 「只检查机器人状态。不要启动个人登录。」

以下示例为 MCP 工具参数。不清楚命令名才使用 discover_feishu_commands，不清楚参数时用 describe_feishu_command。示例地址为虚构地址。

~~~json
{"command":"sheets +cells-set","identity":"user","dry_run":true,"parameters":{"url":"https://example.feishu.cn/sheets/shtExample","sheet-id":"example","range":"C2:D2","cells":[[{"value":"完成"},{"value":2}]],"allow-overwrite":false}}
~~~

本地预览校验命令、参数名和必要输入，不访问业务资源。native_preview 和 dry_run 同时为 true 时使用官方预览，可能验证本机凭据及部分元数据。写入后必须回读。出现异常时先核对目标或任务状态。消息发送、权限变更和审批须有明确指令。

## 文件和原生兼容

- 文件相对 FEISHU_BRIDGE_FILES_DIR，默认 Downloads。上传用 input_files 明确列出相对路径，命令中的文件名与其一致。单次最多 40 个、合计 50 MiB。输出保存到独立 Feishu- 子目录，不覆盖同名文件。单次输出最多 200 个、250 MiB。分页最多 10 页。监听每次 1 至 30 秒，常规事件最多请求 20 条，邮件监听按时间截止。
- 项目目录相对 FEISHU_BRIDGE_PROJECTS_DIR，默认同文件目录。同步使用专用项目下的子目录。原生项目功能会直接操作持久文件，先预览，再明确确认目标和影响。桌面终端适配 macOS Terminal、Linux x-terminal-emulator 及 Windows Terminal。目前仅在 macOS 上完成验证。
- 会议口令用 secret_refs.password 引用服务器环境变量名 FEISHU_BRIDGE_SECRET_MEETING_PASSWORD，只在调用时使用。其他敏感内容在独立本机终端输入。不要把凭据写入插件或会话。接入终端不等于已执行，实际结果在终端中查看。
- 旧版不受限的 `setup.mjs cli` 用途已拆开。`cli` 供插件读取，`terminal` 仅保留给用户本人在交互式终端操作同版本原生命令，不经过 MCP 预览和文件检查。不要用它升级固定运行时。
- 默认使用独立缓存，保留全局 lark-cli。可用 FEISHU_BRIDGE_CACHE_DIR 指定缓存根目录，或配置 LARK_CLI_PATH 指向精确版本。无法在线获取时，在插件目录执行 node scripts/setup.mjs install 官方压缩包路径。插件会核对发布包 SHA-256。
- 独立 CLI 入口的例子如下。

~~~sh
node scripts/setup.mjs cli --version
node scripts/setup.mjs cli sheets +cells-set --help
node scripts/setup.mjs cli schema sheets.spreadsheets.get
~~~

读取带有 HTML 资源的文档时，CLI 若生成临时文件会提示改用 MCP。`read_document` 与 `read_feishu_command` 的文档读取都会把资源存入单独的目录并返回 `local_files`，避免残留在插件安装目录。

## 验证

在插件目录运行 node --test 和 node scripts/verify.mjs --native。后者只用官方 --help 检查每条公开命令，验证工具路由和结构化参数编译。node scripts/smoke.mjs 用虚构目标调用 CLI 的 --dry-run。三类测试都不代表线上业务全量验收。

## 来源与许可

插件代码使用 [MIT 许可](LICENSE)。本项目由第三方维护，飞书图标及商标归其权利人所有。官方命令行、技能、图标和打包工具的来源见 [UPSTREAM.md](UPSTREAM.md)。
