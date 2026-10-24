# 统一界面与模块编排交接

状态：逻辑与状态机已实现并有自动化测试；DOM/XHTML 交互仅实现，尚未人工验收（见“未自动化”）。

## 2026-10-24 追加（0.3.10 – 0.3.14）

- 补全窗口新增 7 个展示列：`Top`、`国家`、`机构`、`期刊分区`、`IF`、`简记`、`标签`。
  数据来自 `ScannedItem.stored`（扫描阶段只读 `storage.affiliations` / `readNotes` /
  `keywords.readItemIndex` / `storage.metrics`），任一读取失败都降级为空，不影响补全。
  Top/分区/IF 优先用本次抓取的指标，未抓取时退回已保存的指标记录。
  新增纯函数 `renderCountryCell()`、`renderInstitutionCell()`、`renderQuartileCell()`、
  `renderNoteCell()`、`renderKeywordsCell()`，并有 `tests/ui/scan-columns.test.ts` 覆盖。
- 范围文案改为显示收藏夹**名称**：`ScopeSelection` 增加可选的 `collectionLabel`
  （唯一起作用的字段，缺省退回 `collectionKey`），由 `app/ui.ts` 用
  `ZoteroPane.getSelectedCollection().name` 注入，`describeScope()` 优先使用它。
- 各窗口（scan/ai/recommend/agent/settings）字体改为 `font:message-box`，标题与提示字号
  改为 `em`，与 Zotero 内置界面一致，不再写死 `14px system-ui`。
- 0.3.11：表格单元格只显示数值本身，`CellView.hint` 改放 `title`/`aria-label`，不再在行内
  另起一行小字；`titleCell()` 的年份/期刊也改为提示文本。
- 0.3.11：AI 总结窗口与补全窗口一致——列表显示每篇的**已有简记与标签**，默认只勾选
  「缺简记或缺标签」的条目，执行时也只补齐缺口（已有简记/关键词不覆盖，给出说明）。
  `AiWindowItem` 增加 `hasNote` / `noteSnippet` / `keywords` / `needsNote` / `needsKeywords`，
  由 `app/windows/ai.ts` 在开窗前只读补齐。
- 0.3.14：设置面板的供应商排序改为白底词条（chip）+ 序号徽标；AI 区新增「服务商」下拉
  （`src/ui/ai-providers.ts`），选中后自动填 `baseUrl`，保存时同时写入 `providerId`；
  旧配置的 `providerId` 为 `custom` 时会按地址反推显示。
- 0.3.15：模型改为下拉 + 「获取模型列表」（`SettingsWindowOptions.listModels`，由
  `app/ai-models.ts` 提供），预设不再带默认模型名；取不到时可切「自定义…」手填。
- 0.3.16：供应商排序改成样式管理器式的列表（白底容器 + 行分隔 + 序号 1/2/3 + 右侧按钮）；
  补全列表去掉「期刊指标」，新增「被引 / 参考文献」计数列，机构列只显示数量。
- 0.3.19：排序列表更紧凑（行距 1.7、无竖向 padding），复选框移到行首，
  上移/下移改为 18×18 的 `↑`/`↓` 图标按钮（`iconButton()`）。
- 0.3.20：AI 区块顺序为 服务商 → 接口地址 → API Key → 模型 → 超时；
  `SettingsWindowOptions` 增加 `saveCredential` / `clearCredential` /
  `checkCredential` / `applyAiConfig`，密钥写系统凭据库、prefs 只留引用。
- 0.3.21：移除「期刊别名表」，改为 `openJournalsWindow` 按钮；新增 `journals` 窗口
  （`src/ui/dom/journals-window.ts`）与 `src/ui/journal-catalog.ts` 聚合逻辑。
- 0.3.23：偏好/AI 区块改为持久 DOM（`createPersistentSections()`），模型改为单文本框 +
  `datalist`；数字项回车保存；新增 `topJournals` 窗口（`parseTopJournalList()`）。

## 导出接口与契约版本

公共契约版本：`1.1.0`（`src/contracts/version.ts`），未修改任何契约、core、app、modules 文件。
本模块只 import `src/contracts` 与 `src/core`，不导入其他模块实现，不直接联网、不直接写库。

### 纯逻辑入口（`src/ui/index.ts`）

| 领域 | 导出 |
| --- | --- |
| 范围与字段 | `ScopeSelection`、`createScopeSelection()`、`validateScope()`、`scopeToJobScope()`、`describeScope()`、`SCAN_FIELDS`、`createFieldSelection()`、`selectedFields()` |
| 三态显示 | `renderCountCell()`、`renderAbstractCell()`、`renderFulltextCell()`、`renderCitationsCell()`、`renderMetricsCell()`、`renderImpactFactorCell()`、`renderTopCell()`、`renderTopFromMetrics()`、`previewMetricTemplate()`、`formatFetchedAt()`、`renderProvenance()`、`describeWriteStatus()`、`describeImportStatus()`、`renderCoverage()`、`truncate()` |
| 文案与脱敏 | `sanitizeForUser()`、`describeError()`、`describeStatus()`、`errorMessage()`、`warningMessage()`、`UI_TEXT` |
| 扫描 | `scanItems()`（只读）、`ScannedItem`、`FieldState` |
| 写入预览 | `planWrites()`、`describePlanForItem()`、`WritePlan`、`PlannedWrite`、`SkippedWrite` |
| 补全状态机 | `createScanState()`、`reduceScan()`、`canScan()`、`canRun()`、`canCancel()`、`canRetry()`、`statusLine()`、`planForState()`、`createScanController()` |
| 设置窗口 | `createSettingsController()`、`createMemoryPreferenceStore()`、`maskCredentialRef()`、`looksLikeSecret()`、`validateAiConfigPatch()`、`validatePreferencesPatch()`、`buildDefaultModuleSettings()`、`DEFAULT_MODULE_FIELDS`、`DEFAULT_UI_PREFERENCES`、`buildStatusLine()` |
| AI 窗口 | `createAiController()`、`createNewTermContainer()`、`addNewTerm()`、`describeTagPlan()` |
| 推荐窗口 | `createRecommendController()`、`buildRecommendationRequest()`、`classifyCandidate()`、`describeCandidateStatus()`、`formatReason()`、`describeImportPlan()` |
| 材料与哈希 | `buildMaterial()`、`collectMaterial()`、`materialHashOf()`、`sha256Hex()` |
| 条目卡片（无原生侧栏） | `buildItemCard()`、`ItemCardModel` |
| 事件订阅 | `bindJobEvents()`、`reduceJobEvent()`、`createJobProgressModel()` |

### 菜单与设置描述符（`src/ui/contributions.ts`）

菜单（**文献右键与收藏夹右键都提供三项**，注册由 12 完成）：

| id | 文案 | 窗口 | 上下文 |
| --- | --- | --- | --- |
| `pe-scan-menu` | 条目信息补全 | `scan` | `item`、`collection` |
| `pe-ai-menu` | AI总结 | `ai` | `item`、`collection` |
| `pe-recommend-menu` | 推荐相关文献 | `recommend` | `item`、`collection` |
| `pe-settings-menu` | 论文补全设置（工具菜单） | `settings` | — |

- 三个主入口名称由用户指定（条目信息补全 / AI总结 / 推荐相关文献），`tests/ui/labels.test.ts` 钉住，不得随意改动；窗口标题与之保持一致，菜单项不带省略号。

- `menuItemsFor('item' | 'collection')` 返回排序后的菜单项。
- `WINDOW_DESCRIPTORS`：`scan`/`ai`/`recommend`/`settings` 的 id、标题、建议内容路径（`content/*.xhtml`）、建议脚本路径、尺寸。
- `SETTINGS_SECTIONS`：5 个模块区块（摘要/全文/引文/指标/机构）+ Top 名单、别名表、新词容器容量、推荐批次、AI 配置、用量上限。

### DOM 绑定（不在自动化测试中执行）

`src/ui/dom/`：`dom-types.ts`（最小 DOM 类型）、`shared.ts`、`scan-window.ts`、`ai-window.ts`、`recommend-window.ts`、`settings-window.ts`。
对应 XHTML：`src/ui/content/{scan,ai,recommend,settings}.xhtml`，元素 id 与脚本一一对应。
窗口脚本入口建议：

```ts
import { mountScanWindow } from '…/ui/dom/scan-window.js';
mountScanWindow({ controller: createScanController({ services }), resolveTitle });
```

## 配置与依赖

- 无新增依赖；未安装任何包。
- TypeScript ESM，相对导入带 `.js`；未使用 enum/namespace/参数属性。
- 界面偏好（Top 名单、别名表、新词容量、推荐批次、AI 配置、用量上限、写标签开关）通过本模块定义的 `UiPreferenceStore` 适配器保存；生产实现建议放 Zotero prefs，由 12 提供。契约 `SettingsStore` 只承载模块→字段→途径。
- 密钥：只保存 `credentialRef`，界面显示 `已配置（引用 …abcd）`；拒绝形如 `sk-…` 或 32 位以上的密钥本体写入配置。
- 未把任何密钥、全文或真实文库数据写入代码、测试或日志。

## 验证结果

环境：Windows，`$env:PATH="E:\nodejs;$env:PATH"`，清空 `HTTP_PROXY`/`HTTPS_PROXY`。

```text
npx tsc -p tsconfig.json                                  → exit 0
npx tsc -p tsconfig.test.json --outDir work/tsc/m11       → exit 0
node --test "work/tsc/m11/tests/ui/*.test.js"             → tests 61 / suites 18 / pass 61 / fail 0（约 0.78s）
```

测试文件（`tests/ui/`）：

| 文件 | 覆盖 |
| --- | --- |
| `display.test.ts` | 未查询不渲染、无数据 `—` 与真实 `0`、失败文案去堆栈、部分完成说明、摘要/全文状态、分区模板与 Top 三态、IF 独立字段、引文计数、时间格式、文案脱敏、sha256 标准向量 |
| `scan-flow.test.ts` | 用 `createMockServices`/`createMockJobContext` 跑通 范围→扫描→预览→执行→取消→重试；扫描阶段零写入；取消后无新写入；扫描中取消不再抓取后续条目；字段变更作废预览；恢复默认选项 |
| `write-plan.test.ts` | 只读扫描与写入分离、已有摘要/已缓存引文/空指标跳过原因、需复核摘要与逐条确认、过短摘要、失败 vs 无数据、身份失败 |
| `settings.test.ts` | 载入与状态行、勾选立即写回、顺序归一化、模板校验、AI 配置拒绝密钥本体、credentialRef 遮蔽、连接测试、偏好写回、恢复默认（全量/单模块） |
| `ai-recommend.test.ts` | AI 未预览/未确认不调用、确认后批量写入、用量上限拒绝、新词容器满暂停、标签预览与 `pe/` 命名空间；推荐请求只排除种子、状态分类、分批显示、导入路由（已有条目/新建条目） |
| `item-card.test.ts` | 卡片三态、简记覆盖标注、关键词、指标/IF/推荐 |
| `job-events.test.ts` | 只处理当前 jobId 的 `job:*` 事件、退订、任务切换 |

`work/tsc/m11/` 为本地编译输出，不属于交付源码。

## 未自动化（人工验收项）

- 四个 XHTML 窗口的 DOM 交互、Tab 顺序、焦点样式、长标题折行、空数据可读性均**未自动化**，也未在真实 Zotero 中运行（按约束不访问真实文库）。
- 人工验收清单：① 文献右键与收藏夹右键都能看到三个入口；② 扫描后未查询列留空、`—` 与 `0` 可区分；③ 执行中“停止”后不再写入；④ “重试未完成”只补未完成项；⑤ 设置窗口勾选立即生效、恢复默认后状态行显示“默认”；⑥ AI 窗口未确认发送时按钮禁用；⑦ 键盘仅用 Tab/空格/回车可完成主流程。

## 已知限制

- 收藏夹条目枚举与“当前收藏夹已收录条目键”无法从契约服务取得：由接线层（12）在窗口参数里给出 `items`、`seeds`、`collectionItemKeys`。界面不自行枚举文库。
- 推荐候选的“已在当前收藏夹”依赖接线层提供的 `collectionItemKeys`；未提供时在库候选统一显示“在文库，不在收藏夹”。
- `CitationsService.fetchEdges()` 不返回计数，界面把 `statistics().perSource` 写入两个方向的 `StoredCitationGraph.counts`；两者都带来源标注，不跨源相加。
- 全文附件由 Zotero 管理，插件不写入附件；扫描只报告可用来源，计划里明确标注“全文由 Zotero 管理”。
- 分区模板非法时回退默认模板显示（设置窗口会拒绝保存并给出问题清单）。
- `sanitizeForUser()` 只保留首行并截断 160 字；错误详情以错误码中文名呈现。

## 待集成事项（给 12）

1. 注册 `MENU_CONTRIBUTIONS`（item + collection）与 `TOOLS_MENU_CONTRIBUTIONS`；用 `WINDOW_DESCRIPTORS` 打开窗口。
2. 打开窗口时传入参数：
   - scan：`{ items, collection, mode }`；
   - ai：`{ items, labels? }` 与每篇的材料（或先跑扫描）；
   - recommend：`{ collection, seeds, includeSubcollections, batchSize }`；
   - settings：无参数。
3. 提供服务容器（`ServiceMap`）、`SettingsStore` 实现、`UiPreferenceStore` 实现（建议 prefs）与 `resolveTitle(item)`。
4. 打包 `content/*.xhtml` 与对应 DOM 脚本；`WINDOW_DESCRIPTORS` 里的路径是建议值，可按 12 的打包布局调整。
5. 若把 UI 任务交给 core 队列执行，可用 `bindJobEvents(bus, () => controller.currentJobId, onChange)` 复用进度展示。
6. 设置窗口的模块默认值（`DEFAULT_MODULE_FIELDS`）目前由界面内置；模块交付默认值后可改为读取模块声明。

## 接口变更请求

契约 v1.1.0 已冻结，以下缺口均以模块内适配器绕过，请 01 评估：

1. **通用偏好存储**：`SettingsStore` 只支持模块→字段→途径，无法保存 Top 名单、别名表、新词容量、推荐批次、AI 配置、用量上限、写标签开关。请求新增 `readPreferences()/writePreferences()`（或允许 `FieldId` 之外的键）。
2. **模块默认设置**：界面需要知道各模块的默认来源与顺序才能实现“恢复默认”。请求 `SettingsStore.getDefaults(moduleId)` 或模块声明式 schema。
3. **收藏夹内容与成员关系**：推荐/补全窗口需要“收藏夹内条目”和“是否已在收藏夹”。请求 `StorageService.listCollectionItems(collection, includeSubcollections)` 或等价的只读接口，避免接线层各自实现。
4. **引文计数归属**：`fetchEdges()` 不返回计数，`StoredCitationGraph.counts` 只能复用 `statistics().perSource`。请求在 `CitationGraphPage` 增加 `counts` 或说明两方向计数来源。
5. **AI 预览与简记的关系**：`NotesService.buildNote()` 不接受 `AiStructuredRequest.confirmation`，界面只能在批量层面做“预览+确认”闸门。请求让 notes 内部复用 `ai.previewMaterials` 的确认凭据，或在契约里明确批量确认语义。
6. **全文附件写入**：界面无法预览“附件变更”，因为 `StorageService` 没有附件写入接口。若将来支持下载附件，请提供计划与执行分离的接口。
