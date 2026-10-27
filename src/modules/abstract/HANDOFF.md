# 原文摘要与机构抓取交接（03-abstract）

## 2026-10-25：0.3.48 机构存储接线

用户授权必要跨模块修复。内部 AffiliationStore.read/write 增加可选 JobContext，findAffiliation/saveManualAffiliation 透传任务上下文；app 绑定正式 StorageService.affiliations，手动机构跨重启复用且不被远端覆盖。旧 mock 签名兼容，provider 未改动、未新增依赖。真实 composition 文件后端集成测试与全量 1053/1053 通过；真实缺失字段写入仍待新包安装验证。见 docs/release/0.3.48.md。

状态：已实现并通过离线测试；未做真实网络、真实 Zotero 与真实文库验证（按任务要求禁止）。

## 导出接口与契约版本

契约：`src/contracts` v1.1.0（只读，未修改）。实现只 import `src/contracts` 与 `src/core`。

| 导出 | 位置 | 说明 |
| --- | --- | --- |
| `createAbstractModule(deps)` | `index.ts` / `module.ts` | `ModuleDefinition`：`id='abstract'`、`requires=['settings']`、`provides=['abstract','affiliation']`；传入 `deps.container` 时 `start()` 注册两个服务 |
| `createAbstractService(options)` | `service.ts` | 返回 `AbstractService`；`findAbstract(identity, ctx, {currentAbstract?})` |
| `createAffiliationService(options)` | `affiliation/service.ts` | 返回 `AffiliationService`；`findAffiliation(identity, ctx, {ignoreManual?})`、`saveManualAffiliation(item, affiliation, ctx)` |
| `PROVIDER_IDS` / `defaultAbstractProviders()` / `defaultAffiliationProviders()` / `resolveFieldProviders()` | `settings.ts` | 来源 id、默认顺序、设置解析 |
| `normalizeDoi` / `doisMatch` / `cleanMarkup` / `collapseWhitespace` / `extractPdfAbstract` | `text.ts` | DOI 规范化、JATS/HTML 清洗、PDF 摘要边界 |
| `createProviderSkipList` / `requestText` / `requestJson` / `ProviderRequestError` / `ProviderIdentityMismatchError` | `http.ts` | 统一请求、错误分类、任务内来源跳过 |
| `parseHtmlMeta` / `looksLikeChallengePage` | `providers/publisher.ts` | 出版社 meta 与反爬页识别 |
| `parsePubmedXml` / `pubmedAbstractText` / `reconstructOpenAlexAbstract` | `providers/*` | PubMed XML 与 OpenAlex 倒排索引解析 |
| `createCustomAbstractProvider` / `createCustomAffiliationProvider` / `buildCustomSourceUrl` / `resolveHeaders` | `providers/custom-http.ts`、`affiliation/providers.ts` | 自定义来源（仅 https、`$credential`、`responsePath`） |
| `parseAffiliation` / `institutionsFromPdfFirstPage` / `detectCountry` / `englishCountryName` / `countriesOf` | `affiliation/parse.ts`、`country.ts` | 机构名启发式解析、国家识别与配对 |
| `PDF_BOUNDARY_AMBIGUOUS_NOTE` / `PDF_OCR_REQUIRED_NOTE` | `providers/local-pdf.ts` | 待核查与 OCR 的固定文案 |

### 摘要来源（id 与默认顺序，可在设置中改）

`crossref → openalex → europepmc → semantic_scholar → datacite → pubmed → publisher_page → zotero_translator → local_pdf`

### 机构来源（默认顺序）

`openalex → pubmed → crossref → local_pdf`（PDF 首页）

## 配置与依赖（不记录密钥）

设置模块 id：`abstract`；字段：`abstract` 与 `affiliation`。
`ProviderSetting.id` 与 attempts/provenance 中的来源 id 一致；`kind='custom'` 时按 id 到 `CustomSourceRegistry` 取 `CustomHttpSource`。

| 注入项 | 用途 | 未接入时行为 |
| --- | --- | --- |
| `http: HttpClient` | 全部网络请求（必须） | — |
| `settings: SettingsStore` | 来源开关与顺序 | 回退 0.1.6 默认顺序 |
| `storage.readAbstract` | 「已有摘要不覆盖」检查 | 需调用方传 `currentAbstract` |
| `customSources` | 自定义来源配置 | 摘要：warn 后跳过；机构：记录失败尝试 |
| `resolveCredential` | U2：用户提供的 token / API key | 需要凭据的请求返回 `access_denied`，不发请求 |
| `pdfText: PdfTextSource` | 读取附件前几页文本 | `local_pdf` 记 `not_requested` |
| `doiTranslator: DoiTranslator` | Zotero DOI 翻译器（只读） | `zotero_translator` 记 `not_requested` |
| `affiliationStore` | 手动机构持久化 | 进程内内存实现 |
| `retry` | 次数 / 等待 / 测试注入 `sleep` | `attempts=2`、`delayMs=1200` |

图书馆认证：只做 U1（请求经 12 注入的 Zotero.HTTP，沿用用户已有的机构代理）+ U2（`credentialRef` → `resolveCredential`）。
**没有自动登录、没有保存密码、没有把密钥写入日志或 provenance**；错误消息经 `createProviderError` 脱敏。

## 行为约定（实现口径）

- 只填空值：`currentAbstract` 非空（或 storage 读出非空）时直接 `not_found` + note「已保留原值」，一次请求都不发；最终写入由 storage 再比对。
- 需人工复核 = `success` + `needsReview=true`（不是 `partial`）：无强标识符、或来源仅按题名命中时置位并写 `reviewReason`。
- 无 DOI 时：DOI 型内置来源一律 `not_requested`；只有本地 PDF 与含 `{title}` 的自定义来源会被请求，且结果强制 `needsReview`。不会取「题名首条结果」直接写入。
- PDF：只读前 3 页，摘要 80–12000 字符；找到起点但没有结束边界 → `not_found` + `PDF_BOUNDARY_AMBIGUOUS_NOTE`（**不返回任何正文**）；扫描件/无文本层 → `not_found` + OCR 说明。
- 重试：超时与 5xx 重试一次；429、401/403 不重试。429/403 记 `skipProviderForJob`，同一 `jobId` 内后续条目不请求该来源，换任务自动解除。
- 每次来源调用都留 `ProviderAttempt`：成功 `success`、未收录 `not_found`、失败 `failed`（含 `ProviderError`）、未请求 `not_requested`（`error.message` 写原因）。
- 结果状态：有结果 `success`；机构有数据但有来源失败 `partial`（必带 note）；全无 `not_found`；全部尝试都失败 `failed`；全部未请求 `not_requested`；取消 `cancelled`。
- 机构：多作者多机构全部列出，按「机构名 + 国家代码」去重（`dedupeAffiliations`）；`countries` 取代码优先、缺代码退回国名；每条记录自带 provenance，国家与机构成对。
- 手动机构：`saveManualAffiliation` 置 `manualEdited=true`；`findAffiliation` 默认直接返回手动值、不发请求；只有显式 `{ignoreManual:true}` 才重抓。

## 验证结果（真实输出）

环境：Windows、Node v24.22.1、TypeScript 7.0.2；`HTTP_PROXY`/`HTTPS_PROXY` 已清空。

```text
npx tsc -p tsconfig.json                                   -> exit 0
npx tsc -p tsconfig.test.json --outDir work/tsc/m03         -> exit 0
node --test "work/tsc/m03/tests/modules/abstract/*.test.js"
  tests 62 / suites 21 / pass 62 / fail 0 / cancelled 0 / skipped 0
```

测试文件（全部离线，HttpClient 为内存假实现，无真实网络、无 Zotero 调用）：

- `text.test.ts`：DOI 规范化、JATS/HTML 段落保留、PDF 边界（英文/中文关键词、无标题、边界不明不返回正文、超长/过短）。
- `providers.test.ts`：OpenAlex 倒排索引与 DOI 不匹配、Crossref 无摘要、Europe PMC 逐条比对 DOI、PubMed XML（DOI/小标题/单位）、出版社 meta 与反爬页、自定义来源（https、凭据、缺字段、题名型）、5xx 重试一次、403 不重试。
- `abstract-service.test.ts`：无 DOI 不直写、已有摘要不覆盖（参数与 storage 两条路径）、全停用、PDF 待核查、扫描件 OCR、来源顺序、429 跳过与换任务恢复、超时重试、403 跳过、JATS 清洗、摘要过短回退、取消。
- `affiliation.test.ts`：多来源合并去重（MDPI 型：突/法/港/中）、部分来源缺失（IEEE 型）、来源失败 `partial`、PDF 首页多机构、手动机构不被覆盖与强制重抓、空列表拒绝、同名不同国家、无国家仍保留机构、默认顺序、自定义机构来源（数组响应 + 凭据 + https）。
- `module.test.ts`：模块声明与容器注册。

## 已知限制

- 不做 OCR；扫描件只报告「需 OCR，首版不支持」。
- 出版社页面只读 `citation_abstract` / `dcterms.abstract` meta；反爬页明确失败并提示手动粘贴，不解析正文。
- PubMed 用受限正则解析 XML（不依赖 DOMParser），结构异常按 `invalid_response` 处理。
- OpenAlex 倒排索引不连续/重复时放弃该摘要（不猜词序）。
- 机构名是启发式（逗号分段 + 机构关键词），原始地址串保留在 `rawText` 供复核；PDF 首页机构行同样是启发式。
- 国家名用 `Intl.DisplayNames('en')` 规范名（如 HK → `Hong Kong SAR China`）；UI 展示请用 `formatCountryLabel(code, name)`，不要直接拼国名。
- 摘要 `partial` 未使用：拿到可用正文即 `success`，拿不到就 `not_found`/`failed`。
- 摘要结果不写库；`AbstractCandidate` 只是候选。

## 待集成事项（12 / 11）

1. `HttpClient` 实现须符合契约：非 2xx 不抛错、支持 `signal`/`timeoutMs`/`maxBytes`。
2. `PdfTextSource` 适配 fulltext：`readFirstPages(item, pages, ctx)` 找本地 PDF 附件并返回 `LocatedText`（`ocrRequired` 必须透传）。
3. `DoiTranslator` 适配 `Zotero.Translate.Search`：必须 `libraryID:false`、`saveAttachments:false`，不创建条目。
4. 设置：模块 `abstract` 的两个字段；自定义来源从 prefs 读出后以 `CustomSourceRegistry` 注入；`credentialRef` 只存引用。
5. 写摘要：`storage.writeAbstract({ item, expectedCurrentValue, text, provenance, userConfirmed })`；`needsReview=true` 必须先让用户确认。
6. 机构展示：`formatCountryLabel(record.countryCode, record.countryName)`、`formatInstitutionLabel(record)`；字段可编辑后调 `saveManualAffiliation`。
7. 模块 `requires: ['settings']`：容器里必须先注册 settings，否则 `startAll` 会拒绝启动。
8. 机构落库字段尚未定义（Zotero 条目里写哪个字段、是否写 Extra）——需要 02/12 决定后再接 `AffiliationStore`。

## 接口变更请求（交 01，本模块未改公共文件）

1. `ProviderResult.failed()` 不能带 `note`：429/403/超时的上下文只能挤进 `error.message`。建议允许 `failed` 带说明，或给 `ProviderError` 增加 `detail`。
2. `AffiliationService.findAffiliation` 没有「强制重抓」参数。本模块用可选第三参 `{ ignoreManual: true }` 实现（结构兼容），但通过 `ServiceMap` 调用时无法传参；建议写进契约。
3. `WorkAffiliation` 没有 `provenance` 字段；`success` 的 provenance 只能取首条机构记录。
4. 手动机构持久化没有公共契约（本模块自定义 `AffiliationStore`，默认内存）。建议 storage 增加机构读写，或明确机构字段归属。
5. `PdfTextSource` / `DoiTranslator` 没有公共接口（本模块自定义），建议提升为 contracts 或由 04/12 提供统一适配层。
6. `CustomHttpSource` 只有一个 `responsePath`；机构需要多值映射（当前约定：该路径返回字符串或字符串数组）。
7. `AbstractCandidate` 不含来源展示名；UI 需要 id → 中文标签映射（可用本模块默认 label 表）。

## 2026-10-27 三来源认证（0.3.87）

OpenAlex/Crossref/Semantic Scholar内置摘要来源接收既有credential参数，通过providers/source-auth.ts发送来源专属请求头；null时匿名。错误回显完整凭据脱敏。来源身份校验、已有摘要保护、限流跳过和重试分类不变；机构来源未修改。app运行时settings注入pe-source.*，无新增公共契约/依赖。相关27项测试通过。真实单篇DOI 10.1038/nnano.2012.193认证请求200且DOI相符，但两来源无摘要、S2限流，未产出候选/未写入；真实写回保持未验证。未读PDF，详见release/0.3.87-abstract-source-keys.md。

0.3.87后续用户授权的另一篇真实验证：10.1021/nl500485n（LQSXYTDZ）缺摘要期刊论文，从OpenAlex携Key200获取1672字符摘要，DOI一致并通过既有storage写回Zotero；字段、数据库、插件存储一致。只测这一篇，未读全文，未改源码或凭据；真实正向写回现已验证。见release/0.3.87-single-abstract-write.md。

## 2026-10-27 机构API凭据（0.3.88）

OpenAlex/Crossref机构适配器使用既有credential参数，经requestSourceJson添加对应认证头，null匿名；身份校验、来源合并、手动保护和错误分类不变。findAffiliationProvider兼容UI来源别名pdf_first_page。app负责安全槽和独立/旧设置的运行时兼容，不增加公共契约或依赖。相关32项通过。真实仅10.1021/nl500485n一篇，OpenAlex携Key、Crossref匿名均200，保存3国/5条机构名称记录，列及存储读回一致；跨来源别名未做实体合并。原摘要不变，全程无PDF/全文读取。见release/0.3.88-affiliation-source-keys.md。
