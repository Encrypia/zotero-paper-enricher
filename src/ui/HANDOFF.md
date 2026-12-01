# 统一界面与模块编排交接

状态：逻辑与状态机已实现并有自动化测试；DOM/XHTML 交互仅实现，尚未人工验收（见“未自动化”）。

## 2026-12-02：一批候选同时画在原始文献右上边（0.7.2）

- 需求：搜完一批（5 篇）候选后，五篇同时画在原始文献右上角，与边长 6 的六边形网格对齐。
- 改动：`dom/recommend-network.ts` 去掉「只画当前选中候选」的限制，整批候选同时渲染（右栏选择只负责高亮/详情）；`recommend-network.ts` 把候选槽位从「六边形外侧一行」改到六边形**右上边**——第 `maxRing` 圈 `q=maxRing`、`r=-maxRing…0`；一批 5 篇时占 `r=-5…-1`，库内补位让出这 5 格，整屏仍是 91 格（5 候选 + 86 库内条目）。`PositionedNode` 增加 `q`/`r` 便于断言网格对齐。
- 上限：右上边容量 = 边长（6），图上最多画 6 篇候选，其余仍在右栏列表。
- 测试：`recommend-network.test.ts` 15/15（更新密集网状断言 + 新增「五篇同画右上边、q=5、r 连续、整屏 91 格」）。

## 2026-12-02：修复引文网络底边节点名称被裁掉（0.7.1）

- 现象：推荐窗口引文网络（蜂窝图）最外圈、尤其底边节点的名称标签被容器裁掉。
- 根因：`#citation-network` 是 `overflow:hidden`，`layoutRecommendationNetwork` 只用节点半径计算画布高度与垂直居中，没有为节点下方标签预留空间。
- 修法：`src/ui/recommend-network.ts` 新增 `NETWORK_LABEL_OFFSET`/`NETWORK_LABEL_SPACE`；`fits()` 高度判断加入标签空间；垂直居中改为按「含标签的视觉包围盒」居中。`src/ui/dom/recommend-network.ts` 的标签基线改用共享常量。
- 回归：`tests/ui/recommend-network.test.ts` 新增「91 格填满 + 260/360/600 三种高度下标签不越界」，15/15 通过；ui 306/308（2 项既有 xhtml 失败）。

## 2026-12-02：补全窗口 `preview` 并入 `paused + awaiting_confirmation`

- `ScanPhase` 删除 `'preview'`：预览就是“暂停、等用户确认执行”，统一为 `phase='paused'` + `pauseReason='awaiting_confirmation'`（v1.7.0 新增的可续跑原因），与“引文限流暂停”（`pauseReason='rate_limited'`）共用相位、用原因区分。
- 变更点：
  - `local_loaded` / `scan_succeeded` / `retry_prepared` 都落到 `paused + awaiting_confirmation`；
  - `ACTION_PHASES`：`run_started` 只允许从 `paused` 开始，具体是否可执行由 `capabilities().canRun` 判断（`pauseReason` 必须是 `awaiting_confirmation` 且有写入计划）——限流暂停不能直接执行旧计划；
  - `reference_sort_finished` 增加 `pauseReason` 字段，排序/编辑结束后连同原因一起恢复相位（避免出现“paused 但没有原因”）；
  - `statusLine`：等确认时留空（按钮说明下一步），限流暂停仍显示原因文案；
  - 状态机文档与 `ACTION_PHASES` 漂移测试已同步重新生成。
- 测试：`tests/ui/scan-state.test.ts`、`scan-flow.test.ts` 的预览断言改为 `paused + awaiting_confirmation`；扫描窗口相关 5 个测试文件 81/81 通过。
- 兼容性：仓库内已无按 `phase === 'preview'` 的分支；如外部代码仍判断该值需改为 `phase === 'paused' && pauseReason === 'awaiting_confirmation'`。

## 2026-12-02：重试入口与 AI/推荐相位并入 canonical 词汇

- **补全窗口新增「重试未完成」按钮**：`src/ui/content/scan.xhtml` 增加 `btn-retry`；`dom/scan-window.ts` 按 `canRetry(state)` 控制禁用，点击调用 `controller.retry()`（只重试上次失败/未完成/引文待续的条目）。此前 `retry()` 只有 API、界面无入口。
  - 测试：`tests/ui/scan-window.test.ts` 新增「有失败项时按钮可用并调用 retry；刚打开窗口时禁用」；`scan-route-display.test.ts` 与 `scan-window.test.ts` 的假 DOM id 列表补 `btn-retry`。
- **AI/推荐窗口展示相位并入 canonical 词汇**：窗口保留 `previewing`/`ready` 这类展示子态（它们决定渲染，不适合塞进 canonical），但新增派生视图：
  - `AI_PHASE_LIFECYCLE` + `aiLifecycleSnapshot()`：`previewing→running`、`ready→paused + awaiting_confirmation`（可继续）、`completed→done+success`、`failed/cancelled→stopped`。
  - `RECOMMEND_PHASE_LIFECYCLE` + `recommendLifecycleSnapshot()`：`ready→done+success`（本批完成，`hasMore` 单独表达）、`failed/cancelled→stopped`。
  - 契约 `StopReason` 新增 `awaiting_confirmation`（可继续），用于“等用户确认”而不是失败。
- 验证：`tests/ui/ai-recommend.test.ts` 新增 3 项映射/快照用例；`tests/ui/scan-window.test.ts` 全量通过；ui 290/292（2 项既有 xhtml 脚本位置失败）。

## 2026-12-01：机构下载相位并入 canonical 词汇（契约 v1.7.0）

- `src/ui/cst-access.ts`：`CstPhase` 不再是独立词表，改为 `contracts/state.ts` 的 canonical 相位子集——`CST_PHASES = ['idle','running','paused','stopped','done'] as const satisfies readonly LifecyclePhase[]`。
- `src/app/adapters/cst-batch.ts` 的 `emit` 同步改值：`scanning → running`（“正在读取收藏夹”由 `message` 说明）、`completed → done`；`idle`/`running`/`paused`/`stopped` 不变。
- 界面消费面：`CstProgress.phase` 在 `src/ui` 内没有分支判断（设置窗口只读 `message`），因此没有额外 UI 改动；受影响的是 `tests/integration/cst-access.test.ts` 里“完成”断言由 `completed` 改为 `done`。
- 旧值兼容：如其它代码仍按 `scanning`/`completed` 判断 `phase`，现在会失效——仓库内已全部核对（仅上述测试）。

## 2026-12-01：隐式状态机治理 P5（界面状态与取消语义）

背景与全景见 [docs/implicit-state-machines-review.md](../../docs/implicit-state-machines-review.md) 第 6.5、7.1 节。本批只改界面层的状态语义与守卫，不动数据流与网络逻辑。

### 新增/导出（`src/ui/scan-state.ts`）

- `capabilities(state)`：**唯一**的“当前能做什么”判断，返回 `busy/canScan/canFill/canRun/canCancel/canRetry/canPreviewAgain/pauseReason/canResume/blockedReason`。`canScan()` 等旧函数保留为它的薄包装，DOM 不再各自组合相位条件。
- `ScanPhase` 新增 `'paused'`；`ScanWindowState` 新增 `pauseReason: StopReason | null`。
- `ACTION_PHASES` 守卫表：每个动作声明允许的相位，`reduceScan` 入口统一校验；各 case 内不再各自写 `if (busy) return state`。未列出的动作（`message`、`item_updated`、`fields_active`）不受相位限制。
- `canRetry()` 现在把 `summary.citationsPending > 0` 也算作可重试：引文断点未抓完时不再没有入口。

### 行为变更（集成方需注意）

| 位置 | 变更 | 原因 |
| --- | --- | --- |
| 扫描取消 | 相位由 `idle` 改为 `cancelled` | 与运行取消一致；`idle` 只表示“尚未开始/选项已作废”，且旧文案会显示“正在读取本地状态…”而实际上没有任何任务在跑 |
| 引文来源全部暂停 | 由 `failed` 改为 `paused` + `pauseReason='rate_limited'` | 限流不是失败；`canResume=true`，用户可直接再次补全 |
| 参考排序/编辑入口 | 由内联相位数组改为 `capabilities(state).busy` | 修掉 `cancelling` 时按钮反而解禁的问题 |
| 状态行 idle 文案 | 不再固定显示“正在读取本地状态…” | 改为“最近一条提示或空”，避免取消/改选项后谎报加载 |
| `scan-controller.cancel()` | 新增 15 秒看门狗（`cancelWatchdogMs` 可注入） | 任一 `await` 不响应 abort 时，界面不再永久停在 `cancelling`（取消按钮禁用 → 死锁） |
| AI 生成结束 | 清空 `preview` 与 `confirmedAt` | 防止旧确认被下一次 `run()` 复用；现在没有预览/确认就拒绝发送 |
| AI 全部已有简记 | 相位 `completed`（原 `failed`） | “无事可做”不是失败；只有“需要生成但无材料”仍为 `failed`，并提示先补全摘要或勾选全文 |
| 推荐取消 | 新增 15 秒看门狗（`cancelWatchdogMs` 可注入） | 推荐服务不响应 abort 时不再永久停在 `running` |
| 推荐导入 | 同一候选并发导入直接忽略 | 两次点击/两个窗口不会重复建条目 |

### 验证结果（本机，Node v24.22.1 / TypeScript 7.0.2）

| 命令 | 结果 |
| --- | --- |
| `npm run typecheck` | 通过（exit 0） |
| `node --test "dist-test/tests/ui/*.test.js"` | 288 tests / 286 pass / 2 fail |
| `node --test "dist-test/tests/core/*.test.js"` | 112 / 111 pass / 1 fail |
| `node --test "dist-test/tests/agent/*.test.js"` | 163 / 163 pass |
| `node --test "dist-test/tests/integration/*.test.js"` | 486 / 481 pass / 5 fail |

失败项均为既有问题（已用 `git stash` 基线复跑确认）：2 个 xhtml `<script>` 位置断言、1 个 `contracts-v120` 默认权限断言、5 个 PDF/出版社策略集成夹具。本次新增 `tests/ui/scan-state.test.ts`（守卫/能力/状态行）与 `scan-flow`、`ai-recommend` 中的看门狗、确认作废、无操作完成态用例。

### 已知限制

- 云同步、笔记镜像、机构下载的单飞/取消仍未迁移（属 P3）。
- 扫描窗口的 `retry()` 仍无界面按钮（只在 API 层可用），本次未新增入口。
- DOM/XHTML 仍按“人工验收项”处理，未做真实 Zotero 窗口验收。

## 2026-11-09：0.3.158 中文期刊/学位论文在扫描窗口的显示与机构检索按钮

- `ScannedItem` 增加 `route`/`routeHint`/`cnSearch`（`ScanItemRoute` 是 ui 侧同形联合类型，
  不反向依赖 `src/app`）。`blankItem` 给默认空值，`scan-controller` 的两处行合并都保留这三个字段，
  否则重新扫描会把说明和按钮冲掉。
- 题名下用现成的 `.cell-hint` 显示 `routeHint`（中文期刊/学位论文为什么不用海外库），不需要新样式。
- PDF 菜单（点全文单元格）在「导入已下载 PDF」之后追加 `cnSearch` 按钮，点击交给 `openExternal`；
  地址已由 app 层按学校代理模板包装，界面不拼 URL。
- 学位论文不再进入 `unsupportedReason` 分支；其他条目类型的说明改为「只处理期刊论文与学位论文」。
- 验证：`tests/ui/scan-route-display.test.ts` 2/2；`tests/ui/scan-window.test.ts` 等既有用例不受影响。

## 2026-11-09：0.3.156 进度行内联显示「已导入/总数」

- 症状：引用抓取时进度只显示「题目—文献」，看不到 `112/1124`。
- 原因：0.3.152 把数字放进了进度的**第二行**，而 `renderProgressItemLog()` 只渲染第一行，
  第二行进 tooltip —— 数字在，但要悬停才看得见。
- 修复：`renderProgressItemLog(doc, bodyId, key, label, suffix)` 新增 `suffix`，追加在字段后
  （`—文献（112/1124）`）；`scan-window.ts` 新增 `progressCountSuffix()` 从第二行取
  `已保存 X/Y`（总数未知时取「X 条」）。被引、文献两列共用这条路径。
- 验证：`scan-window` 44/44（新增逐帧断言可见文字含 `（112/1124）`、tooltip 保留说明），
  `progress-log` 补充 suffix 断言；相关 UI 94/94；全量 1516/1522（6 条基线既有失败）。

## 2026-11-09：0.3.154 期刊、分区、IF 共用一个勾选框

- `scan.xhtml`：三列共用 `field-journalName` 一个勾选框（表头「期刊」），另外两列表头改纯文字 +
  tooltip「跟随「期刊」开关」。界面层统一开关，控制器仍按列保存状态。
- `ui/dom/scan-window.ts`：`fieldInputs` 改成 `{ column, input, toggles }`，共用项 `toggles` 为三列；
  切换时**先记住目标值再循环**，否则第一次 toggle 触发的重画会改写 `input.checked`，把后两列设反。
- `ui/types.ts`：新增 `JOURNAL_METRIC_COLUMNS` 与 `journalMetricColumnsEnabled()`。
- 数据来源不变：`scanMetrics` 先用期刊键（ISSN → ISSN-L → 刊名）查本地期刊目录，命中就不联网，
  三个开关合并后「识别到期刊即带出分区与 IF」成为默认路径。
- 验证：`scan-window` 43/43（新增共用开关与「期刊列表命中不联网」两条），全量 1511/1517（6 条基线既有失败）。

## 2026-11-09：0.3.151 修正 0.3.148 的判断

- 真原因不是「`*` 变了」，而是**已核实的全文被重新加上 `*` 再删除**：`update()` 与行末本地重读都用
  `{ ...incoming, … }` / `{ ...row, ...fresh }` 合并，而 `scanItems` / `scanLocalItems` 不产出
  `pdfVerified` / `pdfIssue`，展开会把它们冲成 undefined，`*` 于是冒出来，收尾的 `readPdfVerified()`
  再把它置回 true。两处合并现在都显式保留这两个字段（`newlyCreated` 同理）。
- `+` 与 `*` 分开处理：判等时只忽略 `*`（PDF 核实标记），`+` 参与比较 —— 所以「引文补齐、`+` 消失」
  重新标绿（`37+ → 37`），而 `12 页* → 12 页` 不标。
- 测试基建：`FakeElement.textContent` 改为与真实 DOM 一致（自身文本 + 子节点文本；
  赋值替换子节点），否则绿色标记在测试里根本测不出来（0.3.148 那条「不标绿」用例是空断言）。
  同时调整两处依赖旧行为的断言，并让 `buttonByText()` 容忍按钮上的状态图标后缀。
- 验证：`scan-window` 41/41（新增「补全途中不冒出 `*`」「`+` 消失标绿」两条），全量 1495/1501（6 条基线既有失败）。

## 2026-11-09：0.3.150 国家改成可搜索输入框

- 0.3.145 的原生 `<select>` 在 Zotero 里点不动；换成「输入框 + 候选列表」：
  输入中文名/英文名/两位代码即时筛选（`德` → 德国（DE）），`↑↓` 移动、`Enter` 选中、`Esc` 取消，
  鼠标点选亦可；选中后输入框留下规范写法，`显示名称` 列同步。
- 失焦自动归一化：能对上国家就存代码，否则把文字当自定义名称保存（自定义国家仍可再改）。
- `ui/country-options.ts` 新增 `searchCountries()`（中文/英文/代码三路匹配、去重）与
  `resolveCountryText()`；`content/affiliation-list.xhtml` 增加 `.country-cell/.country-suggest/.country-option` 样式。
- 机构列表的国家列同样可搜索。
- 验证：`affiliation-list` 7/7（重写），相关 50 项全通过；全量 1493/1499（6 条基线既有失败）。

## 2026-11-09：0.3.148 只有状态标记变化时不再标绿

- 症状：没勾选全文，全文档位却标绿，内容没变。
- 原因：标绿用「本轮开始时的单元格文字 vs 现在」逐字比较；全文档的 `*` 是「PDF 未核实」标记，
  补全里的 PDF 身份核对（与是否勾全文无关，核对通过才允许读 PDF）完成后 `*` 消失，
  `12 页* → 12 页` 被判成"变了"。
- 修复：比较前先用 `clean()` 抹掉 `+`/`*` 再判等（`present()` 早就在用同一份 clean）。
  真实变化（`无 → 12 页`、`12 页 → 20 页`）照旧标绿；PDF 核对逻辑未改。
- 验证：`scan-window` 39/39（新增「未勾全文时仅核对状态变化不标绿」，同时断言核对仍执行一次），
  全量 1486/1492（6 条基线既有失败）。

## 2026-11-09：0.3.146 带「+」的条目不再静默跳过

- 核对结论：三种产生 `+` 的情况（摘要 pending、图里有续抓游标、分区缺体系）在补全里**本来就会继续抓**，
  已用 3 条用例钉住。
- 真正的「看起来被跳过」来自 `pausedCitationDirections`：某方向被限流后，同批每篇的这个方向被
  `continue` 静默跳过，不抓也不提示。现在会在该行写「引文来源本轮被限流，这篇的「+」没有补齐；
  稍后再点补全会从断点继续」，其余方向照常执行。
- 参考文献有序但未确认、又缺本地 PDF 时，排序列也改为写明原因而不是无声 `continue`。
- `RunSummary` 新增 `citationsPending`；完成文案显示「引文待续抓 P 篇（+）」，
  且「只落断点」的写入不再计入「跳过」（`summarize` 里从 skipped 中减去）。
- 验证：`citation-resume` 10/10（新增 4 条），相关 4 个测试文件 67/67，全量 1481/1487（6 条基线既有失败）。

## 2026-11-04：0.3.145 国家列表改成下拉，自定义国家可再修改

- 新增 `ui/country-options.ts`：75 个常见国家代码 + `Intl.DisplayNames` 生成 `中文名（代码）`，
  导出 `commonCountryOptions` / `countryRowValue` / `CUSTOM_COUNTRY_SELECTION` / `isCommonCountryCode`。
  只在界面层维护代码表，不新增契约，也不从 ui 反向依赖 modules。
- `ui/dom/affiliation-list.ts`：国家单元格由纯文本框换成「下拉 + 可选名称输入框」。
  重新打开时自定义名称自动选中「自定义…」并回填，因此**用户新建的国家随时可改**，也能一键换成标准国家；
  历史数据里的非常见代码补一个「其他代码：XX」选项，不会被吞掉；`显示名称` 列保持只读并重新计算。
  机构列表的国家列同样使用下拉。
- `content/affiliation-list.xhtml`：补 `td select` 样式；脚本从 `<head>` 移到 `</body>` 之前
  （仓库既有检查一直把这条算作失败项）。
- 验证：`affiliation-list` 6/6，`manual-affiliation-list` 4/4（新增自定义名→标准代码→再改名用例），
  全量 1477/1483（6 条为基线既有失败，已在发布说明中列出基线比对结果）。

## 2026-11-03：0.3.131 AI 总结进度读数与布局

- 「第 393/308 篇」：分子取自 `state.items` 的下标（窗口全部条目，含不支持与已完成的），
  分母却是 `progress.total`（本次要处理篇数）。分子改为同一套进度
  `min(completed + 1, total)`，分子恒在 1..total；非运行状态不再显示该读数。
- `content/ai.xhtml`：`#progress-meter` / `#progress` / `#progress-log` 移出工具栏，
  包进新的 `.progress-row`（独占一行，与当前条目标题同行）。进度条固定 180px，
  标题占剩余宽度并省略，最宽 `calc(100% - 7em)` 保证「—简记」可见。
- 验证：`ai-recommend` 26/26；新增的进度用例先在修复前代码上跑过并失败（打印「第 3/2 篇」），
  确认能抓住该 bug。全量 1440/1445（5 条为基线既有失败）。

## 2026-11-03：0.3.127 AI 总结的材料按篇统计

- 症状：AI 总结点预览报「材料 348152 字符超过用量上限 200000，已取消发送预览」。
- 根因：生成本来就是逐篇的（`run()` 每篇分别 `notes.buildNote` / `keywords.buildIndex`），
  但 `previewMaterials()` 把全部文献材料拼在一起，用**合计**字符数比上限，也把合计交给
  `ai.previewMaterials()` 做预算核对，于是几百篇必然超限、一篇都发不出去。
- 修复：新增 `materialInputsFor(entry)` 只组装一篇（标题+摘要，可选全文）；
  闸门与预算核对都用**单篇最大**那篇；提示改成「N 篇，逐篇单独发送；单篇最多 X，合计 Y」；
  单篇超限时指出具体篇名；只看真正要处理的行（`needsNote || needsKeywords`）。
  `startSummary(useFulltext)` 的用量显示同样改成单篇最大值。
- 设置项「单批材料字符上限」改名为「单篇材料字符上限」，说明写明多篇不相加。
- 验证：`ai-recommend` 24/24（新增「合计超限但单篇不超时照常预览」「单篇超限指出是哪一篇」），
  `settings` 17/17，全量 1424/1429（5 条为基线既有失败）。

## 2026-11-03：0.3.126 摘要与参考文献排序改成点格子

- 去掉「粘贴」按钮与「排序」按钮：摘要列、参考文献排序列改为整格可点（`cell-clickable`，
  悬停底色、可 Tab 聚焦、回车/空格也能开），点格子不再冒泡成展开详情行。
- 摘要：有摘要时输入框带出库里原文直接改；没有时是粘贴新内容。并发保护在 `manualAbstract`：
  用 `expectedCurrentValue`（打开编辑区时的摘要）与回读值比较，一致才写，不一致只刷新并提示
  「摘要已在别处改动」。`validateManualAbstract(text, hasExisting)` 的第二个参数已删除。
- 参考文献排序：`✓` 已确认也能再点开调整；只有数量为 0（`—`）时不可点。补全/扫描/停止中
  点它会提示「请先停止当前任务再排序」。
- 验证：`scan-window` + `scan-flow` 49/49；全量 1422/1427（5 条失败为基线既有问题）。

## 2026-10-28：0.3.108 同刊指标只查一次

- 指标类列（Top / 分区 / IF）原来按列分别抓取：Top 列只请求 `cas_major`，分区列再请求三个体系，
  同一期刊因此重复请求。`scan-controller` 现在每篇文献先用一份「所有已启用指标列」的字段集合
  抓一次（`metricsOnly`），其余指标列命中已抓到的值直接跳过。
- 新增运行内指标副本（`metricsSeenThisRun`，按期刊键）：第二篇同刊文献先查它再查期刊目录，
  不再依赖后台异步落盘何时可见；`scan()` 与 `fillGaps()` 都通过 `journalCacheForRun` 使用。
- `ui/scan.ts` 的指标缓存短路放在 Top 补查询判断之前：所选体系都已缓存时不再为 Top 多查一次。
- 测试跟随 0.3.100 的标记规则与窗口改名：`123*+`（未排序 + 未抓完）、「引文网络发现」。
- 验证：`journal-cache-flow`（4/4）、`labels`、`scan-columns`、`scan-window`、`citation-resume`
  全部通过；全量 1339/1339。

## 2026-10-27：0.3.97 补全中可打开粘贴栏、摘要不再提示「未找到」、顶部不再重复进度、已补全的条目直接跳过

- **补全中打不开「粘贴」**：补全会频繁重画列表，按钮在鼠标按下与抬起之间被替换时 `click`
  落不到按钮上。改为 `mousedown` 也触发打开（`click` 保留给键盘）；同时在手动摘要输入框
  获得焦点期间挂起重画（`pendingRender`），失焦后补一次，输入框不再被替换。
- **「未找到原文摘要：…」不再显示**：`fieldMessageFor('abstract', …)` 过滤这一类说明；
  摘要列已经显示「无」并有粘贴入口，真正的失败原因照旧显示。
- **顶部与进度条重复**：`statusLine()` 在 `running` 返回空（数字与当前条目由 `#progress` 显示），
  `cancelling` 只显示「正在停止…」；`scanning` 也不再重复 `completed/total`。
- **已补全的条目不再逐条重跑**：`fillGaps()` 先看列表里已载入的行，`missingInformation` 为空就
  直接跳过（计入汇总的「跳过」而不是「未执行」）；`summarize()` 增加 `alreadyComplete` 参数。
- 验证：`tests/ui/citation-resume.test.ts`（老记录不再算待补全 + 跳过计数 + 状态行）、
  `tests/ui/scan-window.test.ts`（补全中按 mousedown 打开粘贴栏、摘要提示过滤），全量 1271/1271。

## 2026-10-27：0.3.96 分区/被引列去掉文字提示，未查完用 `+` 表示

- 用户要求这两列不再出现过程性文字，只用数字后缀表示状态：
  `renderCitationCountCell(count, kind, pending)` 在 `pending` 时输出 `12+` / `0+` / `无+`，
  `renderQuartileCell(metrics, state, template, pending)` 在 `pending` 时输出 `Q1+` / `—+`，
  悬停 `hint` 说明「还有未抓完的部分，下次补全会继续」。
- `scan-window` 新增 `quartilePending`（`missingJournalSystems(metrics, ['jcr_quartile','cas_major','cas_minor'])`），
  并按列决定是否渲染 `cell-message`：分区、被引、参考文献传 `quiet=true`，IF 与其它列保持原样。
- 停止按钮：`scan-controller.cancel()` 改为先 `abort()` 再派发 `cancelling` 与 `fields_active: []`，
  「补全中…」立刻消失（HTTP 层的真正中止见 app handoff）。
- 验证：`tests/ui/scan-columns.test.ts`（未查完加 `+`、分区缺体系加 `+`）、
  `tests/ui/scan-window.test.ts`（取消立刻清标记、分区与被引列不显示文字提示），全量 1266/1266。

## 2026-10-27：0.3.92 打开 Top 名单不自动导入；期刊信息可加入/移出 Top

- 「Top 期刊名单」窗口不再自动导入内置名单（`importDefaultTopList` 与其标记已删除）；名单为空时
  状态行提示手动路径（选内置名单 → 一键加入名单，或批量编辑）。
- 「期刊信息」窗口操作列新增「加入 Top / 移出 Top」（依据该刊当前是否在名单里切换文案），
  与「删除」并列；按钮在更新期间禁用。
- 端到端测试：`tests/integration/top-list-save.test.ts`（保存名单→写期刊信息）与
  `tests/integration/journal-top-toggle.test.ts`（列表内切换 Top）。

## 2026-10-27：0.3.91 「Top 期刊名单」保存时把期刊写进期刊信息

- 保存按钮的结果文案改为报告两件事：`新加入期刊信息 N 个` 与 `更新 M 个期刊的 Top 标识`
  （都没有时显示「期刊信息无变化」），不再只说「更新了 M 个」。
- 窗口级端到端测试 `tests/integration/top-list-save.test.ts`：点真实窗口脚本的「保存名单」后，
  名单里的期刊出现在 `journalCatalog.list()`（带 TOP、无 IF/分区），重复保存不重复添加，
  从名单移除记录保留但 TOP 清除，全程不联网。

## 2026-10-27：0.3.89 补全不再提示「断点与引文关系已保存」

- 断点续抓时，`writeCitationGraph` 常被判为「未变化」（`skipped`），但实际内容已更新；
  `scan-controller` 原本把它升级成 `written` 并附原因「断点与引文关系已保存」，于是这一行
  的「被引 / 参考文献」列下面每次补全都会多出一句与用户无关的提示。现在**保留计入已写入的
  语义、去掉提示文案**（`reason: null`）。真正的异常（计数已保存但关系未更新、来源暂停）照旧显示。
- 验证：`tests/ui/scan-metadata.test.ts` 新增「断点续抓写入被判未变化时不再提示」；
  本模块相关 42 个用例通过（scan-flow / scan-window / scan-metadata / journal-maintenance）。

## 2026-10-25：0.3.46 用户 Bug 列表

- 修复 Top 名单 XHTML 裸 hidden；普通点击在原行换行展开标题，手动摘要入口独立保留。
- 补全按篇查询/写入/读取本地/更新行，列表与展开状态保留，当前行显示补全中，原生进度条按篇更新，停止后不再处理后续项。
- AI 窗口新增 `startSummary(useFulltext?)` 一键流程，默认仅摘要；显式全文才延迟读取本地 PDF，提示额外 token 和前 20 页范围。移除用户可见的材料预览、确认和批量按钮，内部保留预算与服务确认契约。结果逐篇回填且不覆盖已有简记。
- `npm test` 1027/1027，定向 UI+AI+凭据测试 199/199，typecheck/imports 通过；8 份源/打包 XHTML 均通过真正 XML 解析。DOM 为 fake DOM 自动化证据，未做 GUI 或目视验收。
- 必要 app/AI/版本文件由本对话用户授权跨模块修改；完整行为、API 参数、真实远端连接结果和安装状态见 [0.3.46 发布交接](../../docs/release/0.3.46.md)。

## 2026-10-24 追加（0.3.10 – 0.3.14）

- 补全窗口新增 7 个展示列：`Top`、`国家`、`机构`、`期刊分区`、`IF`、`简记`、`标签`。
  数据来自 `ScannedItem.stored`（扫描阶段只读 `storage.affiliations` / `readNotes` /
  `keywords.readItemIndex` / `storage.metrics`），任一读取失败都降级为空，不影响补全。
  Top/分区/IF 优先用本次抓取的指标，未抓取时退回已保存的指标记录。
  新增纯函数 `renderCountryCell()`、`renderInstitutionCell()`、`renderQuartileCell()`、
  `renderNoteCell()`、`renderKeywordsCell()`，并有 `tests/ui/scan-columns.test.ts` 覆盖。
- 范围文案改为显示收藏夹**名称**：`ScopeSelection` 增加可选的 `collectionLabel`
  （唯一起作用的字段，缺省退回 `collectionKey`），由 `app/ui.ts` 用
  `ZoteroPane.getSelectedCollection().name` 注入，`describeScope()` 优先使用它。
- 各窗口（scan/ai/recommend/agent/settings）字体改为 `font:message-box`，标题与提示字号
  改为 `em`，与 Zotero 内置界面一致，不再写死 `14px system-ui`。
- 0.3.11：表格单元格只显示数值本身，`CellView.hint` 改放 `title`/`aria-label`，不再在行内
  另起一行小字；`titleCell()` 的年份/期刊也改为提示文本。
- 0.3.11：AI 总结窗口与补全窗口一致——列表显示每篇的**已有简记与标签**，默认只勾选
  「缺简记或缺标签」的条目，执行时也只补齐缺口（已有简记/关键词不覆盖，给出说明）。
  `AiWindowItem` 增加 `hasNote` / `noteSnippet` / `keywords` / `needsNote` / `needsKeywords`，
  由 `app/windows/ai.ts` 在开窗前只读补齐。
- 0.3.14：设置面板的供应商排序改为白底词条（chip）+ 序号徽标；AI 区新增「服务商」下拉
  （`src/ui/ai-providers.ts`），选中后自动填 `baseUrl`，保存时同时写入 `providerId`；
  旧配置的 `providerId` 为 `custom` 时会按地址反推显示。
- 0.3.15：模型改为下拉 + 「获取模型列表」（`SettingsWindowOptions.listModels`，由
  `app/ai-models.ts` 提供），预设不再带默认模型名；取不到时可切「自定义…」手填。
- 0.3.16：供应商排序改成样式管理器式的列表（白底容器 + 行分隔 + 序号 1/2/3 + 右侧按钮）；
  补全列表去掉「期刊指标」，新增「被引 / 参考文献」计数列，机构列只显示数量。
- 0.3.19：排序列表更紧凑（行距 1.7、无竖向 padding），复选框移到行首，
  上移/下移改为 18×18 的 `↑`/`↓` 图标按钮（`iconButton()`）。
- 0.3.20：AI 区块顺序为 服务商 → 接口地址 → API Key → 模型 → 超时；
  `SettingsWindowOptions` 增加 `saveCredential` / `clearCredential` /
  `checkCredential` / `applyAiConfig`，密钥写系统凭据库、prefs 只留引用。
- 0.3.21：移除「期刊别名表」，改为 `openJournalsWindow` 按钮；新增 `journals` 窗口
  （`src/ui/dom/journals-window.ts`）与 `src/ui/journal-catalog.ts` 聚合逻辑。
- 0.3.23：偏好/AI 区块改为持久 DOM（`createPersistentSections()`），模型改为单文本框 +
  `datalist`；数字项回车保存；新增 `topJournals` 窗口（`parseTopJournalList()`）。

## 导出接口与契约版本

公共契约版本：`1.1.0`（`src/contracts/version.ts`），未修改任何契约、core、app、modules 文件。
本模块只 import `src/contracts` 与 `src/core`，不导入其他模块实现，不直接联网、不直接写库。

### 纯逻辑入口（`src/ui/index.ts`）

| 领域 | 导出 |
| --- | --- |
| 范围与字段 | `ScopeSelection`、`createScopeSelection()`、`validateScope()`、`scopeToJobScope()`、`describeScope()`、`SCAN_FIELDS`、`createFieldSelection()`、`selectedFields()` |
| 三态显示 | `renderCountCell()`、`renderAbstractCell()`、`renderFulltextCell()`、`renderCitationsCell()`、`renderMetricsCell()`、`renderImpactFactorCell()`、`renderTopCell()`、`renderTopFromMetrics()`、`previewMetricTemplate()`、`formatFetchedAt()`、`renderProvenance()`、`describeWriteStatus()`、`describeImportStatus()`、`renderCoverage()`、`truncate()` |
| 文案与脱敏 | `sanitizeForUser()`、`describeError()`、`describeStatus()`、`errorMessage()`、`warningMessage()`、`UI_TEXT` |
| 扫描 | `scanItems()`（只读）、`ScannedItem`、`FieldState` |
| 写入预览 | `planWrites()`、`describePlanForItem()`、`WritePlan`、`PlannedWrite`、`SkippedWrite` |
| 补全状态机 | `createScanState()`、`reduceScan()`、`canScan()`、`canRun()`、`canCancel()`、`canRetry()`、`statusLine()`、`planForState()`、`createScanController()` |
| 设置窗口 | `createSettingsController()`、`createMemoryPreferenceStore()`、`maskCredentialRef()`、`looksLikeSecret()`、`validateAiConfigPatch()`、`validatePreferencesPatch()`、`buildDefaultModuleSettings()`、`DEFAULT_MODULE_FIELDS`、`DEFAULT_UI_PREFERENCES`、`buildStatusLine()` |
| AI 窗口 | `createAiController()`、`createNewTermContainer()`、`addNewTerm()`、`describeTagPlan()` |
| 推荐窗口 | `createRecommendController()`、`buildRecommendationRequest()`、`classifyCandidate()`、`describeCandidateStatus()`、`formatReason()`、`describeImportPlan()` |
| 材料与哈希 | `buildMaterial()`、`collectMaterial()`、`materialHashOf()`、`sha256Hex()` |
| 条目卡片（无原生侧栏） | `buildItemCard()`、`ItemCardModel` |
| 事件订阅 | `bindJobEvents()`、`reduceJobEvent()`、`createJobProgressModel()` |

### 菜单与设置描述符（`src/ui/contributions.ts`）

菜单（**文献右键与收藏夹右键都提供三项**，注册由 12 完成）：

| id | 文案 | 窗口 | 上下文 |
| --- | --- | --- | --- |
| `pe-scan-menu` | 条目信息补全 | `scan` | `item`、`collection` |
| `pe-ai-menu` | AI总结 | `ai` | `item`、`collection` |
| `pe-recommend-menu` | 推荐相关文献 | `recommend` | `item`、`collection` |
| `pe-settings-menu` | 论文补全设置（工具菜单） | `settings` | — |

- 三个主入口名称由用户指定（条目信息补全 / AI总结 / 推荐相关文献），`tests/ui/labels.test.ts` 钉住，不得随意改动；窗口标题与之保持一致，菜单项不带省略号。

- `menuItemsFor('item' | 'collection')` 返回排序后的菜单项。
- `WINDOW_DESCRIPTORS`：`scan`/`ai`/`recommend`/`settings` 的 id、标题、建议内容路径（`content/*.xhtml`）、建议脚本路径、尺寸。
- `SETTINGS_SECTIONS`：5 个模块区块（摘要/全文/引文/指标/机构）+ Top 名单、别名表、新词容器容量、推荐批次、AI 配置、用量上限。

### DOM 绑定（不在自动化测试中执行）

`src/ui/dom/`：`dom-types.ts`（最小 DOM 类型）、`shared.ts`、`scan-window.ts`、`ai-window.ts`、`recommend-window.ts`、`settings-window.ts`。
对应 XHTML：`src/ui/content/{scan,ai,recommend,settings}.xhtml`，元素 id 与脚本一一对应。
窗口脚本入口建议：

```ts
import { mountScanWindow } from '…/ui/dom/scan-window.js';
mountScanWindow({ controller: createScanController({ services }), resolveTitle });
```

## 配置与依赖

- 无新增依赖；未安装任何包。
- TypeScript ESM，相对导入带 `.js`；未使用 enum/namespace/参数属性。
- 界面偏好（Top 名单、别名表、新词容量、推荐批次、AI 配置、用量上限、写标签开关）通过本模块定义的 `UiPreferenceStore` 适配器保存；生产实现建议放 Zotero prefs，由 12 提供。契约 `SettingsStore` 只承载模块→字段→途径。
- 密钥：只保存 `credentialRef`，界面显示 `已配置（引用 …abcd）`；拒绝形如 `sk-…` 或 32 位以上的密钥本体写入配置。
- 未把任何密钥、全文或真实文库数据写入代码、测试或日志。

## 验证结果

环境：Windows，`$env:PATH="E:\nodejs;$env:PATH"`，清空 `HTTP_PROXY`/`HTTPS_PROXY`。

```text
npx tsc -p tsconfig.json                                  → exit 0
npx tsc -p tsconfig.test.json --outDir work/tsc/m11       → exit 0
node --test "work/tsc/m11/tests/ui/*.test.js"             → tests 61 / suites 18 / pass 61 / fail 0（约 0.78s）
```

测试文件（`tests/ui/`）：

| 文件 | 覆盖 |
| --- | --- |
| `display.test.ts` | 未查询不渲染、无数据 `—` 与真实 `0`、失败文案去堆栈、部分完成说明、摘要/全文状态、分区模板与 Top 三态、IF 独立字段、引文计数、时间格式、文案脱敏、sha256 标准向量 |
| `scan-flow.test.ts` | 用 `createMockServices`/`createMockJobContext` 跑通 范围→扫描→预览→执行→取消→重试；扫描阶段零写入；取消后无新写入；扫描中取消不再抓取后续条目；字段变更作废预览；恢复默认选项 |
| `write-plan.test.ts` | 只读扫描与写入分离、已有摘要/已缓存引文/空指标跳过原因、需复核摘要与逐条确认、过短摘要、失败 vs 无数据、身份失败 |
| `settings.test.ts` | 载入与状态行、勾选立即写回、顺序归一化、模板校验、AI 配置拒绝密钥本体、credentialRef 遮蔽、连接测试、偏好写回、恢复默认（全量/单模块） |
| `ai-recommend.test.ts` | AI 未预览/未确认不调用、确认后批量写入、用量上限拒绝、新词容器满暂停、标签预览与 `pe/` 命名空间；推荐请求只排除种子、状态分类、分批显示、导入路由（已有条目/新建条目） |
| `item-card.test.ts` | 卡片三态、简记覆盖标注、关键词、指标/IF/推荐 |
| `job-events.test.ts` | 只处理当前 jobId 的 `job:*` 事件、退订、任务切换 |

`work/tsc/m11/` 为本地编译输出，不属于交付源码。

## 未自动化（人工验收项）

- 四个 XHTML 窗口的 DOM 交互、Tab 顺序、焦点样式、长标题折行、空数据可读性均**未自动化**，也未在真实 Zotero 中运行（按约束不访问真实文库）。
- 人工验收清单：① 文献右键与收藏夹右键都能看到三个入口；② 扫描后未查询列留空、`—` 与 `0` 可区分；③ 执行中“停止”后不再写入；④ “重试未完成”只补未完成项；⑤ 设置窗口勾选立即生效、恢复默认后状态行显示“默认”；⑥ AI 窗口未确认发送时按钮禁用；⑦ 键盘仅用 Tab/空格/回车可完成主流程。

## 已知限制

- 收藏夹条目枚举与“当前收藏夹已收录条目键”无法从契约服务取得：由接线层（12）在窗口参数里给出 `items`、`seeds`、`collectionItemKeys`。界面不自行枚举文库。
- 推荐候选的“已在当前收藏夹”依赖接线层提供的 `collectionItemKeys`；未提供时在库候选统一显示“在文库，不在收藏夹”。
- `CitationsService.fetchEdges()` 不返回计数，界面把 `statistics().perSource` 写入两个方向的 `StoredCitationGraph.counts`；两者都带来源标注，不跨源相加。
- 全文附件由 Zotero 管理，插件不写入附件；扫描只报告可用来源，计划里明确标注“全文由 Zotero 管理”。
- 分区模板非法时回退默认模板显示（设置窗口会拒绝保存并给出问题清单）。
- `sanitizeForUser()` 只保留首行并截断 160 字；错误详情以错误码中文名呈现。

## 待集成事项（给 12）

1. 注册 `MENU_CONTRIBUTIONS`（item + collection）与 `TOOLS_MENU_CONTRIBUTIONS`；用 `WINDOW_DESCRIPTORS` 打开窗口。
2. 打开窗口时传入参数：
   - scan：`{ items, collection, mode }`；
   - ai：`{ items, labels? }` 与每篇的材料（或先跑扫描）；
   - recommend：`{ collection, seeds, includeSubcollections, batchSize }`；
   - settings：无参数。
3. 提供服务容器（`ServiceMap`）、`SettingsStore` 实现、`UiPreferenceStore` 实现（建议 prefs）与 `resolveTitle(item)`。
4. 打包 `content/*.xhtml` 与对应 DOM 脚本；`WINDOW_DESCRIPTORS` 里的路径是建议值，可按 12 的打包布局调整。
5. 若把 UI 任务交给 core 队列执行，可用 `bindJobEvents(bus, () => controller.currentJobId, onChange)` 复用进度展示。
6. 设置窗口的模块默认值（`DEFAULT_MODULE_FIELDS`）目前由界面内置；模块交付默认值后可改为读取模块声明。

## 接口变更请求

契约 v1.1.0 已冻结，以下缺口均以模块内适配器绕过，请 01 评估：

1. **通用偏好存储**：`SettingsStore` 只支持模块→字段→途径，无法保存 Top 名单、别名表、新词容量、推荐批次、AI 配置、用量上限、写标签开关。请求新增 `readPreferences()/writePreferences()`（或允许 `FieldId` 之外的键）。
2. **模块默认设置**：界面需要知道各模块的默认来源与顺序才能实现“恢复默认”。请求 `SettingsStore.getDefaults(moduleId)` 或模块声明式 schema。
3. **收藏夹内容与成员关系**：推荐/补全窗口需要“收藏夹内条目”和“是否已在收藏夹”。请求 `StorageService.listCollectionItems(collection, includeSubcollections)` 或等价的只读接口，避免接线层各自实现。
4. **引文计数归属**：`fetchEdges()` 不返回计数，`StoredCitationGraph.counts` 只能复用 `statistics().perSource`。请求在 `CitationGraphPage` 增加 `counts` 或说明两方向计数来源。
5. **AI 预览与简记的关系**：`NotesService.buildNote()` 不接受 `AiStructuredRequest.confirmation`，界面只能在批量层面做“预览+确认”闸门。请求让 notes 内部复用 `ai.previewMaterials` 的确认凭据，或在契约里明确批量确认语义。
6. **全文附件写入**：界面无法预览“附件变更”，因为 `StorageService` 没有附件写入接口。若将来支持下载附件，请提供计划与执行分离的接口。
# 2026-10-25 增补：0.3.47

## 后续 0.3.49：一刊一行、分体系最新结果

期刊窗口按钮“更新期刊信息”，一行展开各体系/学科/最新年度/更新日期；缓存无有效期，指标补缺不按论文年份筛选。字段独立补缺，按体系复用；每条期刊完成后刷新原行，进度变化复用其余行。Top 首次打开导入默认名单，后续尊重用户清空，不重复覆盖。1058/1058、类型/导入、XML 通过；数据服务验证及真实数据写回见 docs/release/0.3.49.md。原生新版目视/按钮验收仍待安装，禁止 computer use。

## 后续 0.3.48 修复

fillGaps 改为每篇按引文/机构/指标/摘要/全文逐字段查询、提交和回读，错误按字段显示并继续，取消保留已完成数据。计数先保存且明确零不抓空关系，新增边与覆盖合并；原数据读取失败拒绝覆盖。机构合并移入 storage。fieldMessages 是内部可选字段；缺 IF/分区源在单元格与设置说明。1053/1053 全量、类型/导入及 XML 通过；slow-fulltext/cancel/failure 与 fake DOM 见 tests/ui/scan-{metadata,window}.test.ts。安装/原生效果待验证，见 docs/release/0.3.48.md。

待补缺口增加被引/参考、机构/国家、分区，确知零值保留；补全逐字段显示忙状态，已有 IF/手动机构与已知计数保留。AI log 移到设置栏底部，删除旧指引；完整 PDF 自动分段流程保持一键逐条。DOI/保存摘要同一行，8 个窗口采用共享原生紧凑按钮样式。UI 新增 affiliation 可选字段，兼容旧四字段调用。

验证：npm test 1043/1043（含 UI fake DOM），typecheck/imports 通过。详见 docs/release/0.3.47.md。禁止 computer-use，原生目视验收和新版运行尚未完成；无真实文库写入与付费批量 AI 请求。

## 2026-10-25：0.3.51 AI 字段与设置修复

本次用户要求及交付详见 `docs/release/0.3.51.md`。新增 AI 关键词生成适配器（摘要 → 预览凭据 → 模型术语），调用 storage.keywords.writeItemIndex 保存独立 AI 标签，所有类别中的 model 术语进入 AI 标签列；不使用普通 Zotero tags 判定已有 AI 标签，也不在总结时写普通 tags。简记列表/展开仅展示 oneLine，保留既有结构化存储。保存后回调主窗口使该条目的列缓存失效。

全文存在性只查 PDF 附件元数据及文件存在性；打开 AI 和补全窗口不读取 PDF。journalArticle 之外的普通条目在两个窗口保留“不支持非期刊论文”行并跳过抓取/生成。两个列表采用内部滚动和 sticky 表头。设置服务商改原生 menulist、预设 URL 固定、修正异步默认 custom 初始化与切换保存，避免跨服务商回填旧凭据。

编译通过，全量 1,067/1,067 测试通过；追加原生下拉断言与保存回调后针对性测试 19/19、34/34、17/17 通过；导入边界检查、构建和 ZIP 校验通过。版本 0.3.51，产物 release/paper-enricher-0.3.51.xpi。没有真实 AI 请求、真实文库操作或安装；原生控件视觉与实际滚动布局仍待真机验收。所有已有工作区改动保留，未提交或推送。

## 2026-10-25：0.3.53 默认指标表与新词管理

已打包未安装，详见 docs/release/0.3.53.md。默认本地 provider 内联 JCR 2025 指标年公开表（原 22,643 行，22,215 条有可用 IF/分区记录，其中数值 JIF 21,975 条）与 CAS 2025 表（21,772 行），保留源 URL/SHA256/年份/学科/版本。自定义来源优先、年度表补缺；字段关闭继续生效。严格标识优先、冲突拒绝；无标识时唯一刊名回退标不确定，不推算缺失值。快照不是官方实时接口。

新词管理在 AI 总结的独立子窗口，可编辑、删除、加入持久词表、检测字面相似候选并人工确认合并；词表使用既有 storage.keywords，显式别名与待处理队列通过独立 prefs 键持久化，未复用期刊别名。合并更新当前 AI 列表索引及后续生成，不批量改写其它文献或普通标签。统一 NFKC/英文大小写/空白识别。生成与显示跨所有类别最多 10 个 AI 标签，既有底层索引不直接删除。

验证：编译、全量 1,075/1,075、最后相关专项 27/27、导入边界、构建/ZIP 校验通过。release/paper-enricher-0.3.53.xpi，SHA256 8def8dfc2af84c2fbf7768a67bf90859b452123c7a978867b7c2c163accceb48。当前 Zotero 有打开的 AI 总结窗口，本轮未安装、未关闭窗口、未发真实 AI 请求、未操作真实文库，也未提交/推送 Git；原生窗口和实库指标写回尚未验证，不能表述为已完成。

## 2026-10-26：0.3.54 黑白灰界面与实机收尾

已安装并正常重启。窗口和设置取消彩色、额外加粗及排序数字底框；原生 computed style 确认字重 400、数字透明背景和零边框。修复 item-tree-columns 指标对象覆盖简记/标签的问题，仅合并三个指标字段，加入联合列回归用例。三篇期刊 IF、CAS/JCR、AI 标签 10/8/10 及新词编辑、加入、大小写去重、显式别名合并、重开/重启保存均通过。全文读取 0、AI 请求 0。编译、36/36 专项、导入边界、构建及 ZIP 校验通过；调试配置已清理。详见 docs/release/0.3.54-validation.md。公共契约未改，未提交/推送。

## 2026-10-26：0.3.55 原生控件与提示精简

恢复输入控件原生 accent-color:auto；修正服务商 XUL 下拉内部 label-box/label 的字重，避免只改宿主仍显示加粗。展开菜单后五个服务商与内部选中文字均实测 400。删除信息补全窗口两段静态说明，保留无障碍表格名称。已打包安装，编译/36 项专项/ZIP 校验通过；全文读取及 AI 请求均为 0，详见 docs/release/0.3.55-validation.md。无契约或业务存储变更。

## 2026-10-26：0.3.56 AI 窗口精简

删除三处冗余说明和初始材料/用量/容器状态文本，保留篇数、运行状态和失败提示。开始/停止按钮在左，全文复选框靠右，提示为“模型用量大”；未改用量和新词容量限制。已安装并原生核对同一行位置及默认未勾选状态。编译、49 项专项、构建/ZIP 验证通过，全文读取/AI 请求均为 0。详见 docs/release/0.3.56-validation.md。

## 2026-10-26：0.3.57 统一进度条与取消篇数注释

AI 使用与信息补全相同的原生 progress 控件，随 completed/total 更新。取消将处理/已选/待补篇数、材料/用量/容器重复状态；空状态行隐藏，AI 错误和警告仍显示。已安装并原生核实两个窗口进度条和状态行，全文与 AI 请求均为 0。编译、52/52 专项、构建/ZIP 校验通过，详见 docs/release/0.3.57-validation.md。

## 2026-10-26：0.3.59 表头逐列选择、设置和列表统一

已安装。抓取九列独立开关，AI 简记/标签独立，全文选项移入表头；未勾不补写，指标自动缓存同样遵守列选择（内部 JobContext 的 paperEnricherColumns 提示仅用于窗口接线，公共契约未变）。国家支持独立 countries 集合，后补机构不丢失。设置移除重复字段标题/总开关/小字提示，保留来源启用与排序；旧关闭总开关加载时迁移为启用。所有插件列表共用紧凑白灰行，详情底色同属主行；Top 文本编辑器按行着色。分区默认宽 130px，表头不换行。构建为共享 CSS URL 加内容哈希。实机交互和样式验证通过，PDF/AI 调用均 0，文库业务记录未变化。验证阶段及日志详见 docs/release/0.3.59-validation.md，未提交/推送。


## 2026-10-26：0.3.61

表头选择和 AI 素材来源持久化，抓取/AI 无横向溢出；简记加宽、关键词计数、页数缓存与推荐种子五列。期刊三按钮加原生进度条，七列、Top 火焰、数值 IF 与统一分区模板。设置标题和分区预览字段调整。原生窗口、关闭重开和完整重启通过。

验证：全量 1091/1091，追加期刊专项 10/10；原生窗口 PDF 抽取和 AI 生成均 0。依赖无新增，详情见 docs/release/0.3.61-validation.md。未提交或推送。

## 2026-10-27：0.3.64 展开显示国家/期刊分区、手动输入不被刷新关掉、去掉「期刊缓存未变化」

- **不再显示无变化跳过**：`scan-controller` 新增 `isQuietSkipReason()`，`skipped` 且原因只是
  「期刊缓存未变化」「内容相同」这类时，既不进字段提示也不进消息列表；带问题信号
  （失败/无法/未配置/少于…）的原因照常显示，避免把真实问题一起藏掉。
- **点行展开显示完整内容**：`scan-window` 的详情行现在固定补上「完整标题 / 国家 / 机构 /
  期刊分区」四行（原来只有手动摘要输入框），同时 `scan.xhtml` 让展开行的 `td` 取消省略号，
  国家、机构、期刊分区在单元格里也不再被截断。
- **手动粘贴输入区不再被刷新关掉**：展开状态改为按条目键记在 `expandedKeys`（原变量只影响
  行高亮，详情行每次重画都会重新隐藏），并记录 `focusedManualKey`，重画后把焦点与光标还给
  输入框；草稿仍按条目键保留，所以补全过程中重新渲染不会丢已粘贴的内容。
- 验证：`tsc` 通过；新增/更新 `tests/ui/scan-window.test.ts`（展开详情、国家与分区完整显示、
  刷新后输入区仍打开且草稿/焦点保留、缓存未变化不提示）；全量 1099/1099。

## 2026-10-27：0.3.65 列表不再弹回选中项、收藏夹范围跟随「显示子收藏夹」

- **下滚列表被弹回选中条目**：根因是 `item-tree-columns` 在数据到位后调
  `ItemTreeManager.refreshColumns()`——Zotero 收到 `itemtree/refresh` 会走
  `ItemTree#refreshAndMaintainSelection()`（重新查询整份列表再"恢复选中"），恢复选中把滚动
  位置拉回选中项。滚动时新行进入视口 → 触发行缓存未命中 → 加载完就 refresh → 弹回，如此往复。
  改为清行缓存 + `itemsView.tree.invalidate()`：只重画可见行，选中/滚动/排序都不动；拿不到
  列表视图时宁可不刷新，也不再用 `refreshColumns()` 换取一次跳动。`unregister()` 里那次多余
  的 refresh 也删掉（`unregisterColumn` 自己会通知）。
- **收藏夹范围含子收藏夹**：收藏夹右键枚举条目时读 Zotero 的「显示子收藏夹中的条目」开关
  （pref `recursiveCollections`，`Zotero.Prefs` 自动补 `extensions.zotero.`）；开着就把
  `includeSubcollections` 传下去且 `mode` 记为 `collection_recursive`，条目数与右侧列表一致，
  窗口范围文案也显示「含子收藏夹」。适配器本来就会递归子收藏夹，之前只是被硬编码成 false；
  `zotero-library.listCollectionItems` 顺带按条目 ID 去重（同一篇同时在父、子收藏夹时 Zotero
  只显示一次，插件也不能算两次）。
- 验证：`tsc` 通过；`item-tree-columns.test.ts` 新增「只重画不 refreshColumns」「没有列表视图
  也不回退」；`bootstrap.test.ts` 新增「递归收藏夹枚举父+子条目且重复成员只算一次」；
  全量 1102/1102。

## 2026-10-27：0.3.66 被引 / 参考文献列不再显示来源

- `scan-controller` 新增 `fieldMessageFor(field, reason)`：`citations` 字段的来源类过程说明
  （「X 报告总量 N，本次仅取 M 条」「X 命中限流（429），当前批次跳过该来源」「来源 x 未实现」等）
  不再落到字段提示，被引与参考文献列下面只剩数字；真正的配置/失败原因（「未配置引文来源」
  「字段已在设置中关闭」「X 请求失败：网络超时」）仍然显示，用来解释为什么是「无」。
- 验证：`tests/ui/scan-window.test.ts` 新增「被引与参考文献列不显示来源说明」「来源类说明被过滤、
  配置与失败原因保留」两例；全量 1104/1104。

## 2026-10-27：0.3.67 保存 Top 名单后重算 Top 标识、新增「期刊简称」列与补全

- **Top 名单改动后重算存量标识**（回应「从名单里删掉期刊后条目还显示 TOP」）：`app/top-reapply.ts`
  按新名单遍历已保存的期刊指标，只重写判定变化的期刊（删掉 → 所有指标 `topJournal=false` 且移除
  Top 伪指标；新增 → 补上 Top 伪指标）。`composition.ts` 把它作为 `applyTopList` 传给「Top 期刊名单」
  窗口，保存后立即重算并刷新条目列，状态行显示「更新了 N 个期刊的 Top 标识」。
- **期刊简称列**：`SCAN_COLUMNS` 新增「期刊简称」（与 Top/分区/IF 同属期刊组），列显示条目里
  `journalAbbreviation` 的现状（无 → 「无」），展开详情行也列出完整简称。
- **期刊名称 vs 期刊简称**：Zotero 里是两个不同字段——`publicationTitle`（期刊名，标题下方那一行）
  与 `journalAbbreviation`（期刊简称）。此前本插件只把简称当**匹配别名**读（`docs/…`），从不写入。
  本次新增的补全只针对简称；期刊名仍由 Zotero/其他插件负责，插件不做写入。
- **简称来源（不联网）**：`app/journal-abbreviations.ts` 读 Zotero 自带缩写表——优先数据目录的
  `abbreviations.json`（用户装过 Medline/WoS 列表时），否则 `resource://zotero/schema/abbreviations.json`
  （内置 MEDLINE + Title Word，约 2700 条整刊名）；只按整刊名精确匹配（归一化规则同
  `Zotero.Cite.getAbbreviation` 的 `normalizeKey`），不拼逐词缩写，查不到就不填。
- **写入规则**：只填空值、不覆盖已有写法、不写空串；失败原因写在对应字段提示上。当前由接线层用
  `Zotero.Item#setField + saveTx` 完成（见下方接口变更请求），完成写回后同步本地事实，避免同一窗口
  再点补全时又显示「无」。
- 验证：`tests/integration/journal-abbreviations.test.ts`（归一化、表解析、用户表优先、内置表回退、
  查不到不编造、写入只填空值）+ `tests/integration/top-reapply.test.ts`（删/增/不变/未知/批量统计）
  + `tests/ui/scan-window.test.ts`（简称列显示「无」→补全后显示、已有值不重复写）；全量 1119/1119。

### 接口变更请求（转 02-storage / 基础任务）

`journalAbbreviation` 的写入目前落在接线层，绕过了 storage 的字段归属与审计/撤销。建议在契约
下一版给 `StorageService` 增加可选能力：

```ts
/** v1.x 可选：写单个条目字段；实现方必须校验字段白名单与"只填空值"策略。 */
writeItemField?(
  item: ItemRef,
  field: 'journalAbbreviation',
  value: string,
  ctx: JobContext,
): Promise<ProviderResult<WriteOutcome>>;
```

接线层已把调用收在一处（`writeJournalAbbreviation()`），契约提供后替换实现即可，界面无需改动。

> 0.3.69 已按用户要求把该列换成「期刊名称」（只显示），缩写表读取与临时写入全部删除，
> 上面的 `writeItemField` 请求随之作废。

## 2026-10-27：0.3.73 一键清除变快：整批一次落盘 + 进度条

- **为什么原来慢**：清除本身只删插件自己的 `metrics` 记录（不动任何条目），但文件后端**每删一条**
  都会 clone 整份 store、序列化、落盘并写备份——store 里还有摘要、引文图、关键词索引，所以删 N 个
  期刊 = 重写 N 次整份 store，几百个期刊要等很久。
- **改法**：`StorageBackend` 新增可选 `deleteRecords(kind, keys)`（[backend.ts](file:///E:/data/Zotero-paper-enricher/src/modules/storage/backend.ts)），
  文件后端与内存后端都实现为「一次 clone + 一次落盘」；`journal-maintenance.clear()` 优先走批量，
  后端没有批量能力时才逐条删。
- **进度**：「一键清除」期间状态行显示「正在清除 x/y 个期刊记录…」，右上角进度条与 `x/y` 数字随
  清除推进（每次回调 `onProgress(done,total)` 就重画）；`JournalsViewModel.cancellable=false` 时
  「停止」禁用（这是不可中断的批量删除），结束后照旧重新载入列表。
- 验证：`journal-maintenance.test.ts` 新增「走批量只删一次、进度 0→total→total」「后端没有批量能力
  时逐条删并逐条回报」；`journals-window.test.ts` 新增「清除中不能点停止、进度数字与进度条同步」；
  全量 1146/1146。

## 2026-10-27：0.3.72 AI 自动加入词表；词表一键查找相似词条并选主词条

- **AI 窗口新增选项「自动加入词表」**（[ai.xhtml](file:///E:/data/Zotero-paper-enricher/src/ui/content/ai.xhtml) 的
  `#auto-accept-terms`）：勾上后新词不进临时容器，`collectNewTerms()` 直接 `termLibrary.add(term.term)`
  写进最终词表（保留原始大小写；单个词加入失败只记一条提示，不打断整批）。选择随表头偏好一起
  持久化（`AiHeaderSelection.autoAcceptTerms`）。未勾选时行为与之前完全一致。
- **词表新增「查找相似词条」**：`groupSimilarTerms()`（并查集 + 现有的 `similarTerms` 阈值）把相似词
  聚成组，单个词不成组；面板里每组给出「主词条」下拉 +「合并」，合并对组内其它词逐个调用
  `library.merge(副词条, 主词条)` —— 会改写条目关键词、并把副词条记成主词条的**别名**
  （`term-library` 既有逻辑），随后 `applyKeywordAliases()` 重新折算。
- **以后 AI 生成同组词条会被自动换成主词条**：`canonicalize()` 已经按别名表折算，AI 结果在写入前
  就会替换成主词条，无需额外逻辑；副词条在词表里作为别名显示。
- 验证：新增 `tests/ui/keyword-autogroup.test.ts`（分组纯净性；自动模式进词表且容器为空、保留大小写；
  手动模式仍进容器；分组后选主词条合并 → 副词条变别名且不再是独立词条；无相似词时给提示）；
  全量 1144/1144。

## 2026-10-27：0.3.71 期刊信息可删除单刊、一键清除（带二次确认）

- 表尾新增 **操作** 列：每行一个「删除」，只删该期刊在插件存储里的 `metrics` 记录，不动条目字段；
  更新进行中按钮禁用，避免与写入交叉。
- 工具栏新增 **一键清除**：点击先弹确认框，文案为「这会完全清除本地期刊的信息，以后需要重新查询。」
  （`CLEAR_JOURNALS_CONFIRM`，见 `journals-window.ts`），取消则不做任何事；没有期刊时按钮禁用。
- 装配层新增 [journal-maintenance.ts](file:///E:/data/Zotero-paper-enricher/src/app/journal-maintenance.ts)：
  `remove(key)` / `clear()` 直接删后端的 `metrics` 记录（`deleteRecord` 会递增 `metricsRevision`，
  期刊目录缓存随之失效），有变化时回调刷新条目列。删除后窗口重新载入，状态行显示删除/清除结果。
- 验证：`journals-window.test.ts` 新增「每行删除」「一键清除先确认、取消不执行、确认才执行」
  「更新中禁用、空列表禁用」；`journal-maintenance.test.ts` 新增「只删目标期刊」「不动摘要等其它记录」
  「无记录不触发通知」；全量 1138/1138。

## 2026-10-27：0.3.70 排序表头改为无框标签、Top 名单表补齐期刊信息的列

- **排序表头不再有框**：共享 `controls.css` 给 `button` 加了 `!important` 的边框/底色，所以
  `table-sort.ts` 改为生成 `<span role="button" tabindex="0">`（支持点击与 Enter/Space），
  三处窗口的 `.sort-header` 样式简化为「手型 + 悬停下划线 + 键盘焦点圈」。
- **Top 名单表与期刊信息对齐**（去掉 Top 列）：列改为 期刊 / 简称·别名 / ISSN / 分区 / IF /
  更新时间 / 操作，每列都可点击三态排序。数据来自本地期刊目录（`app/windows/top-journals.ts`
  用 `args.catalog.list()` 建「刊名·别名 → 信息」索引），目录里没有的期刊只显示刊名；保存名单并
  重算 Top 标识后会重新读一次目录再画表。
- 验证：`tests/ui/table-sort.test.ts` 断言排序标签是 `span`（不会出现按钮框）；`top-journals-window.test.ts`
  新增「7 列内容来自期刊信息」「按 IF / ISSN 表头排序并三态循环」「目录缺失时只显示刊名」；全量 1133/1133。

## 2026-10-27：0.3.69 「期刊简称」列改为「期刊名称」、分区列改名、期刊信息滚动不再乱跳

- **列替换**：`SCAN_COLUMNS` 去掉「期刊简称」，改为「期刊名称」（`journalName`，取自条目
  `publicationTitle`），并放在**机构与分区之间**；该列只显示、不补写（期刊名几乎每个期刊论文都有）。
  随之删除 `app/journal-abbreviations.ts`（Zotero 缩写表读取 + 只填空值的写入）与其测试，
  0.3.67 提出的 `writeItemField` 接口变更请求也因此作废——条目字段写入回到只有 `abstractNote`。
- **列名简化**：所有「期刊分区」列改名为「分区」（补全窗口表头与展开详情、条目列表列的 `label`）。
- **期刊信息窗口滚动乱跳**：三条一起改
  1. 表格放进固定高度滚动容器 `#scroller`（`.table-wrap`），窗口本身不再滚动；
  2. 状态行固定一行（`white-space:nowrap` + 省略号），更新时文字长短变化不会把表格顶来顶去；
  3. 行改为**就绪更新**：按内容签名决定是否重画，重画只改单元格文本（不再 `tr.replaceChildren()`），
     顺序变化用 `append` 搬运已有节点而不是清空重建；每次 render 前后保存/恢复 `scrollTop`。
- 验证：`tests/ui/journals-window.test.ts` 新增「更新期间滚动位置不变、行与单元格复用」；
  `tests/ui/scan-window.test.ts` 改为断言「期刊名称列位于机构与分区之间」与「详情行含期刊名称」；
  全量 1131/1131。

## 2026-10-27：0.3.68 关键词删除不再锁窗、三张表支持表头排序、期刊列表去掉多余注释

- **关键词删除慢 / 卡住**：
  - 慢的主因在 `app/keyword-catalog.ts` 的 `rewrite()`：每删一个词，原本要为**全库每个条目**
    再 `readItemIndex()` 读一次存储记录。改用 `listRecords('keyword_index')` 已有快照判断，
    读取从 N 次降为 0 次（写入次数不变）。
  - 卡住的主因在窗口里的全局 `busy` 锁：所有按钮都走 `run()`，一个删除没结束其它按钮全部无效。
    现在改为**按词条**记录处理中状态（`keyword-catalog-window.ts`），只禁用被点的那一行，
    其它行的删除/合并、搜索、刷新照常可用，多个操作可同时排队（底层写入仍串行，安全）。
    新词容器窗口（`terms-window.ts`）同样去掉了全局锁。
  - 长操作会回报进度：「正在处理「X」…已更新 N 篇」；全部结束后再统一重载列表。
- **表头排序（正序 → 倒序 → 取消）**：新增 `ui/dom/table-sort.ts`（`nextSortState` / `applySort` /
  `attachSortableHeaders`），空值无论正倒序恒排最后。已接入三处：
  关键词列表（关键词/文献数/别名）、Top 期刊名单（期刊名）、期刊信息（期刊/简称·别名/ISSN/分区/IF/Top/更新时间）。
- **去注释**：期刊信息窗口表格上方的「已收录期刊（— 表示该体系未收录）」说明删除。
- 验证：`tests/ui/table-sort.test.ts`（三态循环、指示符、数字/字符串比较、空值置后、表头按钮回传）、
  `tests/ui/keyword-catalog-window.test.ts`（并行删除、去重、进度文案、表头排序生效）、
  `tests/integration/keyword-catalog.test.ts` 新增「删除不再逐篇重读索引并回报进度」；全量 1130/1130。
# 0.3.74 按需下一批（2026-10-26）

0.3.80：StoredFacts.citationPending区分总数与清单；已有次数仍可续抓所选方向，取消后复用断点。补全不再限100条，回读服务断点再合并防旧快照覆盖。sourcesPaused按方向暂停，全部所选方向停用时提示隔一会再试；摘要字数列最小72px，原生84px且六位数字可完整显示。实际测试已按用户要求缩为单篇；相关检查见release说明。

0.3.77：期刊列表成员减少时移除旧DOM行，不仅删除内部映射；保留未删除节点和滚动位置。4个相关测试文件21项通过，原生隔离窗口单删/清空/重开验证通过；以后遵守根AGENTS的针对性测试规则。

0.3.76：理由增加累计高被引、近期高被引、🔥Top期刊。渲染只使用服务生成的事实；原生窗口验证完整与年度缺失两个场景，1155/1155。

0.3.75：引用理由区分“被x篇选中文献引用”和“引用了x篇选中文献”；方向未知保留中性表述。删除候选表格的一次一批提示，未修改分页行为；1150/1150 测试通过。

- 推荐窗口沿用每批条数偏好（默认五条）；点击下一批才请求后续结果，累计显示并按标识去重。
- 运行期间禁止重复触发；末批保留已有结果。修复设置读取失败或未选种子后无法重新启动的问题。
- `recommend-details.test.ts` 验证空闲不预取、下一批才请求、末批保留结果；全量 1147/1147。

0.3.83：设置顶部三来源密码输入框只保留标题和用户指定共享注释。保存后清空明文、以placeholder显示掩码，控件持久节点不随模块重画丢失输入；source-credentials与既有settings UI回归通过，实际原生面板与隔离窗口重开/清除验证通过。来源凭据port由app注入，详见release/0.3.83-source-keys.md。

0.3.85：API Key区块标题/唯一注释按用户指定修改，移除保存/清除按钮，回车保存并调用validate；同一行最右侧显示√/x/?/…，悬停解释，重开不自动请求，已有掩码不重存。ui/source-credentials及settings回归、原生三种状态与同一行坐标检查通过；HTTP认证分类见app handoff。

0.3.86：三个来源Key标签改为可点击的官方申请链接，黑白灰下划线普通字重；RowOptions支持labelNode，其他行不变。openExternal由app注入，原生pane/独立window通过系统浏览器路由打开；source-credentials/settings共19个相关测试通过，原生6次路由核验通过。申请页无自动提交。
## 2026-10-27 补全窗口布局及粘贴（0.3.98）

纵向 flex 表格填满可用高度，保留 8px 底边。原生窗口服务通知按动画帧合并，仅替换变动主行，详情和输入控件保持节点；失焦不触发列表重建。手动摘要保存前核对实际值，已有摘要刷新保留；运行中使用单行更新，不再被 local_loaded 的 busy 保护丢弃。提示去掉指定前缀。6 个相关测试文件合计 62 项通过，原生隔离窗口底边/查询中粘贴保存通过；未测试真实文献写入或读取全文。详见 docs/release/0.3.98-scan-responsiveness.md。


## 2026-10-28：0.3.100–0.3.101 用户增量修复

见 docs/release/0.3.100-doi-cache-and-fill.md 与 docs/release/0.3.101-reference-order-and-ui.md。契约 1.3.7，无新运行时依赖；来源取消、DOI 路由、补缺/界面分离、DOI 精简缓存、完成分页后尝试本地 PDF 编号匹配已接线。12 个相关文件 172/172，通过 tsc 和导入检查；原生窗口隔离缓存/AI UI 通过，无付费请求或真实文献字段写入。PDF 排序只在隔离适配器验证，版式不确定保留 *。真实缓存升级 DOI/计数/游标保全与回退限制见发布记录。


## 2026-10-28：0.3.102 排序触发修复

已抓完来源但仍 * 的 PDF 条目不能被执行计划跳过。needsReferenceOrder 被缺口判断和 planWrites 复用，保留真正需要的排序动作；详情说明失败原因。3 个相关测试文件 18/18、类型/导入通过，完整 fillGaps 回归验证读取一次、null 编号位置、再次不重读；打包完成。安装与原生核验状态见 docs/release/0.3.102-reference-order-trigger.md。


## 2026-10-28：0.3.103 引文分页响应

同一任务复用 Crossref/OpenAlex work，失败不缓存、取消释放；真实 cursor 页保持独立请求。每页落盘后可取消的定时器让出事件循环；补全窗口转发分页 currentLabel，保留列表分母。5 文件40个不同相关测试通过，未运行全量测试，契约1.3.7不变。安装/原生验证与剩余主线程限制见 docs/release/0.3.103-citation-responsiveness.md。


## 2026-10-28：0.3.104 PDF 排序与逐字段 UI

- [x] 坐标/分栏 worker、API 题名与 DOI 交叉核验；先 + 后 *，空编号 null，保留未定位 DOI。
- [x] PDF 首页面身份检查与用户确认后事务拆分；真实错附件未确认、未拆分。
- [x] 同条目按列顺序检查；普通字体可点击日志、当前序号、更新加粗、活动蓝底复原。
- [x] 修复菜单 context 丢失取消 signal；真实菜单工厂 + 原生窗口停止接线验证通过。
- [x] 114 个相关测试通过并安装；三期刊实测结果和限制见 docs/release/0.3.104-pdf-reference-layout.md。


## 2026-10-28：0.3.105 全文异常菜单

- [x] 全文 * 警告本地持久化、点击菜单、显式确认才拆分；原条目快照/附件归属复核。
- [x] 排序仅消除 * 也标绿加粗，任务起始同步捕获语义基线。
- [x] 日志题名与列表实际列宽一致、字段独立；去除重复数量与 DOI 提示。
- [x] 7 个相关测试文件 83/83、类型/导入/打包检查通过。见 docs/release/0.3.105-pdf-issue-menu.md。
- [x] 用户正常退出后安装 0.3.105 active=true，原生单篇全文 11 页* 菜单/重开验证通过；原条目与附件不变。隔离窗口验证绿字600及日志题名精确等宽，未确认真实拆分。


## 2026-10-28：0.3.106 PDF 核验状态与544条实测

- [x] 正式全文默认 x页*，核对通过去*；保存确认状态，文件/身份变化失效，AI/补全共用。
- [x] 修复首页缓存覆盖参考文献解析结果、排版文件名误作题名、无 DOI 定位证据误消除 *；3 条受影响标记恢复且 DOI 保留。
- [x] 67 个不同相关测试通过；原生12页*→12页、同信号首页→32条引用编号通过，0.3.106已安装。
- [x] 完成544条范围检查、211个期刊PDF覆盖与183篇参考文献核验，逐条结果和报告已生成；54篇排序确认、129篇保留*；旧DOI集合和字段/归属保护通过。
- [x] 临时user.js与调试首选项已恢复，64051无监听；正常重启health.ok=true、pluginVersion=0.3.106，安装包哈希一致。

详见 docs/release/0.3.106-pdf-verification-state.md 与最终批量报告。


最终批量实测：544 条检查结束；211 个期刊 PDF 覆盖完整，主 PDF 183 篇核验通过，1 篇题名不符、5 篇未核实、2 篇解析失败，330 篇无 PDF、23 条非期刊跳过。183 篇参考文献：本次确认46、有效缓存8，129篇仍保留*。183篇既有DOI集合全部保留，字段与附件归属不变，未自动拆分。最终相关测试10文件95项，实机版本0.3.106。

0.3.121：全文来源内注入InstitutionAccess，紧凑原生选择/复选框与机构登录、选中全文查找/停止；配置持久化及本地记录由app提供。UI关窗重开相关测试通过；不表示永久登录。详见集成发布说明。

## 0.5.8 OpenCode Go

Key失焦/回车触发保存及模型获取，测试按钮等待进行中的请求；切换服务商清空模型并拒绝过期结果。Go仅显示现有Chat Completions协议可用模型；目录成功不代表账号权限成功。settings、ai-providers及app/ai-models共28项通过，settings微调后18项复验通过。不操作真实界面、不输出Key。详见release说明。

## 0.5.9 连接测试先决条件

模型获取返回成功状态，失败则停止测试，AI反馈区显示原始失败原因和未发送状态，不再用空model错误覆盖。新增失败路径回归，三文件27项通过（含app模型与诊断测试）。真实原生HTTP证书错误及代理路径见release说明；没有操作UI。

## 0.5.10 机构认证设置

渠道、账号+保存、密码+测试三行；按钮右侧圆点绿/灰，移除可见状态文字及问号勾叉，原因保留title/aria-label。运行时订阅同步认证，重开设置保留最近确认，编辑撤销确认；重新渲染和关闭释放订阅。后台认证及UI五文件43项通过，不声称实机视觉或真实CST登录已验收。详见release说明。

## 0.6.8 机构认证设置合并（2026-11-27）

设置保持三行：认证渠道 / 账号+保存 / 密码+测试；按钮右侧 7px 圆点，绿色=已保存或已测试通过，灰色=未完成；常驻状态文字移除，失败原因进按钮 title 与隐藏错误行（仅出错时显示）。保留 0.6.x 的浏览器下载 PDF 检测行、出版社探测与凭据回填；重开设置保留最近认证结论，编辑凭据撤销结论。后台每 60 秒静默检查 Cookie 会话。

验证：institution-settings、cst-access、cst-actor、institution-access、publisher-fulltext、settings 相关测试通过；UI 分组 275/277，2 项 xhtml 脚本顺序失败在 0.6.7 上同样存在。未做合并后的实机视觉验收。
