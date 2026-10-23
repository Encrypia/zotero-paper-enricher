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

