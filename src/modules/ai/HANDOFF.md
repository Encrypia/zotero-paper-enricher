# AI API 接口与生成任务交接

状态：已实现（离线 mock 验证通过；未做真实模型/真实服务验证）。

## 2026-10-25：0.3.46 Go / DeepSeek 连接修复

此节更新上方历史“未做真实服务验证”的状态。用户授权调试 DS V4.1 Flash；实际配置是 OpenCode Go/deepseek-v4.1-flash。复现 HTTP 400 缺少 x-opencode-session；按官方要求发送插件自身 User-Agent 与每个服务实例稳定的 session ID，仅匹配官方 Go 路径，不扩散到其他服务。模块导出 providerRoutingHeaders，模型列表接线复用。

探测最多 128 输出 token，最小请求兜底同样受限，DeepSeek Flash/V4 探测关闭思考；正常生成参数不变。实际编译服务+远端同一账号配置一次请求 HTTP 200、ok=true、structuredOutput=true，仅合成 JSON 测试，未发送文献。凭据未输出或落入测试/日志。

无新依赖，contracts 保持 1.3.1；npm test 1027/1027，定向 UI/AI/凭据 199/199，typecheck/imports/build 通过。完整来源、交互变更、安装与限制见 [0.3.46](../../../docs/release/0.3.46.md)。旧章节的 32-token 探测说明由本节替代。

## 导出接口与契约版本

- 契约版本：`1.1.0`（`src/contracts/version.ts`）。本模块**未修改** `src/contracts/**` 与 `src/core/**`。
- 入口：`src/modules/ai/index.ts`
- 主工厂：

```ts
createAiService(options: AiServiceOptions): AiServiceMethods
```

`AiServiceMethods` 实现 `ServiceMap['ai']`（`AiService`）的三个方法，并补上模块需要的扩展方法：

| 成员 | 说明 |
| --- | --- |
| `testConnection(config: unknown, ctx)` | 连接测试；**只在调用时**发起，一次极小请求 |
| `previewMaterials(request, ctx)` | 发送前预览；返回 `AiMaterialPreviewWithId`（= `AiMaterialPreview` + `previewId`），不发请求 |
| `generateStructured<T>(request, ctx)` | 唯一生成入口；未持有有效预览确认时直接拒绝 |
| `configure(next, pricing?)` | 校验并切换配置；返回中文问题清单；成功后清空缓存、重置降级状态 |
| `getConfig()` | 返回配置副本（只含 `credentialId`，不含密钥） |
| `generateBatch<T>(requests, ctx)` | 串行批量：单条失败重试一次、仍失败则跳过并记录，不中断整批 |
| `invalidateCache(cacheKey?)` / `cacheSize()` | 会话内缓存失效与查看 |

其他导出（`index.ts`）：`createMemoryCredentialProvider`、`createAiCache`、`createPreviewRegistry`、
`normalizeAiConfig`、`normalizePricing`、`chatCompletionsUrl`、`isLocalBaseUrl`、
`estimateTextTokens` / `estimateInputTokens` / `totalCharacters` / `evaluateInputBudget`、
`buildMessages` / `buildSystemMessage` / `buildUserMessage` / `requestFingerprint` / `stableHash`、
`describeSchemaIssues` / `validateStructuredValue`、`extractUsage` / `applyPricing` / `sumUsage`、
常量 `AI_PROMPT_VERSION` 等。

## 配置与依赖

- 依赖：仅 `src/contracts` 与 `src/core`（`isAborted`、`sleepWithSignal`、`backoffDelay`）。无第三方运行时依赖，不用 `node:crypto`。
- 配置类型：`AiProviderConfig`
  - `timeoutMs` 默认 `60_000`，`maxConcurrency` **固定为 1**（传入其他值只记一条说明）。
  - `contextLimitTokens` 为 `null` 时不猜模型窗口，改用字符上限兜底（默认 60 000 字符）。
  - `credential` 只接受 `{ credentialId }` 引用；传字符串（密钥本体）会被判为配置错误。
  - `baseUrl` 必须 https；仅 `localhost` / `127.0.0.1` / `::1` 允许 http（本机模型服务）；地址不得内嵌凭据。
  - 端点拼接：已以 `/chat/completions` 结尾则原样使用；以 `/v1` 等版本号结尾则追加 `/chat/completions`；否则补 `/v1/chat/completions`。
- 凭据：宿主注入 `AiCredentialProvider.resolve(credentialId)`（生产由 12 从 Zotero 安全存储读取）。
  测试与“调用方已自行取出密钥”的场景可用 `createMemoryCredentialProvider({ [credentialId]: secret })`。
  模块不持久化密钥；日志、错误消息、预览结果都不含密钥（错误消息统一经 `redactSecrets()`）。
- 单价：`AiPricing { inputPer1kTokens, outputPer1kTokens, currency }`。未配置或 token 数未知时 `estimatedCost` / `currency` 为 `null`。
- 可调参数（`AiServiceOptions`）：`cacheCapacity`(50)、`previewTtlMs`(1 小时)、`sleep`、`nowMs`、
  `retryBackoffMs`(500)、`retryAfterFallbackMs`(1000)。

## 行为说明

- **promptVersion**：`AI_PROMPT_VERSION = 'ai.structured.v1'`，出现在 `AiStructuredResponse.promptVersion` 与请求指纹里；改动固定系统说明或材料边界必须递增。
- **不可信材料**：`system` 消息 = 调用方固定说明 + 固定输出约定，**不含任何论文文本**；`user` 消息以固定声明开头，材料用 `<<<PAPER_MATERIAL_START …>>>` / `PAPER_MATERIAL_END>>>` 包裹，材料内出现的同名围栏会被替换，材料 id 里的引号/尖括号会被清理。
- **发送确认**：`isConfirmedForSend(request)` 为假直接拒绝（不发请求）；通过后还要校验 `previewId` 由本会话 `previewMaterials` 签发、未过期、且**请求指纹一致**（任务、系统说明、结构、材料正文、预算、模型任一变化都要重新预览）。
- **结构化输出降级链**：`json_schema` → 服务以 400/422 明确表示不支持 `response_format`/`json_schema` 时，降级为 `json_object` 并**记住**该状态 → 正文严格 `JSON.parse` → 按约定结构校验 → 仍失败则 `invalid_response`。Markdown 代码块、前后缀说明都视为失败，不做猜测性修复。
- **结构校验**：多余字段丢弃；缺必填、类型不符、枚举越界、长度/数量/数值越界都判失败。发送前先用 `describeSchemaIssues()` 检查结构本身（根必须是 `object`），不合格不花钱。
- **预算**：配置了 `contextLimitTokens` 时按估算 token 比较（预留 `maxOutputTokens`，未给时预留 1024）；未配置时用字符上限兜底；同时尊重调用方 `maxInputCharacters`。**超限一律拒绝，不自动截断（D1）**。
- **重试**：超时/5xx 退避后重试一次；429 按 `Retry-After`（秒或 HTTP 日期，缺失时 1000ms）等待后重试一次；401/403 不重试并提示检查密钥（`access_denied`，`skipProviderForJob=true`）；`Retry-After` 上限 60s。
- **串行**：内部互斥队列保证同时在途请求数 ≤ 1（`generateBatch` 与并发调用共享同一队列）。
- **批量**：串行；失败码属于 `network_timeout` / `server_error` / `rate_limited` / `invalid_response` 时整条重试一次，仍失败则跳过并写 `note='重试一次后仍失败，已跳过'`；取消后剩余条目标记 `cancelled`；`usage` 只有全部条目都报告用量才求和，否则为 `null`。
- **缓存**：仅会话内存 LRU（默认 50 条），键 = `cacheKey + '::' + 请求指纹`，因此材料/模型/结构变化天然失效；无 `cacheKey` 不缓存；`configure()` 清空缓存；命中返回 `cached: true`。
- **用量**：只认服务显式返回的数字（兼容 `prompt_tokens` / `input_tokens`），缺失写 `null`。
- **连接测试**：仅 `testConnection()` 显式调用时发送一次极小探测请求（`max_tokens: 32`，先探测 `json_schema`，不支持则降级探测 `json_object`），用来报告 `structuredOutput`。
- **错误码映射**（契约无请求侧错误码）：未确认预览 / 预览失配或过期 / 超出预算 / 结构不可用 / 未配置服务 → `unsupported`；缺少凭据或 401/403 → `access_denied`；解析失败、`finish_reason=length`、非 JSON 响应体 → `invalid_response`。

## 验证结果

环境：Windows、`E:\nodejs`、清空 `HTTP_PROXY` / `HTTPS_PROXY`；全部使用注入的假 `HttpClient`，**无真实网络请求、无付费调用**。

```text
npx tsc -p tsconfig.json
  → 本模块（src/modules/ai、tests/modules/ai）无错误；
    仓库其他模块（并发开发中的 tests/modules/storage/identity.test.ts 等）仍有错误，非本模块引入。

npx tsc -p tsconfig.test.json --outDir work/tsc/m07
  → 本模块无错误（同样仅其他模块报错）。

node --test "work/tsc/m07/tests/modules/ai/*.test.js"
  → tests 70 / pass 70 / fail 0；suites 16
```

覆盖的验收点：

| 验收点 | 测试 |
| --- | --- |
| 未确认预览被拒（不发请求） | `发送前确认 › 未确认预览时不发请求` |
| 伪造 previewId、预览后材料变化、预览过期 | 同组另外 3 条 |
| 401 不重试、提示检查密钥、日志无密钥 | `认证、限流与网络错误 › 401 …` |
| 429 按 Retry-After 退避一次；连续 429 → `rate_limited` | 同组两条 |
| 超时重试一次成功 / 两次超时失败 / 5xx 重试 | 同组三条 |
| 非 JSON 正文、非 JSON 响应体、输出被截断 | `结构化生成` 三条 |
| 取消（已取消不发请求 / 请求中中止） | `取消` 两条 |
| 缓存命中、失效、材料变化不误用、无 cacheKey 不缓存 | `缓存` 三条 |
| 超上下文拒绝、字符兜底、调用方预算 | `预算与凭据` 三条 |
| 缺少凭据、未配置服务 | `预算与凭据` 两条 |
| 降级链（json_schema → json_object → invalid_response） | `结构降级` 两条 |
| 连接测试不自动发起、401、能力降级、配置无效 | `连接测试` 四条 |
| 串行（同时在途 ≤ 1）、批量重试跳过、批量取消、用量汇总 | `串行与批量` 四条 |
| 用量缺失为 null、单价才估算、结构校验、预算函数 | `internals.test.ts` 各条 |
| 日志无密钥与材料正文 | `日志脱敏` |

## 已知限制

- 未实现流式（`capabilities.streaming` 恒为 `false`）。
- 未做真实模型/真实服务验证：全部结论来自假 `HttpClient`；真实供应商的字段差异（如 `finish_reason`、`usage` 命名）需联调时用真实密钥人工确认一次。
- token 数为字符近似（ASCII 4 字符≈1 token，非 ASCII 1 字符≈1 token），仅用于预算判断，不用于计费。
- JSON Schema 只支持子集：`type`、`properties`、`required`、`items`、`enum`、`additionalProperties`（一律丢弃多余字段）、`minItems` / `maxItems`、`minLength` / `maxLength`、`minimum` / `maximum`。`anyOf` / `oneOf` / `$ref` 未实现，遇到时该节点等同不校验（建议调用方只用子集结构）。
- 缓存只存在会话内存，不落盘、不跨会话；`cacheKey` 相同但材料不同不会命中（指纹参与键），会以新结果覆盖同一 `cacheKey` 的旧条目（LRU 内可能同时存在两条）。
- 预览确认 1 小时过期；批量运行超过该时长需重新预览。预览登记表上限 1000 条，超限先清过期再淘汰最旧。
- 结构化降级状态是**服务实例级**记忆：某次降级后，后续请求直接用 `json_object`，`configure()` 会重置。
- 429 只退避一次（符合决策），不无限重试；不做跨任务来源封禁（由 12 的队列/限速层负责）。
- `testConnection` 会产生一次真实（极小）付费请求，因此只能由用户显式触发；接口层面不会自动发起。
- 不支持多模态（图片）与 tools/function calling；请求使用 OpenAI 的 `max_tokens` 字段。

## 集成事项（给 12 / 11）

1. 注入 `HttpClient`（Zotero.HTTP 封装）与 `AiCredentialProvider`（安全存储），通过 `configure()` 传入配置；prefs 只保存 `credentialId`。
2. **必须先 `previewMaterials()` 再把 `previewId` 填进 `request.confirmation`**，否则 `generateStructured` 一律拒绝。
3. `previewId` 目前只能从运行时对象读取（见下方接口变更请求第 1 条）；在契约补齐前，可 `import type { AiMaterialPreviewWithId } from 'modules/ai'` 后对 `preview` 做窄化断言读取 `previewId`。
4. 批量请用 `generateBatch()`：串行、单条失败重试一次后跳过、进度通过 `ctx.reportProgress` 上报；取消用 `ctx.signal`。
5. 已有简记且材料未变时的“跳过、不计数”由 08/11 判断；本模块只提供 `cacheKey` 命中返回 `cached: true`。

## 接口变更请求

1. **`AiMaterialPreview` 缺少 `previewId`**：`AiConfirmation.previewId` 只能由 `previewMaterials()` 产生，但契约的预览结果没有该字段，`ServiceMap['ai']` 静态类型下无法取到。当前用模块级 `AiMaterialPreviewWithId` 在运行期补齐。建议契约新增 `previewId: string`（并说明有效期）。
2. **缺少请求侧错误码**：未确认预览、预览失配/过期、超预算、结构不可用都属于“请求未被接受且未发送”，契约只有 `unsupported` 可复用。建议新增 `invalid_request`（或 `needs_confirmation` / `over_budget`），以便 UI 区分提示。
3. **`AiStructuredRequest.schema: unknown`**：没有可校验的结构类型，也没有三个固定任务（notes / keywords / recommendation_explanation）的结构约定，导致各模块自行约定、无法静态校验。建议提供 Schema 子集类型或按任务给出命名结构。
4. **`AiService.testConnection(config: unknown)`**：建议改为 `AiProviderConfig`（或独立的探测请求类型）；另外 `AiConnectionTest.error: ProviderAttempt | null` 无法表达“配置无效、未发送请求”，建议放宽或增加 `status` / `reason` 字段。
5. **`AiCapabilities.maxContextTokens`**：语义需明确是“探测结果”还是“用户配置值”。当前填 `config.contextLimitTokens`（配置值，不做探测），因为兼容接口没有可靠的上下文窗口查询。
6. **缺少批量能力**：`AiService` 只有单条 `generateStructured`，而“批量串行、单条失败重试一次后跳过并记录”是 07 的验收要求。当前以模块扩展方法 `generateBatch` 提供，建议契约补 `generateBatch` 或明确由调用方循环 + 共享取消信号。

## 2026-10-25：0.3.52 原生实测兼容修复

用户明确授权安装 0.3.51 并使用实库单篇进行真实 AI 生成/写回；又明确选择保留 OpenCode Go + DeepSeek 模型。0.3.51 原生实测发现思考输出截断，修复为 0.3.52；继续实测发现 json_schema 降级时系统提示缺少结构定义，已在同一修订版完善并递增 AI_PROMPT_VERSION 至 ai.structured.v2。DeepSeek v4/Flash 正式结构化请求与连接探测均发送 thinking.type=disabled；json_object 降级仍可在系统提示看到完整 JSON Schema。74/74 AI 测试及全量 1,068/1,068 通过。

最终通过真实 Zotero 菜单/按钮验证单篇 VBDWEVBF：一句话简记、12 个独立 AI 标签保存并重开显示；主条目列表原生列回调也能回读。普通标签、摘要及 extra 未变，PDF 读取计数 0，全部原有插件业务记录原样保留，只新增该条目的 ai_note 和 keyword_index。原生设置重开及正常重启后保持 opencode-go / deepseek-v4.1-flash。没有混用 DeepSeek 官方槽位凭据，没有批量生成或删除数据。

已安装 0.3.52（SHA256 5a2982bbbb79734510f1bc15d5611880056058726764a429bb1198963f6f15d9），原生登记 active=true，正常重启 health 正常。临时本机回环调试端口关闭，调试偏好及启动配置已恢复。详见 docs/release/0.3.52-validation.md；备份 backups/0.3.51-install-20261025；脱敏证据 work/0.3.52-native-validation.json、0.3.52-persistence-check.json、0.3.52-normal-restart.json。无 Git 提交、推送或外部消息发送。
