# 全文查找与附件管理交接

状态：模块内实现、Fake 适配器与离线测试已完成；真实 Zotero 绑定与附件落库留待集成任务（12）与存储任务（02）。

## 导出接口与契约版本

公共契约：`src/contracts` v1.1.0（只读，本模块未修改任何契约或 core 文件）。
入口：`src/modules/fulltext/index.ts`。

| 导出 | 用途 |
| --- | --- |
| `createFulltextService(deps): FulltextServiceHandle` | 实现契约 `FulltextService`：`findFulltext(identity, ctx)` / `extractText(request, ctx)`；额外 `inflightCount()` 便于诊断单轮去重 |
| `FulltextGateway`（`gateway.ts`） | 四个原生调用的唯一隔离点：`listLocalAttachments`（`getAttachments` + `attachmentContentType` + `fileExists()`）、`getFileResolvers(item, methods, automatic)`、`addFileFromURLs(item, resolvers, hooks)`、`extractPdfText(attachment, maxPages)`（`PDFWorker.getFullText`） |
| `FileFetcher` / `createHttpClientFileFetcher` | 字节级下载隔离点；后者用契约 `HttpClient` 兜底（见接口变更请求 1） |
| `createFakeFulltextGateway` / `createFakeFileFetcher` / `createFakeHttpClient` | 离线 Fake；另含 `pdfFixtureBytes` / `htmlFixtureBytes` / `attachmentRecord` / `FAKE_PDF_TEXT` |
| `planProbeTargets` / `builtinProbeTargets` | 来源计划：内置 `arxiv`、`doi` 与用户 `CustomHttpSource`，按设置顺序排列 |
| `inspectLocalAttachments` | 附件四态判定（`readable_pdf` / `record_only` / `non_pdf` / `none`） |
| `validateFileResponse` | `%PDF-` 文件头 + 声明 Content-Type + 字节数一致性 |
| `fragmentText` / `detectSectionTitle` | 片段与章节定位（`kind='fragment'`、`page=null`） |
| `isUsableFulltext(result)` | 结果是否可直接用于 PDF 文本抽取（`success` 且 `file.isPdf`） |

服务配置（`FulltextServiceConfig`，全部可选）：`moduleId`（默认 `fulltext`）、`timeoutMs`（20s）、`maxBytes`（20MB）、`probeTextLayer`（默认 `false`）、`allowNetwork`（默认 `true`）、`allowZoteroAttachmentCreation`（默认 `false`）、`resolverMethods`（默认 `['doi','url','oa']`，可加 `custom`）、`automaticResolvers`（默认 `false`）、`customSources`、`maxFragments`（40）、`fragmentSize`（1200）、`useSettings`、`resolveCredentialHeaders`。

`findFulltext` 终态规则：

| 情形 | 结果 |
| --- | --- |
| 本地可读 PDF | `success`，`source='local_attachment'`，不再下载 |
| 外部来源得到 PDF | `success`，`provenance.provider` 为 `doi` / `arxiv` / `custom:<id>` / `zotero_resolver` |
| 只得到非 PDF 文件 | `partial` + `note`，`file.isPdf=false` |
| 原生下载只留下附件记录 | `partial` + `value.attachmentRecordOnly=true` + `file=null` |
| 401/403 | 该来源 `access_denied`；全部失败时 `not_found` + “需要登录或机构访问权限” |
| 仅 HTML 登录页/无效内容 | 该来源 `invalid_response`；全部失败时 `not_found` + 说明 |
| 全部超时/5xx | `failed`，错误码 `network_timeout` / `server_error`（可重试） |
| 取消 | `cancelled` |
| 设置中停用全文字段 | `not_requested` |

## 配置与依赖

- 无新增依赖；未安装任何包；不引入 PDF 解析库，`pageCount` 不做推断。
- 依赖注入：`{ gateway, fetcher, http?, settings?, config? }`。`http` 只用于自定义来源的 JSON 端点，`fetcher` 用于字节下载。
- 设置：若注入 `SettingsStore`，读取 `fulltext` 模块 `fulltext` 字段的启用状态与来源顺序；设置里未列出的来源按默认顺序追加在后。自定义来源通过 `config.customSources` 注入（契约没有自定义来源的持久化接口，见请求 4）。
- 凭据：`CustomHttpSource.headers` 中以 `$credential` 开头的值不会被直接发送；只有注入 `resolveCredentialHeaders` 时才使用（请求 5）。本模块不读取、不记录任何密钥，日志只写 provider/method。

## 验证结果

全部为离线（Fake 适配器）验证，未做真实网络、真实 Zotero 或真实文库验证。

```powershell
$env:PATH="E:\nodejs;$env:PATH"; $env:HTTP_PROXY=""; $env:HTTPS_PROXY=""
npx tsc -p tsconfig.json                 # 本模块 0 错误；同仓其他模块（abstract/ai/metrics）存在其自身的编译错误，非本模块引入
npx tsc -p tsconfig.test.json --outDir work/tsc/m04
node --test "work/tsc/m04/tests/modules/fulltext/*.test.js"
```

最后一次实测：`tests 43 / suites 7 / pass 43 / fail 0 / cancelled 0 / skipped 0`（约 1.0s）。

覆盖点：已有可读 PDF 不重复下载（下载器 0 次调用）、记录存在但文件缺失继续查找、四态区分、HTML 响应判 `invalid_response`、403 → `access_denied`、超时 → `network_timeout`、启动前与下载中取消、扫描件 `ocrRequired` 且抽取返回 `not_found`、并发去重（仅 1 次下载）、非 PDF 全文 `partial`、片段定位 `page=null` 且字符区间与原文一致、章节识别、`maxPages` 传递、自定义来源（https 限制、占位符缺失、响应路径取地址）、设置停用与顺序、`getFileResolvers(item, ['doi','url','oa'], false)` 透传、默认不调用原生下载、获授权时非 PDF 仍再试解析器。

## 已知限制与待集成事项

- 本模块不写文件、不建附件、不落库；只返回 `FulltextCandidate` 与本次尝试记录。附件创建由 storage 负责（当前契约缺方法，见请求 2）。
- `addFileFromURLs` 会真实创建附件，因此默认关闭（`allowZoteroAttachmentCreation=false`）；只有集成层明确授权时才走该路径，调用方需保证失败清理与回滚。
- `FulltextFileInfo.pageCount` 一律 `null`；`LocatedText.pageCount` 只取 `PDFWorker.getFullText` 返回的真实总页数，缺失为 `null`。
- 本地 PDF 的 `file.byteSize` / `checksum` 为 `null`（本模块不读文件）；需要时由存储层补齐。
- 扫描件只标记 `ocrRequired`，不提供 OCR；`extractText` 对无文本层返回 `not_found` + 说明。
- 单轮去重键为 `itemKey|provider|urlHash`，只覆盖同一 service 实例的并发；跨运行依赖每次先检查本地附件。
- 并发共享同一探测结果：若其中一次调用取消，另一次可能收到该共享结果对应的 `cancelled`，调用方按需重试。
- 内置来源只有 arXiv 与 DOI 解析（`https://doi.org/{doi}`，`Accept: application/pdf`），不声称“全文全覆盖”；其余来源需用户配置。
- 自定义来源返回的全文地址同样要求 https；`POST` 自定义来源当前发空 body（请求 3）。
- 本地附件 `contentType` 为 `null` 时按“非 PDF”处理，不尝试读取。

集成（12）需要提供：
1. `FulltextGateway` 真实实现（四个原生调用；`AttachmentRef` → `itemID` 的解析放在适配器内）。
2. `FileFetcher` 真实实现（`Zotero.HTTP` + `responseType='arraybuffer'`，返回真实字节、最终 URL、Content-Type、Content-Length）。
3. 注入 `settings`（`SettingsStore`）与 `customSources`、可选 `resolveCredentialHeaders`。
4. 决定 `allowZoteroAttachmentCreation` 与附件落库/失败清理策略，并由 02 提供落库接口。

## 接口变更请求

均未改动 `src/contracts`，等基础任务处理：

1. **字节级 HTTP**：`HttpClient.request()` 只返回字符串 `body`，无法可靠取得 PDF 字节与真实字节数。请求增加 `HttpClient.requestBytes()`，或给 `HttpRequestOptions` 增加 `responseType: 'arraybuffer'` 并让 `HttpResponse` 暴露 `bytes`。当前用模块内 `FileFetcher` + `createHttpClientFileFetcher`（latin1 / JSON-base64 兜底）规避。
2. **附件落库**：`StorageService` 没有创建/校验附件的方法（如 `addAttachmentFromUrl(item, candidate, ctx)`、`cleanupFailedAttachment(undoToken)`）。04 无法按规划“通过 storage 管理附件落库”，只能返回候选；建议 v1.2 增补，并由 02 实现暂存、失败清理与去重。
3. **自定义来源请求体**：`CustomHttpSource` 只有 `method`，没有 `body` / `bodyTemplate`，`POST` 来源无法传参；建议增加 `bodyTemplate`（支持同一套占位符）。
4. **自定义来源持久化**：`ModuleSettings` 只存 `ProviderSetting`，没有 `CustomHttpSource` 列表的存储位置；建议明确由 settings 服务保存（prefs 只存路径/标识，密钥仍走 `credentialRef`）。
5. **凭据解析接口**：`$credential` 占位需要安全存储解析器，契约未定义接口；建议在 settings 或 storage 服务中提供 `resolveCredential(ref): Promise<string | null>`。
6. **跳过状态的表达**：`ProviderAttempt.status` 复用 `OutcomeStatus`，没有“未尝试/已跳过”语义。本模块对被跳过的来源只写 `note`，不伪造 `attempt`；若 UI 需要展示跳过原因，建议增加 `skipped` 状态或 `ProviderAttempt.skippedReason`。
