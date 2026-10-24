# 安装与回退（0.3.5）

本文件只描述构建与安装步骤。**安装必须由用户明确发起**；构建、打包与测试都不等于授权安装到真实 Zotero。

## 1. 产物

所有版本的安装包统一放在仓库的 `release/` 目录（`python build.py` 会把新包写到这里），
文件名固定为 `paper-enricher-<version>.xpi`。

| 项 | 值 |
| --- | --- |
| 包名 | `release/paper-enricher-0.3.5.xpi` |
| 插件 ID | `paper-enricher@local.research`（与 0.1.6 相同，可原地升级） |
| 支持版本 | `strict_min_version=10.0`、`strict_max_version=10.*`（Zotero 10.0.6 / BuildID 20261007 核对） |
| XPI 条目 | 12 个：`manifest.json`、`bootstrap.js`、`prefs.js`、`content/app.js`、四个 `content/*-window.js`、四个 `content/*.xhtml` |
| 运行入口 | 仅 `content/app.js`（esbuild 单文件 IIFE，`var PaperEnricherRuntime`） |

## 2. 构建与打包（不安装）

```powershell
$env:PATH="E:\nodejs;$env:PATH"
$env:HTTP_PROXY=""; $env:HTTPS_PROXY=""

npm ci                     # 或 npm install（需要 esbuild 0.28.x，见 package.json）
npx tsc -p tsconfig.json   # 类型检查，必须 exit 0
npm test                   # 单元 + 集成测试
node scripts/check-imports.mjs
node scripts/build.mjs     # esbuild → dist/
python build.py            # 先 build 再打包，并自检 ZIP；也可 --skip-build 复用 dist/
```

`build.py` 会打印 XPI 路径与 SHA256，并断言：

- `zipfile.testzip()` 无损坏条目；
- 必需条目齐全（12 个）；
- 不含 `node_modules`、`.md`、`.gitkeep`、`.map`；
- 固定的时间戳（1980-01-01）、排序与权限位 → **同一输入两次打包哈希一致**。

## 3. 哈希

| 版本 | 文件 | SHA256 |
| --- | --- | --- |
| 0.3.5 | `release/paper-enricher-0.3.5.xpi` | `fa1796aa128394a35d72926ebed004dcae8260174bb1f33b7b0cadb4e10fb397` |
| 0.1.6（回退用） | `release/paper-enricher-0.1.6.xpi` | `a5be72a8a3512fe8bda8a5a9fa273adf418f4312c4e14151b1437d0d8d6efb40` |

哈希随源码变化；重新构建后请以 `python build.py` 的输出为准，并更新本表。
校验方式：`Get-FileHash release/paper-enricher-0.3.5.xpi -Algorithm SHA256`。

## 4. 安装（由用户执行）

Zotero 10 的手动安装路径：

1. Zotero → 工具 → 插件；
2. 右上角齿轮 → “Install Add-on From File…”；
3. 选择 `release/paper-enricher-0.3.5.xpi`；
4. 重启 Zotero；
5. 打开 工具 → 论文补全设置…，确认配置窗口能打开。

安装后自检：

- 文献列表右键应出现三项：条目信息补全、AI总结、推荐相关文献；
- 工具 → **开发者 → AI 接入**打开一个窗口（不是对话框），窗口内可开启/关闭接入、生成配对码、撤销客户端并查看最近调用；
- **AI 接入默认关闭**：端点不监听端口、不写发现文件，必须在该窗口里手动开启；
- 收藏夹右键应出现同样三项；
- 工具菜单应出现“论文补全设置…”；
- 帮助 → 调试输出日志（Debug Output）里应出现 `[paper-enricher] 已启动 0.3.5（模块 11 个）`。

## 5. 数据位置与迁移

| 数据 | 位置 | 说明 |
| --- | --- | --- |
| 模块设置、界面偏好、推荐状态 | prefs `extensions.zotero.paper-enricher.*` | 默认值在 XPI 的 `prefs.js`；密钥不在这里 |
| Agent 设置（开关/审计跳过/上限/TTL） | prefs `extensions.zotero.paper-enricher.agent.settings` | 修改后需重启 Zotero 生效（运行时在启动时快照） |
| Agent 已配对客户端（不含密钥） | prefs `extensions.zotero.paper-enricher.agent.clients` | 只有 clientId / 显示名 / 权限 / 时间 |
| Agent 实例标识 | prefs `extensions.zotero.paper-enricher.agent.instanceId` | 首次启动生成；跨实例不得混用任务与快照 |
| 插件业务记录（摘要记录、指标、引文图、AI 简记、Agent 任务与审计、撤销/历史） | `<Zotero 数据目录>/paper-enricher/store.json` | 与 Zotero 数据库分离，不随 Zotero 同步；写入前保留 `store.json.bak` |
| AI 凭据与 Agent 凭据 | 系统凭据库（`Services.logins`，可用时）；否则 `<Zotero 数据目录>/paper-enricher/credentials.json` | prefs 只保存引用；导出功能不读该文件 |
| Agent 端点发现文件 | `<Zotero 数据目录>/paper-enricher/agent-endpoint.json` | 服务标识 + 随机端口 + 协议版本；**不是授权**，停止时删除 |
| 0.1.6 运行日志 | `<Zotero 数据目录>/paper-enricher/run-*.json` | **只读保留**，0.3.5 不读取、不导入为新版历史 |

### 5.1 Agent 接入（本机 HTTP / MCP）的启停

- **启动**：插件启动时（`agent` 模块）先 `recoverInterruptedJobs()`，把上次未结束的任务标为
  `cancelled` + `interruption.reason = 'process_restart'`（不自动续跑）；随后绑定
  `127.0.0.1` 的**随机端口**并写 `agent-endpoint.json`。端口在 `prefs` 与发现文件里，不要写死。
- **设置开关**：工具 → 论文补全设置… → “Agent 接入（本机 HTTP / MCP）”→ `enabled`。
  关闭后不再监听（修改后重启生效）。
- **停止**：插件停用/卸载时关闭监听、清理连接、**删除发现文件**；已配对凭据保留，
  需要用户显式“撤销 Agent 配对”。
- **发现文件样例**（端口随机）：

```json
{
  "service": "zotero-paper-enricher-agent",
  "kind": "mcp-streamable-http",
  "url": "http://127.0.0.1:54321/mcp",
  "path": "/mcp",
  "port": 54321,
  "protocolVersion": "1.0.0",
  "mcpProtocolVersion": "2025-06-18",
  "note": "…不是 Zotero 的 23119 端口，也与 cookjohn/zotero-mcp 的 8080 无关…"
}
```

- **配对**：工具菜单 → “生成 Agent 配对码”。插件生成本地配对码并立即完成配对，
  弹窗里显示 `clientId` 与**只显示一次**的凭据；把凭据放进 MCP 客户端的 `Authorization` 头。
  配对码不持久化（保存于内存，随插件停用失效）。
- **诊断**：工具菜单 → “Agent 接入状态” 显示端点 URL、发现文件路径、实例标识、协议版本、
  已配对客户端数与审计策略。

> 说明：13 的协议草案里配对码由 Agent 端提交，但当前 `src/agent` **没有暴露 HTTP 配对路由**
> （只有 `auth.createPairingCode()/pair()`）。因此 0.3.5 采用“界面内配对 + 一次性凭据”的流程，
> 详见 `src/app/HANDOFF.md` 的接口变更请求。

0.1.6 的条目字段（如已写入的 `abstractNote`）保持原样：0.3.5 只在字段为空时写入，
已有内容需用户在窗口里显式确认才会覆盖。

## 6. 回退到 0.1.6

1. 工具 → 插件 → 选中“论文摘要与全文补全” → 移除（0.3.5）；
2. 重启 Zotero；
3. “Install Add-on From File…” 选择 `release/paper-enricher-0.1.6.xpi`；
4. 重启 Zotero。

回退时的注意点：

- 插件 ID 相同，Zotero 会视为同一插件的降级安装；若界面按钮置灰，先移除再安装。
- 0.1.6 不认识 `paper-enricher/store.json` 与 `credentials.json`，**不要删除它们**：
  再次升级到 0.3.5 时仍会复用；如需彻底清理，请先备份再删除。
- 0.1.6 不认识 `extensions.zotero.paper-enricher.*` 这些 prefs；它们会被忽略，
  再次升级后仍然生效。
- 0.1.6 的入口是 `bootstrap.js + core.js + main.js + content/ui.xhtml`；这些文件仍保留在
  `src/` 中，但 0.3.5 的 `bootstrap.js` **不再加载它们**。要回到旧入口，必须安装 0.1.6 的 XPI，
  而不是替换 0.3.5 包里的文件。

## 7. 已知限制（详见 `docs/release/COMPATIBILITY.md` 与 `src/app/HANDOFF.md`）

- 未在真实 Zotero 中安装验证（本轮只做静态核对 + fake 运行时测试）；
- 与其它插件（Reference、Style、Zotero IF、Linter）只做静态检查，未实机共存；
- 引文来源端点注释中的路径需在联网窗口复核后才能放行真实请求；
- DOI 翻译器、附件写入、关键词词库持久化尚未接线，相关能力按契约降级；
- **Agent 端点未在真实 Zotero 上开过端口**：`nsIServerSocket` 绑定、连接读写与发现文件写入
  只有 fake 层验证；首次启用请在隔离 profile 里确认发现文件与 `/health` 能访问。
