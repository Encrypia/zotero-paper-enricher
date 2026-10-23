# 集成、兼容性与发布交接（12-integration）

状态：装配、构建与打包已完成并有自动化证据；**真实 Zotero 安装与实机共存未验证**（按约束不执行）。

## 1. 导出接口与契约版本

契约版本：**v1.1.3**（`src/contracts/version.ts` 的 `CONTRACTS_VERSION`，已冻结）。
本模块未修改 `src/contracts/**`、`src/core/**`、`src/modules/**`、`src/ui/**`、`types/**`、`AGENTS.md`、`docs/ARCHITECTURE.md`、`legacy/**`。

### 运行入口

| 文件 | 作用 |
| --- | --- |
| `src/bootstrap.js` | Zotero 引导入口。`registerChrome` + `loadSubScript('content/app.js')`，再调 `PaperEnricherRuntime.startup()`；处理主窗口加载/卸载；`shutdown` 先取消任务再停模块。 |
| `src/prefs.js` | 默认 prefs（`extensions.zotero.paper-enricher.*`，只有布尔/字符串/数字）。 |
| `src/manifest.json` | 版本 0.2.0，ID 与 0.1.6 相同（可原地升级 / 回退）。 |
| `src/app/entry.ts` | 打包产物 `content/app.js` 的入口：`startup / shutdown / onMainWindowLoad / onMainWindowUnload / app`。 |
| `src/app/windows/{scan,ai,recommend,settings}.ts` | 四个窗口脚本，自挂载 `src/ui/dom/*`。 |
| `src/app/index.ts` | `src/app` 的公共导出（装配、适配器、凭据、偏好）。 |

### `src/app` 公共导出（供 13 或后续集成复用）

| 领域 | 导出 |
| --- | --- |
| 装配 | `createPaperEnricherApp(options)` → `PaperEnricherApp`；`start/stop/state/onMainWindowLoad/onMainWindowUnload/menuContributions/createJobContext/pdfText` |
| 生命周期 | `startup/shutdown/app`（entry） |
| 运行时契约 | `RuntimeZotero`、`RuntimeItem`、`RuntimeCollection`、`RuntimeMainWindow`、`RuntimeXulDocument`、`RuntimeXulElement`、`RuntimePrefs`、`RuntimeServices`、`RuntimeScope`、`assertRuntimeCapabilities()`、`isSupportedZoteroVersion()` |
| 适配器 | `createZoteroHttpClient`、`createZoteroFileFetcher`、`createZoteroLibraryGateway`、`createCollectionQuery`、`createZoteroFileBackend`、`createZoteroFulltextGateway`、`createPdfTextSource`、`createNotesExtraFieldStore` |
| 设置/偏好 | `createZoteroPrefAccess`、`createMemoryPrefAccess`、`PREF_ROOT`、`createPrefsSettingsStore`、`createPrefsCustomSourceRegistry`、`createPrefsUiPreferenceStore`、`UI_PREFERENCES_KEY` |
| 可选存储能力 | `withStorageStores`、`createBackendMetricsStore`、`createPrefsRecommendationStateStore` |
| 凭据 | `createCredentialStore`（`{backend: 'logins'|'file', resolve, store, remove, list}`）、`createAiCredentialProvider` |
| 界面接线 | `createUiBridge`（菜单注册/撤销、打开窗口）、`collectLocalMaterials`、`toAiWindowItems`、`titlesOf` |
| 日志/任务 | `createAppLogger`、`createZoteroLogSink`、`createJobContextFactory` |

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

数据文件：`<Zotero 数据目录>/paper-enricher/store.json`（+ `.bak`）、`credentials.json`。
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
npm test                                            → tests 750 / pass 750 / fail 0（基线 714 + 新增 36）
node scripts/check-imports.mjs                      → exit 0（9 个模块、117 个文件、665 条导入）
npm run build（node scripts/build.mjs）              → exit 0（5 个 bundle，725 533 B）
python build.py                                     → exit 0（12 条目，SHA256 9eeaca9f…48f6）
node --test "dist-test/tests/integration/*.test.js" → tests 36 / pass 36 / fail 0
```

集成测试清单（`tests/integration/`）：

| 文件 | 覆盖 | 结果 |
| --- | --- | --- |
| `assembly.test.ts` | 12 服务齐全 + 容器冻结、可选能力注入、模块拓扑顺序、启动/停止事件与逆序、循环依赖检测、启动回滚、缺依赖拒绝、容器守卫、越界导入（真实目录通过 + 构造夹具被拒） | 12/12 |
| `bootstrap.test.ts` | fake Zotero 下的 startup/shutdown、三处菜单注册与注销、窗口加载/卸载、重复启动不重复菜单、缺 API 快速失败、shutdown 取消在跑任务、菜单命令打开对应窗口并带范围/标题/收藏夹条目、无选中时提示 | 12/12 |
| `scenarios.test.ts` | 仅摘要、仅 PDF、无 DOI、中文扫描件、重复条目、多页引文（游标翻页）、限流（429 后不再请求）、只读文库、用户并发修改 | 9/9 |
| `packaging.test.ts` | esbuild 产物齐全且无 .md/.gitkeep/.ts/node_modules、IIFE 全局名、XPI 条目集合、两次打包哈希一致、manifest 版本/ID/版本范围 | 3/3 |

## 6. mock 与真实验证的明确区分

**真实执行（本地、离线）**

- TypeScript 编译、esbuild 打包、Python ZIP 打包与自检、两次打包哈希比对（真实文件字节）；
- 服务装配、模块生命周期、菜单 DOM 装配（fake DOM）、窗口参数（fake `openDialog`）；
- 各模块真实实现跑在 fake 运行时上：真实 `storage`、`abstract`、`fulltext`、`citations`、
  `recommendations` 代码路径；
- 网络全部走 fake `Zotero.HTTP`（记录调用、返回预设响应），**没有发出任何真实请求**。

**mock / 未真实执行**

- 真实 Zotero 应用（未安装、未启动）；
- 真实文库读写（全部在 fake 内存文库上）；
- 真实 Crossref / OpenAlex / Semantic Scholar 响应（按源码预期形状构造，未联网核对）；
- 真实 PDFWorker（用 fake 返回文本；扫描件用"抛错"模拟无文本层）；
- `Services.logins`（未在真实 Gecko 上探测过）；
- 与 Reference / Style / Zotero IF / Linter 的实机共存。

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
12. **旧 `run-*.json` 只读保留**：0.2.0 不读取、不导入为新版历史。
13. **菜单不用 `Zotero.MenuManager`**：它只支持 `l10nID`（需要把 FTL 注册进主窗口的
    DOMLocalization，未验证），因此改为按 `MENU_CONTRIBUTIONS[].label` 直接装配 `<menuitem>`。
    代价是菜单没有本地化，文案固定为描述符里的中文。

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

## 9. 回退步骤（摘要，详见 `docs/release/INSTALL.md`）

1. 工具 → 插件 → 移除 0.2.0 → 重启；
2. 安装 `paper-enricher-0.1.6.xpi`（SHA256 `a5be72a8…fb40`）→ 重启；
3. 不删除 `paper-enricher/store.json`、`credentials.json` 与 `run-*.json`；
   0.1.6 会忽略它们，再次升级时仍可复用；
4. `src/main.js`、`src/core.js`、`src/content/**` 保留在仓库中，但**不进入 0.2.0 的 XPI**，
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
src/app/windows/{scan,ai,recommend,settings}.ts
src/app/adapters/{http-client,file-fetcher,zotero-library,file-backend,fulltext-gateway,prefs,settings-store,ui-prefs,optional-stores,credentials,extra-fields}.ts
scripts/build.mjs
scripts/check-imports.mjs
tests/integration/{assembly,bootstrap,scenarios,packaging}.test.ts
tests/integration/helpers/fake-runtime.ts
docs/release/{INSTALL,COMPATIBILITY}.md
src/prefs.js
```

修改：

```text
src/bootstrap.js          0.1.6 双脚本入口 → 单文件 bundle 入口
src/manifest.json         0.1.6 → 0.2.0（ID 不变）
build.py                  从 src/ 打包 → 先 esbuild 再从 dist/ 打包 + 可重现哈希自检
package.json              新增 esbuild、build/check:imports/test:integration 脚本
tsconfig.build.json       outDir 由 dist 改为 work/tsc/build（dist 只放 esbuild 产物）
todolist/12-integration.md
```
