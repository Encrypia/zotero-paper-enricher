# 引文网络下一篇推荐交接

状态：已实现（离线手工小图验证通过；**未**做真实引文接口、真实 Zotero / 真实文库验证）。

## 导出接口与契约版本

- 契约版本：`1.1.2`（`src/contracts/version.ts`）。本模块**未修改** `src/contracts/**`、`src/core/**`、其他模块或根配置。
- 入口：`src/modules/recommendations/index.ts`
- 主工厂：

```ts
createRecommendationsService(deps: RecommendationsServiceDeps): RecommendationsServiceMethods
```

`RecommendationsServiceMethods` 实现契约 `RecommendationsService`（`recommend`），并补上界面与集成需要的扩展方法：

| 成员 | 说明 |
| --- | --- |
| `recommend(request, ctx)` | 主入口，返回 `ProviderResult<Recommendation[]>`；`success`/`partial`/`not_found`/`failed`/`cancelled` |
| `explain(recommendation)` | 只用已计算事实生成中文说明（理由数字 + 五分项 + 数据缺口），**不调用 AI** |
| `planAddToLibrary(work, target, ctx, existingItem?)` | 计算入库动作：`create_item` / `link_existing` / `already_present` / `denied`，不写数据 |
| `addToLibrary(request, ctx)` | 唯一入库入口；必须 `confirmed=true`，写入委托 `StorageService` |
| `setStatus(work, flags, ctx)` | 写「不感兴趣 / 已读 / 稍后读」标记（经注入的状态端口） |
| `clearStatus(work, ctx)` | 清空标记（即「重新推荐」） |
| `getSettings()` / `configureSettings(patch)` | 读取 / 修改权重与预算上限；权重非法直接抛错 |

其他导出（纯函数，便于 UI 与测试复用）：

- 图与候选：`buildCandidates`、`collectionLinkStrength`、`dedupeEdges`
- 排序与打分：`scoreCandidate`、`orderRecommendations`、`resolveRecommendationWeights`、`scorePartValue`、`SCORE_NAME_ORDER`、`SCORE_NAME_LABELS`
- 草稿清单：`parseDraftCitationKey`、`resolveDraftCitations`、`describeDraftCoverage`
- 身份与方向：`workKey`、`workKeyOrTitle`、`identitiesMatch`、`mergeWorkIdentity`、`isEdgeDirectionConsistent`、`normalizeDoi`、`normalizeOpenAlexId`、`normalizeTitle`
- 说明文案：`describeReasonFact`、`describeReasons`、`describeRecommendation`、`recommendationBadges`
- 入库：`planLibraryAdd`、`addRecommendationToLibrary`、`DENIED_*` 常量

## 依赖与配置

- 运行时依赖：仅 `src/contracts`。无第三方包、不联网、不读写文件、不直接访问 Zotero。
- 注入（`RecommendationsServiceDeps`）：

| 字段 | 必需 | 用途 |
| --- | --- | --- |
| `citations` | 是 | `fetchEdges`（一跳引用/被引 + 邻居扩展）、`statistics`（被引次数） |
| `keywords` | 是 | `search`（候选题名与收藏夹关键词索引的重合） |
| `metrics` | 是 | `lookupJournal`（IF、Top 资格） |
| `storage` | 是 | `resolveIdentity`、`addItemFromIdentity`、`addExistingItemToCollection` |
| `collections`（`CollectionItemSource`） | 收藏夹模式必需 | `listItems`、可选 `listContainingCollections` / `findByWorkIdentity` |
| `state`（`RecommendationStatePort`） | 可选 | 读/写 `RecommendationStatusFlag` |
| `weights` | 可选 | 五项权重，缺省复用契约 `DEFAULT_RECOMMENDATION_WEIGHTS` |

- 默认设置（`DEFAULT_RECOMMENDATION_SETTINGS`）：`ifScale=20`（IF 线性归一上限）、`minimumDraftCoverage=0.8`、`maxNeighborExpansions=8`、`maxCollectionItems=500`、`maxSeedItems=20`、`keywordProbeLimit=5`。
- 权重校验：调用契约 `validateRecommendationWeights()`；缺项按默认值补齐，和不为 1 直接抛 `TypeError`（排序不可比时不静默降级）。
- 算法版本：`recommendations/1.0.0`，写进每条 `Recommendation.algorithmVersion`。

## 行为说明

- **两种模式**：`not_in_collection`（默认，含义是「不在当前收藏夹」，可含子收藏夹）与 `not_cited_in_draft`。
- **种子来源**：`seedItems`（文献右键）优先；为空且给了 `collection` 时用收藏夹条目（收藏夹右键）。两者都没有时 `not_found` 并说明。
- **排除规则**：始终排除 `excludeItems ∪ seedItems`（即只排除选中的那几篇）与被判定为同一作品的候选；
  只有在收藏夹模式（`seedItems` 为空）下才额外排除收藏夹内全部已收录条目。种子模式下已在当前收藏夹的候选**保留**并在 `coverageNotes` 标注。
- **候选来源**：每个种子取 `references`（种子引用了谁）与 `citations`（谁引用了种子）两条方向；再对「种子的邻居」扩展一层得到
  `co_cited`（引用种子的作品还引用了谁）与 `shares_references`（谁引用了种子的参考文献）。扩展只有一层，且受 `maxNeighborExpansions` 限制。
- **方向正确性**：边方向固定 `citingWork → citedWork`；方向与锚点不符的边丢弃并计入 `inconsistentEdges`，`unresolved` 边只计数不参与候选。
- **去重**：DOI > PMID > arXiv > OpenAlex > Semantic Scholar > 库内条目键 > 题名+年份；同键合并理由并保留更完整字段。
- **草稿模式**：`draftCitationKeys` 为空或 null 时 `not_found` 并明确说明「不会用未收录代替未引用」；
  清单按「标题 + 可选作者/年份」解析，只有匹配上的条目才视为「草稿已引用」；
  覆盖率低于 `minimumDraftCoverage` 时降级为 `partial`，在 `note` 写出「可匹配 x/y 条（z%）」，并给每条候选写入「疑似未被草稿引用」。
- **五项打分**：收藏夹连接 0.30 / 关键词匹配 0.20 / 被引 0.20 / IF 0.15 / Top 0.15（契约默认值，模块内不重定义）。
  - 连接强度：直接引用 1.0/篇、共同被引 0.5/次、共享参考文献 0.3/篇；计数归一 `x/(1+x)`。
  - 关键词匹配：候选题名经 `keywords.search` 命中收藏夹索引术语的数量，归一 `x/(1+x)`。
  - 被引次数：只取 `citations.statistics().citingWorks`（单来源，不跨来源相加），归一 `x/(1+x)`。
  - IF：按 `ifScale` 线性归一并截断到 [0,1]；Top：`true=1 / false=0`。
  - 缺失数据一律按 **0** 参与排序，同时写入 `missingData`（例如「IF 未知，按 0 计」「期刊身份缺失，未查询 IF」），界面据此提示，避免误判论文质量。
- **排序可复现**：总分（缺失按 0）→ 收藏夹连接强度 → 年份（新优先、未知最后）→ 身份键字典序；无随机数、无时间依赖，分数保留 6 位小数。
  相同输入与权重必得相同顺序（测试用不同插入顺序验证）。
- **数量与深度预算**：`budget.depth` 只支持 1（大于 1 时降级说明）；`budget.maxCandidates` 收敛到 [1, 200]，超预算按连接强度截断并降级说明。
- **状态标记**：`read` / `to_read` 原样带入；`ignored`（不感兴趣）候选在下次推荐中被跳过（不占数量预算，但最多检查 `3 × maxCandidates` 个候选），`clearStatus` 后可重新推荐；`in_other_collection` 来自 `listContainingCollections`。
- **入库**：`addToLibrary` 必须先 `confirmed=true`；已在库（`work.item` 或 `findByWorkIdentity` 命中）走 `addExistingItemToCollection`，不新建条目；
  不在库走 `addItemFromIdentity`；缺少强标识符或 `matchConfidence < 0.9` 时 `denied` 并给出原因，不写任何数据。
- **降级语义**：引文来源全部失败 → `not_found`（附错误码，如 `network_timeout`）；部分失败 / 预算截断 / 覆盖不足 → `partial` 且 `note` 必非空；
  单条候选缺指标只是 `missingData`，不把整次结果降级。

## 验证结果

环境：Windows、`E:\nodejs`，清空 `HTTP_PROXY` / `HTTPS_PROXY`。
全部使用注入的假 citations / keywords / metrics / storage / collections / state，**无真实网络、无 Zotero 访问、无付费调用**。

```text
npx tsc -p tsconfig.json
  → 全仓库 0 错误（含本模块 src/modules/recommendations、tests/modules/recommendations）

npx tsc -p tsconfig.test.json --outDir work/tsc/m10
  → 0 错误

node --test "work/tsc/m10/tests/modules/recommendations/*.test.js"
  → tests 49 / suites 15 / pass 49 / fail 0 / cancelled 0 / skipped 0 （多次运行，duration 约 0.6–1.2s）
```

覆盖的验收点：

| 验收点 | 测试 |
| --- | --- |
| 方向正确性（种子引用 vs 被引） | `候选图的边方向 › 种子引用某文献时方向是 references…`、`方向不符的边被丢弃并计数` |
| 共同被引 | `共同被引与共享参考文献 › 引用种子的作品同时引用的文献被标为共同被引，count 等于来源文献数` |
| 共享参考文献 | `共享参考文献 › 引用同一种子参考文献的作品被标为共享参考文献`；`没有扩展数据时不会凭空产生…` |
| 去重 | `候选去重` 三条（引用/被引同作品合并、同 DOI 字段合并、多种子计数去重） |
| 收藏夹模式排除 | `收藏夹模式 › 排除收藏夹内已收录文献…`（断言种子不出现在结果中） |
| 种子模式只排除选中项 | `种子模式 › 只排除选中的那几篇，其余收藏夹内条目保留并标注` |
| 排序确定 | `收藏夹模式 › 相同输入重复执行得到完全相同的顺序与分数`、`排序可复现 › 不同插入顺序得到相同序列` |
| 解释数字与图一致 | `收藏夹模式 › 解释中的数字与被引统计、图一致`（连接 count=2、被引 raw=40） |
| 缺失数据当 0 | `五项加权评分 › 缺失数据按 0 参与排序并写入 missingData…`、`收藏夹模式 › 缺失的指标按 0 计并写入 missingData` |
| 权重变化影响顺序 | `五项加权评分 › 权重变化会改变排序结果`、`收藏夹模式 › 权重变化会改变顺序` |
| 权重非法拒绝 | `权重校验 › 权重之和不为 1 时直接拒绝…` |
| 草稿未提供时拒绝 | `not_cited_in_draft 模式 › 未提供草稿清单时拒绝并说明…`、`空数组与 null 一样被拒绝` |
| 草稿覆盖不足标疑似 | `not_cited_in_draft 模式 › 覆盖不足时降级为 partial，并把候选标为疑似未引用` |
| 草稿覆盖充分 | `not_cited_in_draft 模式 › 覆盖充分时排除草稿已引用的候选…`；`草稿覆盖率的计算` 四条 |
| 状态标记 | `状态标记` 三条（已读保留 / 不感兴趣过滤 / setStatus & clearStatus / 无端口降级） |
| 无网络可解释降级 | `降级与失败 › 引文来源全部不可用时返回可解释的 not_found`、`部分来源失败时返回 partial` |
| 预算与深度 | `候选数超过预算时截断并降级说明`、`请求深度大于 1 时降级并说明只做一跳` |
| 加入文库 | `加入文库` 五条（未确认拒绝、新建、已在库入夹、查重命中入夹、强标识符/置信度拒绝） |
| 算法版本与分项 | `每条推荐都带算法版本、五项分项与覆盖说明` |

## 已知限制与待集成事项

1. **收藏夹读取需注入端口**：契约 `StorageService` 没有「列出收藏夹条目」方法，收藏夹模式依赖 `CollectionItemSource.listItems`。
   12 未注入时收藏夹模式返回 `not_found` 并说明，种子模式仍可用（但会因无法判断收藏夹归属而降级为 `partial`）。
2. **状态标记需注入端口**：契约只有 `RecommendationStatusFlag` 类型，没有读写服务。未注入 `RecommendationStatePort` 时
   `setStatus`/`clearStatus` 返回 `not_requested`，推荐结果里也不会出现 `read`/`to_read`/`ignored`。
3. **共同被引 / 共享参考文献需要跟随邻居抓取**：每个种子最多 `maxNeighborExpansions` 次额外请求；真实接口较慢时应下调。
   预算不足会写进 `coverageNotes` 与结果 `note`，不会静默当作完整结果。
4. **关键词匹配的语义**：用 `keywords.search({ text: 候选题名 })` 在收藏夹范围内匹配，衡量「候选题名与收藏夹索引术语的重合」；
   候选若在文库外则不会有自己的索引。若 09 将来提供「按外部题名建临时索引」，可替换此处来源。
5. **被引次数是单来源数字**：只取 `statistics().citingWorks` 与 `preferredSource`，不跨来源相加（契约 `forbidCrossSourceSum`）。
   来源返回 `null` 时写 `missingData`，不写 0。
6. **`Recommendation` 没有逐条 provenance**：来源时间只能体现在结果级 `provenance.fetchedAt`；逐条来源时间需契约新增字段（见接口变更请求第 3 条）。
   目前把「被引次数来源 / 指标来源」写在 `coverageNotes`。
7. **AI 不参与打分**：`explain()` 只做模板文案；若 07 要用 AI 解释，请把 `explain()` 输出作为输入材料，禁止让模型自行数引用次数。
8. **未验证项**：真实 OpenAlex/Crossref/Semantic Scholar 的分页与限流、真实收藏夹规模（>500 条被截断）、真实指标表覆盖率、
   真实 Zotero 写入权限与撤销，均未验证（按规则不触碰真实文库与付费请求）。

## 接口变更请求

| # | 诉求 | 影响的调用方 | 建议 |
| --- | --- | --- | --- |
| 1 | `StorageService` 缺少「列出收藏夹条目」与「条目所属收藏夹」查询 | 10（收藏夹模式、`in_other_collection`）、11（UI 标注）、12（接线） | 增加 `listCollectionItems(collection, { includeSubcollections })` 与 `memberships(itemRef)`；在补齐前 12 需注入本模块的 `CollectionItemSource` 端口 |
| 2 | 没有推荐状态的读写服务（只有 `RecommendationStatusFlag` 类型） | 10、11、12 | 增加 `RecommendationStateStore`（read/write flags），或允许 `StorageService` 提供通用 record 读写；在补齐前 12 注入 `RecommendationStatePort` |
| 3 | `Recommendation` 没有 provenance / fetchedAt，无法逐条显示来源时间 | 10、11 | 增加可选 `provenance?: Provenance`；在此之前只提供结果级 `provenance` 与 `coverageNotes` 文本 |
| 4 | `RecommendationRequest` 没有权重字段，权重只能从构造参数改 | 10、11（设置页联动） | 若希望每次请求可覆盖权重，增加可选 `weights`；当前由 `configureSettings` 承担 |
| 5 | `KeywordsService.search` 只能查已建索引的库内条目，无法为外部候选建立临时主题匹配 | 10 | 增加「按任意文本匹配词库术语」的方法（例如 `matchTerms(text)`），否则关键词匹配只能粗略以题名检索代替 |
| 6 | `RecommendationBudget.depth` 是 `number`，但首版只实现 1 | 10、11 | 若将来要做二跳，请把 `depth` 收窄为 `1 | 2` 或提供能力声明，避免 UI 误以为支持更深 |

以上均只写入本文件，未改动 `src/contracts/**`。

## 2026-10-26：0.3.75 所选文献主题范围

0.3.76：算法升至 recommendations/1.1.0，生产调用通过 citationInfluence 将引用项内部固定拆为累计40%/近期60%，父项仍20%、Top仍15%。保留评分子项与来源；新增累计100次、近期两完整年年均20次标签。缺年度数据不重新分配权重。纯评分旧调用方未传扩展对象时保持旧行为；生产推荐总是传入扩展对象。1155/1155，通过实际元数据和原生显示验证，见 docs/release/0.3.76-validation.md。

- `createSelectedKeywordProbe` 通过 storage 只读本次种子索引，单批复用；不再调用收藏夹或全库关键词搜索。
- 推荐说明统一使用选中文献，保留直接引用方向。没有索引时记录未知，不生成主题重合理由。
- 全量 1150/1150；新增范围隔离、大小写/全角/英文边界与索引复用验证；类型和模块导入检查通过。

## 2026-10-26：按需分批推荐

- `createSession().next(request, ctx)` 保存已显示候选并缓存可用引文网络；下一批排除已显示论文。
- 每次只对 `maxCandidates` 条候选补查指标和被引次数，不提前处理下一批。公共 `recommend` 保持兼容。
- `paging.test.ts` 覆盖五条、五条、末批两条、无更多候选、图缓存及去重。
- 排序限于当前批次；引文抓取及邻居扩展仍有上限，不保证全图覆盖或全局前五名。

