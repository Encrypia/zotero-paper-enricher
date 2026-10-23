# 05-citations — 引用与被引网络

状态：已实现（离线、假 HTTP 验证），未做真实网络与 Zotero 集成验证。

## 文件归属

允许修改：src/modules/citations、tests/modules/citations，以及本任务清单和 src/modules/citations/HANDOFF.md。

禁止改动兄弟模块及其他任务清单；公共接口缺失通过 HANDOFF 请求协调。初始目录为空，不能假定已有可运行工程。

## 前置依赖

01 契约；02 身份与存储接口。

## To-do

- [ ] 先核对最新官方 API 文档，再实现 OpenAlex 与 Semantic Scholar provider，支持密钥配置和分页。
  - 已实现（分页、密钥、字段映射齐全，见 HANDOFF）；**官方文档核对未做**：本模块禁止联网，端点/字段为待核假设。
- [x] 明确边方向 citingWork → citedWork，分别返回 references 与 citations；共同被引和文献耦合不要混淆。
  - 证据：`work-key.ts` 的 `orientEdge`/`enforceEdgeDirection`；`tests/modules/citations/direction.test.ts` 含负向对照与写反纠正；`statistics.ts` 两个原语 + `statistics.test.ts`。
- [x] 补充 Crossref 参考文献源；PDF 参考文献解析为可选后备，复用其他插件代码前检查许可证，不依赖其私有运行时。
  - 证据：`providers/crossref.ts`（只做 references）；`pdf-references.ts` 仅接口、默认关闭，未复制任何第三方代码；`crossref.test.ts`、`pdf-references.test.ts`。
- [x] 保存每来源计数、抓取时间、分页游标、已抓条数、是否耗尽及截断原因；分页完成不代表现实文献完整。
  - 证据：`CitationCoverage` 由 `service.ts` 逐来源写入；`provenance.note` 明示 exhausted 不等于完整；`service.test.ts` 多页/上限/预算测试。
- [x] 通过 storage 身份服务合并节点与边，保留多来源证据；未知引用保留未解析记录，不悄悄丢失。
  - 多来源证据与 `unresolved` 保留已完成；**storage 节点合并未完成**：现有 `StorageService.resolveIdentity(ItemRef)` 方向相反，已在 HANDOFF「接口变更请求」提出，节点 `item` 暂为 null。
- [x] 提供一跳候选、共同引用统计及共享参考文献统计接口，供 recommendations 使用；不自动把所有节点加入文库。
  - 证据：`oneHopCandidates`（`service.test.ts` 三例）；`bibliographicCouplingCount`/`coCitationCount`（`statistics.test.ts`）；本模块不写库。
- [x] 添加针对失败和边界行为的测试，记录实际执行命令及结果；不以只匹配实现的测试充数。
  - 证据：`node --test "work/tsc/m05/tests/modules/citations/*.test.js"` → tests 58 / pass 58 / fail 0；限流、401/403、5xx 重试、取消、预算、截断、凭据、方向反转均有独立断言。
- [x] 完成 HANDOFF.md，列明接口、契约版本、配置、测试、限制与待集成事项。
  - 证据：`src/modules/citations/HANDOFF.md`。

## 验收

多页、限流、途中取消、无 DOI、重复边、不同来源计数不一致均有测试；网络方向测试必须能检出反转。

- 多页：OpenAlex 游标 / S2 offset / Crossref offset（provider 与 service 两层）
- 限流：429 跳过来源、同批次不再请求、封禁到期解除；最小间隔等待
- 途中取消：第一页后取消 → `cancelled`、`value=null`、不再翻页
- 无 DOI：Crossref 未解析记录保留 `unresolved=true` + `unresolvedLabel`
- 重复边：同来源去重、不同来源各自保留
- 计数不一致：`perSource` 独立、顶层只取首选、断言 ≠ 相加值
- 方向反转：负向对照 + 写反边被纠正 + S2 对调响应判 `invalid_response`

## 交接记录

- 公共契约版本：1.1.0（只读，未修改 src/contracts 与 src/core）
- 实际修改范围：`src/modules/citations/**`（新增）、`tests/modules/citations/**`（新增）、本文件、`src/modules/citations/HANDOFF.md`
- 已执行验证：
  - `npx tsc -p tsconfig.json` → 本模块与 tests/modules/citations 无错误（全项目仍存在其他模块在途错误，与 05 无关）
  - `npx tsc -p tsconfig.test.json --outDir work/tsc/m05` → 通过
  - `node --test "work/tsc/m05/tests/modules/citations/*.test.js"` → tests 58 / suites 11 / pass 58 / fail 0
- 未解决事项：
  - 官方 API 文档核对（禁止联网，见 HANDOFF 限制 1）
  - storage 侧「外部身份 → 库内条目」解析缺失（HANDOFF 接口变更请求 2）
  - `statistics.coCitations` / `sharedReferences` 需两跳数据，当前恒为 `null`
