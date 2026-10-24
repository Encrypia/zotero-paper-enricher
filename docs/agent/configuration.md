# Agent 接入选配与配置样例

本文只给**结构与占位值**，不含任何真实密钥。真实凭据只在配对时返回一次，之后只存在于系统凭据库
（或系统凭据库不可用时的插件数据目录独立文件）。

## 1. 插件侧设置

`UiContribution` 导出的设置区块（由 11 渲染、12 注册）：

| 键 | 类型 | 默认 | 说明 |
| --- | --- | --- | --- |
| `enabled` | boolean | `true` | 只控制外部 Agent 接入；不影响插件自身的 AI 调用 |
| `allowAuditSkip` | boolean | `false` | 审计不可写时是否允许继续。默认阻止新的写入任务；开启后结果标为待核查 |
| `auditRetentionDays` | number | `90` | 只声明保留期，实际清理由存储层执行 |
| `maxItemsPerRequest` | number | `200` | 单次补缺条目上限，超出直接拒绝，不截断 |
| `selectionSnapshotTtlMinutes` | number | `10` | 选择快照有效期；过期后必须重新获取 |

菜单项（由 12 注册）：`生成 Agent 配对码`、`Agent 接入状态`、`撤销 Agent 配对`。

## 2. 配对与凭据

1. 菜单"生成 Agent 配对码" → 5 分钟有效的一次性码，形如 `ABCD-EFGH`（示例，实际随机）；
2. 在 Agent 端输入该码；
3. 插件返回 `clientId` 与 Bearer 凭据一次。凭据形如：

```text
peagent1.client-XXXXXXXXXX.PLACEHOLDER_SECRET_VALUE
```

4. 客户端把凭据放进 `Authorization: Bearer …`；**不要**写进 URL、命令行参数、截图或共享日志；
5. 菜单"撤销 Agent 配对"后凭据立即失效。

服务端存储位置（由 12 注入实现）：

| 数据 | 位置 | 说明 |
| --- | --- | --- |
| 密钥本体 | 系统凭据库 `Services.logins` | 首选；不写入 prefs、日志、导出 |
| 密钥本体（退化） | `<DataDirectory>/paper-enricher/credentials.json` | 仅在系统凭据库不可用时；该文件不参与导出 |
| 客户端元数据 | 注入的客户端存储（prefs 或存储层） | `clientId`、`displayName`、权限、配对时间、撤销时间；不含密钥 |
| 端点发现 | `<DataDirectory>/paper-enricher/agent-endpoint.json` | 服务标识 + 随机端口 |

## 3. 客户端侧样例

### 3.1 通用 MCP 客户端（Streamable HTTP）

```json
{
  "mcpServers": {
    "zotero-paper-enricher": {
      "type": "http",
      "url": "http://127.0.0.1:54321/mcp",
      "headers": {
        "Authorization": "Bearer peagent1.client-XXXXXXXXXX.PLACEHOLDER_SECRET_VALUE"
      }
    }
  }
}
```

端口与实例标识从 `agent-endpoint.json` 读取，不要写死；Zotero 重启后端口可能变化。
凭据建议由客户端自己的凭据存储注入（环境变量、钥匙串），不要提交进仓库。

### 3.2 直接 JSON-RPC（无 MCP 封装）

```bash
BASE="http://127.0.0.1:54321"
TOKEN='peagent1.client-XXXXXXXXXX.PLACEHOLDER_SECRET_VALUE'

# 1) 看能力与当前授权
curl -s -X POST "$BASE/rpc" -H "Content-Type: application/json" \
  -H "Authorization: Bearer $TOKEN" \
  -d '{"jsonrpc":"2.0","id":1,"method":"get_capabilities"}'

# 2) 固定当前选择（仅文献；ignoredCount 说明被忽略的条目数）
curl -s -X POST "$BASE/rpc" -H "Content-Type: application/json" \
  -H "Authorization: Bearer $TOKEN" \
  -d '{"jsonrpc":"2.0","id":2,"method":"get_selection"}'

# 3) 先预演范围（不发请求、不写入）
curl -s -X POST "$BASE/rpc" -H "Content-Type: application/json" \
  -H "Authorization: Bearer $TOKEN" \
  -d '{"jsonrpc":"2.0","id":3,"method":"start_enrichment","params":{"requestId":"demo-001","snapshotId":"snap-XXXX","fields":["abstract"],"dryRun":true}}'

# 4) 真正提交（同 requestId 重发不会重复执行）
curl -s -X POST "$BASE/rpc" -H "Content-Type: application/json" \
  -H "Authorization: Bearer $TOKEN" \
  -d '{"jsonrpc":"2.0","id":4,"method":"start_enrichment","params":{"requestId":"demo-002","snapshotId":"snap-XXXX","fields":["abstract"],"dryRun":false}}'

# 5) 查询任务与变更（同一 operationId 可串起审计与写入）
curl -s -X POST "$BASE/rpc" -H "Content-Type: application/json" \
  -H "Authorization: Bearer $TOKEN" \
  -d '{"jsonrpc":"2.0","id":5,"method":"get_job","params":{"jobId":"job-XXXX"}}'

curl -s -X POST "$BASE/rpc" -H "Content-Type: application/json" \
  -H "Authorization: Bearer $TOKEN" \
  -d '{"jsonrpc":"2.0","id":6,"method":"get_changes","params":{"jobId":"job-XXXX"}}'
```

## 4. 网络与浏览器来源

- 服务只监听回环地址；若客户端在容器/虚拟机里，需要用户自行做本地端口转发；
- 浏览器页面发起的请求必须由用户把该 `Origin` 加入允许清单，默认拒绝一切带 `Origin` 的请求；
- 任何"来自 localhost"的请求都要通过配对凭据验证，来源地址不作为授权依据；
- 不需要、也不应把端点暴露到局域网或公网。

## 5. 关于"纯网页版 GPT"

**纯网页聊天产品（在浏览器里打开的 ChatGPT / Claude / 其它聊天页面）不能直接连接本机 localhost。**

原因：

1. 网页运行在厂商域名下，访问 `http://127.0.0.1:<port>` 属于跨域请求，会被浏览器的同源策略与预检拦截；
   本服务不为网页提供 CORS 预检（`OPTIONS` 返回 405），也会拒绝未知 `Origin`；
2. 网页沙箱通常禁止访问私有网络地址（Private Network Access / `Origin: null`）；
3. 即使放行，也等于把本机能力暴露给任意网页脚本，风险不可接受。

可用的路径只有：

- 使用具备**本机工具/命令执行能力**的 Agent 客户端（例如本机 CLI 或桌面客户端），由它读取发现文件并发起 MCP 请求；
- 或在**用户自己控制**的本机桥接程序中运行（该程序负责凭据与请求转发），网页只与本机桥接通信；
- 桥接程序必须自己保管凭据，不把凭据放进浏览器可读的存储。

因此本模块不承诺"所有聊天产品都能直连本机端口"，也不提供绕过浏览器安全边界的方案。
