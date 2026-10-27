# 08-notes — AI 简记与证据定位

状态：已完成（离线 + mock 验证；未做真实 AI / 真实文库联调）。此清单是开发任务，不代表真实集成已验收。

## 文件归属

允许修改：src/modules/notes、tests/modules/notes，以及本任务清单和 src/modules/notes/HANDOFF.md。

禁止改动兄弟模块及其他任务清单；公共接口缺失通过 HANDOFF 请求协调。初始目录为空，不能假定已有可运行工程。

## 前置依赖

01 契约；03 摘要、04 文本、07 AI 可用 mock。

## To-do

- [x] 定义简记卡：一句话概括、问题、方法、关键发现、局限、阅读价值；默认短篇幅，区分作者论述与 AI 解读。
  - `AiNote` 七字段 + `authorClaims` / `aiInterpretation` 分离；`readRawNote` 收紧篇幅（关键发现 ≤4、局限 ≤3）。
- [x] 优先全文；只有摘要时显著记录 abstract_only，缺少证据的字段返回未知，不能补写猜测的实验细节。
  - 按已确认决策改为**默认只用摘要、全文需显式勾选**；`abstractOnly` / `coverage='abstract_only'` 显式记录，依赖全文的空字段进 `unknownFields`，摘要中找不到表述的细节被清空并记入 `unknownFields`。
- [x] 全文分段提取后汇总，所有关键结果指向输入证据片段；页码缺失时使用章节/片段定位，不伪造页码。
  - 2026-10-25 用户新要求：完整 PDF 超限时逐段总结并分层合并，证据 id 保持原 fragmentId；全部完成后只保存最终结果。hierarchical.test.ts 离线验证，真实长 PDF 远端总结尚未验证。
- [x] 校验证据 ID 必须来自输入，数值结论有对应文本；不能仅以模型自报置信度判定事实成立。
  - `validateNote` + `findUnsupportedNumbers`（NFKC/千分位/百分号归一化）+ 关键发现必须有证据；失败整条拒绝且不写库。
- [x] 保存模型、promptVersion、生成时间、材料哈希、覆盖范围和 schemaVersion；材料变化时标记旧结果。
  - 全部写入 `AiNote`；`readNoteState` 在材料哈希变化时给出 `stale`/`aiStale`/`userStale`，旧结果保留不删除。
- [x] 支持手动修改、锁定和重新生成预览；用户编辑版与 AI 生成版分别保存，通过 storage 提交。
  - `previewNote` / `generateNote`（必须带 previewId）/ `saveUserEdit` / `setLock`；两版分别经 `storage.writeNote` 保存。
- [x] 添加针对失败和边界行为的测试，记录实际执行命令及结果；不以只匹配实现的测试充数。
  - `tests/modules/notes/`：50 个测试全部通过（14 个 suite），覆盖验收项与边界。
- [x] 完成 HANDOFF.md，列明接口、契约版本、配置、测试、限制与待集成事项。

## 验收

摘要模式不声称阅读全文；证据不存在的结果被拒绝或降级；用户修改不被重生成覆盖；简记与原文摘要隔离。

## 交接记录

- 公共契约版本：`1.1.2`（未修改 `src/contracts/**`、`src/core/**`）
- 实际修改范围：`src/modules/notes/**`（types/material/prompt/validate/variants/remark/service/module/index + HANDOFF.md）、`tests/modules/notes/**`、本任务清单
- 已执行验证：
  - `npx tsc -p tsconfig.json` → 本模块 0 错误；全项目仅剩他人模块 1 处错误（`src/modules/recommendations/types.ts`，不在本模块范围）
  - 本模块文件隔离类型检查（同严格选项）→ exit 0
  - `npx tsc -p tsconfig.test.json --outDir work/tsc/m08` → 本模块 0 错误
  - `node --test "work/tsc/m08/tests/modules/notes/*.test.js"` → tests 57 / pass 57 / fail 0
- v1.1.2 适配：读取用 `normalizeNoteVariants()`、写入用 `NoteVariant` 包装；`buildNote(material, ctx, options?)`；`readConfig?.()` 提供上下文上限；`authorKeywords` 优先且可作为证据。
- 未解决事项：见 `src/modules/notes/HANDOFF.md` 的「接口变更请求 → 仍待 01 / 12 处理」与「已知限制」；未做真实 AI / 真实文库联调。


