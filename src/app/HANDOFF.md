# 集成、兼容性与发布交接（12-integration）

状态：装配、构建与打包已完成并有自动化证据（含 13 Agent 接入面的接线）；**真实 Zotero 安装、
真实端口与实机共存未验证**（按约束不执行）。

## 1. 导出接口与契约版本

契约版本：**v1.1.3**（`src/contracts/version.ts` 的 `CONTRACTS_VERSION`，已冻结）。
本模块未修改 `src/contracts/**`、`src/core/**`、`src/modules/**`、`src/ui/**`、`types/**`、`AGENTS.md`、`docs/ARCHITECTURE.md`、`legacy/**`。

### 运行入口

| 文件 | 作用 |
| --- | --- |
| `src/bootstrap.js` | Zotero 引导入口。`registerChrome` + `loadSubScript('content/app.js')`，再调 `PaperEnricherRuntime.startup()`；处理主窗口加载/卸载；`shutdown` 先取消任务再停模块。 |
| `src/prefs.js` | 默认 prefs（`extensions.zotero.paper-enricher.*`，只有布尔/字符串/数字）。 |
| `src/manifest.json` | 版本 0.2.1，ID 与 0.1.6 相同（可原地升级 / 回退）。 |
| `src/app/entry.ts` | 打包产物 `content/app.js` 的入口：`startup / shutdown / onMainWindowLoad / onMainWindowUnload / app`。 |
| `src/app/windows/{scan,ai,recommend,settings}.ts` | 四个窗口脚本，自挂载 `src/ui/dom/*`。 |
| `src/app/index.ts` | `src/app` 的公共导出（装配、适配器、凭据、偏好）。 |

### `src/app` 公共导出（供 13 或后续集成复用）

| 领域 | 导出 |
| --- | --- |
| 装配 | `createPaperEnricherApp(options)` → `PaperEnricherApp`；`start/stop/state/onMainWindowLoad/onMainWindowUnload/menuContributions/createJobContext/pdfText/agent` |
| 生命周期 | `startup/shutdown/app`（entry） |
| 运行时契约 | `RuntimeZotero`、`RuntimeItem`、`RuntimeCollection`、`RuntimeMainWindow`、`RuntimeXulDocument`、`RuntimeXulElement`、`RuntimePrefs`、`RuntimeServices`、`RuntimeScope`、`assertRuntimeCapabilities()`、`isSupportedZoteroVersion()` |
| 适配器 | `createZoteroHttpClient`、`createZoteroFileFetcher`、`createZoteroLibraryGateway`、`createCollectionQuery`、`createZoteroFileBackend`、`createZoteroFulltextGateway`、`createPdfTextSource`、`createNotesExtraFieldStore` |
| 设置/偏好 | `createZoteroPrefAccess`、`createMemoryPrefAccess`、`PREF_ROOT`、`createPrefsSettingsStore`、`createPrefsCustomSourceRegistry`、`createPrefsUiPreferenceStore`、`UI_PREFERENCES_KEY` |
| 可选存储能力 | `withStorageStores`、`createBackendMetricsStore`、`createPrefsRecommendationStateStore` |
| 凭据 | `createCredentialStore`（`{backend: 'logins'|'file', resolve, store, remove, list}`）、`createAiCredentialProvider` |
| 界面接线 | `createUiBridge`（菜单注册/撤销、打开窗口）、`collectLocalMaterials`、`toAiWindowItems`、`titlesOf` |
| 日志/任务 | `createAppLogger`、`createZoteroLogSink`、`createJobContextFactory` |
| Agent 接入（13） | `createAgentIntegration`（→ `{ runtime, endpoint, contribution, settings, menuItems, start/stop/status/handleRequest/pairClient/revokeClient }`）、`createAgentEndpoint`、`createAgentEnrichmentPort`、`createAgentLibraryPort`、`createStorageActivityStore`、`createBackendAgentJobStore`、`createPrefsAgentClientStore`、`createAgentCredentialVault`、`createGeckoAgentSocketFactory`、`createZoteroDiscoveryWriter` |

### 服务装配（12 个，全部经 `createServiceContainer()` 注册并 `freeze()`）

| 服务 | 实现来源 | 备注 |
| --- | --- | --- |
| `identity` / `storage` | `02 createStorageServices()` | 注入真实 reader/writer/gateway + 落盘后端；再补 `collections`/`metrics`/`recommendationState` 三个可选能力 |
| `settings` | **本模块** `createPrefsSettingsStore` | 契约里没有模块工厂，prefs 持久化由集成方提供 |
| `abstract` / `affiliation` | `03 createAbstractService/createAffiliationService` | 注入 `HttpClient`、`settings`、`storage`（作为 `AbstractReader`）、自定义来源、凭据解析、`PdfTextSource` |
| `fulltext` | `04 createFulltextService` | 注入 `gateway`（4 个原生调用）、字节级 `FileFetcher`、`config`（含 `customSources`/`resolverMethods`/`resolveCredentialHeaders`）；`allowZoteroAttachmentCreation=false` |
| `citations` | `05 createCitationsService` | 注入 `settings`、`http`、`rateLimiter`（1100ms 间隔 + 60s 限流封禁）、`credentials.resolve` |
| `metrics` | `06 createMetricsService` | 来源 = 设置里的自定义来源（`partition`/`if`），Top 解析器**每次读 prefs**，改完立即生效 |
| `ai` | `07 createAiService` | 配置来自 `ui.preferences.aiConfig`；未配置 baseUrl/model 时 `config=null`（不报错）；凭据走 `AiCredentialProvider` |
| `notes` | `08 createNotesService` | `extra` 用 `createNotesExtraFieldStore(storage.extra)` 适配（整段文本 → 逐行差量） |
| `keywords` | `09 createKeywordsService` | 注入 `ai`、`storage`、`aliases`（prefs 的期刊别名表）、`authorKeywords`（读 `extra` + tags） |
| `recommendations` | `10 createRecommendationsService` | 注入 `citations/keywords/metrics/storage` + `collections` 端口 + `state` 端口 + 权重（prefs） |

模块（`createModuleRegistry()`）：`storage` → `settings` → `abstract`/`fulltext`/`ai`/`citations`/`metrics` → `notes`/`keywords` → `recommendations` → `ui`，共 11 个模块定义，**无循环依赖**（有测试）。服务在容器里预先注册，模块只负责顺序与生命周期事件（`module:started` / `module:stopped`）。

## 2. 真实 Zotero 绑定（`src/app/adapters`）

| 适配器 | 绑定的 Zotero API | 已核对来源 |
| --- | --- | --- |
| `http-client.ts` | `Zotero.HTTP.request(method, url, {responseType, timeout, headers, body, successCodes, followRedirects, errorDelayMax, noRetryOnThrottle})` | 参数按 `types/zotero.d.ts`；`successCodes` 收 100–599，让非 2xx 不抛错（契约要求） |
| `file-fetcher.ts` | 同上 + `responseType:'arraybuffer'` + `response` / `getResponseHeader` | 字节级校验 PDF magic 用 |
| `zotero-library.ts` | `Items.getByLibraryAndKeyAsync`、`Items.getAsync`、`Items.getAll(libraryID, onlyTopLevel, includeDeleted, asIDs)`、`Collections.getByLibraryAndKeyAsync`、`Collections.getByLibrary`、`Collections.get`、`item.getField/setField/saveTx/getTags/addTag/removeTag/getCollections/addToCollection/removeFromCollection/getCreators/setCreators/getAttachments/fileExists/deleted`、`new Zotero.Item(type)`、`Libraries.getAll/get/userLibraryID` | `xpcom/data/items.js:122`（getAll）、`dataObjects.js:338`（getByLibraryAndKeyAsync）、`data/collections.js:72`（getByLibrary）、`data/collection.js:205/230`（getChildCollections/getChildItems）、`data/item.js`（getCreators/addToCollection/removeFromCollection） |
| `file-backend.ts` | `Zotero.DataDirectory.dir`、`Zotero.File.putContentsAsync/getContentsAsync/createDirectoryIfMissingAsync` | `types/zotero.d.ts` 已声明 |
| `fulltext-gateway.ts` | `Attachments.getFileResolvers(item, methods, automatic)`、`Attachments.addFileFromURLs(item, resolvers, {onBeforeRequest, onAccessMethodStart})`、`item.getAttachments()` + `attachmentContentType` + `fileExists()`、`PDFWorker.getFullText(itemID, maxPages, isPriority, password)` | `xpcom/attachments.js:1275/1872`、`xpcom/pdfWorker/manager.js:612`（非 PDF 会抛错 → 转 `null`） |
| `prefs.ts` / `settings-store.ts` / `ui-prefs.ts` | `Zotero.Prefs.get/set`（`extensions.zotero.` 前缀分支） | `xpcom/zotero.js` 的前缀行为；插件默认值由 `xpcom/plugins.js:507 setDefaultPrefs()` 读取 XPI 根 `prefs.js` |
| `credentials.ts` | `Services.logins.searchLogins/addLogin/removeLogin`（探测可用性），否则 `<DataDirectory>/paper-enricher/credentials.json` | **未核对** Zotero 是否初始化 LoginManager；try/catch 探测，失败即退化 |

`ExtraFieldStore` 说明：契约的 `StorageService.extra` 已由 02 实现（按行匹配、可撤销），12 不需要另写
一个读 Zotero 的实现；12 提供的是 `createNotesExtraFieldStore()`——把 08 的"整段 extra 文本"写入适配成
逐行 `writeExtraLine()`（Linter 重排时不丢内容，且不会整段覆盖）。

## 2.5 13（Agent 接入面）的接线

契约 v1.2.0 的 `AgentSurface` 不在 `SERVICE_NAMES` 里，由本模块单独装配（`src/app/agent/`）。

| 组成 | 文件 | 说明 |
| --- | --- | --- |
| 装配 | `src/app/agent/integration.ts` | `createAgentIntegration()` → `{ runtime, endpoint, contribution, settings, menuItems, start/stop/status/handleRequest/pairClient/revokeClient }` |
| HTTP 端点 | `src/app/agent/http-server.ts` | `createAgentEndpoint()`：绑定 → handler → 发现文件；请求解析/限额/超时；`handle()` 供测试直接调用 |
| 补缺端口 | `src/app/agent/enrichment.ts` | `createAgentEnrichmentPort()`：`fill_missing` + 写前重查 + 只填空值 |
| 端口实现 | `src/app/adapters/agent-library.ts`、`agent-store.ts`、`agent-socket.ts` | 文库 / 审计 / 任务 / 客户端 / 凭据 / socket / 发现文件 |
| 设置渲染 | `src/app/windows/agent-settings.ts` + `windows/settings.ts` | 用 11 的 DOM 辅助渲染 13 的 `settingsSections` |

### 13 要求的 6 个端口

| 端口 | 实现 | 关键点 |
| --- | --- | --- |
| `AgentLibraryPort` | `createAgentLibraryPort({ zotero })` | `listSelection` 返回**原始**条目（含笔记/附件/网页），`ignoredCount` 才不会失真；`missing.fulltext` 以"有本地 PDF 文件"为准；`search` 支持 text/collection/missingField + offset/limit |
| `AgentEnrichmentPort` | `createAgentEnrichmentPort({ services })` | 只走 `abstract`/`fulltext` 服务 + `storage.writeAbstract`；写入前重查、只填空值、`needsReview` 不自动写；`operations` 带 `undoToken`；全文只报告来源不下附件 |
| `AgentActivityStore` | `createStorageActivityStore(backend)` | **同一份 storage 数据**：事件/变更写 `provenance` 记录；`item_changed` 额外写入条目 history scope（UI 的 `storage.history()` 能直接看到）；查询按 `at`+id 倒序，`cursor` 支持 `offset:<n>` |
| `AgentJobStore` | `createBackendAgentJobStore(backend)` | 复用 storage 的 `job` 记录种类；`findByKey` 取最近创建 |
| `AgentClientStore` | `createPrefsAgentClientStore(prefs)` | prefs `agent.clients`，只有元数据（无密钥） |
| `AgentCredentialVault` | `createAgentCredentialVault(credentialStore)` | 复用 `adapters/credentials.ts`：系统凭据库 → 独立文件降级 |

### 端点与生命周期

- 绑定：`nsIServerSocket.init(0, loopbackOnly=true)`，**随机端口**；`expectedPort` 传给 13 做 Host 校验；
  真实实现在 `adapters/agent-socket.ts`，测试注入 fake（`tests/integration/helpers/fake-agent.ts`）。
- 发现文件：`discoveryFilePath(<DataDirectory>/paper-enricher)` → `agent-endpoint.json`，
  含 `service: zotero-paper-enricher-agent`、`port`、`url`、协议版本与"不是 8080/23119"的说明；停止时删除。
- 启动顺序：`agent` 模块 `requires: ['identity','storage','abstract','fulltext','settings']`，
  排在 `ui` 之前；`start()` 先 `recoverInterruptedJobs()`（把上次 running 的任务标
  `cancelled` + `interruption.reason='process_restart'`），再起端点，然后重新装配一次菜单。
- 停止：`stop()` 关闭连接与监听、删除发现文件、`whenIdle()`；已配对凭据保留（撤销需用户显式操作）。
- 菜单：13 的 `UiContribution.menuItems`（`agent.pairing-code` / `agent.status` / `agent.revoke`）
  由 `createUiBridge` 的 `extraTools` 装配到工具菜单，13 不接触 `src/ui`。
- 设置：13 的 `settingsSections` 通过窗口参数传给设置窗口，用 11 的 `createElement` 渲染，
  写回 prefs `agent.settings`；`AgentRuntime` 的 limits/auditOnFailure 在启动时快照。

## 3. 配置项

| prefs 键（完整名） | 类型 | 默认 | 用途 |
| --- | --- | --- | --- |
| `extensions.zotero.paper-enricher.logLevel` | string | `info` | 日志级别（当前启动固定 info，键留给排障） |
| `extensions.zotero.paper-enricher.ui.preferences` | string(JSON) | `""` | 界面偏好：Top 名单、别名表、批次、容器容量、AI 配置（只含 credentialRef） |
| `extensions.zotero.paper-enricher.settings.index` | string(JSON) | `""` | 已保存设置的模块列表 |
| `extensions.zotero.paper-enricher.settings.<moduleId>` | string(JSON) | 无 | 模块 → 字段 → 途径（开关/顺序/模板） |
| `extensions.zotero.paper-enricher.sources.<field>` | string(JSON) | 无 | 自定义 HTTP 来源 |
| `extensions.zotero.paper-enricher.recommend.weights` | string(JSON) | `""` | 推荐五项权重覆盖 |
| `extensions.zotero.paper-enricher.state.recommendations` | string(JSON) | `""` | 推荐状态（不感兴趣/已读/稍后读/已忽略） |
| `extensions.zotero.paper-enricher.agent.settings` | string(JSON) | 见 `DEFAULT_AGENT_SETTINGS` | Agent 开关、审计跳过、保留天数、单次上限、快照 TTL、Origin 白名单 |
| `extensions.zotero.paper-enricher.agent.clients` | string(JSON) | `[]` | 已配对客户端元数据（无密钥） |
| `extensions.zotero.paper-enricher.agent.instanceId` | string | 首次生成 | Agent 实例标识；跨实例不得混用任务与快照 |

数据文件：`<Zotero 数据目录>/paper-enricher/store.json`（+ `.bak`）、`credentials.json`、
`agent-endpoint.json`（仅运行期存在）。
**密钥只出现在系统凭据库或 `credentials.json`，不进 prefs、不进日志、不进导出。**

## 4. 依赖版本

| 依赖 | 版本 | 用途 |
| --- | --- | --- |
| TypeScript | `^7.0.2`（安装 7.0.2） | 类型检查与测试编译 |
| `@types/node` | `^24.19.2` | 测试与脚本 |
| **esbuild** | `^0.28.2`（新增 devDependency） | 单文件 IIFE 打包，`target: firefox115` |
| Node | v24.22.1（实测） | 构建/测试 |
| Python | 3.8.5（实测） | `build.py` 打包 |

XPI 内**不含任何 node_modules**：依赖全部内联进 bundle。

## 5. 实际执行的验证命令与结果

环境：Windows，`$env:PATH="E:\nodejs;$env:PATH"`，清空 `HTTP_PROXY`/`HTTPS_PROXY`。

```text
npx tsc -p tsconfig.json                            → exit 0
npm test                                            → tests 886 / pass 886 / fail 0（基线 878 + 新增 8）
node scripts/check-imports.mjs                      → exit 0（10 个范围 = 9 模块 + agent、134 文件、780 导入）
npm run build（node scripts/build.mjs）              → exit 0（5 个 bundle，883 622 B；含 Agent 标记校验）
python build.py（连跑两次）                          → exit 0（12 条目，SHA256 f18b37de…f2dc，两次一致）
node --test "dist-test/tests/integration/*.test.js" → tests 44 / pass 44 / fail 0
```

集成测试清单（`tests/integration/`）：

| 文件 | 覆盖 | 结果 |
| --- | --- | --- |
| `assembly.test.ts` | 12 服务齐全 + 容器冻结、可选能力注入、模块拓扑顺序（含 agent 在 ui 之前）、启动/停止事件与逆序、循环依赖检测、启动回滚、缺依赖拒绝、容器守卫、越界导入（真实目录通过 + 构造夹具被拒） | 12/12 |
| `bootstrap.test.ts` | fake Zotero 下的 startup/shutdown、三处菜单注册与注销、窗口加载/卸载、重复启动不重复菜单、缺 API 快速失败、shutdown 取消在跑任务、菜单命令打开对应窗口并带范围/标题/收藏夹条目、无选中时提示 | 12/12 |
| `scenarios.test.ts` | 仅摘要、仅 PDF、无 DOI、中文扫描件、重复条目、多页引文（游标翻页）、限流（429 后不再请求）、只读文库、用户并发修改 | 9/9 |
| `agent.test.ts` | 13 装配与菜单描述符、未配对 401、缺 `fill_missing` 时 `unauthorized` 且零写入零请求、端点启停（回环 + 随机端口 + 发现文件写/删）、socket 请求→HTTP 响应、非回环 Host 拒绝、重启恢复（`cancelled` + `process_restart`）、审计同源（`storage.history` 含 agent 记录与 `clientId`）、停止后不再接受请求 | 8/8 |
| `packaging.test.ts` | esbuild 产物齐全且无 .md/.gitkeep/.ts/node_modules、IIFE 全局名、XPI 条目集合、两次打包哈希一致、manifest 版本/ID/版本范围、**XPI 内含 Agent 运行时代码** | 3/3 |

### 5.1 真机联调修复（0.3.6 → 0.3.7）：全库扫描误把附件当文献、检索页被清空

真实 Zotero 上通过 MCP 调用 `search_items` 返回 `internal error`，`describeThrown()` 揭示真实消息：

```text
getAttachments() cannot be called on attachment items
```

- 根因 1：`Zotero.Items.getAll(libraryId, false, false, true)` 的 `onlyTopLevel=false` 让它返回
  附件、笔记、批注等子条目；`toEntry()` 对每条都调用 `getAttachments()` 计算
  `missing.fulltext`，附件条目上该调用在 Zotero 内部抛错。
- 修复 1（`src/app/adapters/agent-library.ts`）：
  - 全库扫描改 `getAll(libraryId, true, false, true)`（只取顶层文献），既避开子条目也更快；
  - `hasLocalPdf()` 对非文献条目（`isRegularItem() === false` 或 `isAttachment()`）直接返回
    `false`，并对 `getAttachments()` 兜底 `try/catch`；
  - 新增 `readField()` 包装 `getField()`，字段对条目类型不适用时按空串处理。
- 根因 2（0.3.7）：报错修掉后 `search_items` 返回 `status: success` 但 `items: []`——
  扫描结果含无题名的独立笔记与网页条目，排序时它们（`title` 为空）排在最前，占满
  `limit` 个分页槽位；13 的 `filterBibliographicEntries()` 事后把它们过滤掉，于是**整页被清空**。
- 修复 2：`search()` 只产出文献条目（`isSearchableItem()`：排除
  note/attachment/annotation/webpage/snapshot，与 13 的 `NON_BIBLIOGRAPHIC_ITEM_TYPES` 对齐），
  分页因此不再出现空洞；`listSelection()` 仍返回**原始**条目，13 统计 `ignoredCount` 不受影响
  （契约 13 §7.8）。
- 回归测试：`tests/agent/library-adapter.test.ts`（4 项）——
  扫描参数为 `[1, true, false, true]` 且只返回顶层文献、附件条目作为 `items` 传入时不抛错、
  检索页不含笔记/网页、顶层文献缺 PDF 时 `missing.fulltext === true`。

```text
npx tsc -p tsconfig.json         → exit 0
npx tsc -p tsconfig.test.json    → exit 0
node --test "dist-test/tests/**/*.test.js" → tests 927 / pass 927 / fail 0
node scripts/check-imports.mjs   → exit 0（10 个范围、134 文件、781 导入）
python build.py                  → exit 0（16 条目，0.3.7 SHA256 c8b4e1d9…2d15）
```

**真机证据（0.3.7 实测，Zotero 10.0.6 / 文库 2731 条、1215 篇 journalArticle）**

| 调用 | 结果 |
| --- | --- |
| `initialize` | 200，`protocolVersion 2025-06-18`，`pluginVersion 0.3.7`，`protocolVersion(agent) 1.1.0`，`contractsVersion 1.3.0` |
| `tools/list` | 12 个工具，含 `get_note` / `get_keywords` |
| `search_items { text: null, limit: 2 }` | 200，`items` 2 条 + `nextCursor v1.28868ad2.2`（0.3.6 此处为空） |
| `search_items` 游标翻页（`limit 3`，cursor `…3` → `…6`） | 第 2 页返回不同的 3 条，`nextCursor` 正常推进 |
| `search_items { missingField: "fulltext", limit: 3 }` | 200，只返回缺本地 PDF 的文献 |
| `get_items`（真实 key `TVTM9RW2`、`V3SU7PH7`） | 200，返回真实题名与 DOI（`10.3390/s25154641`、`10.3390/rs18132066`） |
| `get_note`（同一批 key） | 200，`hasNote: false`、`variants: []`、`remark: null`（插件尚未生成简记，属预期） |
| `get_keywords`（同一批 key） | 200，`index: null`（插件尚未生成关键词，属预期） |
| `get_capabilities` | 200，`ready: true`，12 个工具 `available: true` |

数据侧交叉核对：`E:\Zotero\paper-enricher\` 下不存在 `ai_note` 存储文件，因此
`hasNote: false` / `index: null` 是真实状态而非读取失败；两种 AI 通道都尚未产生过内容。

### 5.2 真机反馈修复（0.3.11 / 0.3.12）

- **条目列表列**：`src/app/item-tree-columns.ts` 用 `Zotero.ItemTreeManager.registerColumn()`
  注册 7 列（`peTop` / `peCountry` / `peInstitution` / `peQuartile` / `peImpactFactor` /
  `peNote` / `peKeywords`），列选择器里可见（`showInColumnPicker` + 子菜单），
  `start()` 注册、`stop()` 注销。`dataProvider` 必须同步，所以用内存缓存：
  未命中先返回空串、后台读 storage，读到后 `refreshColumns()` 重画；TTL 30 秒后重新读取，
  因此别的窗口写入后无需跨窗口通知。非文献条目直接返回空，不查库。
- **0.3.12 修正**：Zotero 的列定义校验要求 `width` 是**字符串**（传数字会让
  `registerColumn()` 静默返回 `false`，列选择器里就看不到）；`dataKey` 会被加上插件
  前缀后才传给 `dataProvider`，注销也必须用注册返回的前缀键。两点都已按 Zotero
  `pluginAPI/itemTreeManager.js` 的 `optionTypeDefinition` 与 `pluginAPIBase.mjs`
  的 `_namespacedMainKey()` 核对。
- **AI 总结与补全一致**：列表显示每篇已有简记/标签，默认只勾选缺简记或缺标签的条目，
  执行时只补缺口（已有内容不覆盖并说明）。
- **列表不再显示行内提示**：`cellFromView()`/`titleCell()` 把 `hint` 放进 `title` 与
  `aria-label`，单元格只显示数值本身。
- **0.3.12 补全流程简化**：打开窗口即 `refreshLocal()` 只读载入本地状态（摘要显示字数、
  全文显示有无，空值显示「无」）；只剩「补充缺失」一个动作 = `fillGaps()`（查询缺口 →
  自动写入 → 重新载入本地状态），去掉了「扫描缺口 / 执行写入 / 重试未完成」三个按钮。
- **0.3.13**：范围不再由界面选择——窗口的范围只来自打开方式（选中条目 / 收藏夹），
  `#scope` 下拉已删除；状态行只显示「已选 N 篇 · 待补 M 篇」。
- **0.3.14**：设置面板的供应商排序改成白底词条（chip）样式，序号 1/2/3 标在词条最前；
  AI 区新增「服务商」下拉（`src/ui/ai-providers.ts`：OpenAI / Anthropic / DeepSeek /
  OpenCode Go / 自定义），选中后自动填接口地址。
- **0.3.15**：模型不再写死默认值——`src/app/ai-models.ts` 的 `createAiModelLister()` 用
  `GET {baseUrl}/models` 拉取账号实际可用的模型（凭据与 AI 服务共用同一个
  `AiCredentialProvider`，只传凭据引用），设置里模型变成下拉 + 「获取模型列表」，
  选服务商时自动拉一次，取不到可切「自定义…」手填。OpenCode Go 地址为
  `https://opencode.ai/zen/go/v1`（由用户提供）。
- **0.3.16**：补全列表按反馈重排——去掉「期刊指标」列（Top/分区/IF 已覆盖），
  新增「被引 / 参考文献」两列（本次统计优先，退回已缓存的一跳边数），机构列只显示
  「N 所」（完整列表进 tooltip），标题列加宽到 32% 并单行省略，其余列按内容收窄；
  引用抓取默认开启（否则计数列永远空）。条目列表新增 `peCiting` / `peReferenced` 两列，
  列选择器里通过 `popupshowing` 装饰出一个与「更多列」同级的
  「列（Paper Enricher）」子菜单（Zotero 没有插件扩展点，装饰失败时列仍在顶层不丢失）。

- **0.3.17**：图标接入——`icon.png` 缩成 16/32/48 三份放进 `content/icons/`，
  用在四处：设置侧栏的「论文补全」入口（`PreferencePanes.register({ image })`）、
  文献/收藏夹右键菜单项与工具菜单项（`menuitem-iconic` + `image`，含「AI 接入」）、
  列选择器的「列（Paper Enricher）」子菜单（`menu-iconic` + `image`）。

- **0.3.18**：列选择器分组修正——Zotero 的列列表是 `视图 → 列`（`#column-picker-submenu`），
  每次 `popupshowing` 会 `replaceChildren()` 重建，所以装饰必须放在**冒泡阶段**
  （Zotero 的内联处理器先跑）并配合 `popupshown` 与下一帧重试；同时把列注册改回
  `columnPickerSubMenu: true`，装饰失败时列仍留在内置「更多列」里，不会再散到根目录。
  取不到列下标时用列名兜底（同名列出现多次则不搬）。失败原因写入
  `<数据目录>/paper-enricher/column-picker.log`。

- **0.3.19**：设置窗口不再显示逐项改动提示——`setFieldEnabled` / `setProviderEnabled` /
  `moveProvider` 只写库不刷消息（`persist(mod, null)`），设置顶部不会每点一下就多一条
  「已启用 / 已调整」；只有显式「保存」按钮与错误/警告仍会提示。排序列表行距收紧
  （`line-height:1.7`、去掉竖向 padding），复选框移到行首，序号与名称跟在其后，
  上移/下移改成 18×18 的 `↑` / `↓` 图标按钮（说明放在 `aria-label` 与 `title` 里，
  首行不显示 ↑、末行不显示 ↓）。

- **0.3.20**：设置里可以直接填 API Key——`src/app/ai-credential.ts` 的
  `createAiCredentialManager()` 按服务商分配凭据槽（`pe-ai.<providerId>`），
  密钥本体写进系统凭据库（`Services.logins`，不可用时退回数据目录内独立文件），
  prefs 只留引用，界面只显示遮蔽标签。设置顺序改为 **服务商 → 接口地址 → API Key →
  模型 → 超时**：没有密钥时不允许「获取模型列表」（「保存密钥」成功后自动拉一次），
  切换服务商时按该服务商查询是否已有密钥。保存后通过 `applyAiConfig` 让运行中的
  AI 服务立即改用新配置，不必重启 Zotero。

- **0.3.21**：期刊别名表移除，改为「期刊信息」按钮 + 独立窗口。缓存直接复用 storage 已有的
  `metrics` 记录（键为期刊键），新增 `src/ui/journal-catalog.ts`（`summarizeJournal()`、
  `isJournalCacheFresh()`，纯逻辑）与 `src/app/journal-catalog.ts`（`list()` / `freshMetrics()`）。
  扫描时先查本地缓存：命中且未超过有效期（默认 180 天）就直接用，不再打指标接口；
  `ScannedItem.metricsFromCache` 让 `planWrites()` 跳过重复写入，并说明原因。
  窗口列出期刊名/简称别名/ISSN/分区/IF/Top/指标条数/更新时间，带「更新全部期刊」
  （逐期刊重新查询并写回，可停止）与「刷新列表」。已用 `tests/integration/journal-catalog.test.ts`
  （4 项）覆盖聚合、新鲜度与列表。

- **0.3.22**：菜单图标修正——新版 XUL 不再从 `image` 属性取图标（Zotero 自身也改用
  `list-style-image`，见 `.zotero-menuitem-relate-items`），所以菜单项与列子菜单都同时
  设置 `class="menuitem-iconic"` / `menu-iconic` 与内联
  `style="list-style-image:url(...)"`。另外 `icon.png` 四周是不透明近白底，直接缩到 16px
  在浅色菜单上几乎看不见：改为按背景色抠出透明底、裁到内容框后重出 16/24/32/48 四档。

- **0.3.23**：设置面板交互重做——「推荐、容器与 AI」区块改为**只建一次并复用同一批
  DOM 节点**（模块区块仍每次重画），解决"保存密钥后地址与密钥被清空"（每次写库触发重画，
  输入框被模型旧值覆盖）。AI 区改为：服务商 → 接口地址 → API Key → 模型（**单个可编辑
  文本框 + `datalist` 建议**）→ 超时；去掉「保存密钥 / 清除密钥 / 保存 AI 配置」按钮，
  点 **「获取模型列表」** 即保存密钥与配置并读取模型（模型为空时自动填第一个，之后仍可手改）；
  地址/模型/超时回车或失焦即保存。数字项（每批数量、容器容量、字符上限）去掉保存按钮，
  **回车即保存**。Top 期刊名单也改为一个按钮 + 独立窗口（`top-journals.xhtml`，
  `parseTopJournalList()` 忽略空行与 `#` 注释、按大小写去重，Ctrl/Cmd+S 或「保存名单」写入）。

- **0.3.24**：设置提示按区块就地显示——`UiMessage` 增加可选 `scope`（`'ai'` / `'preferences'`），
  `setAiConfig` 不再推「AI 配置已保存」，`testConnection` 与偏好校验消息带 `scope`；
  设置窗口顶部只渲染**无归属的全局消息**，AI 的保存/连接结果渲染在 AI 区块内、
  偏好校验渲染在「推荐、容器与期刊」区块内（各最多 3 条，`renderScoped()`）。

- **0.3.25**：列菜单分组修正。两个根因：① 这版 Zotero 的方法叫 `ItemTree#getColumns()`
  （没有 `_getColumns`），原来取不到列下标；② 列选择器每次 `popupshowing` 会
  `replaceChildren()` 重建，事件时机不可靠。现在：
  - 用 `MutationObserver` 监听 `#column-picker-submenu > menupopup` 的重建（微任务内触发，
    早于绘制，不会闪），重建后立刻把本插件的 `menuitem` 搬进「列（Paper Enricher）」，
    并与 Zotero 自带「更多列」**同级**（插在它前面）；
  - 列下标来自 `getColumns()`，按 `pluginID` 精确匹配；取不到时按列名唯一匹配兜底；
  - 列仍以 `columnPickerSubMenu: true` 注册，装饰失败时至少留在「更多列」里，不会散到根目录；
  - 挂载与每次装饰都会写 `<数据目录>/paper-enricher/column-picker.log`；
  - `tests/integration/column-picker.test.ts`（2 项）用最小 XUL 假 DOM 钉住分组与去重。

- **0.3.26**：列菜单分组的真正根因——Zotero 的 `plugins.js` 只在**新窗口打开**时回调
  `onMainWindowLoad`，启动时已存在的主窗口不会收到回调，所以 `attachWindow()` 从未执行
  （菜单能用是因为 `ui` 模块启动时调了 `registerAllWindows()`）。修法：`start()` 里对
  `zotero.getMainWindows()` 逐个补挂（`bindColumnPicker`，去重），`onMainWindowLoad` 继续负责
  后续新窗口。另外：诊断日志改为**串行队列**写入（并发读-改-写会互相覆盖只剩最后一行），
  并修掉日志队列变量在声明前使用导致的 TDZ 异常。新增集成测试断言启动后确实写出
  `column-picker.log`。

- **0.3.27**：① 修 AI「当前环境不支持自动获取模型」——`paneHandle` 里键名是 `listAiModels`，
  而面板脚本读 `app.listModels`，改成同名即可；② 内置 Top 名单：把仓库根目录的
  `top-journals-*.json` 裁剪为 `src/ui/top-lists/<scheme>.json`（只留期刊名数组）+
  `index.json`，随插件打包；`src/app/top-lists.ts` 用 `Zotero.File.getContentsFromURL`
  同步读取（缺文件跳过、不抛错），「Top 期刊名单」窗口新增「内置名单」下拉 +
  「一键加入名单」（按大小写去重并入并立即保存）。`mergeTopJournals()` 与读取逻辑有
  `tests/integration/top-lists.test.ts`（4 项）覆盖。当前内置：CCF A（37）、FT50（50）、
  Nature Index（177）、UTD24（24）、中科院 2025 TOP（1789）。

- **0.3.28**：两个窗口的列表改成同一形态：
  - AI 总结去掉勾选框（`setItems` 默认 `selected: true`，执行时仍按 `needsNote`/`needsKeywords` 只补空缺），
    列改为 标题 / 摘要（N 字）/ 全文（N 页）/ 简记（一行）/ 标签（一行）；
  - 补全窗口的全文列改为显示本地 PDF 页数（`localFacts.fulltextPages` ← `PaperMaterial.pageCount`）；
  - 两个窗口都默认单行省略，**点行展开**显示完整内容（摘要正文、简记全文、全部标签、计划说明），
    再点一次折叠；点行内复选框/按钮不会误触发展开（`data-expanded` + `.cell-main/.cell-full`）。
  - 新增 `describeNoteText()`（简记全文）与 `renderCountBriefCell()`。

- **0.3.29**：抓取 / AI 总结 / 推荐三个窗口**取消顶部消息日志**——`#messages` 容器与
  `renderMessages()` 调用全部删除（"选项已改变，请重新扫描预览。""已载入本地状态…"这类
  提示不再出现），对应的 `.messages` 样式一并移除。信息改由状态行承载：AI 与推荐窗口把
  最近一条 **error** 消息接到状态行末尾，抓取窗口原本就在 `failed` 阶段显示最后一条消息。
  状态机内部仍保留 messages（用于失败原因与 AI 新词容器提示），只是不再渲染成日志列表。

- **0.3.30**：删掉设置里所有「回车保存」提示（每批推荐数量、新词容器容量、单批材料字符上限、
  接口地址、超时）。回车/失焦保存的行为不变，只是不再在提示里重复说明。

- **0.3.31**：模型下拉改用 Zotero 原生的 XUL 菜单按钮（`button[type=menu]` + `menupopup`）。
  Zotero 的首选项文档是 XUL 文档，`<datalist>` 不会渲染出下拉，所以之前「获取模型列表」
  拿到了模型却没有可选列表；现在文本框右侧有 `▾`，点开列出全部模型，选中即写入文本框并保存，
  框内仍可手改。缺少 `createXULElement` 的环境自动退化为纯手填。

- **0.3.32**：内置 Top 名单改为**构建期内联**——新增 `scripts/gen-top-lists.mjs`，把
  `src/ui/top-lists/*.json` 生成 `src/app/top-lists-data.ts`，随 bundle 打进 `app.js`。
  不再用 `Zotero.File.getContentsFromURL` 运行时读 JSON：那是同步 XHR +
  `overrideMimeType('text/plain')`（无 charset），中文标签会被按系统字符集解码成乱码，
  下拉里显示错误。XPI 也不再包含 `content/top-lists/`（省 72KB）。下拉项文本改为纯名单名，
  条数与版本放在右侧提示；测试增加了替换字符（`\uFFFD`）检查以钉住乱码问题。

- **0.3.33**：「Top 期刊名单」「期刊信息」两个窗口也取消日志列表——`#messages` 容器、
  `.messages` 样式与 `push()` 全部移除。反馈改走状态行（单行、就地替换，不累加）：
  加入内置名单后显示「已从 X 加入 N 条，共 M 条」，保存后显示「已保存名单：共 N 条」，
  更新完成后显示「更新完成：更新 X，无数据 Y，失败 Z（最近失败：…）」。

- **0.3.34**：设置面板顶部只留「恢复默认设置」按钮——删掉标题状态行（`#config-status`）
  与日志区（`#messages`），按钮文案由「恢复默认」改为「恢复默认设置」并右对齐。
  `mountSettingsWindow` 把这两处改为**可选**（`getElementById`，缺失就不渲染），
  独立设置窗口仍可保留它们。模板校验失败改为 scoped `'modules'` 提示，就地显示在
  模块区块顶部，不再回到页面顶部。

- **0.3.35**：补全窗口列表收紧——删掉「计划」「复核」两列（写入计划不参与判断，复核勾选
  也从未真正阻塞写入，属无效 UI），列数从 14 降为 12；题目列宽度 32% → **44%**，
  表格最小宽度 1180 → 1040px，其余列按内容收窄；表格说明文字同步改为
  「已收录内容（点某一行展开完整内容…）」，并去掉重复的 `.title-text` 规则。

- **0.3.36**：补全窗口再删「简记」「标签」两列（这两项属于 AI总结，条目信息补全既不生成
  也不展示），列数 12 → **10**，题目列 44% → **52%**，表格最小宽度 1040 → 900px。
  相应地把 `StoredFacts` 精简为 `{ affiliation, metrics, citationCounts }`，
  `readStoredFacts()` 不再逐条读 `readNotes` 与 `keywords.readItemIndex`——每个条目少两次
  存储读取，扫描更快。

- **0.3.37**：① 展开方式改为**详情行**——点某行后在其下方插入一整行（`colspan` 跨满）
  显示完整内容，摘要/简记/标签不再被 80~130px 的窄列挤住；标题、摘要全文、全文页数、
  被引/参考文献说明、Top/国家/机构/分区/IF 说明都在详情行里（AI 窗口同款，5 列跨满）。
  ② 重载本地状态时**条目集合与顺序不变**：`scanLocalItems` 读取失败也保留该行（`blankItem`），
  `refreshLocal()` 按 `scope.items` 顺序对齐，且本次没读到数据的条目沿用上一次的结果。
  新增测试钉住「顺序不变 + 读失败沿用旧数据」。

- **0.3.38**：详情行按反馈收紧——只有**标题、简记、标签**在点击后展开完整内容
  （AI 窗口：完整标题 + AI 简记全文 + 全部标签）；**摘要始终显示字数**，点击前后不变，
  全文/被引/Top/国家/机构/分区/IF 也不进详情行。补全窗口的详情行只显示完整标题。

- **0.3.39**：修「模型正确但连接测试 400 / 返回的数据无法解析」。根因是连接测试发的是
  完整结构化请求（`response_format: json_schema` + `temperature: 0` + `max_tokens`），
  网关只要拒收其中任一项就 400；而原逻辑仅在错误文案同时命中 `response_format`/`json_schema`
  等关键词时才降级，措辞不同的网关一律判失败。现在：
  - `StructuredMode` 增加 `'none'`：只发 `model` + `messages`（不带 response_format /
    temperature / max_tokens），用于连通性探测；
  - json_schema 收到 400/422 **一律降级**为 json_object（不再依赖错误文案）；
  - 连接测试的兜底链：`json_schema` → `json_object` → **最小请求**；最小请求成功即报告
    `ok: true`、`structuredOutput: false`；
  - 其他 4xx 的错误码从 `invalid_response` 改为 `unsupported`（"数据无法解析"会误导，
    真正原因在消息里带的服务端说明），例如「来源不支持该能力：AI 请求被拒绝（HTTP 400）：…」。
  - 新增测试：400 且文案与结构化无关时仍用最小请求复测成功（3 次调用，末次无
    response_format/max_tokens/temperature）。

- **0.3.40**：API Key 输入框在**下次打开设置时回填遮蔽文本**（例如 `sk-…4f2a`），一眼就能
  看出有没有 Key。`AiCredentialManager` 新增 `masked()` + `maskApiKey()`（只露头 3 位与末 4 位；
  短密钥只露末 2 位），面板新增 `maskCredential` 回调；点进输入框即清空并与遮蔽文本区分
  （`keyMask`），没输入就离开会自动恢复遮蔽文本，保存成功后也会回填。摘要判定不受影响：
  `fetchModels()` 明确排除"输入框里只是遮蔽文本"的情况，不会把遮蔽文本当成密钥保存。

- **0.3.41**：**简记自动继承其他插件写下的 `remark:` 行**。此前"简记"只读插件自己的存储，
  Style（zoterostyle）/ Ethereal Style 已经写过的简记在列表里一律显示为「无」。现在
  `enrichAiItems()`（`app/material.ts`）与条目列 `peNote` 都按同一顺序取值：
  插件自己的 AI 简记优先，没有时读 `extra` 的 `remark:` 行（与 Style 共用的那一行，全角冒号也认）。
  继承来的简记同样算「已有简记」，批量生成时按「只补空缺」跳过，不会覆盖别人写的内容。
  共用读取逻辑收在 `app/adapters/remark.ts` 的 `inheritRemark()`（读不到、没有 extra 通道都返回 null）。

- **0.3.42**：「Top 期刊名单」窗口的**内置名单下拉改成自绘列表**。原先用原生 `<select>`，
  在 Zotero 的 chrome 窗口里弹层不可靠（显示异常、选不动其它名单）。现在是一个
  `button`（显示当前名单名 + ▾）加一个 `<div role="listbox">` 按钮列表：
  点开关展开、点条目选中并收起、点窗口其它地方或按 Esc 收起，选中项用 `aria-selected` 标记，
  按钮与「共 N 条 · 版本」提示同步刷新；`一键加入名单` 用当前选中项。
  没有内置名单时开关与按钮都禁用。窗口 DOM 行为新增 fake DOM 测试（5 个用例）。

- **0.3.43**：**设置里的提示只保留最新一条**。原来区块内提示最多留 3 条、设置窗口顶部
  `#messages` 最多留 6 条，连续操作时会越堆越长。现在三处（模块 / 偏好 / AI 区块的
  `section-feedback`，以及设置窗口顶部的全局消息）都只渲染最后一条；`state.messages`
  本身仍保留最近 20 条供逻辑使用，只是不再全部显示。

- **0.3.44**：**补回「手动粘贴摘要」入口**（旧版 `main.js` 有，重构后漏了）。补全窗口里
  摘要为空的行，摘要列显示「无」+ 一个「粘贴」小按钮；点它展开该行详情，里面有
  「打开 DOI 页面」（`Zotero.launchURL`，由主窗口经窗口参数 `openExternal` 提供）和粘贴框、
  「保存摘要」。保存走 `ScanController.manualAbstract()`：校验 40–20000 字符、拒绝网页代码、
  已有摘要一律不覆盖，写入 `abstractNote` 并带 `manual-paste` 来源与 `userConfirmed: true`；
  成功后行内直接变成「N 字」，不必重新扫描。粘贴内容在列表重画时保留（按条目键存的草稿）。

## 6. mock 与真实验证的明确区分

**真实执行（本地、离线）**

- TypeScript 编译、esbuild 打包、Python ZIP 打包与自检、两次打包哈希比对（真实文件字节）；
- 服务装配、模块生命周期、菜单 DOM 装配（fake DOM）、窗口参数（fake `openDialog`）；
- 各模块真实实现跑在 fake 运行时上：真实 `storage`、`abstract`、`fulltext`、`citations`、
  `recommendations` 代码路径；
- **Agent 接入面的真实代码路径**：`createAgentRuntime`、`createAgentHttpHandler`、
  `recoverInterruptedJobs`、审计编排、任务执行器都真跑；只是 socket 换成 fake、
  网络换成 fake `Zotero.HTTP`；
- 网络全部走 fake `Zotero.HTTP`（记录调用、返回预设响应），**没有发出任何真实请求**。

**mock / 未真实执行**

- 真实 Zotero 应用（未安装、未启动）；
- 真实文库读写（全部在 fake 内存文库上）；
- 真实 Crossref / OpenAlex / Semantic Scholar 响应（按源码预期形状构造，未联网核对）；
- 真实 PDFWorker（用 fake 返回文本；扫描件用"抛错"模拟无文本层）；
- `Services.logins`（未在真实 Gecko 上探测过）；
- **`nsIServerSocket` 真实绑定、连接读写、真实 TCP 往返**（用 fake socket + 内存连接）；
- 与 Reference / Style / Zotero IF / Linter 的实机共存；
- 与 cookjohn/zotero-mcp 等其它本机桥接程序的同时运行。

## 7. 已知限制

1. **未在真实 Zotero 中安装运行**：菜单外观、窗口 XHTML 交互、Tab 顺序、长标题折行都未人工验收。
2. **DOI 翻译器未接线**（`DoiTranslator` 传 `null`）：`zotero_translator` 来源会记为未请求；
   原因是 `Zotero.Translate.Search.translate()` 的"只读不保存"语义（`libraryID:false` /
   `saveItems:false`）未能离线核对，宁可降级也不冒"误建条目"的风险。
3. **附件写入未实现**（`StorageService.attachments` 缺省）：04 按契约降级为"不落库"，本版本不下载附件。
4. **机构落库未接线**（`StorageService.affiliations` 缺省）：03 的手动机构编辑只在内存，重启丢失
   （契约 v1.1.1 的可选能力，02 未实现）。
5. **关键词词库/索引未持久化**：09 的 `KeywordIndexStore`/`VocabularyStore` 是同步接口，
   契约 `KeywordStore` 是异步接口，无法直接桥接；当前用内存实现，重启丢失
   （`storage.keywords` 能力已具备但未被 09 使用）。
6. **推荐状态存 prefs**：`StorageBackend` 没有对应记录种类，写在
   `extensions.zotero.paper-enricher.state.recommendations`；条目很多时会变大，后续应迁移到 store.json。
7. **自定义指标来源不支持凭据模板**：`createCustomMetricsProvider` 只接受静态 `credential`，
   当前传 `null`；带 `credentialRef` 的自定义指标来源会以空凭据请求。
8. **自定义来源与推荐权重是启动时快照**：修改后需重启 Zotero 生效
   （Top 名单与别名表每次读 prefs，立即生效）。
9. **`findByIdentifiers` / `listItemsWithTag` 走全库扫描**：前者用于"加入文库前查重"，
   后者只用于标签剔除计划；文库很大时较慢。
10. **`Zotero.Item` 构造器在测试里是简化实现**：真实 `saveTx()` 的字段校验、条目键生成由 Zotero 负责，
    未在真实环境验证。
11. **`getChildItems(asIDs, includeTrashed)` 的第二参数是"含回收站"**，不是"含子收藏夹"；
    子收藏夹由 `getChildCollections()` 递归处理（已按 omni.ja 源码修正）。
12. **旧 `run-*.json` 只读保留**：0.2.1 不读取、不导入为新版历史。
13. **菜单不用 `Zotero.MenuManager`**：它只支持 `l10nID`（需要把 FTL 注册进主窗口的
    DOMLocalization，未验证），因此改为按 `MENU_CONTRIBUTIONS[].label` 直接装配 `<menuitem>`。
    代价是菜单没有本地化，文案固定为描述符里的中文。
14. **Agent 端点未在真实 Zotero 上开过端口**：`nsIServerSocket` 绑定、`nsIScriptableInputStream`
    读取循环、发现文件写删只在 fake 层验证；真实环境的阻塞读/超时行为需实机确认。
15. **13 没有 HTTP 配对路由**：`src/agent` 只导出 `auth.createPairingCode()/pair()`，没有 `/pair`
    端点。0.2.1 因此采用"菜单内生成配对码并立即配对 + 弹窗显示一次性凭据"的流程，
    与 `docs/agent/protocol.md` 描述的"Agent 端输入配对码"不完全一致；配对码与凭据都不落盘。
16. **02 忽略 `AbstractWriteRequest.actor/clientId/requestId`**：因此 storage 自己那条
    `write_abstract` 历史记录 actor 仍是 `plugin`。Agent 归属由审计端口写入**同一份 history**
    的 `agent:item_changed` / `agent:operation` 记录表达（带 `clientId`/`operationId`），
    两者都能被 `storage.history(ref)` 读到，不存在第二份审计存储。
17. **Agent 设置是启动时快照**：`limits` 与 `auditOnFailure` 在 `createAgentRuntime` 时确定，
    改设置需重启 Zotero；`enabled` 也一样（端点启动时判断）。
18. **`AgentJobStore` 直接使用 `StorageBackend`**：契约 `StorageService` 没有 jobs/activity 端口，
    12 复用 storage 的 `job` / `provenance` 记录种类（同一 backend、`exportJson` 可见）。
19. **Agent 文库检索是全库扫描**：`searchItems` 会遍历条目并按题名/DOI/摘要/extra 过滤，
    默认上限 5000 条；大文库下较慢。

## 8. 待接线 / 未验证项（保持未勾选）

- [ ] 真实 Zotero 10.0.6 安装 → 菜单/窗口/设置页人工验收。
- [ ] 真实 `Services.logins` 可用性（不可用时确认文件降级路径的权限与备份策略）。
- [ ] DOI 翻译器只读语义核对后接线（`libraryID:false`、`saveAttachments:false`）。
- [ ] 引文来源端点与字段在联网窗口复核（05 已列清单）。
- [ ] 附件下载/暂存（`AttachmentStore`）与机构落库（`AffiliationStore`）。
- [ ] 09 词库/索引持久化（需要异步端口）。
- [ ] 与 Reference / Style / Zotero IF / Linter 实机共存。
- [ ] 中文扫描件在真实 PDFWorker 下的 `ocrRequired` 行为。
- [ ] `addItemFromIdentity` 在真实用户库 / 群组库的行为（条目键生成、字段校验）。
- [ ] 设置窗口 / 四个 XHTML 的 DOM 交互人工验收（11 的清单）。
- [ ] Agent 端点真实 socket：绑定、请求读取、真实 MCP 客户端 `initialize` → `tools/call` 往返。
- [ ] Agent 配对/撤销在真实 UI 里的完整流程（含弹窗文案与一次性凭据展示）。
- [ ] Agent 审计在 UI 历史面板里的实际呈现（当前只验证 `storage.history()` 数据层同源）。
- [ ] 与 cookjohn/zotero-mcp 等其它本机桥接程序同时运行。

## 9. 回退步骤（摘要，详见 `docs/release/INSTALL.md`）

1. 工具 → 插件 → 移除 0.2.1 → 重启；
2. 安装 `release/paper-enricher-0.1.6.xpi`（SHA256 `a5be72a8…fb40`）→ 重启；
3. 不删除 `paper-enricher/store.json`、`credentials.json` 与 `run-*.json`；
   0.1.6 会忽略它们，再次升级时仍可复用；
4. `src/main.js`、`src/core.js`、`src/content/**` 保留在仓库中，但**不进入 0.2.1 的 XPI**，
   也不能通过替换包内文件来"回到旧入口"。

## 10. 接口变更请求（交 01，公共文件未修改）

1. **可选能力缺少统一装配入口**：`withStorageStores()` 用对象展开补
   `collections/metrics/recommendationState`。若契约把这些能力做成必选（或提供
   `attachCapabilities()`），可以避免集成层"拼对象"。
2. **推荐状态没有记录种类**：`STORAGE_RECORD_KINDS` 无 `recommendation_state`，只能写 prefs。
   请求新增记录种类（避免条目多时 prefs 膨胀）。
3. **`KeywordIndexStore` / `VocabularyStore` 是同步接口，`KeywordStore` 是异步接口**：
   两者无法直接桥接。请求把 09 的 store 改为异步，或提供"同步内存缓存 + 异步落盘"的官方方案。
4. **`SettingsStore` 只有模块→字段→途径**：Top 名单、别名表、批次、容器容量、AI 配置都写在
   `ui.preferences` 这个 JSON blob 里（界面模块的请求 1 仍未解决）。请求正式的偏好接口。
5. **`Zotero.Prefs` / `Zotero.File` / `Zotero.Item` 构造器未写入 `types/zotero.d.ts`**：
   本模块用 `src/app/runtime.ts` 的窄接口承载（不改 `types/**`）。请求把这些成员补进公共类型。
6. **`StorageService.writeNote(item, note: AiNote)`** 仍不接受变体（08 的请求 1）。
7. **`FulltextServiceDeps` 没有 `customSources`**：只能通过 `config.customSources` 传，类型上不直观。
8. **13 缺 HTTP 配对路由**：请求 13 增加 `POST /pair`（一次性配对码 → 凭据一次返回）或明确
   "配对只在界面完成"的协议文本；当前 12 只能走界面内配对。
9. **契约没有 Agent 端点/发现文件的表达**：`AgentDiscoveryInfo` 是 13 自定义结构，
   建议上升为契约类型，避免 12 与 13 各自维护字符串。
10. **`StorageService` 缺 jobs / activity 端口**（13 也提过）：12 现在直接用 `StorageBackend`
    的 `job`/`provenance` 记录种类。请求 02 提供只读+追加端口，避免集成层依赖存储内部结构。
11. **`AbstractWriteRequest.actor/clientId/requestId` 未被 02 使用**：请求 02 在 `historyEntry()`
    里优先采用请求级审计字段，否则 Agent 写入在 UI 历史里只能显示 `plugin`。

## 11. 文件清单（本模块新增/修改）

新增：

```text
src/app/index.ts
src/app/entry.ts
src/app/composition.ts
src/app/runtime.ts
src/app/logger.ts
src/app/job-context.ts
src/app/ui.ts
src/app/material.ts
src/app/windows/{scan,ai,recommend,settings,agent-settings}.ts
src/app/agent/{integration,http-server,enrichment}.ts
src/app/adapters/{http-client,file-fetcher,zotero-library,file-backend,fulltext-gateway,prefs,settings-store,ui-prefs,optional-stores,credentials,extra-fields,agent-library,agent-store,agent-socket}.ts
scripts/build.mjs
scripts/check-imports.mjs
tests/integration/{assembly,bootstrap,scenarios,packaging,agent}.test.ts
tests/integration/helpers/{fake-runtime,fake-agent}.ts
docs/release/{INSTALL,COMPATIBILITY}.md
src/prefs.js
```

修改：

```text
src/bootstrap.js          0.1.6 双脚本入口 → 单文件 bundle 入口
src/manifest.json         0.1.6 → 0.2.1（ID 不变）
build.py                  从 src/ 打包 → 先 esbuild 再从 dist/ 打包 + 可重现哈希自检 + Agent 标记校验
package.json              新增 esbuild、build/check:imports/test:integration 脚本
tsconfig.build.json       outDir 由 dist 改为 work/tsc/build（dist 只放 esbuild 产物）
todolist/12-integration.md
```

## 2026-10-24：右键表头列列表分组修复

- 核对 Zotero 官方 `chrome/content/zotero/itemTree.jsx` 中 `_displayColumnPickerMenu`、`_buildColumnPickerMenu`：右键表头创建 `#zotero-column-picker` 临时弹层，原实现只查菜单栏 `menu#column-picker-submenu`，因此漏掉此入口。
- `src/app/item-tree-columns.ts` 同时处理临时弹层和菜单栏，将本插件的原生显隐复选项搬到与“更多列”同级的“列（Paper Enricher）”。保留原节点、选中状态及原命令处理器；不搬排序/移动列命令，不按同名标签猜测归属。长期观察仅挂菜单栏，临时弹层由打开事件处理。
- 当前涵盖 9 列：Top、被引、参考文献、国家、机构、期刊分区、IF、简记、标签。
- 验证：`npx tsc -p tsconfig.test.json` 通过；`node --test dist-test/tests/integration/column-picker.test.js dist-test/tests/integration/item-tree-columns.test.js` 7/7 通过。新增测试覆盖动态右键弹层、同级位置、原节点及复选状态保留、排除移动列命令；修正测试 DOM 的节点移动行为以符合真实 DOM。
- 未安装插件、未操作真实文库；真实 Zotero 展示与列设置持久化仍待验证。本次未修改现有其他工作区改动。
