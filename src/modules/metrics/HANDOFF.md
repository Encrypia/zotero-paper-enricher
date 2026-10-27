# 期刊影响因子与分区交接

状态：**已实现（离线）**，未联网、未接入真实 Zotero 运行时。契约版本 `1.1.0`；模块测试 **64/64 通过**。

## 导出接口与契约版本

- 契约版本：`1.1.0`（只读依赖 `src/contracts`、`src/core`，未修改任何公共文件）
- 模块入口：[index.ts](index.ts)
- 服务：`createMetricsService({ providers, top?, aggregatorId? })` → `MetricsService`
  - `lookupJournal(journal, years, ctx)` 返回 `JournalMetricResult`
  - 状态只用 `success` / `partial` / `not_found` / `failed` / `cancelled`；`partial` 一定带 `note`
  - `value` 只在 success/partial 非空；数值缺失 `null`，真实 0 保留 0
- 来源（`MetricsProvider`，可替换、按数组顺序执行）：
  - `createLocalTableProvider({ table, snapshot?, providerId?, label? })`
  - `createCustomMetricsProvider({ source: CustomHttpSource, client: HttpClient, credential?, providerId?, label?, methodLabel? })`
  - `createEasyScholarProvider({ client, credentialRef, credential?, endpointTemplate?, responsePath?, headers?, timeoutMs?, enabled? })`
- 本地表：`parseMetricsTable`、`buildMetricRow`、`rowsFromJsonPayload`、`normalizeIssn`、`normalizeMetricSystem`、`normalizeQuartile`、`metricDimensionKey`、`createTableSnapshotMetadata`、`validateTableSnapshotMetadata`、`hashTableContent`、`TABLE_SNAPSHOT_KEYS`
- 匹配：`matchJournal`、`MATCH_CONFIDENCE`、`formatIssnLoose`、`normalizeJournalTitle`、`journalIdentityKey`
- Top：`createTopResolver`、`createTopListEntry`、`builtInTopExample`、`BUILTIN_TOP_LIST_LABEL`、`validateTopListEntries`、`MAX_USER_TOP_ENTRIES`
- 显示：`buildMetricDisplayFields`（直接复用契约 `renderTopBadge` / `renderMetricDisplay` / `renderImpactFactor`）、`resolveTopState`、`comparableMetrics`
- 冲突与迁移：`detectFieldConflicts`、`planMetricsMigration`、`METRICS_FORBIDDEN_ITEM_FIELDS`
- 注册：`createMetricsModule({ createService })`（`provides: ['metrics']`，`requires: []`）

### 记录维度

每条记录 = 期刊身份 + 体系 + 指标名 + 指标年份 + 发布版本 + 学科 + 数值 + 分区 + 来源 + 抓取时间 + 匹配证据 + `uncertain`。
同刊同年多体系、同体系多学科都是**多条独立记录**；服务去重键包含体系与学科，不会合并成“综合 Q1”。

### 合并与时间

- 多年份全部保留；显示层由契约取最新（Y1）。
- 年份未知可入库：`metricYear = null`、`uncertain = true`、不参与 `comparableMetrics()`；契约渲染也不会选它。
- 每条记录保留自己的 `provenance`（来源、抓取时间、方法）；聚合结果 `provenance.provider = aggregatorId（默认 metrics）`、`method = aggregate`。
- 同维度多来源重复：保留先出现的来源，并写入 `partial` 说明。

### 匹配规则

| 依据 | 置信度 | uncertain |
| --- | --- | --- |
| ISSN 完全一致 | 0.95 | false |
| ISSN-L 完全一致 | 0.90 | false |
| 刊名完全一致（规范化后） | 0.70 | true |
| 别名完全一致 | 0.70 | true |

- 规范化只做 NFKC、大小写、空白折叠、包裹性标点去除；不做编辑距离、子串或包含匹配。
- 查询与记录都带 ISSN/ISSN-L 但没有任何一项相同 → 拒绝（同名误配）。
- 无 ISSN 的刊名匹配若落到多个不同期刊（不同 ISSN）→ 拒绝（歧义）。

### Top 判定

`(外部标记 ∪ 用户 Top 列表) − 用户移除`，移除优先。
列表未加载 → `null`（UI `?`）；已加载但未命中 → `false`（UI 空）。
`builtInTopExample()` 仅展示：`label = '示例（非官方名单）'`、`affectsRanking = false`、`officialList = false`，不进入 resolver，也不参与自动写入或推荐排序。
用户列表 > 500 条由 `validateTopListEntries()` 提示改用文件。

## 配置与依赖

- 零第三方运行期依赖；CSV/JSON 解析与哈希均为自写。
- 本地指标表文件放插件数据目录，由调用方读取文本后交给 `parseMetricsTable()`；prefs 只存 `{ path, importedAt, contentHash, rowCount }`。`contentHash` 是 FNV-1a，仅用于判断文件是否变化，**不是安全哈希**。
- 表头支持英文/中文别名；必需 `system`（体系），`issn` / `issn_l` / `title` 至少一列。CSV 支持双引号、CRLF、UTF-8 BOM 与 `#` 注释行；JSON 支持数组、`{rows: []}`、`{metrics: []}`。
- 自定义端点仅 https（`validateCustomHttpSource`），使用 `CustomHttpSource` + 注入的 `HttpClient`；凭据只通过 `$credential` 占位替换，错误消息经 `redactSecrets` 脱敏。
- easyScholar 需要 `credentialRef`（prefs 只存引用）；密钥由调用方从安全存储取出后传入 `credential`。

## easyScholar 字段核对结论

**未核实。** 本任务离线执行，未联网访问 easyScholar，也未安装或读取其插件数据。因此：

- 模块不内置任何 easyScholar 端点、请求头或响应字段映射，不猜测响应结构；
- 只有调用方显式提供 `endpointTemplate` + `responsePath`（可选 `headers` / `credentialRef`）才会发起请求；
- 任何 easyScholar 结果都带“字段未核实”说明，并让结果成为 `partial`；
- 未配置、缺密钥或缺端点时不发请求、返回 `skipped`，上层不会得到任何指标。

后续真机联网核对后，应先把确认过的端点与字段映射写入文档，再考虑提供内置默认值。

## 验证结果

| 命令 | 结果 |
| --- | --- |
| `npx tsc -p tsconfig.json` | 指标模块与指标测试 **0 错误**；整仓库仍有 4 条属其他模块（`src/ui/ai-controller.ts`、`tests/modules/citations/helpers.ts`）的错误，与本模块无关 |
| `npx tsc -p tsconfig.test.json --outDir work/tsc/m06` | 指标模块与指标测试 **0 错误**（整命令因兄弟模块错误以 exit 2 结束，但已成功生成 JS） |
| `node --test "work/tsc/m06/tests/modules/metrics/*.test.js"` | **64 tests / 64 pass / 0 fail / 13 suites**（Node v24.22.1、TypeScript 7.0.2） |

测试覆盖（`tests/modules/metrics/`）：

- 同刊多年份、多体系、同体系多学科：独立记录；显示取最新；年份过滤写 `partial`。
- 期刊更名：ISSN 命中 `0.95 / uncertain=false`；仅别名命中 `0.70 / uncertain=true`。
- 未知年份：入库、`uncertain=true`、不参与比较与显示（排序按码位，与 ICU 无关）。
- 同名误配（ISSN 冲突）与同名多刊（歧义）均拒绝；近似/包含刊名不匹配。
- 无来源 / 无密钥 / HTTP 500 / 响应缺字段 / 非法 JSON / 返回 ISSN 不一致：均不产生伪指标，状态与错误码符合契约。
- 缺失值是 `null`（不是 0），真实 0 保留。
- Top 三态、移除优先、内置示例只展示不判定、>500 条提示。
- 本地表解析与格式错误：ISSN 校验位、年份、体系枚举、数值、重复维度、缺 `system`、JSON 结构错误、空表。
- 迁移预览不停用插件、不写条目字段；指标结果字段白名单校验（不含 `libraryCatalog` / `callNumber`）。

## 已知限制与待集成事项

- 未联网、未接入真实 Zotero；所有 HTTP 由注入的 `HttpClient` 完成，测试使用内存桩，无真实请求。
- **多学科同日历年显示**：契约分区模板每个体系只有一个槽（`{cas_major}`、`{cas_minor}`）。同一期刊同体系同年多学科时只能显示其中一条（本模块按学科码位排序，契约取第一条）。记录本身完整保留；接口建议见下。
- 本地表整表读入内存，未做流式/分页；超大表（数十万行）需调用方评估。
- 自定义端点沿用契约 `CustomHttpSource`，POST 不带请求体（契约没有 body 字段）；需要请求体时只能由用户改用本地表或等待契约扩展。
- 未实现指标缓存：每次 `lookupJournal` 都走来源；本地表是内存查表，代价低。
- `credentialRef` 的解析不属于本模块：需要 12/07（AI 凭据管理）在构造 easyScholar/自定义来源时取出密钥并传入 `credential`。
- 未实现 Zotero IF / Style 数据探测；`detectFieldConflicts` 的输入必须由调用方（storage/UI 读取层）提供 `libraryCatalog` / `callNumber` 快照。
- 未提供推荐排序权重接入代码；`comparableMetrics()` 与 `topJournal` 可供 10 使用，具体权重由 10 实现。
- `partial` 也会因“来源未配置/未启用”触发（说明里带来源 id）。若调用方认为配置性跳过不算不完整，可在展示层忽略该 note。

## 接口变更请求

1. **导出最新记录选择函数**：`display.ts` 为 IF 字段需要在同一体系内选最新年份，目前只能自行实现（契约内部 `latestBySystem` 未导出）。请求在 `src/contracts/metrics.ts` 导出 `latestMetricBySystem(metrics, system)`，避免各模块重复实现选择规则。
2. **多学科分区渲染**：分区模板每个体系仅一个占位符。请求新增可按学科展开的占位符，或导出 `groupMetricsBySystemAndSubject()`，否则同刊同体系多学科只能显示一条（当前按 `subject` 码位排序取第一条）。
3. **ProviderAttempt 备注**：契约 `ProviderAttempt` 没有 `note` 字段，来源跳过原因只能汇总到顶层 `note`。请求增加可选 `note?: string | null`，便于 UI 按来源展示“缺密钥 / 未核实”。
4. （可选）**凭据解析接口**：契约没有通用的 `credentialRef → secret` 解析服务，easyScholar/自定义来源只能由集成层传入明文密钥。若 07 提供统一凭据服务，请在 `ServiceMap` 中声明，metrics 不再接触密钥字符串。

5. **分标准、版本化的期刊名单归属**（2026-10-24 新增规划，未实现）：当前 `TopListEntry` 仅含 issn/issnL/title，`TopResolution` 返回单一布尔值，不能完整表达中科院 TOP、Nature Index、CCF A、UTD24、FT50 的独立标签和版本来源。请求 01 核对当前冻结契约并提供可并列的归属记录，保留 scheme、edition/editionYear、membership、适用期、来源 URL/核验状态、数据文件哈希、匹配标识和身份核验证据；11/12 再接展示及运行时。不得把五份名单直接并入当前单一 Top 布尔值；未命中或版本不适用保留 unknown，具体任务见 `todolist/06-metrics.md`。

## 2026-10-24 名单与规划同步

- 正确项目目录：`E:\data\Zotero-paper-enricher`。根目录新增五份活动名单、旧 CAS 模板重定向、索引、合并 CSV、说明和核验报告，共 10 个文件；原始来源及核验缓存同步至 `work/top-journals-sources`。
- 本次仅增加数据和待办，未修改运行时代码、公共契约、打包配置、已安装插件或真实文库。原有离线实现及 64/64 测试记录保持为历史验证；新增名单接入功能未实现，未重新运行代码测试。
- 同步验证：通过 Python 对比源/目标 10 个文件 SHA-256，并复核索引中五份名单、CSV 和核验报告哈希，全部通过；核对原任务已完成勾选数量保持不变。目标任务清单和本交接文件的修改前备份位于 `work/top-journals-sources/destination-before-planning-sync`。
- 数据限制：CAS 共 1,789 刊，完整性针对取得的高校公开总表，非对官方最终库逐条核验；五份名单共 2,077 条归属，均有至少一个核验 ISSN，65 条 ISSN-L 未确认。来源权威等级、历史刊名及文章类型限制必须随结果保留。


## 2026-10-25：0.3.53 默认指标表与新词管理

已打包未安装，详见 docs/release/0.3.53.md。默认本地 provider 内联 JCR 2025 指标年公开表（原 22,643 行，22,215 条有可用 IF/分区记录，其中数值 JIF 21,975 条）与 CAS 2025 表（21,772 行），保留源 URL/SHA256/年份/学科/版本。自定义来源优先、年度表补缺；字段关闭继续生效。严格标识优先、冲突拒绝；无标识时唯一刊名回退标不确定，不推算缺失值。快照不是官方实时接口。

新词管理在 AI 总结的独立子窗口，可编辑、删除、加入持久词表、检测字面相似候选并人工确认合并；词表使用既有 storage.keywords，显式别名与待处理队列通过独立 prefs 键持久化，未复用期刊别名。合并更新当前 AI 列表索引及后续生成，不批量改写其它文献或普通标签。统一 NFKC/英文大小写/空白识别。生成与显示跨所有类别最多 10 个 AI 标签，既有底层索引不直接删除。

验证：编译、全量 1,075/1,075、最后相关专项 27/27、导入边界、构建/ZIP 校验通过。release/paper-enricher-0.3.53.xpi，SHA256 8def8dfc2af84c2fbf7768a67bf90859b452123c7a978867b7c2c163accceb48。当前 Zotero 有打开的 AI 总结窗口，本轮未安装、未关闭窗口、未发真实 AI 请求、未操作真实文库，也未提交/推送 Git；原生窗口和实库指标写回尚未验证，不能表述为已完成。


## 2026-10-26：0.3.61

IF 格式统一为单独数值；分区显示共用模板，CAS 区与 JCR Q 值按原体系渲染。期刊表 Top 真值显示火焰、否则空白。补缺保留已有指标、全部更新主动重查；公共持久化 schema 未改。

验证：全量 1091/1091，追加期刊专项 10/10；原生窗口 PDF 抽取和 AI 生成均 0。依赖无新增，详情见 docs/release/0.3.61-validation.md。未提交或推送。
