# Agent 接入协议（v1.1.0）

状态：**已实现的服务端语义**。插件 `0.3.45`，协议版本 `1.1.0`，公共契约 `1.3.1`，MCP 传输版本 `2025-06-18`。材料读取的参数上限、返回语义与实测见 [0.3.45 增补](0.3.45-validation.md)。
本文不承诺任何尚未实现的能力；`get_capabilities` 是唯一的权威能力清单。

## 1. 传输

| 项目 | 约定 |
| --- | --- |
| 监听地址 | 仅回环：`127.0.0.1` / `::1`；端口随机，通过发现文件告知 |
| 端点 | `POST /mcp`（MCP Streamable HTTP）、`POST /rpc`（纯 JSON-RPC，同一分发器） |
| 健康检查 | `GET /health`（无凭据，返回服务标识与版本，不含实例标识与权限） |
| 服务端推送 | **不提供** SSE：`GET /mcp` 返回 405（规范允许服务端不提供） |
| 会话终止 | `DELETE /mcp`（携带 `Mcp-Session-Id`）返回 204 |
| 请求体 | 只接受 `Content-Type: application/json`；默认上限 1 MiB，超出返回 413 |
| 批量 | 不支持 JSON-RPC 批量数组，数组请求返回 `-32602` |
| 速率 | 令牌桶（默认 120 次/分钟、突发 30）；超出返回 429 与 `Retry-After` |

### 1.1 Host 与 Origin

- `Host` 必须是回环名（`127.0.0.1`、`localhost`、`[::1]`），且在有已知端口时端口必须一致；
- 请求带 `Origin` 时，必须命中用户配置的允许清单；`Origin: null`、空值与未知来源一律 403；
- **"来自 localhost"不是授权**：所有能力调用都必须带配对后签发的 Bearer 凭据；
- 预检 `OPTIONS` 返回 405（本服务不为浏览器页面提供 CORS）。

### 1.2 鉴权

```
Authorization: Bearer peagent1.<clientId>.<secret>
```

- `clientId` 由插件在配对时签发，与客户端自报的 `displayName` **分开存储**；自报名称只用于展示；
- 凭据保存在系统凭据库；系统凭据库不可用时退化为插件数据目录内的独立文件，二者都不会进入 prefs、日志或导出；
- 每次请求都重新认证，不依赖来源地址或上一次请求；
- 撤销后立即失效（服务端返回 401，`AgentError.code = "unauthenticated"`）。

配对流程（配对码本身不是传输协议的一部分，由 UI 触发）：

1. 用户在插件菜单生成一次性配对码（5 分钟有效、一次性）；
2. 用户在 Agent 端输入配对码；
3. 插件返回 `clientId` 与凭据一次（此后不再返回）；
4. 客户端把凭据放进 Bearer 头。

## 2. JSON-RPC 2.0 语义

请求必须是单个对象：

```json
{ "jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": { "name": "get_capabilities", "arguments": {} } }
```

- `params` 必须是对象，不接受位置参数；
- 无 `id` 视为通知：返回 `202` 且无响应体（错误也不回传，只能从日志/审计观察）；
- 未知方法：`-32601`；参数错误：`-32602`；JSON 解析失败：`-32700`（HTTP 400）。

### 2.1 错误码

JSON-RPC `error.data` 是结构化 `AgentError`：

| `AgentError.code` | 默认可重试 | 典型 HTTP | JSON-RPC code | 含义 |
| --- | --- | --- | --- | --- |
| `protocol_mismatch` | 否 | 400 | -32000 | MCP 协议版本不支持 |
| `unauthenticated` | 否 | 401 | -32001 | 缺少/无效/已撤销凭据，配对码无效 |
| `unauthorized` | 否 | 403 | -32002 | 权限不足、来源（Origin/Host）被拒绝 |
| `not_ready` | 是 | 200 | -32003 | 能力未接线或首版未实现 |
| `invalid_request` | 否 | 400/413/415 | -32602 | 形状、类型、范围、上限、游标不合法 |
| `not_found` | 否 | 200/404 | -32004 | 任务、条目、快照不存在或已过期 |
| `conflict` | 否 | 200 | -32005 | 幂等键相同但内容不同；任务未结束 |
| `rate_limited` | 是 | 429 | -32006 | 请求过频 |
| `internal` | 否 | 200/500 | -32603 | 未预期异常；审计不可写（`details.audit = "unavailable"`） |

规则：

- 错误消息已脱敏、无堆栈；
- **业务失败不是协议错误**：补缺条目失败、来源失败通过结果信封的 `status` 表达；
- 审计不可写时返回 `internal`，`details.canContinueWithUserApproval = true`；只有用户在设置里显式允许"跳过审计继续"才会改为 `report_and_continue`。

## 3. MCP 语义

### 3.1 `initialize`

请求 `params`：`{ protocolVersion, capabilities?, clientInfo? }`。仅接受 `2025-06-18`。

响应：

```json
{
  "protocolVersion": "2025-06-18",
  "capabilities": { "tools": { "listChanged": false }, "logging": {} },
  "serverInfo": { "name": "zotero-paper-enricher-agent", "version": "0.2.0-dev" },
  "instructions": "…默认只授予 read + fill_missing…",
  "agent": { "protocolVersion": "1.0.0", "contractsVersion": "1.2.0", "instanceId": "…" }
}
```

响应头 `Mcp-Session-Id` 可选用于后续请求；头中携带的会话必须与当前客户端匹配，否则 404（客户端应重新 `initialize`）。

### 3.2 `tools/list`

列出已实现的 15 个工具；可选端口是否接线由 get_capabilities 表达。未来工具不在 tools/list 中，get_capabilities 里标为 available:false。

### 3.3 `tools/call`

```json
{
  "content": [{ "type": "text", "text": "<与 structuredContent 相同的 JSON>" }],
  "structuredContent": { "status": "success", "value": { }, "error": null, "note": null, "provenance": { } },
  "isError": false
}
```

`isError = true` 仅当 `status` 为 `failed` 或 `cancelled`。`status` 取契约的 `OutcomeStatus`。

### 3.4 工具映射

| 工具 | 需要的权限 | 输入 | 输出 `value` |
| --- | --- | --- | --- |
| `get_capabilities` | — | 无 | `AgentCapabilities` |
| `get_selection` | `read` | `snapshotId?` | `SelectionSnapshot`（含 `ignoredCount`） |
| `search_items` | `read` | `text?`、`collection?`、`missingField?`、`limit?`、`cursor?` | `AgentPage<ItemRef>` |
| `get_items` | `read` | `items: ItemRef[]`（≤100） | `AgentPage<{item,title,doi}>` |
| `get_note` | `read` | `items: ItemRef[]`（≤100） | `AgentPage<AgentNoteView>`（`variants`、`remark`、`hasNote`） |
| `get_keywords` | `read` | `items: ItemRef[]`（≤100） | `AgentPage<AgentKeywordView>`（`index` 可为 `null`） |
| `get_affiliations` | `read` | `items: ItemRef[]`（≤100） | `AgentPage<AgentAffiliationView>`（`affiliation`、`hasAffiliation`） |
| `get_abstract` | `read` | `item`、`maxCharacters?` | `AbstractView`（原摘要与来源、字符数、截断标记） |
| `get_text_chunks` | `read` | `item`、`maxPages?`、`startFragment?`、`maxFragments?`、`maxCharacters?` | `TextChunkView`（片段与 locator、续读偏移、来源不完整标记） |
| `get_item_details` | `read` | `items: ItemRef[]`（≤100） | `AgentPage<AgentItemDetail>`（Zotero 原始字段 + 插件附加信息） |
| `list_collections` | `read` | `libraryId?` | `AgentPage<AgentCollectionView>`（收藏夹键、名称、上级、成员数） |
| `get_citation_network` | `read` | `item`、`direction`、`limit?`、`cursor?` | `AgentCitationNetworkView`（来源计数、DOI 邻居、覆盖状态、`nextCursor`） |
| `recommend_items` | `read` | `collection?` / `seeds?`、`includeSubcollections?`、`maxCandidates?` | `AgentPage<AgentRecommendationView>`（候选与理由事实） |
| `add_to_collection` | `write_collection` | `target`、`item?` / `doi?` / `title?` | `AgentCollectionAddResult`（`status`、`item`、`reason`、`undoToken`） |
| `refresh_item_metadata` | `fill_missing` | `items` | `AgentMetadataRepairEntry[]`（`writtenFields`、`writtenCreators`、`skippedFields`、`reason`）；只写空值 |
| `start_enrichment` | `read` + `fill_missing` | `requestId`、`snapshotId`/`items`、`fields`、`dryRun?` | `AgentEnrichmentAccepted` |
| `get_job` | `read` | `jobId` | `AgentJobView` |
| `cancel_job` | `read` | `jobId` | `AgentJobView` |
| `retry_failed` | `read` + `fill_missing` | `jobId` | `AgentEnrichmentAccepted` |
| `query_activity` | `read` | `jobId?`、`operationId?`、`item?`、`since?`、`until?`、`kinds?`、`limit?`、`cursor?` | `AgentPage<AuditEvent>` |
| `get_changes` | `read` | 同上（无 `kinds` 意义） | `AgentPage<OperationRecord>` |

未来工具：`revert_operation`（`available:false`，调用返回 `not_ready`）。材料读取通道未接线时同样返回 not_ready。

`get_note` 与 `get_keywords` 是**只读**的：它们读取插件已经生成的内容，
不会触发任何模型调用。生成走插件自己的 AI Key（设置 → 论文补全 → AI 供应商），
与 MCP 接入相互独立——关闭 AI 接入不影响插件生成，外部客户端也不能消耗你的额度。

每个工具名也可以直接作为 JSON-RPC 方法调用（`method: "get_job"`），返回与 `tools/call` 的 `structuredContent` 相同的内容。

### 作者机构与国家（0.3.112 / contracts 1.3.9）

`get_items` 只返回题名与 DOI。读取插件新增的“机构／国家”词条必须使用独立的只读工具：

```json
{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"get_affiliations","arguments":{"items":[{"libraryId":1,"itemKey":"ABCD1234"}]}}}
```

每项包含 `item`、`affiliation`、`hasAffiliation`。`affiliation` 沿用 WorkAffiliation：`institutions[]` 返回机构名称、ROR、国家代码／名称、原始机构字符串、通讯作者标记及来源；`countries[]`、`evidence[]`、`manualEdited` 与整体来源分别保留。机构可能对应多名作者，但当前存储没有逐作者映射，本接口不补造此关系。

- 数据只来自插件机构存储，不把学位论文 `university` 等授予单位当作作者机构。
- 已有文献但没有保存的机构时返回 `affiliation:null`、`hasAffiliation:false`，只表示插件缺少数据，不代表论文本身没有机构。
- 不存在或非文献条目排除并说明；一部分读取失败为 partial，全失败为 failed，通道未接线为 not_ready，不能解释成机构缺失。
- 只需要 read 权限，不重新抓取、不调用 AI、不写文献。审计仅记录工具名及请求数量，不复制机构原始证据。

## 4. 可空值、状态与分页

- 缺失值一律 `null`，真实零值写 `0`；
- `partial` 必带 `note`（覆盖/不确定说明）；`not_found` 带 `note` 说明是"不存在"还是"已过期/被忽略"；
- 时间必须是带时间的 ISO 8601（`2026` 这类只有年份的值一律 `invalid_request`）；
- 分页游标是不透明字符串：`v1.<filterHash>.<offset>`。游标与查询条件（文本、收藏夹、缺失字段、工具名）绑定，复用会得到 `invalid_request`；
- 单页默认 50，最大 200（超出被收敛，不报错）；`search_items` 需按游标逐页取，直至 `nextCursor = null`。

## 5. 补缺语义

- 唯一策略 `fill_missing`：只填空值，**不支持覆盖**；请求 `strategy: "overwrite"` 直接 `invalid_request`；
- `dryRun: true` 只计算范围：不发起外部请求、不写入、不产生 `item_changed`，任务记录里逐项注明"dryRun"；
- 幂等键 = `agent:<clientId>:<instanceId>:<requestId>`；同键同内容返回原 `jobId`（不重复执行），同键不同内容返回 `conflict`；幂等记录保留 24 小时；
- 受理与写入分开：`request_accepted` 只表示"已排队"，`item_changed` 才表示"字段已写入"并带 `operationId`；
- 断连不等于取消：只有 `cancel_job` 才中止；超时不等于写入失败，条目结果保留来源错误，可先用 `get_changes` 核查；
- 进程重启：未结束任务标 `cancelled` 且 `interruption.reason = "process_restart"`，不标 `failed`、不自动续跑。

## 6. 审计与脱敏

- 审计事件（`AuditEvent`）与变更记录（`OperationRecord`）写入**用户界面同一份数据**（由 12 注入）；
- 事件种类：`request_accepted`、`request_rejected`、`provider_attempt`、`item_skipped`、`item_changed`、`job_finished`；
- 每次工具调用都会留下一条 `request_accepted`/`request_rejected`（只读调用在审计故障时仍返回结果，并记警告日志）；
- 审计只存材料引用、范围/字符数与哈希：正文/摘要字段以 `<field>Characters` + `<field>Omitted` 表示；
- 密钥样式文本（`token=`、`Bearer …`、`sk-…`）统一替换为 `[REDACTED]`；
- 不记录也不声称获取模型内部思考；观察到的他人改动应标为 `external`/`unknown`（本模块不冒充）。

## 7. 发现文件

插件数据目录下的 `agent-endpoint.json`：

```json
{
  "service": "zotero-paper-enricher-agent",
  "kind": "mcp-streamable-http",
  "path": "/mcp",
  "url": "http://127.0.0.1:54321/mcp",
  "port": 54321,
  "instanceId": "…",
  "pluginVersion": "0.2.0-dev",
  "protocolVersion": "1.0.0",
  "mcpProtocolVersion": "2025-06-18",
  "createdAt": "2026-01-02T03:04:05.000Z",
  "note": "…不是 Zotero 的 23119 端口，也与 cookjohn/zotero-mcp 的 8080 无关；来自 localhost 不代表已授权…"
}
```

文件只说明端点位置，**不是授权**。端口必须由客户端读取该文件获得，不要假设固定端口。

## 8. 示例（占位值，勿使用真实凭据）

```bash
TOKEN='peagent1.client-XXXXXXXXXX.PLACEHOLDER'
BASE="http://127.0.0.1:54321"

curl -s "$BASE/health"
# {"service":"zotero-paper-enricher-agent","ok":true,...}

curl -s -X POST "$BASE/mcp" \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer $TOKEN" \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18"}}'

curl -s -X POST "$BASE/mcp" \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer $TOKEN" \
  -d '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"get_selection","arguments":{}}}'

curl -s -X POST "$BASE/mcp" \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer $TOKEN" \
  -d '{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"start_enrichment","arguments":{"requestId":"demo-001","snapshotId":"snap-XXXX","fields":["abstract"],"dryRun":true}}}'
```

> 不要把 Bearer 令牌写进 URL、脚本参数历史或共享日志。
