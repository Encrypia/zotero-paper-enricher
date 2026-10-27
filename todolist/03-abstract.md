# 03-abstract — 原文摘要补全（含机构与国家抓取）

状态：已实现，离线测试通过；真实网络 / Zotero / 文库验证未做（任务要求禁止）。

## 文件归属

允许修改：src/modules/abstract、tests/modules/abstract，以及本任务清单和 src/modules/abstract/HANDOFF.md。

禁止改动兄弟模块及其他任务清单；公共接口缺失通过 HANDOFF 请求协调。初始目录为空，不能假定已有可运行工程。

## 前置依赖

01 契约 v1.1.0（已冻结，未改动）；02 mock。

## To-do（原文摘要）

- [x] 迁移 0.1.6 的 9 个来源：Crossref、OpenAlex、Europe PMC、Semantic Scholar、DataCite、PubMed、出版社页面、Zotero DOI 翻译器、本地 PDF 前三页。顺序与开关来自 `settings`（`abstract` 模块 / `abstract` 字段），非硬编码。
  证据：`src/modules/abstract/providers/*`、`settings.ts`；`tests/modules/abstract/providers.test.ts`、`abstract-service.test.ts`。
- [x] 每次写入候选前核对身份；无 DOI 使用明确置信度与人工复核状态，不根据标题首条结果直接写入。
  证据：各来源比对返回 DOI，不一致抛 `identity_mismatch`；无强标识符 → `success + needsReview=true`；`abstract-service.test.ts`「无 DOI 时不按题名首条结果直接写入」。
- [x] 清理 JATS/HTML 并保留段落；摘要结束边界不明确时返回待核查，不截取任意正文。
  证据：`text.ts` `cleanMarkup`/`extractPdfAbstract`；`text.test.ts`（JATS、中文关键词、边界不明不返回正文）；`abstract-service.test.ts`「PDF 结束边界不明确时返回待核查」。
- [x] 支持新下载 PDF 后再次补摘要；服务无状态，每次调用重新读取附件（编排依赖由 11/12 连接，不调用兄弟模块内部代码）。
  证据：`service.ts` 无缓存；PDF 文本经注入的 `PdfTextSource`；`abstract-service.test.ts`「PDF 边界明确时返回带片段定位的证据」。
- [x] 保留已有摘要；原文、译文、AI 总结使用不同 `AbstractKind`；扫描 PDF/OCR 尚不支持时明确报告。
  证据：`currentAbstract`/storage 两条路径均零请求返回「已保留」；`needsReview` 与 `kind` 取契约默认 `original`；`PDF_OCR_REQUIRED_NOTE`。
- [x] 记录每次来源尝试及最终来源，输出统一错误和 partial/not_found 状态。
  证据：`ProviderAttempt` 覆盖 success/not_found/failed/not_requested；429/403 记 `skipProviderForJob` 并跳过本批次；`abstract-service.test.ts` 429/403/超时用例。
- [x] 添加针对失败和边界行为的测试，记录实际执行命令及结果；不以只匹配实现的测试充数。
  证据：见下方「交接记录」中的实际命令与结果。
- [x] 完成 HANDOFF.md，列明接口、契约版本、配置、测试、限制与待集成事项。

## To-do（新增需求：机构与国家抓取）

- [x] 默认顺序 OpenAlex → PubMed → Crossref → PDF 首页，用户可在设置里调整顺序与开关（`affiliation` 字段）。
  证据：`settings.ts` `defaultAffiliationProviders()`；`affiliation.test.ts`「没有机构来源配置时按默认顺序（OpenAlex 优先）」。
- [x] 多作者多机构全部去重列出；机构与国家成对；国家显示交给契约的 `formatCountryLabel`（模块给出 code + 英文名）。
  证据：`dedupeAffiliations` + `countriesOf`；`affiliation.test.ts`「OpenAlex + Crossref 的机构全部列出并按机构名+国家去重」「列出首页多个机构并与国家成对」。
- [x] 部分来源缺失/失败时仍返回已取得机构；有来源失败时 `partial` 并说明覆盖不全。
  证据：`affiliation.test.ts` IEEE 型（Crossref 无机构、OpenAlex 仅第一作者）与「一个来源失败但另一个有数据时返回 partial」。
- [x] 字段可手动编辑并保存：`saveManualAffiliation` 置 `manualEdited=true`，之后重新抓取不得静默覆盖；仅在显式 `ignoreManual` 时重抓。
  证据：`affiliation/service.ts`；`affiliation.test.ts`「保存手动机构后重新抓取不得静默覆盖」「空机构列表拒绝保存」。
- [x] 自定义来源：`CustomHttpSource`（URL 模板 + 请求头 + `responsePath`），HttpClient 注入；仅 https；不执行任意代码；凭据只从 `credentialRef` 解析后进请求头。
  证据：`providers/custom-http.ts`、`affiliation/providers.ts`；`providers.test.ts`「自定义来源」、`affiliation.test.ts`「机构抓取：自定义来源」。
- [x] 图书馆认证只做 U1（沿用用户已有 Zotero 机构代理）+ U2（用户提供 token 经 `credentialRef`）；未实现自动登录，也未保存密码。
  证据：模块内无登录/密码代码；缺少凭据时返回 `access_denied` 且不发请求（`providers.test.ts`）。
- [ ] 真实 Zotero 集成验证（需 12 注入 Zotero.HTTP、fulltext 文本适配与 DOI 翻译器后再跑）。
- [ ] 真实论文的机构名启发式抽检（当前只用离线夹具，未经真实 Crossref/PubMed 文本验证）。

## 验收

- [x] DOI 不匹配不写入：各来源返回 DOI 不一致即 `identity_mismatch`，不产出候选。
- [x] 已有摘要不覆盖：参数与 storage 两条路径均零请求并返回「已保留」。
- [x] 中英文、JATS、无摘要、PDF 边界错误有样例（`text.test.ts`、`providers.test.ts`、`abstract-service.test.ts`）。
- [ ] 通过 storage 提交候选：模块只产出候选，写库与 `userConfirmed` 由 12/11 接线（未做真实写入验证）。

## 交接记录

- 公共契约版本：v1.1.0（未修改 `src/contracts/**`）
- 实际修改范围：`src/modules/abstract/**`（新增实现与 HANDOFF）、`tests/modules/abstract/**`（新增测试）、本清单
- 已执行验证（Windows，Node v24.22.1，TypeScript 7.0.2，已清空 HTTP_PROXY/HTTPS_PROXY）：
  - `npx tsc -p tsconfig.json` → exit 0
  - `npx tsc -p tsconfig.test.json --outDir work/tsc/m03` → exit 0
  - `node --test "work/tsc/m03/tests/modules/abstract/*.test.js"` → tests 62 / pass 62 / fail 0
- 未解决事项：见 HANDOFF.md「已知限制」「待集成事项」「接口变更请求」。

## 2026-10-27 用户授权增补（0.3.88）

- [x] OpenAlex/Crossref机构抓取共用学术数据索引Key，无Key匿名；来源专属请求头及凭据脱敏。
- [x] 集成接入独立机构设置并兼容旧abstract配置，保留开关顺序；相关32项测试通过。
- [x] 用户授权安装0.3.88，真实仅1篇缺国家机构条目完成抓取/保存/列显示，3国、5条名称记录（含别名）；无全文读取。见docs/release/0.3.88-affiliation-source-keys.md。
