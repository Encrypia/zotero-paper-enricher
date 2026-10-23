# AI 简记与证据定位交接

状态：已实现（离线 + mock 验证通过；未做真实 AI / 真实文库联调）。

## 导出接口与契约版本

- 契约版本：`1.1.1`（`CONTRACTS_VERSION`，已冻结；本模块未修改 `src/contracts/**` 与 `src/core/**`）。
- 依赖方向：只 import `src/contracts` 与 `src/core`；AI 请求走注入的 `AiService`，写入走注入的 `StorageService`；未 import 任何兄弟模块实现。
- 入口：`src/modules/notes/index.ts`；模块定义：`createNotesModule(deps)`（`id: 'notes'`，`requires: ['ai', 'storage']`，`provides: ['notes']`）。

`createNotesService(options)` 返回 `NotesServiceMethods`：

| 方法 | 说明 |
| --- | --- |
| `buildNote(material, ctx)` | 契约方法。默认**只用摘要**；内部自动预览 + 确认后单次调用 AI。 |
| `previewNote(request, ctx)` | 生成 `previewId`、材料清单、覆盖范围、字符/token 估算与风险提示（不做截断）。 |
| `generateNote(request, ctx)` | 必须带 `previewId`；`useFulltext` 才使用全文；`force` 跳过“材料未变”复用。 |
| `readNoteState(item, material, ctx)` | 返回 AI 版 / 用户版 / 锁定 / stale（`aiStale`、`userStale`）/ `preferred`（用户版优先）。 |
| `saveUserEdit(item, patch, ctx)` | 只改内容字段，溯源字段沿用 AI 版；经 `storage.writeNote` 保存用户版。 |
| `setLock(item, locked, ctx)` | 锁定后 AI 版继续更新、用户版不动。 |
| `writeRemark(request, ctx)` | 写 `extra` 的 `remark:`；**只填空、绝不覆盖**，覆盖需 `confirmOverwrite: true`。 |
| `registry` | 变体归属与锁定状态（`snapshot()` / `restore()` 供 12 持久化）。 |

辅助导出：`resolveNoteMaterial`、`evaluateNoteBudget`、`normalizeForMatch`、`numericTokens`、`findUnsupportedNumbers`、`groundingRatio`、`readRawNote`、`buildNoteFromDraft`、`ensureAbstractOnlyUnknowns`、`downgradeUngroundedFulltextFields`、`dropUngroundedClaims`、`buildRemark`、`parseRemark`、`mergeRemark`、`createMemoryNoteRegistry`、`toUserVariant`、`USER_EDIT_PROMPT_SUFFIX`、`NOTE_SYSTEM_PROMPT`、`NOTE_SCHEMA`。

行为要点：

- 默认只用摘要；使用全文需 `useFulltext: true`，预览会提示“消耗大量 token、可能超出上下文”。
- 长文单次调用，不做两段式汇总；超上下文/超字符预算**直接拒绝**，绝不自动截断。
- 校验失败（证据 id 不在输入、数值在材料中找不到对应文本、关键发现无证据）→ **整条拒绝**，不写半成品。
- 数值比对先归一化（NFKC 全角转半角、去千分位、去百分号空格），只做字面比对，不做换算。
- `authorClaims` 必须能在材料中定位，否则移除（不搬进 `aiInterpretation`），结果标 `partial` 并说明。
- `abstractOnly` 时依赖全文的字段为空必须进 `unknownFields`；摘要里找不到表述的 `method`/`keyFindings`/`limitations` 被清空并记入 `unknownFields`。
- 保存 `model`、`promptVersion`、`generatedAt`、`materialHash`、`coverage`、`schemaVersion`；材料哈希变化时 `stale=true` 且不删除旧结果。
- 证据 id：摘要用 `abstract`，全文直接使用 04 的 `fragmentId`，不写页码、不伪造页码。
- 简记只经 `storage.writeNote` 保存，不触碰 `abstractNote`。

## 配置与依赖

- 无新增第三方依赖，未安装任何包。
- `NotesServiceOptions`：`ai`（必填）、`storage`（必填）、`extra`（可选，`ExtraFieldStore`）、`registry`（可选，默认内存实现）、`contextLimitTokens`、`maxInputCharacters`、`maxOutputTokens`（默认 1200）。
- 不记录、不接触任何密钥；日志只写字段名、条数与哈希前缀。

## 验证结果

环境：`$env:PATH="E:\nodejs;$env:PATH"`，`HTTP_PROXY`/`HTTPS_PROXY` 已清空；无网络请求。

| 命令 | 结果 |
| --- | --- |
| `npx tsc -p tsconfig.json` | 通过（exit 0，无输出） |
| `npx tsc -p tsconfig.test.json --outDir work/tsc/m08` | 本模块文件 0 错误 |
| `node --test "work/tsc/m08/tests/modules/notes/*.test.js"` | `tests 50 / pass 50 / fail 0`，14 个 suite，约 0.23s |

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

## 已知限制与待集成事项

1. **变体标注是约定而非契约字段**：`StorageService.writeNote` 只按 `model|promptVersion|materialHash` 去重，没有变体参数。本模块用 `promptVersion` 后缀 `+user-edit` 区分用户版（`USER_EDIT_PROMPT_SUFFIX`），既避免用户版覆盖 AI 版，也让跨会话能识别用户版。见下方接口变更请求 1。
2. **`extra` 读写没有契约入口**：`remark:` 写入通过注入的 `ExtraFieldStore`（`readExtra` / `writeExtra({expectedCurrentValue, value})`）。12 未绑定该通道时 `writeRemark` 返回 `denied`，绝不直接访问 Zotero。见接口变更请求 2。
3. **锁定与变体归属只在会话内存**：`createMemoryNoteRegistry()` 默认实现；12 可用 `snapshot()`/`restore()` 持久化到 prefs。跨会话至少还能靠 `+user-edit` 后缀识别用户版。
4. **上下文上限需要注入**：`AiService` 不暴露当前配置，`contextLimitTokens` 由 12 从设置读取传入；未传时只做字符上限与 ai 模块自身预算兜底。
5. **数值比对是字面归一化比对**：不做单位换算与四舍五入（例如材料写 `0.45`、简记写 `45%` 会被拒），这是刻意选择的严格策略。
6. **用户版不做数值校验**：`saveUserEdit` 只校验证据 id 是原简记的子集；缺少材料正文，无法重跑数值比对。
7. **全文按 fragment 逐段作为材料**：一篇长文可能产生较多材料段；未做按页/按章节合并，也未做两段式汇总（按决策单次调用）。
8. 未实现导入面板、迁移脚本、`importedFrom`（实测 785 条 `remark:` 已存在、无 note-only 数据，按决策不需要）。
9. 未做真实 AI 请求与真实 Zotero 写入联调；本机未安装/改动插件与文库。

## 接口变更请求

1. `StorageService.writeNote(item, note, ctx)` → 建议增加变体参数，例如 `writeNote(item, variant: NoteVariant, ctx)`，并让 `StoredNoteSet.variants: NoteVariant[]`。当前用 `promptVersion` 后缀规避，语义上不够干净。
2. `StorageService` 增加 `extra` 读写：`readExtra(item, ctx)` 与 `writeExtra({ item, expectedCurrentValue, value }, ctx)`（或 `writeExtraRemark(item, remark, { confirmOverwrite }, ctx)`）。当前由 12 通过模块内 `ExtraFieldStore` 注入，未接入时降级。
3. `NotesService.buildNote(material, ctx)` 无法表达“是否使用全文”和“预览确认”。建议改为 `buildNote(request: NoteBuildRequest, ctx)`（含 `useFulltext`、`previewId`、`force`），或把 `previewNote` / `generateNote` 提升为契约方法。当前 `buildNote` 固定只用摘要并自动完成预览确认。
4. 建议 `AiNote` 增加 `variant`（或 `noteId`）字段，让存储层直接区分 AI 版与用户版，替代第 1 条的约定。
5. 建议 `AiService` 暴露只读的当前配置（至少 `contextLimitTokens` 与 `model`），避免业务模块各自配置上下文上限。

## 集成清单（12）

- `createNotesModule({ ai, storage, extra?, registry?, contextLimitTokens, maxInputCharacters, maxOutputTokens, container })`；容器已注册 `ai`/`storage` 后即可启动。
- 若要让 `remark:` 真正落库：绑定 `ExtraFieldStore` 到 storage 的 extra 读写（等接口变更请求 2）。
- 若要让锁定跨重启：用 `service.registry.snapshot()` 存 prefs，启动时 `restore()`。
- UI 需要提供：全文勾选 + token 风险提示、预览确认、锁定开关、手动重生成、用户编辑保存、remark 覆盖的手动确认。


