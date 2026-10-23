# 10-recommendations — 引文网络下一篇推荐

状态：已实现（离线 mock 验证通过；真实引文接口、真实 Zotero 文库未验证）。

## 文件归属

允许修改：src/modules/recommendations、tests/modules/recommendations，以及本任务清单和 src/modules/recommendations/HANDOFF.md。

禁止改动兄弟模块及其他任务清单；公共接口缺失通过 HANDOFF 请求协调。初始目录为空，不能假定已有可运行工程。

## 前置依赖

01 契约；02、05、09；07 为可选说明生成。

## To-do

- [x] 默认定义未收录为“不在当前收藏夹”，提供是否包含子收藏夹选项；标记在其他收藏夹、已读、稍后读和已忽略状态。
      证据：`recommend` 收藏夹模式排除收藏夹内条目并透传 `includeSubcollections`；`statusFlags` 由注入状态端口与 `listContainingCollections` 合并，`ignored` 候选被过滤；测试 `收藏夹模式 › 排除收藏夹内已收录文献…`、`状态标记` 三条。
- [x] 另设 not_cited_in_draft 模式；只有导入草稿引用清单并确认匹配覆盖后才可使用，不能用未收录替代未引用。
      证据：`draftCitationKeys` 为空/null 直接 `not_found` 并说明；覆盖率 < `minimumDraftCoverage` 时 `partial` + 每条候选「疑似未被草稿引用」；测试 `not_cited_in_draft 模式` 五条、`草稿覆盖率的计算` 四条。
- [x] 从一跳引用/被引、共同引用和共享参考文献生成候选，设深度和数量预算；身份去重后排除当前已收录条目。
      证据：`buildCandidates` + `expandNeighbors`（一层邻居扩展、`maxNeighborExpansions`、`maxCandidates` 截断）；测试 `候选图的边方向`、`共同被引与共享参考文献`、`候选去重`、`候选数超过预算时截断并降级说明`。
- [ ] 实现可复现排序：主题相关、收藏夹内连接强度、可获取的年份/领域影响力归一、方法覆盖、多样性；归一数据不足时明确降级。
      已实现：五项权重（连接/关键词/被引/IF/Top）、`x/(1+x)` 与 IF 线性归一、缺失按 0 + `missingData`、四级确定 tie-break；
      测试 `排序可复现`、`五项加权评分`、`权重变化会改变顺序`。
      **未实现**：方法覆盖（`method_overlap` 理由目前无数据源）、多样性约束（同一作者/期刊去重）；契约确认的五项权重里也不含这两项，需先确认是否加第六项权重，暂不勾选。
- [x] 兼顾经典基础与新论文，不唯总被引次数；排序权重可配置并保存算法版本、各分项和缺失数据。
      证据：默认权重让 IF/Top/连接/关键词合计 0.8，被引仅 0.2；`Recommendation.algorithmVersion='recommendations/1.0.0'`、`scoreParts` 五项、`missingData` 均有断言（`每条推荐都带算法版本、五项分项与覆盖说明`）。
- [x] 推荐一篇首选与少量备选；被几篇论文引用等数字只能由图计算，AI 只解释已计算事实。
      证据：`rank` 1 起算，首位为首选；被引次数只取 `citations.statistics().citingWorks`，理由 count 由边聚合；`explain()` 为纯模板、零 AI 调用（`解释中的数字与被引统计、图一致`）。
- [ ] 展示 DOI/标识符、推荐理由、相关收藏夹论文、来源时间与覆盖限制；加入文库由用户明确触发，并经过重复检查。
      已实现：`work` 带 DOI/PMID/arXiv/OpenAlex/S2 标识符、`reasons` 带 `relatedItemKeys`、`coverageNotes` 带来源名与覆盖限制、`addToLibrary` 必须 `confirmed` 且先查重（`加入文库` 五条）。
      **未实现**：逐条「来源时间」——契约 `Recommendation` 没有 provenance 字段，只能显示结果级 `provenance.fetchedAt`；已写入 HANDOFF「接口变更请求」第 3 条，待契约补齐后勾选。
- [x] 支持不感兴趣、已读及重新推荐；无网络或数据不足时返回可解释状态。
      证据：`setStatus`/`clearStatus`（重新推荐）+ `ignored` 过滤；引文全失败 → `not_found` 附错误码，部分失败/预算截断 → `partial` 且 note 非空（`降级与失败` 三条）。
- [x] 添加针对失败和边界行为的测试，记录实际执行命令及结果；不以只匹配实现的测试充数。
      证据：`tests/modules/recommendations` 五个文件、49 tests / 15 suites 全通过；覆盖方向错误边、unresolved 边、去重、覆盖不足、取消、无端口降级、入库拒绝路径。
- [x] 完成 HANDOFF.md，列明接口、契约版本、配置、测试、限制与待集成事项。

## 验收

用手工小图验证方向、共同引用与去重；排序确定且解释数字一致；草稿未提供时不能声称尚未被草稿引用。

## 交接记录

- 公共契约版本：`1.1.2`（未修改 `src/contracts/**`、`src/core/**` 及其他模块）
- 实际修改范围：`src/modules/recommendations/**`（新增 types / work-key / graph / draft / scoring / explain / library / service / index / HANDOFF）、
  `tests/modules/recommendations/**`（helpers + graph/scoring/draft/service 四个测试文件）、本任务单
- 已执行验证：
  - `npx tsc -p tsconfig.json` → 0 错误
  - `npx tsc -p tsconfig.test.json --outDir work/tsc/m10` → 0 错误
  - `node --test "work/tsc/m10/tests/modules/recommendations/*.test.js"` → 49 tests / 15 suites / pass 49 / fail 0
- 未解决事项：排序中的方法覆盖与多样性未实现（不在五项权重内，待确认）；逐条来源时间需契约增加 `Recommendation.provenance`；
  收藏夹读取与推荐状态读写需 12 注入模块端口（见 HANDOFF「接口变更请求」第 1、2 条）；真实接口/真实文库未验证。

