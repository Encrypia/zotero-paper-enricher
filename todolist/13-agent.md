# 13-agent — Agent 接口、MCP 桥接与操作历史访问

状态：已实现并持续增补。2026-10-25 用户授权本次真实文献补缺及必要跨模块调试、备份更新插件；完成摘要/全文片段读取与审计修复，证据见文末，历史规划与未验证项保留。

## 2026-10-25 增补验收

- [x] get_abstract 读取已有摘要与来源，限制字符数，截断返回 partial，不触发生成。
- [x] get_text_chunks 复用已有本地 PDF 适配器，限制页数/片段/字符数，保留 fragment 定位及续读参数，来源不完整明确说明。
- [x] 真实 MCP initialize → tools/list → tools/call 验证，14 个工具；摘要/PDF 片段读取、摘要截断、片段续读和参数拒绝均有实测证据。
- [x] 审计持久化后端兼容无 structuredClone 沙箱；落盘错误向上传递，失败不提交内存状态；真实 store.json 与查询记录已验证。
- [x] 用户原目标文献按 fill_missing 提交检查：已有摘要与 PDF 均保留，无待补缺项，未创建 jobId；摘要前后保持一致、实际变更记录为零。
- [x] npm test 1016/1016，typecheck、imports、0.3.45 构建打包通过；交接见 [验证记录](../docs/agent/0.3.45-validation.md) 和 src/agent/HANDOFF.md。
- [ ] 在真实缺失字段条目验证摘要写入及 PDF 下载（本次原条目已有内容，没有触发这些路径）。
- [ ] OCR、可靠逐页定位与安全撤销。

## 目标

让具备本机工具访问能力的 GPT/Codex 等 Agent，通过结构化接口完成文献读取和插件任务调用，减少界面操控；用户与 Agent 查阅同一份操作记录。首版优先打通“固定选择 → 补缺失项 → 查询结果/取消 → 查看历史”。

## 文件归属

允许修改：`src/agent`、`tests/agent`、`docs/agent`，以及本任务清单和 `src/agent/HANDOFF.md`。在确有需要时于所属目录新增文件，不为空造目录或实现。

禁止修改：兄弟模块、`src/contracts`、`src/core`、`src/app`、`src/ui`、根入口和构建配置。不得为接通接口直接写 SQLite、调用任意脚本或绕过 storage。公共接口不足写入本模块 HANDOFF 的“接口变更请求”；入口注册、桥接打包和依赖装配交给 12。

## 前置依赖与协作

- **01-foundation**：冻结请求/响应、能力发现、客户端/权限范围、选择快照、幂等键、任务事件和审计引用契约；提供注入服务及 mock。
- **02-storage**：提供文献读模型、统一写入、任务/变更历史查询、分页导出与有条件撤销；13 不另建业务数据库或日志格式。
- **03/04**：通过公共契约提供摘要和全文任务能力；正文片段需 04 的页码/位置与材料边界契约。
- **11-ui**：提供当前选择快照和用户历史界面的公共适配接口；13 不读取 UI 内部私有实现。
- **12-integration**：注册本地端点、启动和关闭 MCP 桥接、接线配置、检查依赖并打包；01 与 12 不同时编辑根配置。

契约冻结前只做本模块协议草案、适配器和 mock；缺失能力返回明确的 unsupported/not_ready，不伪造实现或用跨目录补丁替代依赖交付。13 可在依赖就绪后开展，并在 12 发布前完成交接，不必按编号等到发布后。

## 建议接口能力（名称待 01 冻结）

| 能力 | 示例工具 | 输入/输出边界 |
| --- | --- | --- |
| 能力发现 | get_capabilities | 插件/协议/契约版本、就绪状态、支持工具与当前授权范围 |
| 固定选择 | get_selection | 快照编号、Zotero 实例标识、libraryID + itemKey、版本及忽略项计数；不能在异步处理中悄然重读选择 |
| 文献查询 | search_items、get_items | 题名/DOI/收藏夹/缺失字段过滤、分页和数量上限；明确仅文献与其他条目类型的区别 |
| 补全任务 | start_enrichment | 显式条目或固定快照、摘要/PDF 字段、fill_missing 策略、requestId；立即返回 jobId |
| 任务管理 | get_job、cancel_job、retry_failed | 进度、逐项结果、错误、来源及未完成状态；明确取消和重试范围 |
| 历史查阅 | query_activity、get_changes | 按客户端/时间/文献/任务筛选，游标分页和脱敏导出；与用户界面共用数据 |
| 材料读取（后续） | get_abstract、get_text_chunks | 按授权读取，返回来源/页码/位置；正文有请求数量与字符上限，不将全文塞进工具日志 |
| 条件撤销（后续） | revert_operation | 调用 02 的受控撤销；当前值与插件写入值不一致则报告冲突，不能覆盖用户后续编辑 |

第一期不开放覆盖、删除、任意代码执行或任意文件路径读取。后续 AI、简记、关键词、引文网络、指标和推荐能力，待相应模块就绪后通过同一契约扩展，不在本任务重写业务逻辑。

## To-do

### 协议与调用

- [x] 只读检查当前源码与 01/02 的实际交付，核对适用的 Zotero 本地 API 和 MCP 官方文档；记录版本与兼容限制，不假定规划 API 已存在。
  - 证据：已逐条核对 `src/contracts/agent.ts`（v1.2.0 的 13 项增补）、`storage.ts`/`services.ts`/`jobs.ts` 与 `src/core/index.ts`，未假定规划 API 存在。
  - 2026-10-25 已在线复核 MCP 2025-06-18 Tools 与 Zotero Local API 官方文档，见 HANDOFF 文末；Zotero Local API 23119 实机连接不可用，运行验证走插件 MCP。
- [x] 在 `docs/agent` 定义 HTTP 请求/响应与 MCP 工具映射草案；错误码、schemaVersion、可空值、分页和数量限制一致，交由 01 冻结公共签名。
  - 证据：`docs/agent/protocol.md`（方法/工具映射、错误码表、可空值、游标分页、限额）、`docs/agent/configuration.md`。
- [x] 实现 get_capabilities，使未就绪或未授权能力明确可见；协议版本不兼容时给出结构化错误。
  - 证据：`tests/agent/capabilities.test.ts`（未接线全不可用、未来工具 unavailable、字段缺失）、`tests/agent/errors.test.ts`、`protocol.test.ts`（protocol_mismatch）。
- [x] 实现固定选择快照与文献检索/读取适配。身份绑定 Zotero 实例和 libraryID + itemKey；不以数值 itemID 作为跨实例唯一标识。
  - 证据：`tests/agent/snapshot.test.ts`（新建/读取/过期不重读）、`filtering.test.ts`、`validation.test.ts`（拒绝数值 itemID）。
- [x] 选中文献补缺直接提交任务，不强制再扫描、预览或逐篇确认；保留可选 dryRun。忽略笔记、附件、网页、已删除/订阅条目和已知插件占位条目，不把子附件/笔记提升为父文献。
  - 证据：`tests/agent/filtering.test.ts`（7 类忽略 + 不提升父条目）、`dryrun.test.ts`、`snapshot.test.ts`。
- [x] 通过公共服务提交仅摘要、仅 PDF 或两者的 fill_missing 任务；返回 jobId，读取进度、来源与逐项结果，保留已有字段和附件。
  - 证据：`tests/agent/retry.test.ts`、`audit.test.ts`、`dryrun.test.ts`（已有字段按 fill_missing 保留并计入 skippedCount）；补缺由注入的 `AgentEnrichmentPort` 提供（mock）。
- [x] 复用 01 的队列、取消、限速和幂等机制。幂等键关联客户端、实例及 requestId；同一键不同请求内容应冲突，同请求重发返回原任务，不重复写入或下载。
  - 证据：`idempotency.test.ts`（重放/冲突/跨客户端/24 小时）、`cancel.test.ts`、`src/agent/jobs.ts` 使用 core `createJobQueue`。
- [x] 实现任务查询、停止及仅失败项重试。断连不等于取消，超时不等于写入失败；结果不确定时先查任务与变更，不盲目重放。重启后的任务恢复/中断状态由公共契约明确。
  - 证据：`retry.test.ts`、`cancel.test.ts`、`restart.test.ts`（cancelled + process_restart）、`audit-sharing.test.ts`（轮询不取消）。

### 本地 HTTP 与 MCP

- [x] 在模块内实现可注入传输适配器；基础文库访问优先复用 Zotero 本地 API，插件任务通过公共服务和 storage。涉及 Zotero 10 写入时核对本地授权、Zotero-Server-ID 和对象版本，不能复用云端版本号。
  - 证据：`src/agent/transport.ts`（`AgentTransport` + `createMemoryTransport`，未启动时拒绝请求）、`src/agent/http.ts`（`AgentHttpHandler`/`AgentHttpRequest`/`AgentHttpResponse`，无真实 socket）、`tests/agent/transport-helpers.ts`（内存 HTTP）、`security.test.ts`（传输适配器测试）、`audit-sharing.test.ts`。
  - 说明：本模块不写 Zotero 字段（写入在 `AgentEnrichmentPort` 后由 storage 负责），因此未核对 Zotero-Server-ID/对象版本；真实绑定与写入核对留给 12。
- [ ] 实现本机 MCP stdio 桥接，所有工具返回结构化结果；stdout 只用于 MCP 消息，诊断写 stderr 且脱敏。桥接的运行环境、启动/关闭和打包要求写入 HANDOFF，交给 12 接线。
  - **本项按已确认决策不实现**：Zotero 无子进程能力，改为 MCP Streamable HTTP（`POST /mcp`），不强制用户安装 Node。见 HANDOFF 第 6 节与 `docs/agent/protocol.md`。
- [x] 本地 HTTP 仅绑定回环地址，校验 Host/Origin 和客户端授权，限制请求大小和速率；测试无 Origin 的获准本机客户端、恶意网页 Origin 和未授权请求，不将“来自 localhost”当作充分授权。
  - 证据：`tests/agent/security.test.ts`（无 Origin 通过、`https://evil.example`/`null`/空 Origin 403、Host 与端口校验、413、429、401、405、415、404、坏 JSON）。
- [x] 设计并实现客户端配对、可撤销凭据和权限范围校验；将已配对 clientId 与客户端自报名称分开。凭据不出现在工具参数样例、命令参数、日志或提交中；使用的凭据服务由 01/12 约定。
  - 证据：`src/agent/pairing.ts`、`tests/agent/pairing.test.ts`（一次性、5 分钟过期、锁定、名称清洗、日志无凭据）、`permissions.test.ts`（撤销即刻失效、显示名与 clientId 分离）。
- [x] 明确读取、fill_missing、创建笔记、外发材料、AI 预算等权限相互独立；获得补缺权限不等于授权覆盖/删除或付费 AI 批处理。遵守已有授权，避免每次重复确认普通获准补缺操作。
  - 证据：`src/agent/surface.ts` 的 `TOOL_REQUIRED_PERMISSIONS` + 契约 `checkPermission`；`permissions.test.ts`（禁用权限被 `validatePairingPermissions` 拒绝、只有 read 不能补缺）。
- [x] 在 `docs/agent` 提供不含真实密钥的配置及调用样例，说明纯网页 GPT 需要本机桥接和客户端支持；不得承诺所有聊天产品直接连接本机 localhost。
  - 证据：`docs/agent/configuration.md` 第 5 节（浏览器同源/PNA 原因与可用路径）、第 3 节占位值样例。

### 用户与 Agent 共用操作记录

- [x] 与 01/02 对齐“任务事件”和“实际变更”契约。调用时贯穿 actor/clientId、requestId、jobId、operationId、时间、实例、文库与条目键；UI 与 Agent 请求均走同一可审计服务路径。
  - 证据：`src/agent/activity.ts`、`src/agent/jobs.ts`；`tests/agent/audit.test.ts`（事件逐字段校验）、`audit-sharing.test.ts`（operationId 串起事件与变更）。
- [x] 来源尝试记录服务商、来源 URL、DOI 校验、重试/限流/跳过原因和最终状态；实际变更关联字段/附件、写前/写后版本、内容摘要/哈希及受控变更记录引用。请求已受理不能记为写入成功。
  - 证据：`jobs.ts` 逐 attempt 写 `provider_attempt`，`item_changed` 带 `operationId`；`audit.test.ts`（受理后未完成时无 item_changed）、`retry.test.ts`（来源错误保留、可重试标记）。
  - 限制：来源 URL/DOI 校验由补缺端口给出，13 只记录 `provider`/`status`/`errorCode`/`note`。
- [x] 接入 02 的写前记录与变更提交结果；审计前置记录不可写时阻止新写入，写入成功但最终日志失败应标为待恢复/待核查，不报告为可直接重试的确定失败。
  - 证据：`tests/agent/audit.test.ts`（阻止且不建任务记录、`report_and_continue` 下 partial+待核查、变更写失败不产生 item_changed）。
  - 限制：02 的真实写前记录由 12 通过 `AgentActivityStore`/`AgentEnrichmentPort` 接线。
- [x] 实现按客户端、任务、操作、文献和时间的游标分页查询与脱敏导出；用户历史界面由 11 读取相同记录，13 不复制另一份审计存储。
  - 证据：`pagination.test.ts`、`audit.test.ts`（跨客户端查询被拒绝）、`src/agent/types.ts`（只有 `AgentActivityStore` 端口，无第二份存储实现）。
- [x] 普通日志不保存密钥或全文，正文读取仅记材料引用、范围/字符数和必要哈希；撤销所需旧值通过 02 的受控变更存储管理。材料外发只记录目的服务、材料范围及授权/预算引用，不复制请求正文。
  - 证据：`redaction.test.ts`、`pairing.test.ts`（日志无凭据）、`activity.ts`/`redact.ts`（正文键转字符数 + Omitted）。
  - 限制：本模块不做材料外发；相关审计字段只表达权限与范围引用。
- [x] 不将客户端自报身份视为可信认证，不记录或声称获取模型内部思考；若观察到用户或其他插件改动，标记为 external/unknown，不能冒认为某 Agent 操作。记录完整性和保留策略需说明，不声称本地日志天然防篡改。
  - 证据：`permissions.test.ts`（displayName 非认证依据）、`HANDOFF.md` 第 6/7 节（保留期与"不声称防篡改"，external/unknown 语义留给 02 变更记录）。

### 测试、交付与后续扩展

- [x] 在 `tests/agent` 覆盖协议一致性、输入校验、能力未就绪、权限/撤销、错误实例/版本、幂等重放和冲突、范围快照、非文献过滤、取消、失败重试、游标分页、日志脱敏、审计故障及恶意输入。
  - 证据：`npx tsc -p tsconfig.test.json --outDir work/tsc/m13 && node --test "work/tsc/m13/tests/agent/*.test.js"` → 118 tests / 118 pass；覆盖表见 HANDOFF 第 4 节。
- [x] 使用 mock 证明 HTTP 与 MCP 调用产生一致的任务/审计关联；另向 12 提交隔离 Zotero 配置的端到端测试要求。mock 通过不算真实联调通过，不安装到真实配置或写真实文库。
  - 证据：`tests/agent/audit-sharing.test.ts`；端到端要求见 HANDOFF 第 7 节第 11 条；HANDOFF 第 5 节明确 mock/真实区分。
- [ ] 依赖就绪后，按公共契约接入有页码/位置的正文片段读取及安全撤销；未就绪时保留未完成项，不用任意文件读取或覆盖写入代替。
  - 保持未完成：`get_abstract`/`get_text_chunks`/`revert_operation` 在能力发现中标 `available:false`，调用返回 `not_ready`（`tests/agent/protocol.test.ts`）。
- [x] 完成 `src/agent/HANDOFF.md`：导出接口、contracts/协议/依赖版本、配置、真实执行的测试命令与结果、mock/真实验证区别、限制、接口变更请求和 12 待接线事项。
  - 证据：`src/agent/HANDOFF.md`（第 1–9 节，含 8 条接口变更请求）。

## 验收

具备本机访问能力的 Agent 可发现支持能力、获取固定文献范围并直接提交补缺任务，无需操控界面；非文献被忽略。任务可查询/取消，重复提交不重复执行。用户与 Agent 能按同一操作编号查到来源、实际变更及失败状态。鉴权、实例/版本和审计边界测试有证据；没有真实验证的功能保持未完成。

## 官方参考

- Zotero 本地 API：https://www.zotero.org/support/dev/web_api/v3/local_api
- Zotero 写入与版本控制：https://www.zotero.org/support/dev/web_api/v3/write_requests
- MCP 传输规范：https://modelcontextprotocol.io/specification/2025-06-18/basic/transports

实施时重新核对当前官方文档与实际运行版本，不把参考地址或规划中的工具名当成已支持能力。

## 交接记录

- 公共契约与协议版本：契约 `1.2.0`；Agent 协议 `1.0.0`；MCP 传输 `2025-06-18`（见 `src/agent/HANDOFF.md` 第 1 节）
- 实际修改范围：`src/agent/**`（17 个实现文件 + `HANDOFF.md`）、`tests/agent/**`（22 个测试/夹具文件，含 19 个 `*.test.ts`）、`docs/agent/**`（`protocol.md`、`configuration.md`）、本任务清单
- 已执行验证：
  - `npx tsc -p tsconfig.json` → exit 0
  - `npm test` → 878 tests / 878 pass / 0 fail（基线 760 + 本模块 118）
  - `npm run check:imports` → 通过（只依赖 contracts 与 core）
  - `node --test "work/tsc/m13/tests/agent/*.test.js"` → 118 / 118 pass
- mock 与真实的区别：全部为离线内存端口验证；未起真实端口、未接真实 MCP 客户端、未接真实文库/补缺/凭据库（见 HANDOFF 第 5 节）
- 接口变更请求：8 条，见 `src/agent/HANDOFF.md` 第 9 节（游标入参、job 级 note、operationIds、limits、storage 任务/审计端口、权限变更语义、配对码消费状态、审计跳过设置键）
- 未解决事项：
  - 官方文档在线复核（环境不联网）
  - 真实 `nsIServerSocket` 绑定、菜单注册、发现文件写入、端口启停（12）
  - 正文片段读取与安全撤销（等 04/02 契约能力）
  - 与 01 复核并冻结协议文本

- [x] 0.3.112：机构/国家只读 get_affiliations、权限与资格过滤、MCP发现、状态区分和storage接线；4文件26个不同相关用例。原生安装单篇验证完成前不勾选，见 docs/release/0.3.112-author-affiliations.md。

- [x] 0.3.112安装后单篇MCP机构读取：2机构/1国家，与插件存储一致，未修改文献；见发布说明。
