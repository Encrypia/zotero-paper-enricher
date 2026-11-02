# 13-agent 交接（Agent 接入面）

状态：已实现；2026-10-25 经用户授权完成真实 MCP 读取、材料读取与审计持久化验证。新增交付见文末“0.3.45 实机调试”；早期章节的“未做真实联调”属于历史记录。
本次用户明确允许修改必要契约、集成文件、构建版本并备份更新插件；未修改兄弟业务模块和其他对话的改动。

## 2026-10-25：0.3.45 实机调试

- 插件 0.3.45、contracts 1.3.1、Agent 协议 1.1.0、MCP 2025-06-18；未增加依赖。
- 新增 `AgentRuntimeSurface.getAbstract/getTextChunks`，`AgentContentReader.readAbstract?/readText?`，导出 `AbstractView/TextChunkQuery/TextChunkView`。材料读取复用 storage 与已有本地 PDF 适配器；权限、数量/字符上限、来源不完整与无可靠页码明确表达。
- 修复 app 文件后端的 structuredClone 依赖与落盘失败被吞问题；失败向调用方传播，提交成功后才发布内存状态。
- 验证：`npm run typecheck` 通过；`npm run check:imports` 通过；`npm test` **1016/1016 通过**；`python build.py` 生成并校验 0.3.45 XPI。新增 10 项材料测试、4 项持久化测试及 1 项集成接线测试。
- 真实验证：14 个工具；摘要 1218 字符、100 字符截断 partial；本地 PDF 定位片段和续读正常；审计已持久化；非法页数拒绝。目标文献已有摘要/PDF，fill_missing 安全跳过，未生成 jobId；摘要保持不变、变更记录为零。真实缺失摘要写入和 PDF 下载未触发，不算已验证。
- 用户手动安装构建包，已核对安装包哈希一致；后续不再使用 computer-use。备份、协议参数、官方文档与限制详见 [验证记录](../../docs/agent/0.3.45-validation.md)。正文有片段定位；OCR、可靠逐页定位和受控撤销仍未实现。
- 早期章节“官方文档未复核”“真实端点未接线”“get_abstract/get_text_chunks 未实现”已由本节更新；其余未验证项不自动视为完成。

## 1. 版本

| 项 | 值 |
| --- | --- |
| 公共契约 | `1.2.0`（`CONTRACTS_VERSION`，含 Agent 面 13 项增补） |
| Agent 协议 | `1.0.0`（`AGENT_PROTOCOL_VERSION`） |
| MCP 传输版本 | `2025-06-18` |
| 运行时 | Node v24.22.1 测试；TypeScript 7.0.2；零第三方运行时依赖（MCP 手写，未引入 SDK） |
| 端口发现文件名 | `agent-endpoint.json`，服务标识 `zotero-paper-enricher-agent` |

## 2. 导出接口（`src/agent/index.ts`）

```ts
// 运行时装配（12 使用）
createAgentRuntime(options: AgentSurfaceOptions): AgentRuntime
// AgentRuntime = { surface, auth, jobs, activity, config, contribution,
//                 recoverInterruptedJobs(at?), whenIdle(), createContext(jobId, signal?) }
```

`AgentRuntime.surface` 实现契约 `AgentSurface`，并额外提供：

```ts
searchItemsPage(client, { text, collection, missingField, limit, cursor }, ctx)
  : Promise<ProviderResult<AgentPage<ItemRef>>>
```

（契约 `searchItems` 的入参没有游标字段，因此分页能力以扩展方法提供，见第 9 节接口变更请求。）

| 能力 | 入口 |
| --- | --- |
| JSON-RPC / MCP 分发 | `handleAgentRpc(options, envelope, sessionId)`、`parseEnvelope`、`jsonRpcErrorPayload`、`createAgentSessionStore` |
| HTTP（无真实端口） | `createAgentHttpHandler({ runtime, sessions, logger, now, security })`、`createTokenBucket`、`AGENT_MAX_BODY_BYTES` |
| 传输适配器 | `AgentTransport`、`createMemoryTransport`（真实 socket 绑定由 12 实现） |
| 工具定义与调用 | `AGENT_TOOL_DEFINITIONS`、`IMPLEMENTED_TOOL_DEFINITIONS`、`toolDefinition`、`invokeAgentTool`、`isImplementedToolName`、`isFutureToolName` |
| 配对与鉴权 | `createAgentAuthenticator`、`parseCredentialToken`、`formatCredentialToken`、`CREDENTIAL_TOKEN_PREFIX` |
| 快照与过滤 | `createSelectionSnapshotStore`、`filterBibliographicEntries`、`NON_BIBLIOGRAPHIC_ITEM_TYPES` |
| 任务编排 | `createAgentJobExecutor`、`recoverInterruptedJobs`、`progressFor`、`jobStatusFor`、`retryableFailedCount`、`toAgentJobView` |
| 审计 | `createAuditRecorder`、`redactAuditDetails`、`redactAuditSummary` |
| 发现文件 | `createDiscoveryInfo`、`serializeDiscoveryInfo`、`discoveryFilePath`、`AGENT_SERVICE_ID`、`AGENT_DISCOVERY_FILE` |
| UI 描述符 | `createAgentUiContribution(config)` |
| 错误 | `AgentRequestError`、`AgentAuditWriteError`、`agentError`、`toAgentError`、`providerErrorToAgentError`、`invalidRequest`、`notReady`、`unauthorized`、`conflict`、`notFoundRequest`、`unauthenticated`、`assertAgentAllowed` |
| 输入校验 | `parseEnrichmentRequest`、`parseItemRefs`、`parseActivityQuery`、`parseCollectionRef`、`encodeCursor`/`decodeCursor`、`cursorFilterHash` 等 |
| 注入端口类型 | `AgentLibraryPort`、`AgentEnrichmentPort`、`AgentActivityStore`、`AgentJobStore`、`AgentClientStore`、`AgentCredentialVault`、`AgentRuntime`、`AgentLimits`、`DEFAULT_AGENT_LIMITS` |

### 2.1 注入端口（13 需要的接线）

| 端口 | 语义 | 建议实现 |
| --- | --- | --- |
| `AgentLibraryPort` | 只读文库：当前选择（返回**原始**条目，含非文献）、检索、按 ref 读取 | 12 用 Zotero 本地 API/文库适配器；必须提供 `itemType`、`deleted`、`parentItemKey`、`feed`、`placeholder`、`missing` |
| `AgentEnrichmentPort` | 逐条目 `fill_missing` 补缺，返回来源尝试 + 已写操作 | 12 组合 03/04（摘要/全文）+ storage 写入，写入前重查、只填空值 |
| `AgentActivityStore` | 审计事件与变更记录读写，**必须是 UI 读取的同一份数据** | 12 用 02 的 history/变更记录实现；`cursor` 传入 `offset:<n>`，返回顺序须稳定 |
| `AgentJobStore` | 任务记录与幂等台账，`findByKey` 返回最近创建一条 | 12 用存储层落盘（24 小时幂等、90 天保留由存储层执行） |
| `AgentClientStore` | 已配对客户端元数据（不含密钥） | prefs 或存储层 |
| `AgentCredentialVault` | 按 `clientId` 保存/读取密钥本体 | 直接复用 `src/app/adapters/credentials.ts` 的 `CredentialStore` |

## 3. 配置

- `createAgentRuntime` 参数：`instanceId`、`pluginVersion`、`contractsVersion`、可选 `library`/`enrichment`/`queue`/`rateLimiter`/`readiness`，
  必填 `jobs`/`activity`/`clients`/`credentials`/`logger`，可选 `now`、`limits`、`auditOnFailure`。
- 默认限额（`DEFAULT_AGENT_LIMITS`）：单次补缺 200 条、单次读取 100 条、快照 10 分钟、幂等 24 小时、审计保留 90 天。
- HTTP 安全默认值：`allowedOrigins = []`（拒绝一切带 `Origin` 的请求）、回环 Host、请求体 1 MiB、120 次/分钟（突发 30）。
- `auditOnFailure` 默认 `'block'`；只有用户设置（`allowAuditSkip`）可切换到 `'report_and_continue'`，客户端请求参数无法改变。
- 设置与菜单只以 `UiContribution` 描述符导出：`enabled`、`allowAuditSkip`、`auditRetentionDays`、`maxItemsPerRequest`、`selectionSnapshotTtlMinutes`。

协议、调用样例与"纯网页 GPT 不能直连 localhost"的说明见：

- `docs/agent/protocol.md`
- `docs/agent/configuration.md`

## 4. 真实执行的验证（全部离线）

环境：Windows，`$env:PATH="E:\nodejs;$env:PATH"`，清空 `HTTP_PROXY`/`HTTPS_PROXY`。

| 命令 | 结果 |
| --- | --- |
| `npx tsc -p tsconfig.json` | exit 0（全项目；含 `src/agent/**`、`tests/agent/**`） |
| `npm test` | **878 tests / 878 pass / 0 fail**（基线 760 + 本模块 118） |
| `npm run check:imports` | 通过：9 个模块、117 个文件、665 条导入，全部只依赖 contracts 与 core |
| `npx tsc -p tsconfig.test.json --outDir work/tsc/m13` | exit 0 |
| `node --test "work/tsc/m13/tests/agent/*.test.js"` | **118 tests / 118 pass / 0 fail** |

覆盖的 14 类（均在 `tests/agent`）：

| # | 要求 | 测试文件 |
| --- | --- | --- |
| 1 | 协议一致性（JSON-RPC/MCP、tools 映射、通知、批量拒绝） | `protocol.test.ts` |
| 2 | 输入校验（requestId、fields、strategy、itemRef、上限、时间、游标） | `validation.test.ts` |
| 3 | 能力未就绪（未接线、未来工具、字段缺失） | `capabilities.test.ts` |
| 4 | 权限与撤销（默认权限、禁用权限、只读客户端、撤销、显示名分离） | `permissions.test.ts`、`pairing.test.ts` |
| 5 | 错误实例/版本（AgentError、归一、映射、无堆栈） | `errors.test.ts`、`protocol.test.ts` |
| 6 | 幂等重放与冲突（重发同任务、同键不同内容、跨客户端、24 小时） | `idempotency.test.ts` |
| 7 | 范围快照（新建/读取/过期/不重读/不提升子条目） | `snapshot.test.ts`、`dryrun.test.ts` |
| 8 | 非文献过滤（笔记/附件/网页/删除/订阅/占位/跨库） | `filtering.test.ts` |
| 9 | 取消（进行中、已结束、他人任务、逐项 cancelled） | `cancel.test.ts` |
| 10 | 失败重试（仅可重试项、无项、未结束、重复调用、不自动重试） | `retry.test.ts` |
| 11 | 游标分页（检索、审计、变更、limit 收敛） | `pagination.test.ts` |
| 12 | 日志脱敏（details/summary、变更只存哈希、凭据不入日志） | `redaction.test.ts` |
| 13 | 审计故障（阻止写入、用户跳过、变更写失败待核查、无写入不报 item_changed） | `audit.test.ts` |
| 14 | 恶意输入（恶意 Origin、超大请求、未授权、Host/端口、速率、会话） | `security.test.ts` |
| 附加 | 快照过期、配对码一次性、重启中断标记、dryRun 不发请求 | `snapshot.test.ts`、`pairing.test.ts`、`restart.test.ts`、`dryrun.test.ts` |
| 附加 | HTTP 与 MCP 产生一致的任务/审计关联；断连不等于取消 | `audit-sharing.test.ts` |
| 附加 | 发现文件内容 | `discovery.test.ts` |
| 附加 | 可注入传输适配器（内存实现） | `security.test.ts` |

## 5. mock 与真实联调的明确区分

- **已证明（mock）**：协议分层、鉴权、快照与过滤、任务编排、幂等、取消、重试、审计与脱敏、HTTP 安全检查。
  使用的都是内存端口实现（`tests/agent/fakes.ts`）：内存文库、内存补缺、内存任务/审计/客户端/凭据存储、内存 HTTP handler。
- **未证明（真实）**：
  - 没有在 Zotero 内监听真实端口（`nsIServerSocket` 绑定是 12 的接线工作）；
  - 没有用真实 MCP 客户端（Codex/其它）连接，也没有验证其 `initialize`/会话行为；
  - 没有接真实文库（选择来源、条目类型判定、占位条目识别都取决于 12 的适配器）；
  - 没有接真实 03/04 补缺与 storage 写入，因此"只填空值/不覆盖"由端口实现保证，本模块不验证 Zotero 字段；
  - 没有接真实系统凭据库或插件目录文件；
  - 没有验证真实审计数据与 UI 同源（依赖 12 用 02 的 history/变更记录实现 `AgentActivityStore`）。
- **测试替身不得当作生产实现**：`tests/agent/fakes.ts` 的内存审计存储只是测试替身，13 没有、也不应有第二份生产审计存储。

## 6. 已知限制

1. **不做 stdio 桥接**（已确认决策）：Zotero 无子进程能力，避免强制用户安装 Node；只提供 Streamable HTTP。
2. **不提供 SSE**：`GET /mcp` 返回 405；客户端需用请求/响应式 MCP。规范允许服务端不提供该通道。
3. **传输绑定未实现**：只有可注入的 handler 与限速/会话/安全校验；真实 socket、随机端口监听、优雅关闭由 12 完成。
4. **快照只在本进程内**：进程重启后快照失效（返回 `not_found`），不会静默重读用户选择；这是有意行为。
5. **逐条目串行**：任务内部逐条目等待队列结果（并发由 core 队列与 12 的配置决定）；单个条目挂起会阻塞该批次后续条目，可用 `cancel_job` 中止。
6. **哈希退化**：有 WebCrypto 时用 SHA-256；不可用时退化为 FNV-1a（确定性但非密码学哈希），仅用于"是否变化"比对。
7. **凭据校验依赖注入的 vault**：`authenticate` 每次请求都会读取；vault 读取失败等同未认证（fail-closed）。
8. **审计故障策略是全局的**：没有"逐次跳过审计"的客户端入口，只有用户设置；避免 Agent 自授权绕过审计。
9. **材料读取/撤销未实现**：`get_abstract`、`get_text_chunks`、`revert_operation` 在能力发现中标 `available:false`，调用返回 `not_ready`。
10. **协议草案未与 01 复核签字**：`docs/agent/protocol.md` 是 13 的实现依据，契约冻结版本内没有对应文字，见第 9 节。
11. **官方文档未在线复核**：本次未访问 MCP/Zotero 官方文档（环境不联网），MCP 版本与语义依据任务单与本地契约；接入真实客户端前需按 AGENTS #6 重新核对。

## 7. 12 待接线事项

1. **入口注册**：在 `src/app` 里 `import { createAgentRuntime, createAgentHttpHandler, ... } from '../agent/index.js'`，
   按 `CompositionOptions` 注入 6 个端口后创建运行时；不要改 13 的目录。
2. **端点启停**：用 `nsIServerSocket` 监听 `127.0.0.1` 的**随机端口**，把请求转成 `AgentHttpRequest`
   （`method`、`path`、**小写 header**、`body` 字符串、`remoteAddress`），把 `AgentHttpResponse` 写回；
   关闭时调用 `sessions` 清理并停止监听。请求体读取要按 `AGENT_MAX_BODY_BYTES` 截断。
3. **端口发现文件**：用 `discoveryFilePath(<DataDirectory>/paper-enricher)` + `createDiscoveryInfo(...)` +
   `serializeDiscoveryInfo` 写文件；停止时删除。路径必须由调用方注入（13 不做文件 IO）。
4. **安全配置**：`security.expectedPort` 传真实端口；`allowedOrigins` 只接受用户显式添加的来源（默认空）；
   `rateLimit` 与 `maxBodyBytes` 可按设置调整。**不要把 8080 写死**，也不要绑定非回环地址。
5. **凭据与客户端存储**：用 `src/app/adapters/credentials.ts` 的 `CredentialStore` 适配 `AgentCredentialVault`
   （`put/resolve/remove/list` ↔ `store/resolve`），客户端元数据放 prefs 或存储层。
6. **审计同源**：用 02 的 history/变更记录实现 `AgentActivityStore`，确保 UI 与 Agent 读到同一份数据；
   `queryEvents/queryOperations` 收到 `cursor = "offset:<n>"`，顺序必须稳定（建议 `at` + id 倒序）。
7. **任务落盘**：实现 `AgentJobStore`（建议复用存储层 job 记录 + 24 小时幂等、90 天保留）。启动时调用
   `runtime.recoverInterruptedJobs()`，把上次未结束任务标为 `cancelled`/`process_restart`。
8. **文库与补缺端口**：`AgentLibraryPort` 必须返回原始条目（不要把非文献过滤掉，否则 `ignoredCount` 失真）；
   `AgentEnrichmentPort` 必须在写入前重查当前值、只填空值、返回 `operations`（含 `undoToken`）与 `attempts`。
9. **设置与菜单**：把 `runtime.contribution` 交给 11 渲染设置区块，把菜单项 `agent.pairing-code`、
   `agent.status`、`agent.revoke` 注册到工具菜单；`allowAuditSkip` 决定 `auditOnFailure`。
10. **构建**：把 `src/agent` 纳入打包（当前 `check:imports` 仅检查模块目录，13 不在模块列表里，需确认构建脚本覆盖）；
    不引入第三方依赖。
11. **端到端测试要求（给 12）**：在**隔离的 Zotero 配置**（独立 profile、临时文库）里验证：
    启动后写发现文件 → 用本地脚本 `initialize` → 配对凭据 → `get_selection` 忽略非文献 →
    `start_enrichment` 幂等重放 → `get_job`/`cancel_job`/`retry_failed` → `query_activity` 与 UI 历史一致 →
    重启后未完成任务为 `cancelled`/`process_restart`。**不要写真实用户文库**。

## 8. 未完成项（保持未勾选）

- 官方文档在线核对（MCP 2025-06-18 细节、Zotero 本地 API 授权与对象版本）——环境未联网，未验证。
- 真实 MCP 客户端联调（Codex/其它）与真实 `nsIServerSocket` 绑定——12 的接线工作。
- `get_abstract` / `get_text_chunks` / `revert_operation`——依赖 04 的定位片段与 02 的受控撤销，契约标为未来工具。
- 与 01 复核并冻结"协议文本"（本模块给的是实现依据，不是契约文本）。

## 9. 接口变更请求（交 01 / 02 / 12）

1. **`AgentSurface.searchItems` 缺游标入参**：契约返回 `AgentPage` 但入参没有 `cursor`，无法分页。
   13 以扩展方法 `searchItemsPage` 提供；建议契约在下次修订时给 `searchItems` 增加 `cursor: string | null`。
2. **`AgentJobView` 缺 job 级 `note`**：`status` 为 `partial` 时契约要求 `note`，但 `AgentJobView` 没有该字段。
   13 现在只能把说明放在逐项 `note` 里；建议补 `note: string | null`。
3. **`AgentJobItemResult` 缺写入结果引用**：无法直接告诉调用方"这一条写了什么、能不能撤销"。
   13 通过 `AuditEvent.operationId` + `get_changes` 间接表达；建议补 `operationIds: string[]`。
4. **`AgentCapabilities` 缺限额声明**：客户端看不到单次上限、快照 TTL、审计保留天数。
   13 只在 `AgentRuntime.config` 里提供；建议 `AgentCapabilities` 增加 `limits` 字段。
5. **`StorageService` 没有任务/审计查询能力**：`AgentJobStore` 与 `AgentActivityStore` 只能由 12 用存储层兜住。
   建议 02 在 `StorageService` 上补 `jobs?` / `activity?` 只读+追加端口，避免 12 直接依赖存储内部实现。
6. **`AgentClientIdentity.permissions` 不可变更**：权限调整需要"重写 identity"，13 目前用 `clients.save` 覆盖实现；
   建议契约明确"权限变更即重新配对或显式更新记录"的语义。
7. **`AgentPairingCode` 没有"使用状态"**：一次性语义只能由实现记住；建议补 `consumedAt: string | null`（可选）。
8. **缺少"用户显式跳过审计"的表达**：13 用配置项 `auditOnFailure` 表达；建议契约补一个具名设置键，
   以便 11 渲染、12 落 prefs 时命名一致（当前键名 `allowAuditSkip` 是 13 自定）。

## 2026-11-02：0.3.112 作者机构只读接口

新增 get_affiliations / AgentSurface.getAffiliations / AgentContentReader 可选 readAffiliation / AgentAffiliationView（契约 1.3.9）。13 只处理权限、参数、文献资格、批量状态和审计；12 注入 StorageService.affiliations.readAffiliation，不读取 university，不抓取、不调用 AI。保留国家/机构配对、ROR、原始机构字符串、通讯标记、来源和手工编辑状态；缺失、失败和未接线各自表达。READ_TOOLS 与 MCP readOnlyHint 均标只读。

依赖版本不变：TypeScript ^7.0.2、esbuild ^0.28.2、@types/node ^24.19.2；MCP 2025-06-18，Agent 协议 1.1.0。没有新增依赖。

验证：npx tsc -p tsconfig.test.json；node --test dist-test/tests/agent/affiliations.test.js dist-test/tests/agent/capabilities.test.js dist-test/tests/agent/protocol.test.js dist-test/tests/integration/agent-affiliations.test.js。4 文件 26 个不同用例通过（能力/协议/集成复用通过结果，机构文件修复测试夹具并增加取消异常用例后重跑10/10），未执行全量。npm run check:imports、python build.py、32 ZIP条目/10 XHTML解析通过。详见 docs/release/0.3.112-author-affiliations.md。

限制：存储没有逐作者-机构映射，不推断；当前客户端只调用 get_items 不会得到机构，需重新发现工具并调用 get_affiliations。原生安装和 MCP 单篇验证在完成前保持未验证，不将包内测试算作已安装验证。

0.3.112实机补证：用户安装后，登记active、manifest、MCP运行版本及包哈希一致。只读一篇1/3BZPGAVX，get_affiliations可发现，返回2机构/1国家；完整数据与插件存储一致、读取前后不变，无抓取或AI。证据work/0.3.112-native-affiliation-verification.json。发布分支codex/author-affiliations-0.3.112保留远端main独立云同步改动；补入此前误忽略的两个构建必需凭据模块源码，保持本机已测实现，不含真实密钥。
