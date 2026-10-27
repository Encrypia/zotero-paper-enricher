# 06-metrics — 期刊影响因子与分区

状态：已实现（离线），测试 64/64 通过；easyScholar 字段未核实，见交接记录。此清单不代表已完成真实联网或 Zotero 集成验证。

## 文件归属

允许修改：src/modules/metrics、tests/modules/metrics，以及本任务清单和 src/modules/metrics/HANDOFF.md。

禁止改动兄弟模块及其他任务清单；公共接口缺失通过 HANDOFF 请求协调。初始目录为空，不能假定已有可运行工程。

## 前置依赖

01 契约；02 期刊身份接口。

## To-do

- [x] 定义指标记录：期刊身份、体系、指标名称、指标年份、发布版本、学科、数值、来源和抓取时间。
- [x] 分别处理 JIF、JCR quartile、中科院大类/小类分区；不同体系与年份不可合并为同一 Q1 标签。
- [ ] 实现可替换 provider，优先验证 easyScholar 可用字段；支持用户本地 JSON/CSV 指标表及格式说明。
- [x] 按 ISSN 优先匹配，期刊名别名为辅助；若接口仅支持名称，保留匹配证据并标记不确定结果。
- [x] 缺少年份或学科时明确标记未知，不能用抓取年份冒充指标年份。
- [x] 定义与 Zotero IF、Style 的迁移和去重策略，只给出建议及预览，不自动停用插件；不写 libraryCatalog/callNumber。
- [x] 添加针对失败和边界行为的测试，记录实际执行命令及结果；不以只匹配实现的测试充数。
- [x] 完成 HANDOFF.md，列明接口、契约版本、配置、测试、限制与待集成事项。

> 第 3 项：可替换 provider 与本地 CSV/JSON 表已完成并有测试；easyScholar 因离线无法核对字段，只保留 provider 接口，故该项保持未完成。

## 本地期刊名单与独立标签（2026-10-24 补充）

以下文件已准备为独立数据，**接入、匹配、展示均未实现**。以根目录 [top-journals-index.json](../top-journals-index.json) 为活动名单入口，并阅读 [数据说明](../top-journals-README.md) 和 [刊号核验报告](../top-journals-ISSN-review.json)。当前共 2,077 条标准归属记录，跨标准重复保留；每条至少有一个核验 ISSN，65 条 ISSN-L 尚未确认。

| 名单文件（根目录） | 记录数 | 独立标签 | 版本及来源限制 |
| --- | ---: | --- | --- |
| top-journals-cas-2025.json | 1,789 | 中科院 TOP · 2025 | 高校公开总表核对版；未对官方最终数据库逐条核验 |
| top-journals-nature-index-2026.json | 177 | Nature Index · 2026 快照 | 官方网页快照，含历史刊名及文章类型限制 |
| top-journals-ccf-a-2026.json | 37 | CCF A · 2026 | CCF 目录的高校镜像，最终勘误一致性未验证 |
| top-journals-utd24.json | 24 | UTD24 | 官方当前名单，无独立年度版本，不虚构年份 |
| top-journals-ft50-2026.json | 50 | FT50 · 2026 | 牛津大学图书馆转载，非本次直接核验的 FT 订阅原文 |

- [ ] 在本模块实现可替换的本地名单适配器：读取活动索引及五份 JSON，验证结构、计数与 SHA-256；跳过 deprecatedFiles、空模板及 superseded 数据，不把损坏或未加载名单当作空名单。CSV 仅作为合并查看/导入材料，避免与 JSON 重复累计归属。
- [ ] 从 02 的期刊身份接口取得印刷版/电子版 ISSN 和明确的 ISSN-L，统一格式并验证校验码；仅与名单的 issns/issnL 精确匹配。不得猜测 ISSN-L，亦不得把 candidateIdentitySource、historicalIdentifiers 或被拒绝的刊号作为当前身份标识。
- [ ] 同刊的多个 ISSN 命中同一归属时去重；同刊可同时命中多个标准，分别保留所有标签。若标识命中不同期刊，或条目的不同标识指向冲突身份，返回冲突/待核查状态，不自动挑选。
- [ ] 标识缺失或未命中时，仅允许有证据的严格规范化刊名/别名生成候选，并明确标记匹配方法与不确定性；不以模糊包含或未经确认的名称候选直接给出肯定标签。未命中、身份不确定、版本不适用、名单不可用均保留 unknown，不能直接断言“非 TOP”。
- [ ] 每项归属结果保留标准 scheme、显示标签、名单 edition/editionYear、membership、适用时间范围、名单来源页面/原件 URL、来源核验状态、抓取/核验时间、名单文件及哈希；另存输入和命中的 ISSN/ISSN-L、匹配方法与身份核验证据。字段签名交由 01 冻结，不在本模块另建公共契约。
- [ ] 向 11 提供可并列展示的标签及来源详情数据，例如同刊同时显示“中科院 TOP · 2025”“Nature Index · 2026 快照”“CCF A · 2026”；详情可查看名单版本、来源链接、核验限制及匹配依据。缺少年份的 UTD24 显示版本描述/取得日期，不用取得年份冒充名单年份。本模块不修改 UI，展示接线交给 11/12。
- [ ] 区分期刊名单标签、JIF 数值、JCR 分区及中科院大类/小类分区：不合并为单一 isTop 或 Q1，不以 1 区推算 TOP。名单来源状态与刊号身份核验状态分别保留，核验 ISSN 不提升名单权威等级。
- [ ] 按适用年份处理历史刊名、改名和有效期，不将当前标签回填所有历史论文。保留 Nature Index 的 historical_listed_title、validThrough 和 articleEligibility；期刊命中不声称单篇论文符合其收录条件。
- [ ] 设计名单版本更新、导入导出及结果缓存失效策略：新旧版不静默覆盖、来源可追溯；本模块只提供适配器，根数据的打包位置和发布使用条件交由 12 核对。涉及统一持久化通过 02，缺失接口写入本模块 HANDOFF 的“接口变更请求”。
- [ ] 添加本模块测试：印刷/电子 ISSN 同刊去重、多个标准同时命中、同名异刊、标识冲突、缺失/无效标识、未知 ISSN-L、历史/被抑制刊号排除、历史刊名有效期、名单损坏/未载入、版本切换及来源证据完整性。与 11/12 交接标签并列展示和详情验收样例。

## 验收

同刊多学科、多年份、改名、未知年份和同名误配有样例；无密钥或源不可用不产生伪指标。

## 交接记录

- 公共契约版本：`1.1.0`（已冻结，未修改任何 `src/contracts` 或 `src/core` 文件）
- 实际修改范围：
  - `src/modules/metrics/**`：`index.ts`、`service.ts`、`types.ts`、`table.ts`、`match.ts`、`top.ts`、`display.ts`、`conflicts.ts`、`provider-errors.ts`、`module.ts`、`providers/local-table.ts`、`providers/custom-http.ts`、`providers/easyscholar.ts`、`HANDOFF.md`
  - `tests/modules/metrics/**`：`fixtures.ts`、`table.test.ts`、`match.test.ts`、`service.test.ts`、`providers.test.ts`、`display.test.ts`、`conflicts.test.ts`
  - 本任务清单
- 已执行验证：
  - `npx tsc -p tsconfig.json`：指标模块与指标测试 0 错误（仓库其余 4 条错误属 `src/ui` 与 `tests/modules/citations`，非本模块）
  - `npx tsc -p tsconfig.test.json --outDir work/tsc/m06`：指标模块与指标测试 0 错误，JS 已生成
  - `node --test "work/tsc/m06/tests/modules/metrics/*.test.js"`：**64 tests / 64 pass / 0 fail / 13 suites**
- 未解决事项：
  - easyScholar 端点与字段**未核实**（离线，未联网），模块只保留 provider 接口，不内置默认映射。
  - 同一期刊同体系同年多学科时，契约分区模板只能显示一条；记录完整保留，已在 HANDOFF 提出接口变更请求。
  - 凭据解析（`credentialRef → secret`）需 07/12 集成时传入；本模块不接触密钥存储。

