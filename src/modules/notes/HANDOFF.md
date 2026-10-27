# AI 简记与证据定位交接

状态：已实现（离线 + mock 验证通过；未做真实 AI / 真实文库联调）。

## 导出接口与契约版本

- 契约版本：`1.1.2`（`CONTRACTS_VERSION`；本模块未修改 `src/contracts/**` 与 `src/core/**`）。
- 依赖方向：只 import `src/contracts` 与 `src/core`；AI 请求走注入的 `AiService`，写入走注入的 `StorageService`；未 import 任何兄弟模块实现。
- 入口：`src/modules/notes/index.ts`；模块定义：`createNotesModule(deps)`（`id: 'notes'`，`requires: ['ai', 'storage']`，`provides: ['notes']`）。

`createNotesService(options)` 返回 `NotesServiceMethods`：

| 方法 | 说明 |
| --- | --- |
| `buildNote(material, ctx, options?)` | 契约方法（v1.1.2 签名）。`options.useFulltext` 显式选全文、`options.previewId` 复用已有预览、`options.force` 强制重生成；未传 options 时只用摘要且强制预览确认。 |
| `previewNote(request, ctx)` | 生成 `previewId`、材料清单、覆盖范围、作者关键词、字符/token 估算与风险提示（不做截断）。 |
| `generateNote(request, ctx)` | 必须带 `previewId`；`useFulltext` 才使用全文；`force` 跳过“材料未变”复用。 |
| `readNoteState(item, material, ctx)` | 读取时用 `normalizeNoteVariants()` 归一化，返回 AI 版 / 用户版 / 锁定 / stale（`aiStale`、`userStale`）/ `preferred`（用户版优先）。 |
| `saveUserEdit(item, patch, ctx)` | 只改内容字段，溯源字段沿用 AI 版；写入时用 `{ variant: 'user_edited', note, editedAt }` 包装后经 `storage.writeNote` 提交。 |
| `setLock(item, locked, ctx)` | 锁定后 AI 版继续更新、用户版不动。 |
| `writeRemark(request, ctx)` | 写 `extra` 的 `remark:`；**只填空、绝不覆盖**，覆盖需 `confirmOverwrite: true`。 |
| `registry` | 锁定状态与 `editedAt`（`snapshot()` / `restore()` 供 12 持久化）。 |

辅助导出：`resolveNoteMaterial`、`evaluateNoteBudget`、`normalizeForMatch`、`numericTokens`、`findUnsupportedNumbers`、`groundingRatio`、`readRawNote`、`buildNoteFromDraft`、`ensureAbstractOnlyUnknowns`、`downgradeUngroundedFulltextFields`、`dropUngroundedClaims`、`buildRemark`、`parseRemark`、`mergeRemark`、`createMemoryNoteRegistry`、`toNoteVariant`、`toUserVariant`、`USER_EDIT_PROMPT_SUFFIX`、`AUTHOR_KEYWORDS_EVIDENCE_ID`、`NOTE_SYSTEM_PROMPT`、`NOTE_SCHEMA`。

行为要点：

- 默认只用摘要；使用全文需 `options.useFulltext`/`request.useFulltext`，预览会提示“消耗大量 token、可能超出上下文”。
- 长文单次调用，不做两段式汇总；超上下文/超字符预算**直接拒绝**，绝不自动截断。
- 上下文上限：显式 `contextLimitTokens` 优先，未配置时读 `AiService.readConfig?.().contextLimitTokens`（v1.1.2）。
- 作者关键词：优先使用 `PaperMaterial.authorKeywords`（去空去重、最多 20 个），作为 `author_keywords` 材料送入模型并允许作为证据；该字段不存在时不额外注入任何关键词来源。
- 校验失败（证据 id 不在输入、数值在材料中找不到对应文本、关键发现无证据）→ **整条拒绝**，不写半成品。
- 数值比对先归一化（NFKC 全角转半角、去千分位、去百分号空格），只做字面比对，不做换算。
- `authorClaims` 必须能在材料中定位，否则移除（不搬进 `aiInterpretation`），结果标 `partial` 并说明。
- `abstractOnly` 时依赖全文的字段为空必须进 `unknownFields`；摘要里找不到表述的 `method`/`keyFindings`/`limitations` 被清空并记入 `unknownFields`。
- 保存 `model`、`promptVersion`、`generatedAt`、`materialHash`、`coverage`、`schemaVersion`；材料哈希变化时 `stale=true` 且不删除旧结果。
- 证据 id：摘要用 `abstract`，关键词用 `author_keywords`，全文直接使用 04 的 `fragmentId`，不写页码、不伪造页码。
- 简记只经 `storage.writeNote` 保存，不触碰 `abstractNote`。
- 存储边界统一用 `NoteVariant`：读取 `readNotes()` 后先 `normalizeNoteVariants()`（兼容旧裸 `AiNote` 记录），写入前用 `{ variant, note, editedAt }` 包装（`writeNote` 只接受 `AiNote`，故调用时取 `.note`）。

## 配置与依赖

- 无新增第三方依赖，未安装任何包。
- `NotesServiceOptions`：`ai`（必填）、`storage`（必填）、`extra`（可选，`ExtraFieldStore`）、`registry`（可选，默认内存实现）、`contextLimitTokens`（可选；缺省读 `AiService.readConfig?.()`）、`maxInputCharacters`、`maxOutputTokens`（默认 1200）。
- 作者关键词来自 `PaperMaterial.authorKeywords`（v1.1.2），没有该字段时不注入任何关键词来源。
- 不记录、不接触任何密钥；日志只写字段名、条数与哈希前缀。

## 验证结果

环境：`$env:PATH="E:\nodejs;$env:PATH"`，`HTTP_PROXY`/`HTTPS_PROXY` 已清空；无网络请求。

| 命令 | 结果 |
| --- | --- |
| `npx tsc -p tsconfig.json` | 本模块 0 错误；全项目当前有 1 处**他人模块**错误：`src/modules/recommendations/types.ts(113,12): Cannot find name 'RecommendationReasonFact'`（10-recommendations 目录，本模块不改） |
| 仅本模块文件的隔离类型检查（同 tsconfig 全部严格选项，`--ignoreConfig` + 列出 `src/modules/notes/index.ts` 与三个测试文件） | 通过（exit 0） |
| `npx tsc -p tsconfig.test.json --outDir work/tsc/m08` | 本模块文件 0 错误（仅剩上面的 recommendations 错误） |
| `node --test "work/tsc/m08/tests/modules/notes/*.test.js"` | `tests 57 / pass 57 / fail 0`，15 个 suite，约 1.0s |

覆盖的验收点（均在 `tests/modules/notes/`）：

- 摘要模式不声称读全文：只发 1 段 `abstract` 材料，`abstractOnly=true`、`coverage=abstract_only`，全文文本未出现在请求里。
- 使用全文需显式勾选：预览提示“大量 token”，材料为 3 段 `fulltext`，证据 id 为 `frag-*`。
- 未预览确认 / 预览后材料变化 → 拒绝发送（`ai.generated` 为 0）。
- 虚构证据 id、数值无对应文本、关键发现无证据 → `failed`（`invalid_response`），`storage.writeNote` 调用 0 次。
- 数值归一化：`45.2％` / `1200` 能匹配 `45.2%` / `1,200`。
- 仅摘要补写实验细节 → 清空并写 `unknownFields`，结果 `partial`。
- 无法定位的 `authorClaims` 被移除，`aiInterpretation` 不受影响。
- 超上下文 → `failed`/`unsupported`，未发送、未截断；上下文充足时 3 段材料完整发送。
- AI 未配置（`not_requested` 或 `unsupported`+“未配置”）→ `not_requested` 并带说明，不写库。
- 用户版与 AI 版分别保存；重生成只更新 AI 版；锁定后同样只更新 AI 版；`preferred` 为用户版。
- 材料哈希变化 → `stale=true` 且旧结果保留；材料未变化 → 复用、不重复调用 AI；`force` 可强制重生成。
- 简记与 `abstractNote` 隔离：`writeAbstract` 调用 0 次，简记对象不含 `abstractNote`。
- remark：无内容时写入；已有内容 `skipped` 且不改动；`confirmOverwrite` 才覆盖；无 remark 行时追加并原样保留其它行；多句截为第一句；无 `extra` 通道时 `denied`。
- 取消信号已触发 → `cancelled`，不发请求；AI 失败原样传递错误码；存储拒绝写入 → `partial` + 原因。
- v1.1.2：`buildNote` 第三参数（全文/复用 previewId/force）、`readConfig?.()` 提供上下文上限、`authorKeywords` 优先且可作为证据、`NoteVariant` 记录读取归一化并保留 `editedAt`。

## 已知限制与待集成事项

1. **变体写入仍只能传裸 `AiNote`**：v1.1.2 已把 `StoredNoteSet.variants` 扩为 `(AiNote | NoteVariant)[]`，但 `StorageService.writeNote(item, note: AiNote, ctx)` 仍不接收变体。本模块写入前用 `{ variant, note, editedAt }` 包装、调用时取 `.note`，并继续用 `promptVersion` 后缀 `+user-edit` 让 02 的去重键区分两版；读取侧已完全按 `normalizeNoteVariants()` 走。见接口变更请求 1。
2. **`extra` 读写没有契约入口**：`remark:` 写入通过注入的 `ExtraFieldStore`（`readExtra` / `writeExtra({expectedCurrentValue, value})`）。12 未绑定该通道时 `writeRemark` 返回 `denied`，绝不直接访问 Zotero。见接口变更请求 2。
3. **锁定状态只在会话内存**：`createMemoryNoteRegistry()` 默认实现；12 可用 `snapshot()`/`restore()` 持久化到 prefs。变体归属本身已由契约的 `NoteVariant` 表达，跨会话可读。
4. **上下文上限来源**：显式 `contextLimitTokens` 优先；未配置时读 `AiService.readConfig?.()`（v1.1.2 可选方法），仍未配置则只做字符上限与 ai 模块自身预算兜底。
5. **数值比对是字面归一化比对**：不做单位换算与四舍五入（例如材料写 `0.45`、简记写 `45%` 会被拒），这是刻意选择的严格策略。
6. **用户版不做数值校验**：`saveUserEdit` 只校验证据 id 是原简记的子集；缺少材料正文，无法重跑数值比对。
7. **全文按 fragment 逐段作为材料**：一篇长文可能产生较多材料段；未做按页/按章节合并，也未做两段式汇总（按决策单次调用）。
8. **关键词来源**：只用 `PaperMaterial.authorKeywords`；字段缺失时不额外注入，也不会自行读 tags 或 `extra` 的 `keywords:`。
9. 未实现导入面板、迁移脚本、`importedFrom`（实测 785 条 `remark:` 已存在、无 note-only 数据，按决策不需要）。
10. 未做真实 AI 请求与真实 Zotero 写入联调；本机未安装/改动插件与文库。

## 接口变更请求

### 已由契约 v1.1.2 采纳

| 原请求 | 采纳形式 | 本模块用法 |
| --- | --- | --- |
| 变体类型 | `StoredNoteSet.variants: (AiNote \| NoteVariant)[]` + `normalizeNoteVariants()` | 读取先归一化；写入用 `toNoteVariant()` 包装 |
| `buildNote` 参数 | `buildNote(material, ctx, options?: NoteBuildOptions)` | 映射到 `previewNote`/`generateNote`，默认仍只用摘要且强制预览确认 |
| AI 配置只读 | `AiService.readConfig?()` | 未显式配置上下文上限时读取 `contextLimitTokens` |
| 作者关键词 | `PaperMaterial.authorKeywords?` | 优先使用，作为 `author_keywords` 材料与可引用证据 |

### 仍待 01 / 12 处理

1. `StorageService.writeNote` 仍只接受 `AiNote`：建议增加 `writeNote(item, variant: NoteVariant, ctx)`（或 `writeNote(item, note, { variant, editedAt }, ctx)`），这样 02 可直接按变体去重与标记，本模块可去掉 `+user-edit` 后缀约定。
2. `StorageService` 增加 `extra` 读写：`readExtra(item, ctx)` 与 `writeExtra({ item, expectedCurrentValue, value }, ctx)`（或 `writeExtraRemark(item, remark, { confirmOverwrite }, ctx)`）。当前由 12 通过模块内 `ExtraFieldStore` 注入，未接入时降级。
3. 12 需要把 `registry.snapshot()/restore()` 接到 prefs，否则锁定状态在重启后丢失（变体内容本身不受影响）。
4. `AiNote` 增加 `variant`/`noteId` 的请求：v1.1.2 已用外层 `NoteVariant` 表达，暂不重复请求；若 02 仍只按 `AiNote` 去重，则第 1 条更关键。

## 集成清单（12）

- `createNotesModule({ ai, storage, extra?, registry?, contextLimitTokens, maxInputCharacters, maxOutputTokens, container })`；容器已注册 `ai`/`storage` 后即可启动。
- 若要让 `remark:` 真正落库：绑定 `ExtraFieldStore` 到 storage 的 extra 读写（等接口变更请求 2）。
- 若要让锁定跨重启：用 `service.registry.snapshot()` 存 prefs，启动时 `restore()`。
- 上下文上限可不传：模块会读 `AiService.readConfig?.().contextLimitTokens`；显式传入时以传入值为准。
- 传给 `buildNote` 的 `options.useFulltext` 必须来自用户的显式勾选，界面需同时提示 token 风险。
- UI 需要提供：全文勾选 + token 风险提示、预览确认、锁定开关、手动重生成、用户编辑保存、remark 覆盖的手动确认。


# 2026-10-25 增补：完整全文分段总结

用户新要求取代此前“单次调用、不做两段式汇总”的限制。完整材料能放入上下文时保持单次调用；超限用 hierarchical.ts 完整拆分原文、逐段 NOTE_SCHEMA 总结并分层合并，保留原证据 ID，每次独立预检确认。所有阶段成功才持久化最终整篇一次，中间结果不落库；失败/取消不保存不完整结果。未知模型上下文采用 16384 token 保守预算。promptVersion=2026-10-25.2，无新增依赖、无公共字段变更。

验证：tests/modules/notes/hierarchical.test.ts 覆盖长文尾部、Unicode、每次预算、合并、证据伪造与取消/失败；npm test 1043/1043、typecheck/imports 通过。真实远端整篇调用未执行。集成需要传入完整 LocatedText（app.readAllPages 已接线），不得预先截去尾部。见 docs/release/0.3.47.md。



## 2026-10-26：0.3.61

所选摘要或全文片段加明确的论文标题前缀；标题用于主题上下文，不支持无正文仅题名生成。NOTE_PROMPT_VERSION=2026-10-26.1；沿用原材料类型及证据 ID，没有新增公共 schema。实际 AI 调用未执行。

验证：全量 1091/1091，追加期刊专项 10/10；原生窗口 PDF 抽取和 AI 生成均 0。依赖无新增，详情见 docs/release/0.3.61-validation.md。未提交或推送。
