# 14-state-machines — 隐式状态机显式化（P0–P3）

> 目标：把补全/PDF/引文/下载/任务/同步等散落状态收敛为「每域一个纯状态机 + 每条目一条状态记录 + 统一 selector」，让补全窗口、条目列、右键流程与 Agent 读同一份真源。
>
> 非目标：不新增外部依赖；不改公共 contracts 的既有字段语义；不自动发起付费 AI 或批量下载；不操作真实文库（除用户当次授权）。

## 文件归属与并行边界

| 角色 | 允许修改 | 禁止修改 |
| --- | --- | --- |
| 域代理 A1（PDF） | `src/state/pdf.ts`、`src/app/adapters/pdf-identity.ts`、`pdf-verification.ts`、`pdf-issues.ts`、`local-item-facts.ts`、`tests/state/pdf*.test.ts`、`tests/integration/pdf-*.test.ts` | `composition.ts`、`scan-controller.ts`、`package.json`、其它域文件 |
| 域代理 A2（引文） | `src/state/citation.ts`、`src/modules/citations/**`、`tests/state/citation*.test.ts`、`tests/modules/citations/**` | 同上 |
| 域代理 A3（UI selector 接线） | `src/ui/display.ts`、`src/ui/content/scan.xhtml`、`src/ui/dom/scan-window.ts`、`src/app/item-tree-columns.ts`、`tests/ui/display*.test.ts`、`tests/ui/scan-window.test.ts` | `src/state/**`（只读消费）、`composition.ts` |
| 域代理 A4（任务模型） | `src/state/task.ts`、`src/app/pdf-confirmation-queue.ts`、`src/app/adapters/native-fulltext-menu.ts`、`src/core/queue.ts`（仅新增只读映射）、`tests/state/task*.test.ts`、相关集成测试 | `composition.ts`、`scan-controller.ts` |
| 域代理 A5（Agent 状态面） | `src/app/agent/status-tools.ts`、`src/agent/tools.ts`（仅追加工具注册）、`tests/agent/status*.test.ts` | `contracts/agent.ts` 既有字段、其它域 |
| 域代理 A6（云同步/认证/笔记） | `src/state/sync.ts`、`src/app/cloud-sync*.ts`（只读映射优先）、`src/app/adapters/cst-batch.ts`（新增 getter）、`src/app/note-sync.ts`（只读映射）、对应测试 | 既有 prefs 结构（先并存后迁移） |
| 集成（Lead） | `src/app/composition.ts`、`src/ui/scan-controller.ts`、`package.json`、`src/manifest.json`、`docs/release/**`、发布/安装 | 域内实现细节 |
| 文档（A7） | `docs/state/**`、`todolist/14-state-machines.md` 勾选 | 源码 |

**硬规则**

1. `src/state/types.ts`、`src/state/selectors.ts`（P0 产出）冻结前，A1–A6 只做纯函数与测试，不接线。
2. 共享文件（`composition.ts`、`scan-controller.ts`、`storage/service.ts`、`package.json`）只允许 Lead 改；域代理需要接线时在 `src/app/HANDOFF.md` 写接口请求，由 Lead 统一接。
3. 每个任务只勾有测试证据的项；失败/限制写清楚。
4. 仓库同时有另一会话在开发引文网络等模块：域代理开工前 `git status`，发现非本任务改动即停手并报告，不 `reset`/`checkout` 别人的文件。
5. 不升版本、不打包、不发布、不安装；P 阶段完成由 Lead 统一升版发布。

## P0 — 状态内核与只读快照（必须最先完成，单代理）

目标：不改变任何现有行为，只建立类型、存储、selector、文案与诊断。

- [ ] **P0-1 状态词表与类型**（`src/state/types.ts`）
  - `ContentPdfStatus = 'none'|'record_only'|'available'|'verified'|'mismatch'|'damaged'`
  - `CitationDirStatus = 'unknown'|'counting'|'fetching'|'paused'|'denied'|'exhausted'`
  - `OrderStatus = 'unknown'|'unconfirmed'|'confirmed'`
  - `ItemContentState`（version/revision/pdf/citations/order/updatedAt）、`StateEvent`（domain/from/to/reason/actor/at）
  - 纯类型，无 I/O；导出 `STATE_SCHEMA_VERSION`
- [ ] **P0-2 状态存储 + 迁移**（`src/state/store.ts`）
  - 每条目一条记录：`state.content.<lib>.<key>`；读取时若缺记录，从旧 `state.pdfIdentity.*` 推导初始状态（只读迁移，不删旧键）
  - 写入带 `revision` 乐观锁；事件日志有界（最近 50 条）
  - 单测：首次读空、旧记录迁移、revision 冲突、事件裁剪
- [ ] **P0-3 统一 selector**（`src/state/selectors.ts`）
  - `describeItem(state)` → `{badges,reason,nextActions,blocking}`；`describeCitation(state,'references'|'citations')`；`describePdf(state)`
  - 语义与现有 UI 文案一一对应（`*`=available 未核实、`+`=fetching/paused、🟨/🟩、损坏）
  - 单测：状态→文案/动作表驱动
- [ ] **P0-4 图例与文案常量**（`src/state/labels.ts`）
  - 统一徽标文案、空态/失败/待确认/不支持的区分；中文文案集中
- [ ] **P0-5 状态快照诊断**（`src/app/state-snapshot.ts`）
  - `snapshot(ref)` 返回完整状态+事件+派生 selector；只读，供调试与后续 Agent 工具复用
  - 单测：快照字段稳定、不含密钥/正文
- [ ] **P0-6 文档**（`docs/state/overview.md`）
  - 每个域一张 mermaid 状态图；词汇表；与旧字段的映射表
- [ ] **P0-7 回归**：`npx tsc -p tsconfig.json`、`tsconfig.test.json`、`npm run check:imports`；P0 新增测试全过；现有测试不回归（Lead 复跑集成）

**P0 交付物**：`src/state/{types,store,selectors,labels}.ts`、`src/app/state-snapshot.ts`、`docs/state/overview.md` + 测试。

## P1 — PDF 域与引文域显式化（P0 后并行）

### A1：PDF 域

- [ ] **P1-1 reducer**（`src/state/pdf.ts`）：事件 `pdf.detected / verified / mismatch / confirmed_match / split / deleted / damaged / article_selected / record_only`
- [ ] **P1-2 不变量与守卫**：verified 必须带 attachment；mismatch 与 verified 互斥；split 后清 verified/issue；damaged 需文件存在且非 PDF 头；正文附件必须属于该条目
- [ ] **P1-3 适配器事件化**：`pdf-identity.verifyItem`（多候选）、`pdf-verification.readPdfVerified`、`local-item-facts`（健康检查）只调用 reducer/事件，不新增第二份布尔
- [ ] **P1-4 迁移兼容**：旧 `state.pdfIdentity.*` 继续可读一个版本；新状态优先
- [ ] **P1-5 测试**：转移表驱动；多 PDF 选正文；损坏；待确认→确认/拆分/删除；`skipPdfIdentity` 分支；旧记录迁移
- [ ] **P1-6 文件**：`src/state/pdf.ts`、上述适配器、`tests/state/pdf*.test.ts`

### A2：引文域

- [ ] **P2-1 reducer**（`src/state/citation.ts`）：事件 `count_known / page_fetched / source_exhausted / source_paused / source_denied / budget_truncated / order_confirmed / manual_order_saved`
- [ ] **P2-2 状态推导**：由 `counts/coverage` 统一算 `pending` 与 `remaining`，删除 `citationGraphPending` 的重复实现（保留兼容封装）
- [ ] **P2-3 写入路径**：`resume.ts` 每个 checkpoint 发事件；排序确认/手动排序发事件
- [ ] **P2-4 测试**：count 未知→已知；分页中途停止；429/401；budget 截断；排序 🟨→🟩；断点续抓
- [ ] **P2-5 文件**：`src/state/citation.ts`、`src/modules/citations/**`、`tests/state/citation*.test.ts`

### A3：UI selector 接线（P1 两域完成后）

- [ ] **P3-1** 全文档位/徽标改读 `describeItem`；删除 ad-hoc 判断
- [ ] **P3-2** 引文 `+`、排序 🟨/🟩、PDF `*`/损坏 统一来自 selector
- [ ] **P3-3** 图例/提示/详情行文案统一
- [ ] **P3-4 测试**：同 fixture 下 UI 文案与 selector 一致；现有 scan-window 用例适配
- [ ] **P3-5 文件**：`src/ui/display.ts`、`src/ui/dom/scan-window.ts`、`src/app/item-tree-columns.ts`

### A7：一致性测试与文档（P1 期间可并行）

- [ ] **P4-1** 跨视图一致性测试：同一状态记录 → 补全行/条目列/快照三处一致
- [ ] **P4-2** 转移表测试模板 + 不变量属性测试
- [ ] **P4-3** 更新 `docs/state/overview.md` 状态图与示例

## P2 — 任务模型统一（P0 后；A1/A2 可并行）

- [ ] **P5-1 Task 类型**（`src/state/task.ts`）：`kind = download | pdf_confirm | enrich | ai | agent_job`；`status = queued | running | waiting_external | waiting_user | succeeded | failed | cancelled | expired`；`attempts/lease/expiresAt/events`
- [ ] **P5-2 确认队列迁移**：`pdf-confirmation-queue` 改为 Task 适配器（对外接口不变）
- [ ] **P5-3 右键下载迁移**：`native-fulltext-menu` 的闭包 `pending/queuedExternal/cancelled` 改为 Task + 轮询读状态；保持同一时刻 ≤3 外部名额
- [ ] **P5-4 per-item 串行执行器**（`src/app/item-lock.ts`）：替代 `active/resolvingPdf/pdfChecked` 布尔；下载/核对/拆分/AI 读取共用
- [ ] **P5-5 测试**：并发入口串行、任务过期清理、取消幂等、重复入队去重
- [ ] **P5-6 文件**：`src/state/task.ts`、`src/app/pdf-confirmation-queue.ts`、`src/app/adapters/native-fulltext-menu.ts`、`src/app/item-lock.ts`

## P3 — Agent 状态面与同步/认证（P1+P2 后）

- [ ] **P6-1 Agent 工具**（`src/app/agent/status-tools.ts`）：`get_item_status`、`explain_item`、`list_tasks`、`resume_task`、`cancel_task`
  - 返回 `{state,reasons,nextActions,budget,schemaVersion}`；只读优先，写操作带 `idempotencyKey`
- [ ] **P6-2 能力与 schema 版本**：工具描述列出状态枚举与动作；错误码复用 `ProviderError`
- [ ] **P6-3 同步/认证只读映射**：`SyncStatus`、`CstPhase/auth`、来源凭据、笔记镜像 → 统一只读状态
- [ ] **P6-4 文档**：Agent 状态字段说明 + 示例 JSON
- [ ] **P6-5 测试**：工具返回 schema 稳定；限制字段（remaining/resume）存在；只读不写

## 派发计划（波次）

| 波次 | 并行代理 | 任务 | 前置 | 交付 |
| --- | --- | --- | --- | --- |
| W0 | A0（1 个） | P0-1…P0-7 | 无 | 冻结 `src/state/types.ts` + selectors/store |
| W1 | A1、A2、A4a（任务类型）、A7 | P1-1…P2-5、P5-1、P4-1 模板 | W0 | 两个域 reducer + Task 类型 + 测试 |
| W2 | A3、A4b、A5a | P3-1…P3-5、P5-2/3/4、P6-1/2 草案 | W1 | UI 接线、任务适配、Agent 工具草案 |
| W3 | A5b、A6、A7 | P6-1…P6-5、同步/认证映射、一致性测试收口 | W2 | 全量状态面 + 文档 |
| W4 | Lead | 集成、全量相关测试、版本/打包/安装/发布 | W3 | 0.x 版本与 HANDOFF |

**集成点（Lead 做）**：`composition.ts` 注入 store/selector；`scan-controller.ts` 在 fillGaps 发事件；统一在 W2/W3 之间接线，避免域代理撞共享文件。

**每个代理的验收命令**

```bash
npx tsc -p tsconfig.json
npx tsc -p tsconfig.test.json
npm run check:imports
node --test dist-test/tests/state/<域>*.test.js
```

## 子代理启动用语（可直接复用）

> 在 D:\Coding\Zotero\zotero-paper-enricher 执行 todolist/14-state-machines.md 中的 <任务号>。先读 AGENTS.md、docs/ARCHITECTURE.md、docs/state/overview.md。只修改表内授权目录与自己的测试；不改 composition.ts、scan-controller.ts、package.json、版本与发布文件；不操作真实文库、不安装插件。若发现非本任务改动立即停止并报告。完成有证据的勾选项，更新本文件对应勾选与测试记录，未验证项保持未勾选并写明限制。

## 风险与回滚

- 旧 prefs 状态保留一个版本，双读新优先；回滚只需停用新 store 读取。
- 每个域 reducer 先以纯函数并入（UI 仍读旧字段），接线分两步：读新、写新，最后删旧。
- 一致性测试失败视为 blocker，不许用 UI 兜底。
