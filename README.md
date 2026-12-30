# Feishu Workspace MCP

<img src="plugins/feishu-codex-bridge/assets/feishu.png" width="80" height="80" alt="飞书" />

在 Codex 中使用飞书文档、电子表格、多维表格、消息、日历、任务和审批。插件基于[飞书官方 CLI 1.0.102](https://github.com/larksuite/cli/releases/tag/v1.0.102)，由第三方维护。

**版本 0.3.2** · 18 个 MCP 工具 · 23 个业务域 · 834 条公开命令

[命令清单 CSV](CLI-COVERAGE.csv) · [离线检索页面](CLI-COVERAGE.html) · [验证记录](VALIDATION.md) · [插件文档](plugins/feishu-codex-bridge/README.md)

## 0.3.2 变更

精简技能描述长度，移除多余的输出禁令与模板化话术。

## 0.3.1 变更

升级至官方 lark-cli 1.0.102，同步 25 个官方技能与命令目录。聊天消息搜索采用新版统一分页，连接与业务工具沿用已有入口。

## 0.3.0 变更

插件内的 25 个飞书官方技能改用固定的 lark-cli。已知的普通查询可以直接执行，只有不清楚参数或命令时才需查帮助或目录。保留 18 个 MCP 工具，用于连接、文件、写入、事件、开放平台和兼容读取。修复聊天和话题的 `--concise` 与自动 JSON 格式冲突。

## 0.2.3 更新

- 个人发送权限分开显示应用和个人授权缺口。修复 `auth check` 缺权限时只显示通用错误的问题。
- 机器人收到飞书错误码 `230013` 时明确提示接收人不可用。预览说明无法确认可达性，缺失消息回执时保留结果未知状态，防止重发。

## 0.2.2 更新

- 邮件、批量邮件、邮件会话和监听事件的输出字段说明可离线查看，无需提供邮件 ID 或访问邮箱。
- 读取聊天或话题消息时，如果当前页为空但还有后续记录，插件会提示如何继续翻页。遇到缺失或未变化的游标时会提示读取不完整。
- 模拟测试使用独立的临时配置，保留实际调用时的身份和权限检查。

## 安装

需要 Codex、Node.js 20 或更高版本和 tar。首次连接时，插件会下载并校验对应平台的官方 CLI，在独立目录运行，保留电脑原有的命令行版本。

```sh
git clone https://github.com/heyzeyu/feishu-workspace-mcp.git
cd feishu-workspace-mcp
codex plugin marketplace add .
codex plugin add feishu-codex-bridge@feishu-local
```

使用 ZIP 时，完整解压并保留隐藏目录 `.agents`。进入解压后的仓库根目录，执行上面最后两行。仓库名为 `feishu-workspace-mcp`，插件 ID 沿用 `feishu-codex-bridge`，MCP 服务名为 `feishu`。已有个人市场安装的用户只需保留一份。

## 首次连接

新开一个 Codex 对话，输入以下请求。

> 连接飞书，先授权云文档和电子表格读取。

有可用的个人授权时直接复用。首次使用可能需要先创建应用，再用飞书扫码授权。扫码后在原对话回复“已确认”。请核对授权页的应用和权限，不要把密码、密钥或设备码发到对话中。

这两个读权限覆盖文档和表格直链。搜索云空间、解析知识库链接或写入可能需要额外权限。同一应用的历史授权可能累积，插件会分别报告本次申请和实际授权的数量。个人与机器人使用不同身份。

官方 CLI 在调用时按需续期，电脑空闲时不定时保活。刷新凭据过期或授权被撤销后，需要重新扫码。可让 Codex 验证当前登录和续期状态。

## 常用任务

- “列出这份工作簿的所有子表，只读销售明细前 20 行，并比较公式与计算值。”
- “按记录 ID 找到多维表格中的对应行，先预览更新范围，不覆盖已有值。”
- “查看今天的日程和待处理任务，整理成一份清单。”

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

需要发送、审批、删除或修改权限时，应明确说明目标、内容和范围。预览不会证明线上执行成功。写入后要回读，超时和部分失败时先检查实际结果。私密终端启动仅表示本机等待确认。

## 验证与打包

在仓库根目录运行以下命令。分发工具使用 Python 3.10 或更高版本，安装和运行插件无需 Python。

```sh
cd plugins/feishu-codex-bridge
node --test
node scripts/verify.mjs
python3 -B -m unittest discover -s test -p '*_test.py'
cd ../..
python3 plugins/feishu-codex-bridge/scripts/package-release.py --output ../feishu-workspace-mcp-0.3.2.zip
```

安装固定版本 CLI 后，可在插件目录运行 `node scripts/verify.mjs --native` 逐条检查官方帮助。查看[分发检查说明](RELEASE-REVIEW.md)和[命令目录生成方法](plugins/feishu-codex-bridge/UPSTREAM.md)。

## 许可

插件代码使用 [MIT 许可](LICENSE)。飞书图标及商标归其权利人所有，不在插件代码的 MIT 许可范围内。上游技能和第三方代码保留原许可，详见[来源和许可说明](plugins/feishu-codex-bridge/UPSTREAM.md)。
