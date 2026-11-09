# 引用与被引网络交接（05-citations）

## 2026-11-09：0.3.152 进度报「已导入 / 总数」

- `resume.ts`：进入来源前与每页落盘后各报一次进度，文字改为
  `Stub 已保存 112/1124`（导入数取 `max(edgeCount(), coverage.fetched)`，总数取
  `graph.counts` 里该来源报告的 `count`）；总量未知时只报 `已保存 N 条`，不编分母。
- `ui/types.ts` 的 `StoredFacts` 新增 `citationEdgeCounts`（`scan.ts` 摘要路径取 `edgeCount`、
  图路径取 `edges.length`），被引/文献格的 tooltip 在未抓完时显示「已导入 X / 共 Y」。
- 验证：`modules/citations/resume` 10/10（新增进度用例），`ui/scan-columns` 11/11，
  scan 相关 67 项全通过；全量 1497/1503（6 条基线既有失败）。

## 2026-10-27：0.3.97 「待续抓」只看能接着抓的证据

- `contracts/citations.ts` 的 `citationGraphPending()` 语义收紧（第二个参数 `expectedProviders`
  已删除，调用方只有 `ui/scan.ts`）：
  - 仍是待续抓：某来源 `!exhausted && cursor !== null`（有游标）；来源临时受限
    （`truncatedReason` 含 限流/rate_limited/超时）；
  - 不再算待续抓：来源报错里不可自愈的那类（Key 无效、403、返回格式不对）、
    本次没参与的来源、以及没有覆盖信息但计数与关系都已齐全的老记录（此时用
    `edges.length < 报告总数` 判断）。
- 动因：真实 store 里 178 条引文记录有 96 条被判为待补全，其中多数是旧记录没有 coverage
  或有来源一直报错，导致每次「信息补全」都把已完成的条目重新抓一遍。
- 验证：`tests/ui/citation-resume.test.ts` 新增两条（老记录不再重抓、覆盖状态判定矩阵），
  全量 1271/1271。

## 2026-10-26：0.3.80 断点续抓

- 注入storage后使用resume.ts，逐页保留关系/覆盖/游标；默认不限页，循环游标与写入失败保留断点。取消返回cancelled但已完成页面已持久化。
- OpenAlex匿名游标401按官方基础分页兼容，支持basic:offset；密钥改用Bearer头，来源10000条限制明确保留。官方文档已核对，见release说明。
- 来源按任务AbortSignal记录停用；限流后本任务不再请求，全部可用来源停用返回sourcesPaused供UI提示。新任务才重新检查。
- 只运行相关测试，83项及后续受影响31项通过，未全量。单篇真实50→100停止→新游标续抓验证通过。批量已按用户要求停止。

状态：已实现（离线、假 HTTP 验证）。未做真实网络与 Zotero 集成验证。

契约版本：`1.1.0`（只读依赖 `src/contracts`、`src/core`，未修改任何公共文件）。

## 导出接口

入口：`src/modules/citations/index.ts`

- `createCitationsService(deps: CitationServiceDependencies): CitationsServiceWithDetail`
  - 实现契约 `CitationsService`：`fetchEdges` / `statistics` / `oneHopCandidates`；
  - 额外方法 `statisticsDetail`：返回每来源的 citing/referenced 计数与错误，弥补 `CitationSourceCount` 只能容纳一个数字的缺口（不改契约）。
- 来源适配器：`createOpenAlexProvider`、`createSemanticScholarProvider`、`createCrossrefProvider`、`createDefaultCitationProviders`
- 方向与去重纯函数：`orientEdge` / `isEdgeDirectionConsistent` / `enforceEdgeDirection` / `workKey` / `edgeEndpointsKey` / `edgeRecordKey` / `dedupeEdges` / `groupEdgesByEndpoints` / `normalizeDoi` / `normalizeOpenAlexId`
- 展示规则：`resolveEdgeDisplay` / `resolvePageDisplay`（基于契约的 `resolveDisplayPreference` + `shouldAnnotateSource`）
- 统计原语：`bibliographicCouplingCount`（共享参考文献数）/ `coCitationCount`（同时引用两者的文献数）/ `toWorkKeys`
- 设置：`readCitationSettings` / `defaultCitationSettings` / `CITATIONS_MODULE_ID = 'citations'` / `DEFAULT_CITATION_PROVIDER_IDS`
- PDF 参考文献解析：`createDisabledReferenceParser` / `isReferenceParserEnabled`（仅接口，默认关闭）

## 配置与依赖（不含密钥）

`createCitationsService` 依赖注入：

| 注入项 | 说明 |
| --- | --- |
| `settings: SettingsStore \| null` | 读取 `citations` 字段：开关 + 来源顺序 + 每个来源的 `credentialRef` |
| `http: HttpClient` | 唯一网络出口；测试注入内存实现，模块不使用 `fetch`/`Zotero.HTTP` |
| `credentials?: CitationCredentialResolver` | `resolve(credentialRef) → 密钥`；密钥只在请求头中短暂存在 |
| `rateLimiter?: RateLimiter` | 最小间隔与 429 批次封禁（`src/core/rate-limit.ts`） |
| `providers?: CitationProvider[]` | 覆盖默认来源，便于测试与自定义来源接入 |
| `referenceParser?: ReferenceListParser` | PDF 参考文献解析，默认不传 |
| `pageSize` / `maxPagesPerProvider` / `timeoutMs` / `retryAttempts` / `retryBaseDelayMs` / `retryMaxDelayMs` / `blockDurationMs` / `sleep` | 分页、超时、重试与可注入等待 |

来源 id：`openalex`、`semantic_scholar`、`crossref`（默认顺序同此，Crossref 只作参考文献补充）。
设置未保存时使用默认顺序；`fields[citations].enabled === false` 时 `fetchEdges`/`statistics` 返回 `not_requested` 且不发请求。

凭据规则：prefs 只有 `credentialRef`；明文由注入的解析器从安全存储取值。
OpenAlex 放请求头 `api-key`，Semantic Scholar 放 `x-api-key`；URL、provenance、错误消息、测试断言中均不出现密钥。

## 行为与不变量

- 方向固定 `citingWork → citedWork`：`references` 时当前文献是 `citingWork`，`citations` 时当前文献是 `citedWork`。
- 共同被引与文献耦合只是统计量，不是边方向；`statistics` 的两个字段保持 `null`（1 跳拿不到），由 `bibliographicCouplingCount` / `coCitationCount` 按两跳数据计算。
- 多来源同一条边保留多条记录（每条一个 `provenance.provider`）；同来源重复记录去重。
- 每来源计数独立：缺失 `null`、真实 0 写 `0`；顶层数字只取自 `preferredSource`，任何情况下都不跨源相加。
- 覆盖：每个来源记 `cursor` / `fetched` / `exhausted` / `truncatedReason`；`exhausted=true` 只表示该来源分页抓完，结果 `provenance.note` 明确写出「不代表现实文献完整」。
- Crossref 无 DOI 参考文献：保留 `unresolved=true` + `unresolvedLabel`（`unstructured` → 题名 → 作者/年份/期刊 → `key`），不丢弃、不按题名猜配。
- 限流：429 → 跳过该来源（当前批次已请求过的来源不再请求）；401/403 → 不重试；超时与 5xx → 重试一次（指数退避，可注入 sleep）。
- 取消：`ctx.signal` 在每次请求与每页之间检查；取消返回 `cancelled`，不把半截结果当成功。
- 部分结果统一 `partial` + 非空 `note`；全部来源失败 → `failed`；没有任何记录 → `not_found`。
- 防御方向反转：来源给出的边若把当前文献放在错误一端，`enforceEdgeDirection` 交换两端并在 `note` 记「已纠正 N 条方向相反的边」；Semantic Scholar 的 `citingPaper`/`citedPaper` 对调会直接 `invalid_response`。

## 验证结果

环境：Windows / Node v24.22.1 / TypeScript 7.0.2；`$env:PATH="E:\nodejs;$env:PATH"`，清空 `HTTP_PROXY`/`HTTPS_PROXY`。

```text
npx tsc -p tsconfig.json
  → 本模块与 tests/modules/citations 无错误
  → 全项目仍有其他模块在途错误（tests/modules/storage/identity.test.ts 等），与 05 无关

npx tsc -p tsconfig.test.json --outDir work/tsc/m05
node --test "work/tsc/m05/tests/modules/citations/*.test.js"
  → tests 58 / suites 11 / pass 58 / fail 0 / duration ≈ 0.96s
```

测试覆盖（全部离线，只用注入的假 `HttpClient` 与假来源）：

| 验收点 | 测试 |
| --- | --- |
| 多页分页 | OpenAlex 游标分页（provider + service 两级）、Semantic Scholar offset、Crossref offset、每来源分页上限 |
| 限流 | 429 跳过来源、其余来源可用、同批次不再请求、封禁到期解除、最小间隔等待 |
| 途中取消 | 第一页后取消 → `cancelled`、`value=null`、不再翻页 |
| 无 DOI | Crossref 未解析引用保留 `unresolved/unresolvedLabel`，不猜 DOI；端到端同样保留 |
| 重复边 | 同来源重复去重；不同来源同一条边各自保留 |
| 不同来源计数不一致 | `perSource` 各自保留、顶层只取首选、断言不等于相加结果；失败来源不填 0 |
| 方向反转可检出 | 负向对照（原样输出必失败）；写反的边被纠正并记 note；S2 对调响应判 `invalid_response`；两个方向的边端断言 |
| 共同被引 ≠ 文献耦合 | 两个原语用错集合即得到另一个统计量的数值；`statistics` 两字段恒为 `null` 不被填充 |
| PDF 解析默认关闭 | 占位解析器返回 `not_requested`，服务不假装解析过 PDF |
| 凭据 | 只进请求头，不出现在 URL / provenance / note；解析器缺失只记说明不阻断 |

## 已知限制与待集成事项

1. **未核对官方 API 文档**（本模块禁止联网）：端点与字段按公开 API 形态实现，需在有网络的窗口核对后再放行真实调用：
   - OpenAlex：`GET /works/{id}`、`GET /works?filter=cites:W…&per-page=&cursor=`、`cited_by_count`、`referenced_works(_count)`、`meta.next_cursor`；
   - Semantic Scholar：`GET /graph/v1/paper/{id}/{citations|references}?fields=&limit=&offset=`、`data[].citingPaper|citedPaper`、`next`、`citationCount`/`referenceCount`；
   - Crossref：`GET /works/{doi}`、`reference[]`、`reference-count`、`is-referenced-by-count`。
   OpenAlex 的凭据以 `api-key` 请求头发送，属待核假设（官方也提供 `api_key` 查询参数；本实现刻意避免把密钥放进 URL）。
2. OpenAlex `references` 只能拿到被引文献 ID（单篇对象不含完整列表），未回填题名；`provenance.note` 已说明。
3. `statistics.coCitations` / `sharedReferences` 恒为 `null`：1 跳数据无法计算，需要 10 或 UI 提供两跳数据后调用本模块的纯函数。
4. 与 storage 的身份合并未实现：外部 `WorkIdentity` 无法通过现有 `StorageService.resolveIdentity(ItemRef)` 反查库内条目，因此节点上的 `item` 目前恒为 `null`，去重只在本次结果内按标识键完成。
5. 自定义来源（设置里的 `kind: 'custom'`）暂不接入：未知 provider id 会被忽略并在 note 中说明；需要 12 决定是否把 `CustomHttpSource` 适配成本模块的 `CitationProvider`。
6. 未在真实 Zotero 运行时验证；`HttpClient` 的真实实现、限速器实例与设置持久化由 12 注入。

## 集成事项（给 12）

```ts
services.citations = createCitationsService({
  settings: services.settings,
  http: zoteroHttpClient,
  credentials: credentialResolver,      // 从安全存储读 credentialRef
  rateLimiter: createRateLimiter({ minIntervalMs: 1_000 }),
});
```

- 只读消费：`fetchEdges` 不写库；入库/合并交给 storage，`oneHopCandidates` 只返回候选。
- UI 展示：`resolvePageDisplay(edges, orderedProviderIds)` 取优先级最高来源，`isFallback` 为真时才标注来源。
- `statisticsDetail` 可用于展示「每来源被引数与参考文献数」，避免契约 `CitationSourceCount` 的信息损失。

## 接口变更请求

1. **`CitationSourceCount` 需要区分计数维度**：目前每来源只能放一个 `count`，无法同时表达被引数与参考文献数（现用契约外 `statisticsDetail` 兜底）。建议增加 `direction` 或拆成 `citingCount` / `referencedCount`。
2. **缺少「外部身份 → 库内条目」的只读解析**：`StorageService.resolveIdentity(ItemRef)` 方向相反，无法让引文图节点带上 `item` 并合并重复节点。建议增加 `findItemByWorkIdentity(identity)` 或等价查询。
3. **`CitationStatistics` 缺少覆盖/来源失败说明字段**：现在只能借 `ProviderResult.note` 表达；若要在面板上逐来源标注失败原因，可考虑增加 `sourceStates`。
4. 多来源同一条边的分组展示已由本模块 `resolvePageDisplay` 提供；若 11 需要契约级字段再另行提出。

以上均未自行修改契约；等待 01 决定。
# 0.3.76 年度引用（2026-10-26）

- OpenAlex 计数请求同时解析逐年数据；缺失、重复年份、负值保持未知，显式空序列与缺失区分。
- `CitationStatistics.annualCitations` 保留来源、抓取时间及覆盖范围，独立于累计首选来源，不累加跨来源计数。
- 公共契约在本次集成中升至 1.3.4，均为兼容的可选字段。全量 1155/1155；安装后在线返回累计 8385、近期年均 232，详情见 release/0.3.76。

0.3.83：Crossref参考文献与计数请求支持可选Plus Token请求头，匿名请求不携带；对应crossref.test.ts七项通过。来源Key由app运行时配置/凭据接口注入，未改变公共服务契约，未进行真实Key认证请求。


## 2026-10-28：0.3.100–0.3.101 用户增量修复

见 docs/release/0.3.100-doi-cache-and-fill.md 与 docs/release/0.3.101-reference-order-and-ui.md。契约 1.3.7，无新运行时依赖；来源取消、DOI 路由、补缺/界面分离、DOI 精简缓存、完成分页后尝试本地 PDF 编号匹配已接线。12 个相关文件 172/172，通过 tsc 和导入检查；原生窗口隔离缓存/AI UI 通过，无付费请求或真实文献字段写入。PDF 排序只在隔离适配器验证，版式不确定保留 *。真实缓存升级 DOI/计数/游标保全与回退限制见发布记录。


## 2026-10-28：0.3.103 引文分页响应

同一任务复用 Crossref/OpenAlex work，失败不缓存、取消释放；真实 cursor 页保持独立请求。每页落盘后可取消的定时器让出事件循环；补全窗口转发分页 currentLabel，保留列表分母。5 文件40个不同相关测试通过，未运行全量测试，契约1.3.7不变。安装/原生验证与剩余主线程限制见 docs/release/0.3.103-citation-responsiveness.md。


## 2026-10-28：0.3.104 PDF 排序与逐字段 UI

- [x] 坐标/分栏 worker、API 题名与 DOI 交叉核验；先 + 后 *，空编号 null，保留未定位 DOI。
- [x] PDF 首页面身份检查与用户确认后事务拆分；真实错附件未确认、未拆分。
- [x] 同条目按列顺序检查；普通字体可点击日志、当前序号、更新加粗、活动蓝底复原。
- [x] 修复菜单 context 丢失取消 signal；真实菜单工厂 + 原生窗口停止接线验证通过。
- [x] 114 个相关测试通过并安装；三期刊实测结果和限制见 docs/release/0.3.104-pdf-reference-layout.md。
