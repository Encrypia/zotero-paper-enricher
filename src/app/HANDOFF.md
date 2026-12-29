# 集成、兼容性与发布交接（12-integration）

## 2026-12-29：0.7.26 下载 PDF 的 DOI 大小写归位

- **现象**：`基于奇异光学束缚态的古斯-汉欣位移增大_光学学报.pdf` 已下载，却作为独立附件 `HD6RKPF5`
  留下 `pe/待合并PDF` 标签，没有挂到已有条目 `Z3UD25WR`。
- **根因**：PDF 正文 DOI 提取后统一小写（`10.3788/aos202141.0823006`），已有条目 DOI 存的是
  `10.3788/AOS202141.0823006`；Zotero `DOI is` 的精确比较区分大小写，搜不到条目。随后 Zotero
  PDF 识别器未识别这篇中文 PDF，回到「待合并」。
- **修法**：`downloaded-pdf-adopt.ts` 的 `sameDoiCandidates` 用 `DOI contains` 召回（LIKE，不区分大小写），
  再归一化候选与目标 DOI 后精确确认；`countWorkPdfs` 复用同一检索，避免完成/重复统计漏配。
  没有改动手动合并流程。
- **验证**：直接相关 9 个测试文件 54 项通过；`npm run typecheck`、`check:imports`、`build` 通过。
  对真实附件 `HD6RKPF5` 重走归位返回 `attached`，父条目为 `Z3UD25WR`（3083），标签已清；
  重新安装正式 0.7.26 并重启后附件仍在目标条目下，证据 `work/0.7.26-adopt-probe-result.json`。
- **收尾**：临时修复探针已从源码和正式包移除；安装包与发布包哈希一致，健康接口报告 0.7.26。
  测试只重排了这一个附件的父条目并去除待合并标签，没有修改条目题名、DOI 或其它文献。

## 2026-12-26：0.7.25 AI总结窗口不出现/落在主窗口后

- **现象**：右键「我的文库」打开 AI总结后看不到弹窗；实际窗口已经打开，但可能停在主窗口后面，或在等待整库材料扫描。
- **根因**：`openWindow` 在 `openDialog` 前等待 `collectLocalMaterials`；整库 1414 篇时窗口迟迟不出现，
  且 `openDialog` 返回后没有聚焦。另有整库条目逐条 `getAsync` 的枚举开销。
- **修法**：AI窗口先打开并聚焦，再通过内部 `loadAiItems` 参数异步读取本地材料与标题；加载期间显示状态并禁用开始。
  `libraryItems` 改为每批 200 条批量 `getAsync`；通用 `openWindow` 在 `openDialog` 后调用 `dialog.focus()`（所有窗口受益）。
- **验证**：直接相关测试 7 文件 56 项通过；typecheck、check:imports、build 通过。
  0.7.25 实机探针模拟右键「我的文库」：`openWindow` 22ms，AI窗口位于最前并获得焦点，1414 篇列表约 5.6s 载入
  （2751 行，含详情行）。证据在 `work/0.7.25-ai-open-probe-result.json` 和 `work/0.7.25-ai-window.png`。
  已验证探针从源码和正式包移除；最终安装包与发布包哈希一致，健康接口报告 0.7.25。
- **限制**：本次只修改打开窗口和列表加载，不改变 AI 生成、材料来源或预算；测试没有触发 AI 请求，也没有写入文库。

## 2026-12-23：0.7.24 参考文献排序门禁

- **背景**：12 月缓存中 344 条有本地 PDF 的参考文献记录被 pending 拦住未排序；其中 343 条
  只有 Semantic Scholar 本轮抓到 0 条且限流/无游标，OpenAlex 与 Crossref 均已 exhausted。
- **修法**：新增 `citationOrderBlocked(pending, coverage)`（`contracts/citations.ts`）。`pending`
  语义、界面 `+` 与下次续抓不变；排序门禁忽略“本轮零进度、无游标、仅临时受限”的来源，
  仍有进度/游标或 coverage 不一致时保守等待。`withPdfReferenceOrder` 两处与
  `scan-controller` 的仅排序列入口改用该判断。
- **验证**：直接相关 8 个测试文件 93 项通过；修正旧测试中的 `10.1000/...` 示例 DOI 与旧版
  未确认图标预期。安装 0.7.24 后对 `CMFIG2N8` 做真实排序：排序前 pending=true、
  confirmed=false；排序后 confirmed=true，PDF 6 条参考文献 6 个 DOI 全部落位、0 空位。
  探针结果在 `work/0.7.24-sort-probe-result.json`。测试期间 S2 重试返回 `invalid_response`
  （非限流），所以本次真实运行最终 pending=false；限流仍保持 pending 的门禁分支由单测覆盖。
  最终正式包已重新安装，健康接口为 0.7.24，安装包与发布包哈希一致。
- **限制**：“排序确认”仍不等于每条参考文献都有 DOI；确认条件允许空位和未定位 API DOI。
  真实测试只操作了该篇条目的引用缓存；启动时回放了 22 条早于本次测试的 journal 记录。

## 2026-12-02：0.7.6 补全窗口校验 DOI 能否解析

- **背景**：用户指出 `10.1364/COL.17.020007` 与 `10.1000/zoterotest` 都是无效 DOI，插件却没识别，
  点链接才发现 doi.org 404。查证：前者格式合法、原逻辑判 `valid`（从不联网确认）；后者其实已被
  `assessDoi()` 判为 `placeholder` 并跳过补全，只是**界面从未显示**这个结论。
- **修法**：新增 `app/adapters/doi-resolution.ts`（`createDoiResolutionChecker`），用 doi.org handle API
  判定 200/404/其它（其它与异常记 `unknown` 且不缓存），示例/格式错误不发请求；结论缓存 prefs
  `doi.resolution` 30 天。经 `extraWindowArgs.checkDoi` → `windows/scan.ts` → `dom/scan-window.ts` 接线，
  **展开条目时**才校验，写入详情 DOI 行（可解析 / doi.org 未找到 / 示例测试 DOI / 暂时无法确认），
  并给「在浏览器中打开」加无效提示；行变化标记纳入校验状态，结论到达即刷新。
- 验证：新增 `tests/integration/doi-resolution.test.ts` 6 项（含缓存、不缓存 unknown、过期重查、跨实例持久化）
  与 1 项补全窗口 DOM 用例（展开后写明「未找到」且只查一次）。`tests/ui/*` + DOI 测试共 318 项 316 通过，
  2 项为既有 xhtml 脚本顺序基线；`tsc` src/test 通过。
- 未做：真实 doi.org 请求的实机目视（测试全部用注入的 HTTP 假实现）；安装由用户发起。

## 2026-12-02：0.7.5 推荐窗口第二页崩掉网络与列表

- **现象**：加入第一页 5 篇后加载第二页，右侧列表不更新、左侧网络整块消失，之后点击也不恢复。
- **根因**：两批累计 10 条候选 > 右上边 6 个格位。`layoutRecommendationNetwork()` 只把
  `edgeSlots.slice(0, 候选数)` 分给候选，落位时 `filter(slotFor.has(...))` 把没格位的候选**静默丢弃**，
  但 `buildRecommendationNetwork()` 的边仍指向它们；绘制里 `positions.get(edge.from)!` 取到 undefined
  后读 `.x` 抛 `TypeError`。异常发生在画布 `replaceChildren()` 之后、列表更新之前，于是画布空了、
  列表停住；每次重绘再抛一次，窗口直到重开都坏着。
- **修法**：① 剩余节点（超格位候选、多于空闲格位的库内条目）依次填入六边形空闲格位，
  保留“右上边最多 6 篇候选”的视觉约定；② `allSlots` 改为按最终 `slotFor` 生成，补位候选参与自适应缩放；
  ③ 绘制跳过端点未落位的边，单条坏边不再能拖垮整图与列表。
- 验证：新增 `tests/ui/recommend-layout-overflow.test.ts`（2 项）、`tests/ui/recommend-second-page.test.ts`
  （1 项端到端；修复前必然失败，错误即上述 TypeError）；更新 `tests/ui/recommend-network.test.ts`
  密集图用例（30 条候选全部画出，6 条仍在右上边）。`tests/ui/*` 311 项 309 通过，2 项为既有
  xhtml 脚本顺序基线；`tsc -p tsconfig.test.json` 通过。
- 收尾：发布前本地 `main` 落后于 `origin/main`（远端已到 0.7.4），先 stash 本次改动、快进到 44fcd0b
  再 pop，避免把 0.7.3/0.7.4 的修复回退。未做：真实 Zotero 重新安装后的目视复测。

## 2026-12-02：0.7.0 集成到 0.6.35（rebase）

- 背景：本机分支基于旧的 0.6.8，`origin/main` 已推进到 0.6.35（另一个会话的 36 个提交）。发布前把本地 0.7.0 提交 rebase 到 0.6.35，保留安全分支 `backup/0.7.0-stale-base`。
- 冲突（4 处，均手工解决）：
  - `package.json` / `src/manifest.json`：只保留版本冲突 → 取 0.7.0，其余字段沿用 0.6.35；
  - `src/app/HANDOFF.md`：两端都在文件末尾新增记录 → 两段都保留（0.6.35 的记录在前，本会话记录在后）；
  - `src/ui/dom/scan-window.ts`：0.6.35 新增「清除无效 DOI 缓存」按钮与 `doiCacheSize()`，本版本把字段禁用改成 `capabilities(state).busy` → 两者合并保留。
- 其余文件自动合并；合并后唯一的类型冲突是 0.6.35 给 `RunSummary` 新增 `invalidDoi`，本版本的 `scan-state` 测试补了该字段。
- 验证：`npm run typecheck` 通过；集成后 core 121/122、ui 305/307、integration 527/531（另有 1 个既有挂起用例 `storage-worker` 大引文续抓，0.6.35 基线上同样挂起）、agent 163/163、modules 560/561。全部失败项均已在 0.6.35 基线上复现，非本次集成引入。
- 注意：0.6.35 基线本身带 `todolist/14-state-machines.md`（另一会话的状态机计划，代码尚未落地）；本版本的 `contracts/state.ts`/`core/fsm.ts` 与该计划并行，后续若要合并两套状态模型需单独评审。
- 发布与安装（2026-12-02）：rebase 后提交 `2462377` 已推送到 `origin/main`；GitHub Release `v0.7.0` 已创建并上传 `paper-enricher-0.7.0.xpi`（SHA256 `d0d4c7169c74e1dfb01fe63af9bac42467acdf6ae09376b0be74294baa3c274d`）。本机 Zotero 已安装同一构建并验证启动日志 `[paper-enricher] 已启动 0.7.0（模块 11 个）`、插件库版本 0.7.0、`active=true`。
- 手工替换 XPI 的坑（已实测）：Zotero 会用 `profile/addonStartup.json.lz4` 缓存插件清单，直接替换 `extensions/<id>.xpi` 后重启仍可能按旧版本加载；删除该缓存文件（可先备份）再启动，才会重新扫描并加载新版本。旧版插件已备份在 `work/install-backup/`。

## 2026-12-02：笔记镜像结构重构（拆分 + 相位 + 两处数据安全修复）

背景：`note-sync.ts` 原来 639 行，混了「推送编排 / 设置合并 / 库级笔记写入 / 索引 / 清理」五件事，且有两处结构缺陷会让数据被静默跳过。本次只改**代码结构与执行顺序**，**不改笔记数据格式**（存量笔记与跨设备兼容不受影响）。

### 拆分

| 文件 | 职责 |
| --- | --- |
| `note-sync.ts` | 只做编排：脏集合、增量/全量推送、拉取还原、条目索引、孤儿清理、调度 |
| `note-sync-settings.ts`（新） | 设置快照三方合并、`pullSettings`、基线 `settingsBase` 读写；`snapshot()` 在未注入设置通道时返回 `null` |
| `note-sync-library.ts`（新） | 库级「期刊信息 / 设置」笔记写入（`pushLibrary` / `pushJournalPages` / `pushSettings`） |
| `note-sync-types.ts`（新） | `NotePushStats` / `NotePullStats` / `NoteSyncStatus`，避免循环依赖；`note-sync.ts` 继续 re-export，外部导入路径不变 |

### 相位并入 canonical

- 新增 `NOTE_SYNC_LIFECYCLE`（`idle`/`running`）与 `NoteSync.status(): { phase, pendingRerun, dirty }`；`docs/state-machines.md` 已自动纳入第 6 节。
- 镜像没有终态：推送是持续增量过程，空闲即 `idle`、正在推送即 `running`。

### 两处数据安全修复

1. **拉取版本戳顺序**：`pull()` 原先在应用记录**之前**写 `pullStamps`；任一条 `putRecord` 失败，这批笔记就被永久当成“已处理”跳过（静默丢数据）。现在改为**应用成功之后**才推进版本戳，失败时下次重新拉取（新增测试覆盖）。
2. **增量推送回落**：`pushTargeted` 找不到宿主/索引不可用时返回 `null`，旧代码直接返回空统计，变更被静默丢弃。现在回落到全量推送（`runPushAll`），宁可多写一次也不丢更新（新增测试覆盖）。

### 验证

- `tests/integration/note-sync*.test.js` **19/19**（原 16 项 + 版本戳顺序、回落全量、status 三项新用例）；`note-sync-settings` 4/4。
- 全量：integration **497/502**（5 项既有失败）、core 121/122、ui 290/292、agent 163/163、storage 120/121；`npm run typecheck`、`npm run check:imports` 通过。

### 未做（需单独决策，涉及数据格式）

- 删除传播/墓碑：镜像没有墓碑，跨设备删除可能被下一次推送写回；修复需要提升笔记 schema 版本并处理降级兼容。
- 笔记布局（例如合并成索引笔记、减少每篇一条笔记的数量）会改变存量用户数据，未动。

## 2026-11-17：0.5.12 停用的引文来源不再撑着「+」

- **现象**：补全后个别条目仍带「+」，再点补全像被跳过。例：`5CBCZEQR`
  （DOI `10.2528/pier04040901`）被引 83 条、OpenAlex 已抓完，只剩 Semantic Scholar
  「来源处于限流等待，保留断点」（无游标、0 条）；本机只有 `pe-source.openalex`，
  S2 没有 Key，匿名一直被 429。
- **根因**：`citationGraphPending()` 按**缓存里的全部覆盖记录**算 pending。来源被停用后旧记录仍在，
  于是「+」永远消不掉、每次补全还去重试一个不用的来源。0.5.11 已保证会真的尝试该条目
  （见 `tests/ui/citation-real-record-repro.test.ts`），但没人能把它补完。
- **修法**：`StorageService` 增加可选端口 `activeCitationProviders()`；`readCitationSummary`
  返回前用「当前启用来源」过滤覆盖记录重算 `pending`（覆盖记录原样保留，重新启用即恢复；
  未注入端口时行为不变）。装配层从 `settings.citations` 同步计算并按原始字符串缓存；
  未保存过设置时用默认来源。
- 验证：新增 `tests/modules/storage/citation-providers.test.ts` 3 项与
  `tests/ui/citation-real-record-repro.test.ts` 1 项；`modules/storage` + `ui` + `integration`
  共 843 项 838 通过，5 项失败在干净 HEAD 工作树上同样复现（2 个 PDF 抽取环境、2 个 xhtml
  顺序、1 个编号格式基线）；`tsc` src/test 通过。
- 未做：真实 Zotero 安装后目视确认停用 S2 时「+」消失（安装由用户发起）。

## 2026-11-16：0.5.11 带「+」的引文条目被整轮跳过

- **现象**：被引/文献列带「+」的条目，补全时有的一个请求都不发就被记成跳过；另一类反过来，
  来源被本轮停用后条目丢掉「+」，实际那个来源一条都没抓到。
- **根因 1**：`ui/scan-controller.ts` 把「本轮有来源被停用」(`pausedCitationDirections`) 当成
  「这个方向没活可干」，在 `fillGaps` 列循环和 `executeCitations` 方向循环里直接 `continue`，
  后面每一篇带「+」的条目都连请求都不发。
- **根因 2**：`modules/citations/resume.ts` 停用来源统一写「来源本次任务已停用，已保留断点」，
  而 `citationGraphPending()` 只认游标或「限流/超时」，于是条目被判成已抓完、「+」消失。
- **修法**：去掉两处方向级跳过（限速仍由 `rateLimiter` 与 per-task `denied` 负责，被停用来源
  不发网络请求）；`pausedCitationDirections` 只用于状态行提示。全部来源停用时该篇写
  `skipped` 并注明「引文接口本次全部停用…」，汇总从「跳过」里减去、单列「引文待续抓」。
  `denied` 改成记录原因：限流→「来源本轮已限流停用，保留断点」（可续抓），
  `access_denied`→「来源本次任务已停用：access_denied」（不自愈，不算待续抓）。
- 验证：新增 `tests/ui/citation-pending-skip.test.ts` 3 项（先红后绿）；更新
  `tests/ui/citation-resume.test.ts` 的方向暂停用例（抓取次数 3→4）；`tests/ui/*`、
  `tests/modules/citations/*`、`tests/core/*` 共 441 项，438 通过，3 项为既有基线
  （两个 xhtml 脚本顺序、agent 默认权限含 `write_collection`）；`tsc` src/test 通过。
- 未做：真实 Zotero 安装后对带「+」条目的实机复测（安装由用户发起）。

## 2026-11-12：0.4.26 关键词写完立刻被清空（界面状态）

- **现象**：关键词能查到，写入完成后列表一重画就变回空白/「尚未查询关键词」。
- **根因**：`fillGaps()` 每列写完都会 `scanLocalItems` 重读本地状态并用 `{...row, ...fresh}` 覆盖当前行，
  保留列表只有 abstract/fulltext/metrics/citations/affiliation，**漏了 `keywords`**；本地重读走
  `blankItem()`，关键词是 `not_requested`，`existingKeywords` 又取打开窗口时的旧快照（写前为空），
  于是刚写入的关键词立刻从列上消失。`update()` 与 `refreshLocal()` 有同样问题。
- **修法**：`update()` 与 `refreshLocal()` 保留上一轮关键词结果；关键词写库成功后用
  `refreshLocalFacts()` 重读 `tags`（`keywordTagsOf`）写回该行与 `localFacts.keywordTags`；
  每篇开始的本地事实刷新也把 `tags` 折成 `keywordTags`。
- 验证：新增 `tests/ui/scan-keyword-state.test.ts` 2 项；`tests/ui/*` 268（266 通过，2 项既有 xhtml
  脚本顺序基线失败）、`storage/tags-items` 20/20、相关集成 4 文件 23/23；`tsc`（src/test）通过。
- 未做：真实 Zotero 安装与「只勾关键词列」的实机复测（安装由用户发起）。

## 2026-11-12：0.4.25 关键词写入修好（命名空间前缀）

- **根因**：`executeKeywords` 传 `kw:${keyword}`，而 `storage.writeTags` 校验 `pe/` 命名空间后**整批拒绝**，
  所以一个标签都没写进库（查 `zotero.sqlite`：0 个 `pe/kw:`）。扫描阶段是成功的，界面会短暂显示候选，
  写入被拒后重画即消失——完全对得上「偶尔显示几个后被删掉」。原注释「由 storage 统一拼 `pe/` 前缀」是错的。
- **修法**：`contracts/abstract.ts` 新增 `keywordTagOf(term)`（唯一负责拼 `pe/kw:<term>`）；
  `ui/scan-controller.ts` 改用 `keywords.map(keywordTagOf)`；两处误导注释改为「storage 校验命名空间、不补前缀」。
- 验证：`tsc` 通过；新增 3 项断言（storage 裸 `kw:` 被拒 + `pe/kw:` 写入；controller 传入完整标签名；
  `keywordTagOf` 前缀）；全量 **1506 项 / 1501 通过 / 5 失败**（5 条既有基线）。

## 2026-11-12：0.4.24 移除 AI 关键词索引（只留作者关键词）

- **范围（用户确认）**：彻底移除 AI 标签输出/生成/存储与相关界面；词库（术语表）一并移除；
  已存在的 `keyword_index` 记录直接清除不备份。公共契约升到 **1.4.0**。
- **删除**：`src/modules/keywords/`、`src/contracts/keywords.ts`、`app/ai-keywords.ts`、
  `app/keyword-catalog.ts`、`app/term-library.ts`、`windows/terms.ts`、`ui/terms.ts`、
  `ui/keyword-catalog.ts`、`dom/terms-window.ts`、`dom/keyword-catalog-window.ts`、`content/terms.xhtml`；
  `scripts/build.mjs` 的 terms bundle（18 → 17 个 bundle）。
- **契约**：删 `KeywordsService`/`StorageService.keywords`/`AgentContentReader.readKeywords`/
  `AgentKeywordView`/`AgentSurface.getKeywords()`/`get_keywords` 工具（工具数 15 → 14）；
  `STORAGE_RECORD_KINDS` 保留 `keyword_index` 字面量，仅用于一次性清理旧记录。
- **界面**：文库列表「关键词」列改读条目 `pe/kw:` 标签（同步内存数据、不读记录）；
  扫描窗口详情卡的关键词格改显示作者关键词（`scanned.keywords`）；AI 总结只剩简记输出；
  设置里去掉「新词容器容量」「写入 Zotero 标签」；工具菜单不再有词库入口。
- **同步**：`note-sync`/`cloud-sync` 记录种类去掉 `keyword_index`；云快照里旧的
  `term:`/`alias:`/`pending`/已删除的 `ui:` 键一律忽略而不是判定格式无效。
- **一次性清理**：启动 2.5 秒后（界面已可用）清空 `keyword_index` 记录，标志位 `keywordIndexPurged`。
- **推荐**：去掉关键词「主题重叠」理由与 `keywordProbeLimit` 设置（仍用引文图 + 期刊指标）；
  推荐种子的 `keywordCount` 改为作者关键词标签数（去重）。
- 验证：`tsc`（src/test）通过；全量 **1504 项 / 1499 通过 / 5 失败**（5 条为既有基线失败）。

## 2026-11-12：0.4.23 引文「+」的抓取预算与跳过原因

- **根因**：补全的引文预算 `maxEdges=MAX_SAFE_INTEGER` 且不限页数，一篇 800 条参考文献的文献会
  在单篇里连着翻十几页（每页 1.1s 限流间隔），后面几十篇轮不到；用户停止后剩下的全成「未执行」。
  现在 `contracts/citations.ts` 的 `CitationBudget` 新增可选 `maxPagesPerProvider`，
  `modules/citations/resume.ts` 取 `min(预算, deps.maxPagesPerProvider)` 作为本次页数上限，
  超限写 `truncatedReason='本次已翻 N 页，下次补全从游标继续'`；
  `ui/scan-controller.ts` 的 `CITATION_BUDGET` 设为 5 页，排序用新常量 `CITATION_ORDER_BUDGET`（不限页）。
- **写计划与执行对齐**：`ui/write-plan.ts` 原来只在「两个方向都抓完」才跳过引文写入，导致
  只勾「参考文献」时仍为已抓完的方向规划空写入。现在按**已勾选的列**判断
  （`needsDirection` + `orderUnconfirmed`），并补上「参考文献抓完但原文编号未确认 → 仍要排一次序」
  （`参考文献`/`排序` 任一勾选 + 本地 PDF + 总数>0 + `referenceOrderConfirmed===false`）。
- **跳过原因**：`executeCitations` 在没有方向可抓时返回明确 `skipped`（不再落到 `cancelled` 兜底），
  限流时说明「引文来源本轮被限流，断点已保存，稍后再点补全会继续」。
- 验证：`tsc` 通过；resume + write-plan **21/21**；相关 UI/集成 9 文件 **100/100**；
  全量 **1616 项 / 1611 通过 / 5 失败**（原基线 6 条中的「抓完来源不等于完成排序」已修好）。

## 2026-11-12：0.4.22 插件按需运行（性能）

- **根因**：`item-tree-columns` 的 `dataProvider` 原先「同步取，取不到就当场读」，而 `loadValues()`
  一次读 8 类记录（机构/简记/额外字段/关键词/指标/设置/身份/两向引文）。Zotero 每个可见单元格问一次，
  于是浏览几千条的文库 = 滚动中上万次记录读取，这是「Zotero 经常无响应」的主因。
- **改法**：`dataProvider` 改为纯读缓存，未命中只 `enqueue`，永不读盘；新增 `pending`/`drain`/`queueDrain`，
  每批 4 条、`setTimeout(0)` 让出，读完去抖重画可见行。`invalidate(items)` 传条目时入队加载，
  不传时只清缓存（可见行下次渲染按需取数）。
- **失效入口**：`putRecord` 钩子（`itemRefFromRecordKey`）、Notifier `item/add`（按 `ids` 解析条目）、
  `onItemSaved`、关键词词库 `onChanged`、`invalidateMetricColumns()`、设置里的「完整推送」。
- **去掉 `ttlMs`**：缓存只按事件失效，避免滚动时集体过期重算。
- `composition.ts`：`pruneExpiredHistory` 加 `retention.lastPruned` 门槛，24 小时内最多跑一次
  （它要整份读写 store）。顺带修好一处被写坏的日志文案。
- 验证：`tsc --noEmit` 通过；item-tree-columns + column-picker **14/14**；全量 **1614 项 / 1608 通过 / 6 失败**
  （6 条为既有基线失败）。

## 2026-11-12：0.4.21 期刊窗口接线修复 + 折叠树 UX

- **期刊窗口打不开**：`windows/scan.ts` 只加了 `editJournals` 的类型声明，漏了传进 `createScanController`，
  于是点击只返回「期刊编辑入口不可用」写进 title。已补 `editJournals: args?.editJournals`；
  该段被写坏的中文提示（编辑期刊相关）一并修正。
- **折叠图标变问号**：`dom/recommend-network.ts` 的 `▸/▾` 曾被写成 `?`；已恢复（收起 ▸ / 展开 ▾）。
- **点分支不再收起下拉**：`choose()` 里对 `hasChildren` 的行只选中 + 展开、保持 `pickerOpen`；
  叶子行才收起下拉。箭头点击仍只切换折叠。
- 验证：全量 1608 通过 / 6 失败（既有基线）；scan-window 新增期刊格点击用例，recommend-network 补图标与点击行为断言。

## 2026-11-12：0.4.20 网络居中 + 收藏夹树 + 期刊二级窗口

- **网络居中**：`layoutRecommendationNetwork(graph, width, height?)` 新增容器高度；
  `offsetX/offsetY` 让中心格位落在画布正中（原来贴左上角）。视图传 `host.clientHeight`。
- **收藏夹可折叠**：`RuntimeCollection` 加 `parentID`；`app/ui.ts` 换算 `parentKey` 传入窗口；
  下拉按树渲染（缩进 + `▸/▾` 折叠），默认只展开当前目标路径。
- **期刊二级窗口**：新增 `app/adapters/manual-journal-list.ts`、`ui/dom/journal-list.ts`、
  `ui/content/journal-list.xhtml`、`app/windows/journal-list.ts`（已加入 `scripts/build.mjs`）。
  期刊名称可搜索库内期刊（来自 `journalCatalog.list()`），分区/IF 只读并随选择自动填；
  保存写条目 `pe-journal` 额外字段行。接线：composition → windows/scan → scan-controller.editJournals →
  期刊名称单元格 `data-edit-kind="journal"`。
- 验证：全量 1607 通过 / 6 失败（既有基线）；新增 journal-list 测试 5 项、recommend-network 2 项。

## 2026-11-11：0.4.19 修好国家下拉「看不见」

- 根因：① 只靠 `element.hidden` 控制显隐，chrome 是 XHTML 文档，属性不总映射；
  ② 下拉 `position:absolute` 在表格单元格里，被外层 `overflow:auto` 的列表容器裁掉。
- 修法：`setOpen()` 同时改 `hidden` 属性与行内 `style.display`；`positionIt()` 用
  `getBoundingClientRect()` 改成 `position:fixed; z-index:9999`；`focus/click/mousedown` 都会展开；
  `className` 之外再写 `class` 属性。
- 验证：全量 1599 通过 / 6 失败（既有基线）；国家列表 UI 10 项 + 机构列表集成 4 项通过。

## 2026-11-11：0.4.18 国家下拉按新准则重做

- `country-options.ts`：代码表 ~90 → **完整 ISO 3166-1 alpha-2（249）**；新增 `allCountryOptions()`。
- `dom/affiliation-list.ts`：国家单元格重写——聚焦/空输入展开全部（9 行滚动）、输入过滤、
  点击选中、回车/失焦取首个匹配、无匹配时"有原值恢复 / 新建行清空"、`Esc` 恢复；
  删除「使用自定义名称」项，不再用 `resolveCountryText()` 落库。
  修掉"空输入按回车无反应"（原判断把空串当成"未改动"）。
- `affiliation-list.xhtml`：`.country-suggest` 限高 198px + 滚动；新增 `.country-empty` 提示行。
- `app/adapters/manual-affiliation-list.ts`：保存时只保留有 `countryCode` 的国家行；
  机构行 `countryName` 一律置空。
- 测试：`tests/ui/affiliation-list.test.ts` 10 项、`tests/integration/manual-affiliation-list.test.ts` 4 项通过；
  全量 1599 通过 / 6 失败（既有基线）。

## 2026-11-11：0.4.17 拉取也改增量

- `zotero-note-mirror.ts`：`NoteRuntimeItem` 补 `dateModified?/version?`；新增
  `scanWithStamps(libraryId, stamps?)` → `{ notes, stamps }`，整组版本戳未变就跳过多段拼接与解码；
  `scan()` 保留旧签名（内部委托）。
- `note-sync.pull()`：从偏好 `noteSync.pullStamps` 读版本戳 → `scanWithStamps` → 写回新版本戳；
  一条都没变时直接返回 `{notes:0,applied:0}`，连本机记录都不读。
- 测试夹具 `FakeItem` 增加 `dateModified/version`（每次 `saveTx` 递增）；`note-sync` 夹具补偏好存储。
  新增「拉取也是增量：没变化的笔记不解码」。全量 1597 通过 / 6 失败（既有基线）。

## 2026-11-11：0.4.16 只有「完整推送」按钮做全量

- `note-sync.ts`：`push()` 改为**纯增量**（无脏记录直接返回 0，不再隐式全量）；
  新增 `pushAll()`（原全量体，方法名改掉）与 `pushJournalPages()`（只重写库级期刊分页）；
  指标记录走 `pushJournalPages()`，条目/引文走 `pushTargeted()`。
- `composition.ts`：启动后台任务不再 `push()`，只 `pull()` + 一次性迁移/清理；
  `migrateSettingsToNotes()`（首次启用迁移）改用 `pushAll()`；`paneHandle.noteSync.pushAll` 暴露给界面。
- 设置：`settings.xhtml` 工具栏在同步开关同一行加 `#btn-push-notes`「完整推送」；
  `cloud-sync-settings.ts` 接 `pushAll()` 并回报写入/跳过/无归属条数。
- 测试：note-sync 用例初始化改 `pushAll()`、增量用 `push()`；新增「无脏记录时 push 什么都不做」；
  新增设置按钮测试。全量 1596 通过 / 6 失败（既有基线）。

## 2026-11-11：0.4.15 推送改为定向增量（不再全量检查）

- `note-sync.ts` 新增 `dirty` Map；`schedule(delayMs?, touched?)` 接收 `{kind,key}`。
  composition 的 `putRecord` 钩子改为 `noteSyncRef?.schedule(undefined, { kind, key })`（摘要仍跳过）。
- 新增 `pushTargeted(batch)` + `recordsOfHost(item, index)`：
  - 条目作用域记录按 `库ID/条目键` 定位宿主；引文按 DOI 定位并只认 itemKey 最小的宿主；
  - 只 `backend.getRecord()` 取该宿主自己的记录，重建这一条笔记；
  - `metrics`、找不到宿主、索引不可用时返回 null → **回落全量**（孤儿检查与库级分页仍由全量负责）。
- `push()` 顺序：先清空 `dirty` 试增量 → 不能增量才走原全量路径。
- 验证：全量 1595 通过 / 6 失败（既有基线）；新增「增量推送只处理 1 条笔记」测试。

## 2026-11-11：0.4.14 笔记写入只重算变化的那条

- **哈希前置**：`zotero-note-mirror.writeInto()` 先算内容哈希；若现有各段的 `hash/part/total`
  与新内容一致，直接返回「内容未变化」，**不再 base64+gzip**（原来先编码再比对）。
- **索引缓存**：`note-sync.indexOf()` 结果缓存 30 秒（`INDEX_TTL_MS`），新增 `NoteSync.invalidateIndex()`；
  composition 的 `Zotero.Notifier` 监听在 `item` 事件上先失效索引，再决定是否 `schedulePurge`。
- **跳过无意义推送**：`putRecord` 钩子里 `kind === 'abstract'` 不排推送（摘要记录不进笔记）。
- 沿用上版：推送重叠保护、5 秒防抖、索引遍历每 100 条让出事件循环。
- 验证：全量 1594 通过 / 6 失败（既有基线）；笔记层 31 项定向测试全过。

## 2026-11-11：0.4.13 性能修复（Zotero 卡死）

- **引文网络种子池上限**：`app/ui.ts` 新增 `RECOMMEND_SEED_LIMIT = 40`，整库/大收藏夹打开时
  只取前 40 条做种子（`materialPool`），否则会为上千条各读身份/摘要/两份引文图。
  `app/material.ts` 的 `collectLocalMaterials` 每 8 条、`app/recommend-seeds.ts` 每 5 条让出事件循环。
- **种子补抓上限**：`recommend-controller.ts` 新增 `SEED_FACT_LIMIT = 10`，`refreshSeeds()` 只补前 10 个，
  且逐个 `setTimeout(0)` 让出。
- **深打分预算**：`PREFILTER_LIMIT` 60 → 30；`service.ts` 新增 `yieldToEventLoop()`，
  元数据回填每 3 篇、候选打分每 3 个让出一次。
- **笔记同步**：`note-sync.indexOf()` 每 100 条让出事件循环；`schedule()` 防抖 2000→5000ms；
  `push()` 加 `pushing/pushAgain` 重叠保护（重叠时只记标记，结束后合并成一次）。
- 验证：全量 1594 通过 / 6 失败（既有基线）；笔记同步+镜像+推荐 114 项定向测试全过。

## 2026-11-11：0.4.12 导入下拉列出文库 + 全部收藏夹，默认定位当前收藏夹

- **问题**：下拉只有「文献库：我的文库」一项，收藏夹一个都没列，也没默认选中当前收藏夹。
- **做法**：`createNetworkView` 的选项从 `libraries` 扩成 `libraries + collections`，
  内部统一成 `targetChoices()`（`{kind:'library'|'collection', libraryId, collectionKey, label}`）：
  先文库（只入库），再该库全部收藏夹（`getByLibrary(id, true, false)`，含子收藏夹），
  多库时收藏夹项标注所属库；收藏夹项加 `.is-collection` 缩进。
- **默认目标**：`defaultTarget()` = 打开窗口时的收藏夹，其次当前文库；选中项存成
  `{ libraryId, collectionKey }`，导入时传给 `importCandidate(key, { libraryId, collectionId })`。
- 接线：`app/ui.ts` 新增 `recommendCollections()`，与 `recommendLibraries()` 一起经窗口参数传入。
- 验证：全量 1594 通过 / 6 失败（既有基线）；新增「下拉列出文库与全部收藏夹，默认停在当前收藏夹」。

## 2026-11-11：0.4.11 国家列表合并单列 + 输入即检索的下拉

- `ui/dom/affiliation-list.ts`：国家列表表头由「编号/国家/显示名称/操作」改为**「编号/国家/操作」**，
  行内不再渲染只读的显示名称单元格——输入框自己做显示（`formatCountryLabel` 规范化）。
- 输入框升级为真正的 combobox：`role="combobox"` + `aria-expanded`，输入即检索；
  下拉里**永远补一项「使用自定义名称：xxx」**（`data-custom="true"`），
  所以「输入的国家不在列表里」时回车也有结果；选中后 `#status` 显示「已使用自定义国家名称」/「已选择 …」。
- `country-option.custom` 用灰字 + 上分隔线区分。
- 验证：`tests/ui/affiliation-list.test.ts` 8 项通过（新增「输入不存在的国家也有下拉选项，回车一定有反应」）；
  全量 1593 通过 / 6 失败（既有基线）。

## 2026-11-11：0.4.10 修好「看不到加入文献库」

- **根因一**：`render()` 的默认 `activeId` 是「第一个已选文献」，而导入行只属于候选 →
  打开窗口时详情里根本没有导入按钮，必须先点右栏卡片。
  修复：首次渲染若未选中节点且已有候选，自动选中 `candidate:<第一篇 key>`，
  并通过新增的 `onSelect` 回调让右栏卡片同步高亮（`recommend-window` 用它维护 `selectedKey`）。
- **根因二**：`libraries` 为空时下拉是空菜单。修复两层兜底：
  `app/ui.ts` 的 `recommendLibraries()`（`Zotero.Libraries.getAll()` → 名称兜底 → 当前文库单项），
  以及视图侧 `libraryChoices()`（空列表时给「当前文献库」一项）。
- 验证：全量 1592 通过 / 6 失败（既有基线）；新增「打开就选中第一篇推荐，文献库下拉总有选项」。

## 2026-11-11：0.4.9 热门期刊红色 + 文献库下拉（向上弹出）

- **配色**：`NetworkNode.hot` 由候选 `reasonFacts` 里的 `top_journal` 决定；`paper-node.is-hot` 用红色
  （`#c62828` / 深色 `#ff6b6b` + 淡红填充），其余候选保持蓝色，已选文献仍为绿色。
- **文献库下拉**：`import-actions` 里由原生 `<select>` 改为自绘 `button.library-trigger` +
  `div.library-popup`（`bottom:100%` 向上弹出、`background:Canvas`、悬停/选中高亮、键盘可选）。
  原生 select 在 chrome 窗口里出现「透明字体、无法选中」的问题就此消失。
  `.detail-box` 改 `overflow:visible`，`.detail-text` 自己滚动，避免菜单被裁。
- **换库导入**：`StorageService.addItemFromIdentity` 增加可选第四参数 `{ libraryId }`；
  storage 用 `target?.libraryId ?? options?.libraryId ?? null` 解析目标库。
  控制器 `importCandidate(key, { libraryId, collectionId })`：省略 → 用窗口目标；`collectionId` 空 → 只入库；
  指定另一库 → 该库新建（收藏夹不跨库）。
  文库列表由 `app/ui.ts` 用 `Zotero.Libraries.getAll()` 读出，经窗口参数 `libraries` / `currentLibraryId` 传入。
- 验证：全量 1591 通过 / 6 失败（既有基线）；新增热门配色、下拉展开/默认选中、换库导入的断言。

## 2026-11-11：0.4.8 网络节点间距放大 1.5 倍

- `layoutRecommendationNetwork` 的格位间距改为 `(2×最大半径 + 8) × 1.5`，缩放下限同步改为
  `2×最大半径 × 1.5`（宽度不足时才缩到该下限，节点仍不重叠）。
- 测试补充：同层节点到中心距离 = `(2×最大半径 + 8) × 1.5`（误差 ≤1.5px）。
- 验证：全量 1590 通过 / 6 失败（既有基线）。

## 2026-11-11：0.4.7 库内打开也能导入 + 收藏夹下拉 + 三区域边框

- **修复**：`importCandidate()` 原来在 `!state.collection` 时直接拒绝，导致文献库中打开时按钮永远灰。
  现在签名是 `importCandidate(key, target?: { collectionId?: string | null })`：
  - 省略 `target` → 用窗口目标收藏夹；`collectionId` 为空 → **只加入文献库**（`addItemFromIdentity(work, null)`）；
  - 已在文库的候选（`work.item`）在「仅加入文献库」目标下直接标记已加入，不重复建条目；
  - 只有「已在当前收藏夹」或刚导入过才禁用。
  `RecommendControllerOptions.libraryId` 新增，用于没有目标收藏夹时确定文库。
- **收藏夹下拉**：详情框新增 `#import-actions`，按钮 + `.import-collection` 下拉。
  收藏夹列表由 `app/ui.ts` 用 `Zotero.Collections.getByLibrary(libraryID)` 读出，
  经窗口参数 `collections` 传入 `mountRecommendWindow` → `createNetworkView(doc, controller, { collections })`。
- **UI**：`.network-body` / `.citation-side` / `.detail-box` 各自 1px 全边框 + 圆角；
  详情框拆成 `.detail-text`（文字）与 `.detail-actions`（按钮+下拉）。
- 验证：全量 1590 通过 / 6 失败（既有基线）；新增库内导入与指定收藏夹的测试。

## 2026-11-11：0.4.6 网络图改为蜂窝（六边形）等距布局

- 用户反馈「多篇已选文献时只有一篇在中间、旁边围一圈」不对；改为**按重要程度沿六边形层层展开**。
- 新增 `hexSlots(count)`：第 0 层 1 格、第 1 层 6、第 2 层 12、第 3 层 18……层内按极角排序。
- `layoutRecommendationNetwork` 重写：节点按「已选文献（被引降序）→ 选中候选（关联度、热度）」
  依次占用格位；轴向坐标转像素 `x=s·(q+r/2)`、`y=s·r·(√3/2)`；间距取「2×最大半径+8」，
  超出宽度时整体缩小（下限 1.35×最大直径）。
- `PositionedNode` 增加 `ring`（层数），`NetworkLayout.center` 现在是中心节点的坐标。
- 验证：全量 1589 通过 / 6 失败（既有基线）；新增蜂窝布局测试（层数 0/1/1/1/1、同层等距、
  任意两点 ≥ 最大直径、全部在画布内、`hexSlots` 容量与唯一性）。

## 2026-11-11：0.4.5 网图只显示选中的那一篇；推荐文献补齐题名/年份/期刊

- **图上只留一篇候选**：`buildRecommendationNetwork(state, { focusCandidateKey })`。
  省略该参数 = 不限制（供直接调用与测试）；`null` = 只画已选文献；字符串 = 只画那一篇。
  视图默认 `null`，右栏点选后传 `candidate:<key>`；详情默认显示被引最高的已选文献。
- **修交互 bug**：右栏 `pick()` 原来传裸 DOI，而节点 id 是 `candidate:<key>`，高亮一直没生效。
- **候选元数据回填**：新增 `modules/recommendations/metadata.ts`（`createWorkMetadataFetcher`）。
  引文来源的一跳邻居常只有 DOI → 先 OpenAlex（title/publication_year/primary_location/authorships），
  拿不到题名再退回 Crossref（title/container-title/issued/author）；`mergeMetadata` 只补空缺。
  只在精算阶段对 `visible` 候选执行（≤ maxCandidates），无 DOI 不发请求。
  `RecommendationsServiceDeps.workMetadata` 可选，composition 用 `createWorkMetadataFetcher({ http })` 接线。
  该文件自带 `asRecord` / `normalizeDoiLoose`，**不跨模块 import**（否则越界导入检查失败——这轮踩过一次）。
- 验证：全量 1588 通过 / 6 失败（6 条为既有基线）；新增 metadata 测试 4 项。

## 2026-11-11：0.4.4 密集网状布局 + 热度/关联度双分数 + 种子信息自动补齐

- **取消年份排序**：`layoutRecommendationNetwork` 从「横轴年份 + 按年分行」改为**放射状密集布局**。
  圆心是被引最高的已选文献，其余已选紧贴首圈；候选按关联度（次热度）由内向外分圈（圈距 34、弧长 26）。
  `NetworkLayout` 去掉 `ticks/unknownX`，改为 `center`。
- **尺寸减半**：`citationRadius` 上限 30→15；标签字号 12px→6px、连线 1→0.6、选中环 2→1.2、
  箭头 7→5、徽标 22px 高→12px。
- **两个分数**：`heatScore()`（被引对数归一 0–100）与 `relevanceScore()`（直接引用 1.0/条 +
  共享参考文献与共同被引 0.5/条，`100·w/(1+w)`）；网络悬停提示、左下详情、右栏卡片第二行
  均显示 `🔥 n · 🔗 n`。
- **种子信息自动补齐**：新增 `RecommendController.refreshSeeds()`，窗口挂载时自动跑；
  缺年份/题目/期刊用 `identity.resolve` 补、缺被引用 `citations.statistics` 补（每个种子至多 1 次）；
  `run()` 先 `await refreshing`（独立 promise，不与 `starting` 互相阻挡）。
- 验证：全量 1584 通过 / 6 失败（6 条为既有基线）。

## 2026-11-11：0.4.3 引文网络窗口只保留四部分

- **用户要求**：只留「引文网络」标题、网络主体、文献详细信息、右侧文献列表与推荐文献按钮。
- **删除**：状态行、「发现关联文献 / 停止」工具栏、图例、「本次依据」折叠表、覆盖度说明、
  候选计数、导入预览行；详情里的被引来源/覆盖度/推荐时间与「直接引用关系」列表一并去掉。
- **布局**：`body` 改为 100vh flex 列；`.citation-layout` 两列（`minmax(0,1fr) 340px`），
  左列 `.citation-main` = 网络（`flex:1`、可滚动）+ 正下方 `.detail-bar`；
  右列 `.citation-side` = 可滚动卡片列表 + 底部固定按钮（不折叠）。
- **单按钮**：只有「推荐文献」一个动作按钮——第一次点跑 `run()`，之后每点一次
  `nextBatch()` 追加 10 篇；异常信息改挂在按钮 `title` 上。
- **详情内容**改为与「条目补全」一致：标题 → 年份·期刊·被引·关联篇数·状态 → DOI·作者 → 推荐理由 → 导入按钮。
- **标题统一**：窗口标题、菜单名、`title` 均为「引文网络」（同步更新固定名称测试）。
- 验证：全量 1584 通过 / 6 失败（6 条为既有基线）；推荐窗口相关 8 项、入口名称 4 项通过。

## 2026-11-11：0.4.2 推荐改两段式：本地初筛 → 定向深抓

- **动机**：`recommend()` 原本是一条直线——对每个种子抓两个方向的引文、再做邻居扩展、再对每个候选查被引与指标，
  最后只显示 10–30 条，中间大量请求白花。
- **`fetchEdges` 新增 `{ cacheOnly: true }`**（`contracts/services.ts`）：只读本地已存引文图，
  缺缓存返回 `not_requested` 并带说明，不发网络请求（`app/citation-cache.ts` 实现）。
- **两段式**：`recommend()` 默认 `prefilter = request.prefilter !== false`。
  1. 初筛：用 `cacheOnly` 读种子引文图建候选，不做邻居扩展；
  2. 精算：按结构强度排序后只保留 `PREFILTER_LIMIT = 60` 篇进入被引/指标/关键词查询。
  结果里写入「本地初筛：候选池 N → 只对前 60 篇…」的 note 与 degradation。
- **本地无缓存时**：直接 `not_found` 并提示「先跑一次补全引用与被引，或关闭初筛」；
  但若初筛期间引文来源本身报错，仍优先给出「引文来源不可用」。
- 验证：全量 1584 通过 / 6 失败（6 条为既有基线）；新增「默认先用本地引文图初筛」回归测试。

## 2026-11-11：0.4.1 推荐打分取消「关键词匹配」分项

- **改动**：`RecommendationScoreName` 去掉 `keyword_match`，默认权重由五项链式改为四项：
  `collection_link 0.40`、`cited_by 0.25`、`impact_factor 0.20`、`top_journal 0.15`（仍强制和为 1）。
- **关键词仍然有用，但只作展示**：`topic_overlap` 推荐理由保留（「共享 N 个关键词」），
  不再进入总分，因此关键词索引不可用时只是理由缺失，不再拉低分数。
- `scoring.ts` 删除该项的分项、标签、缺失文案与 `ScoreInputs.keywordMatchCount`；
  `service.ts` 不再把 `keyword.count` 传给打分（探针仍用于生成推荐理由）。
- 验证：`tests/modules/recommendations/*`、`contracts-v110/v113`、`recommend*` 共 **91 项通过**。

## 2026-11-11：0.4.0 引文网络窗口改成「左三栏 + 右推荐列表」

- **布局**（`recommend.xhtml`）：`grid-template-columns: minmax(0,1fr) 340px`。
  左栏自上而下三段：标题与按钮（`.discover-head`）→ 网状图（`#citation-network`，`flex:1`）→
  选中文献详情条（`#network-detail`，贴在左栏底部）；右栏是推荐文献卡片列表（`#candidate-list`）
  + 表尾按钮（`#btn-more`，每点一次追加一批并继续被顶到最底）。
- **每批 10 篇**：`recommend-window.ts` 新增 `RECOMMEND_BATCH_SIZE = 10`，通过 `setContext({batchSize})` 固定；
  `recommend-controller.ts` 新增 `batchPinned`，窗口显式给了批次就优先于全局「补全批量」偏好，
  没给时仍按原偏好（补全窗口行为不变）。
- **右栏卡片**：两行——标题；年份 · 期刊 · 被引 · 状态。完整推荐理由放 `title` 悬停。
  点击/回车选中后：`network.select(key)` 让图中节点高亮、左栏底部详情条显示该文献，
  同时把导入计划写进工具栏的 `#import-preview`。
- **删掉的旧结构**：顶部重复的 `.top` 块、`#btn-next`「扩展下一批」、`<details>` 里的候选表格 `#results`
  （推荐理由改挂在卡片提示里）；「本次依据」表 `#seeds` 保留在 `<details>` 中。
- **布局取舍**：仍是「年份为横轴 + 面积=被引 + 箭头=引用方向」的有向网，不用力导向——1 跳星形图上
  力导向每次位置都在变，读不出结构；参考 Litmaps/Citation Gecko 的时间轴做法。
- 验证：全量 1583 通过 / 6 失败（6 条为既有基线）；推荐相关 34 项、UI 层 268 项通过。

## 2026-11-11：0.3.176 条目补全新增关键词列；AI 总结移除 AI 标签

- **关键词来源**：新增 `modules/abstract/keywords.ts`（`createKeywordFetcher`），只用两个真的带关键词的来源：
  OpenAlex `keywords[]`、Europe PMC `keywordList.keyword[]`（顺带取 MeSH）。
  实测 Crossref `subject[]` 长期为空、Semantic Scholar 无关键词字段，故不查。
- **与摘要解耦**：摘要「只填空值」，而关键词常在有摘要的条目上缺失，所以关键词单独查询
  （`AbstractService.findKeywords?`，`route-services.ts` 按中英文路线转派）。
- **写库方式**：只写标签，不建新记录类型。`storage.writeTags(item, ['kw:<词>'])`，
  storage 统一拼 `pe/` 前缀；`contracts/abstract.ts` 的 `keywordTagsOf()` 负责读回（兼容带不带 `pe/`）。
  只补空白：条目已有 `pe/kw:` 标签时不再查询、不再写入。
- **界面**：`scan.xhtml` 在「摘要」右边加「关键词」列（`#field-keywords`，`SCAN_COLUMNS.keywords`）；
  列显示个数、悬停与详情行给出完整词表；`FieldSelection.keywords` 可选（缺省开启），
  避免旧调用方全部改动。写入计划新增 `keywords` 写入类型，控制器 `executeKeywords` 落标签。
- **AI 总结移除「AI 标签」**：`ai.xhtml` 删除该列（`#output-keywords`），窗口只保留「简记」输出；
  `createAiController` 的 `outputs.keywords` 固定为 `false`，AI 侧不再生成标签。
  底层 AI 关键词能力保留（`setOutput('keywords', true)` 仍可用），相关测试改为显式开启。
- 实测（公开 DOI）：LIGO 论文 OpenAlex 9 个关键词；BNT162b2 论文 14 个；NEJM 那篇 Europe PMC 作者关键词
  0 个但 MeSH 19 个 → 所以 MeSH 只随 Europe PMC 返回，不写标签。
- 验证：全量 **1583 通过 / 6 失败**（这 6 条为既有基线：Agent 材料接线、场景·仅PDF、接口返回位置、
  抓完来源不等于完成排序、pdf-identity.xhtml 与 reference-order.xhtml 的 script 顺序）；
  新增 `tests/integration/keywords-fetch.test.ts` 5 项通过；UI 层 270 项通过（除 2 条基线）。

## 2026-11-10：0.3.175 期刊分页改为 30 条/页（一页正好一条笔记）

- 用户要求每页就是一条笔记，不要 `(1/3)` 段号。
- `LIBRARY_JOURNAL_PAGE_SIZE` 100 → **30**。实测本机 408 条：切成 14 页，每页正文
  2,896–9,556 字符（最大 9,556 < 12,000），**每页 1 条笔记，无段号**；
  库级合计 14 条期刊笔记 + 1 条「UI 设置」= **15 条笔记**（100 条/页时是 11 + 1 = 12 条，但有段号）。
- 读回验证：15 条笔记可完整拼回 408 条期刊记录与设置。
- 验证：笔记层 31 项定向测试通过；类型检查通过。

## 2026-11-10：0.3.174 默认标题不入哈希（0.3.173 的修正）

- 0.3.173 把标题并进内容哈希后，老笔记的哈希全部变化，升级后整库 984 条笔记会集体重写一次。
- 修正：只有**非默认标题**（库级的 `UI 设置` / `期刊信息 …`）才参与哈希，条目笔记哈希保持不变。
- 验证：笔记层 31 项定向测试通过；类型检查通过。

## 2026-11-10：0.3.173 期刊列表单向查询、库级只剩两条子笔记、分页按内容命名

- **期刊列表单向查询**：`live-metrics.ts` 的 `writeMetrics` 回写条件加上 `incoming.length > 0`——
  只有本次真的抓到新指标才写入期刊列表；命中缓存直接补入分区/IF 后**完全不写回**。
  实测 `metrics` 记录每条平均 1223 个字符（gzip+base64），每次命中缓存都回写会让整库反复重传。
- **库级只存两件事**：容器条目 `Paper Enricher 数据（库）` 下只剩
  `UI 设置`（`ui:*` + `module:*`，一条笔记足够）与 `期刊信息 第 a–b 条（共 N 条）`（按 30 条/页分页）。
- **分页实现**：`zotero-note-mirror.ts` 的 `libraryEntries/recordsOfEntries/mergeRecords` 把库级记录摊平成
  「一条期刊一份」再按 `LIBRARY_JOURNAL_PAGE_SIZE = 100` 切页；第 1 页沿用旧标签
  `paper-enricher-data-journals`，第 n 页用 `-n` 后缀，`readLibrary` 按标签分组拼回全部记录。
  页数变少时旧页连同其分段一起移入回收站。
- **标题写明范围**：`buildNoteHtml` 增加 `title` 参数，标题参与内容哈希（改标题即重写），
  于是条目列表里直接看到 `UI 设置`、`期刊信息 第 1–100 条（共 408 条）(1/10)`。
- **停止同步词库/别名/待处理新词**：`note-sync.ts` 过滤 `term:*`、`alias:*`、`pending`，
  推送与还原都不再携带；还原时按本机原值回填，不会把用户本机词库清空。
- 实测分页体量（本机真实 408 条期刊，gzip+base64，用真机同款压缩跑 `createNoteMirror`）：
  **30 条/页** → 14 页，每页正文 2.9k–9.6k 字符，**每页正好 1 条笔记、无段号**，库级共 15 条笔记
  （14 条期刊信息 + 1 条「UI 设置」）。100 条/页时是 11+1=12 条，但需要 `(1/3)` 段号。
  全量正文合计约 92,000 字符（约 226 字符/期刊，批内压缩远好于单条的 1,223 字符）。
  读回验证：15 条笔记可完整拼回 408 条期刊记录与设置。
- 验证：笔记层 32 项、期刊/指标层 33 项定向测试通过；类型检查通过。

## 2026-11-10：0.3.172 双端冲突直接采用本机

- **来源**：`cloud-sync.ts:123` 在 `merged.conflicts.length && !choice` 时 publish('conflict', '请选择冲突项使用哪一端')。
  0.3.171 把 UI 浓缩成一个复选框后，没有任何入口传 choice，于是这句提示成了死胡同。
- **结论**：采用**本机**。`store.json` 是权威，云端那份即将废弃，且迁移本就是"本机 → 笔记"。
- **修复**：`migrateSettingsToNotes()` 里的同步改为 `cloudSync.sync(false, 'local')`；
  `cloudSync.start(choice?)` 新增可选参数，composition 在笔记开关打开时传 `'local'`。被覆盖的云端值仍进 `archive:*` 归档可回查。
- 验证：全量 1577 通过 / 6 条既有基线失败。

## 2026-11-10：0.3.171 同步设置浓缩为一个复选框 + 一次性清理旧同步残留

- **UI**：`settings.xhtml` 的工具栏（与「恢复默认」同一行）加 `#chk-note-sync`；
  `windows/cloud-sync-settings.ts` 重写为**只绑定这个复选框**，不再渲染云同步区块/按钮。
- **语义**：`cloudSyncSettings.note.setEnabled(value)`（异步）：
  勾选 → 写开关 → `migrateSettingsToNotes()`（记录+设置写笔记、清网盘旧设置）→ `cloudSync.setEnabled(false)`；
  取消 → 只写开关。状态回到 `#config-status` 行。
- **一次次清理**：`cleanupLegacySyncState()` 删掉 `cloud-sync-v2-{checkpoint,backup,carry,prune}.json`，
  用 `noteSync.legacyStateCleared` 标记只做一次；不动 `store.json`、不动 Zotero 数据。
- **重要**：`mountCloudSyncSettings` 的 `CloudSyncSettingsHandle` 只剩 `{ note?: NoteSyncControls }`，
  旧的 `sync/pruneArchives/...` 入口不再在 UI 上露出（`cloudSync.pruneWhere` 仍被迁移流程使用）。
- 验证：`cloud-sync-settings` 1/1（重写：无按钮、勾选/取消都调 `setEnabled`）；全量 1577 通过 / 6 条既有基线失败。

## 2026-11-10：0.3.170 接上 Zotero 自带 gzip，93% 条目只占一条笔记

- **关键发现**：Zotero 没有 `CompressionStream`，但有 `Zotero.Utilities.Internal.gzip(data)` /
  `gunzip(binaryString)`（nsIStreamConverter）。gzip 返回"**二进制字符串**"，gunzip 接受它并返回 UTF-8 文本。
- **新编码 `base64+gzip`**：压缩优先级 gzip（真机）> deflate-stream（测试）> 不压缩；旧笔记仍可读。
- **坑**：`parseNoteHtml` 原来只认 `base64` / `base64+deflate`，新增编码未加入白名单会导致读回 null（已修）。
- **实测代价**（743 个有数据的条目、每段 12 KB）：
  不压缩 21.05 MB / **2214 段** / 仅 185 个条目只占 1 条；
  gzip **4.42 MB / 897 段 / 691 个条目只占 1 条（93%）**，最大单条目 约 10 段。
- **仍被拒时**：依次把 `NOTE_MAX_CHARS` 12000 → 8000 → 4000 调小（只改 `zotero-note-mirror.ts` 一处）。
- 验证：`note-mirror` 9/9（新增 gzip 往返 + 段数下降）；笔记相关 30 条全绿；全量 1578 通过 / 6 条既有基线失败。

## 2026-11-10：0.3.169 单条笔记仍过长（58.9 KB 被拒）→ 12 KB/段 + DOI 列表压缩

- **实测**：`1/C2SM3ZTU`（Optical Constants of the Noble Metals）已有 **12 条×58.9 KB** 的切段笔记，
  说明 0.3.166 的切段生效了，但**服务端仍拒收 58.9 KB**（客户端只能看到 413 / Note too long for item）。
  结论：60,000 字符的上限设大了。
- **`NOTE_MAX_CHARS` 60,000 → 12,000**（约 9 KB 原始数据）；100 对象/请求 ≈ 1.2 MB，远低于请求体积限制。
- **引文 DOI 列表压缩**：`doiList`（JSON 数组）→ `dois`（换行分隔字符串），约省 25%；
  `pull()` 读到后立即还原成 `doiList`（`null` 占位也还原），**必须在 `planRestore` 之前还原**，
  否则形状不一致会误判成冲突。
- **容量换算**（用户问的"一条笔记最多多少引用"）：旧 33 字符/DOI ≈ 360 条；新 26 字符/DOI ≈ **460 条/段**。
  2 万被引的条目会切成约 45 段（原来 12 段×58.9 KB = 708 KB，压缩后约 560 KB）。
- **仍被拒时的下一步**：把常量调到 4,000（约 150 条/段），只需改 `zotero-note-mirror.ts` 一处。
- 验证：`note-sync` 10/10（新增 DOI 列表压缩往返）；笔记相关 29 条全绿；全量 1577 通过 / 6 条既有基线失败。

## 2026-11-10：0.3.168 库级只留期刊信息与设置；删条目/合并后自动清理

- **分类（用户确认的规则）**：`metrics` 全量进库级「期刊信息」（之前 218 条被塞进论文笔记）；
  条目作用域记录与能匹配条目的 `citations` 进条目笔记；**无归属记录不再写笔记**，
  只计入 `NotePushStats.skippedOrphans`。
- **删除级联（B 方案）**：`composition` 注册 `Zotero.Notifier` 的 `item` 监听，**只有 `delete`
  （彻底删除 / 合并 erase）才清理**，回收站 `trash` 不动；防抖 5 秒后调 `purgeOrphans()`。
  注册失败只写日志。
- **`purgeOrphans()`**：删掉键指向条目已不存在的记录，以及 DOI 在库里找不到条目的 `citations`；
  `metrics` 不参与（期刊维度）。用 `backend.deleteRecord`（文件后端一次落盘）。
- **一次性清理**：启动时若 `noteSync.orphansPurged` 未置位，跑一次并置位（本机预期 2 条）。
  另留了命令行脚本 `scripts/purge-orphan-records.mjs`（dry-run 默认、`--apply` 写入前备份、
  检测到 Zotero 运行会拒绝）。
- **合并重复条目的影响（已答复用户）**：子笔记跟随迁移，主条目下短暂两条镜像笔记（下次 push 自动收敛）；
  重复条目的记录因 itemKey 消失而变无归属 → 靠本版的删除级联清理。
- 验证：`note-sync` 9/9；笔记相关 28 条全绿；全量 1576 通过 / 6 条既有基线失败。

## 2026-11-10：0.3.167 库级笔记归到一个容器条目（期刊信息 / 设置分开）

- **旧布局**：一条独立笔记（tag `paper-enricher-data-library`，实测 748.7 KB）同时装 `records`（孤儿引文/期刊指标）
  与 `settings`（模块设置/界面偏好/词库）。
- **新布局**：`ensureHost()` 保证存在容器条目 `Paper Enricher 数据（库）`（itemType `document`，tag `paper-enricher-data-host`），
  其下两组子笔记：`…-journals`（records）与 `…-settings`（settings），各自独立编码 + 切段（每段 ≤ 60 KB）。
- **读取兼容**：`libraryGroups()` 优先读容器条目的子笔记；没有容器时回退到旧的独立笔记（`…-library`）。
- **迁移**：`writeLibrary` 写完新布局后把旧独立笔记移到回收站（已在用户库里验证：1 条 748.7 KB）。
- **注意**：容器条目是用户可见的普通条目（`document`），不加入任何收藏夹；它本身不存数据。
- 验证：笔记相关 25 条全绿；全量 1573 通过 / 6 条既有基线失败。

## 2026-11-10：0.3.166 笔记太长无法同步 → 自动切段

- **现场**：本机 `itemNotes` 里 749 条 `pe-data` 笔记共 22.5 MB，最长一条 **801 KB**，库级笔记 **748 KB**；
  Zotero 服务端对单条笔记有长度上限，超了返回 **413 / `Note '…' too long for item`**（`syncRunner.js` 按此匹配），
  该笔记永远上传失败。
- **关键事实**：Zotero chrome 环境拿不到 `CompressionStream`，我们一直走纯 base64 降级（1.33× 膨胀）。
- **修复 1**：`NOTE_MAX_CHARS = 60_000`（base64 字符），超了就切成 `Paper Enricher 数据 (1/N)`，
  `<pre>` 带 `data-part`/`data-total`，读取时按序拼接再解码；段数变少时多余段进回收站。
- **修复 2**（隐藏 bug）：`transform()` 原来先 `writer.write` 后才开始读 `readable`，大块数据下压缩流背压
  会永久挂起（实测 170 KB JSON 直接不返回）；改成先开始消费 readable 再写。
- **修复 3**：每次启动在后台补一次 `push()`（以前只有首次迁移才推），
  已写在库里的超长旧笔记会被切段重写，413 自然消失。
- **测试可控**：`createNoteMirror(zotero, { maxChars })` 允许测试用小阈值，不依赖环境是否有 deflate。
- 验证：`note-mirror` 8/8（新增切段往返、段数减少清理）；笔记相关 25 条全绿；
  全量 1573 通过 / 6 条既有基线失败。

## 2026-11-10：0.3.165 修复开启笔记同步后启动被卡住

- **根因**：0.3.164 把 `noteSync.pull()` 与 `migrateSettingsToNotes()` 放在 `start()` 里 `await`，且在界面挂载之前；
  首次开启要一次写 约 1000 条笔记（每条 `setNote + saveTx`），主线程被占满，
  且这些写入立刻进入 Zotero 同步队列 → 右上角同步指示器长时间常亮。
- **修复 1**：改成 `runNoteSyncInBackground()`，在 `start()` 末尾（界面挂好后）`setTimeout(..., 2000)` 后台执行；
  失败只写日志，不影响插件加载。
- **修复 2**：`note-sync.push()` 每写 20 条调一次 `yieldToEventLoop()`（`setTimeout(0)`），让 Zotero 界面保持响应。
- **日志**：后台任务记录 `applied/kept/conflicts/ms` 与 `pruned/ms`，便于判断是否真的跑完。
- **紧急回退**（写进发布说明）：高级设置把 `noteSync.enabled` 置 `false` → 重启，插件立即恢复。
- 验证：笔记相关 23 条全绿；全量 1571 通过 / 6 条既有基线失败。

## 2026-11-10：0.3.164 设置窗口里加笔记同步开关

- **为何要加**：`noteSync.enabled` 原本只能到 Zotero 高级设置里手动新建，设置菜单里看不到。
- **位置**：`windows/cloud-sync-settings.ts` 的云同步区块末尾（原「清理冲突归档」之下），
  新增 `.settings-subsection`（`settings.xhtml` 里补了分隔线样式）。
- **接口**：`CloudSyncSettingsHandle.note?: NoteSyncControls`（enabled/setEnabled/migrate/pull/cleanup）；
  界面只调用，逻辑仍在 `note-sync.ts`。缺省不传时子区块不渲染（兼容既有装配与测试）。
- **修正 `migrate`**：原来只写设置，条目笔记会是空的；现在 `push()`（记录 + 设置）→ `pruneWhere`（仅有实际删除时才同步）。
- **话术**：开关需重启 Zotero 才生效（启动时才执行 `pull()`），已写在复选框下方。
- 验证：`cloud-sync-settings` 2/2（新增「复选框写开关 + 三个按钮分别调用迁移/还原/清理」、「无入口时不渲染子区块」）；
  全量 1571 通过 / 6 条既有基线失败。

## 2026-11-10：0.3.163 笔记同步瘦身 22%（摘要不入笔记、共享记录单份）

- **不用 HTML 属性的原因**（重要，避免后续重复调研）：`resource/note-editor/editor.js` 的
  `serializeAttributes()` 只写 `data-schema-version` 与 `data-citation-items`，编辑器保存时重序列化文档，
  **schema 外的属性必丢**。属性值确实不进 `fulltext.sqlite`.`noteText`（用库内现有的
  `data-attachment-key` 验证过 0 命中），但不能拿编辑安全换。
- **摘要不入笔记**：`abstractNote` 字段本来就随 Zotero 条目同步，笔记里的 `abstract` 记录是冗余。
  因此 `push()` 直接跳过 `kind === 'abstract'`；换机器时摘要正文靠字段同步，不依赖笔记。
- **共享记录单份**：同一 DOI 引文图 / 同一 ISSN 指标会匹配多个条目，原来逐个复制（实测多占 约 5 MB）；
  现在 `ownerOf(hosts)` 按 `itemKey` 最小者固定为所有者（多台机器选出同一个），只写它的笔记；
  还原侧本就按 `(kind, key)` 去重，不受影响。
- **实测**：1007 条有数据的条目，压前 JSON **21.31 MB → 16.62 MB（-22%）**，压缩后约 3.2 MB。
- **原生字段调研结论**（`resource/schema/global/schema.json`）：journalArticle 只有 `abstractNote` 能承载我们的数据；
  `tags` 只能降级（丢分组/证据），`place` 是出版地（CSL 会用），不能占。
- 验证：`note-sync` 6/6（新增「摘要不产生笔记」「共享记录只进 itemKey 最小条目且他机可还原」）；
  笔记相关共 23 条全绿；全量 1570 通过 / 6 条既有基线失败。

## 2026-11-10：0.3.162 设置/界面偏好/词库也走 Zotero 笔记，清掉 WebDAV 设置数据

- **库级笔记多一段 `settings`**（与 WebDAV 文档同形状），复用 `createCloudSyncData` 的 capture/apply；
  词库写入仍走 storage 边界，不会整体替换 `store.json`。
- **合并规则**：有基线→`mergeSync` 三方合并（双端都改同一项时保留本机并记冲突）；
  **没有基线→以笔记为准**。这一条是必须的：0.3.161 的 `mergeSync` 在无基线时把每个不同键都当冲突，
  新机器会拿不到笔记里的设置（开发中疎在这里，用例直接失败）。
- **WebDAV 侧清理**：开关打开时 `settingsForCloud.capture()` 返回空，合并会判成「本机已删」；
  另用新增的 `cloudSync.pruneWhere(key => …)` 显式删掉 `ui:/module:/term:/alias:/pending`，并立即同步一次。
- **一次性迁移**：启动时若开关打开且 `noteSync.webdavSettingsCleared` 未置位，依次做
  `pull()` → `pushSettings()` → `pruneWhere` → `sync(false)`；失败不置位，下次重试。
- **实例顺序**：`createNoteSync` 依赖设置/词库服务，所以推迟到它们就绪后创建；
  `backend` 的 Proxy 通过 `noteSyncRef?.schedule()` 调用，不能直接抓实例。
- **维护入口**：`paperEnricherApp.noteSync.{enabled,push,pull,cleanup,migrateSettings}`。
- 验证：`note-sync-settings` 4/4、笔记相关共 21 条全绿；全量 1568 通过 / 6 条既有基线失败。

## 2026-11-10：0.3.161 插件数据可改由 Zotero 笔记同步（实验，默认关闭）

- **为什么是笔记**：Zotero 没有插件自定义同步对象的接口，只能借道条目子笔记；条目数据不计入文件存储配额。
- **选择的形式**：每个条目一条子笔记（标题 `Paper Enricher 数据`），
  正文 `<pre class="pe-data" data-encoding="base64+deflate">`；条目作用域记录存单值，
  引文（`doi:…|方向`）与指标（ISSN）存「键 → 记录」映射；库级数据用一条**独立笔记**。
- **判等**：`noteHash = hash({host, records})`，不含 `writtenAt`；内容未变不写，避免推高 item version。
- **合并**（`note-restore.planRestore`，纯函数）：`updatedAt` 新者胜；同时间不同内容记冲突保留本机；
  本机 `affiliation.manualEdited=true` 永不被笔记里的自动结果覆盖（两边都手改时按时间）。
- **接线**：`composition` 用 **Proxy** 包装 `StorageBackend` 挂 `putRecord` 防抖推送（不能用展开对象：
  会丢掉后端原型方法，0.3.161 开发中就因此让期刊目录写入用例失败）；启动时若开关打开先 `pull()`，
  失败只记日志不阻断启动。
- **开关**：`prefs.get('noteSync.enabled') === true`（高级设置），**默认关闭**；关闭时行为与 0.3.160 一致。
- **还没做**：设置类数据（模块开关/界面偏好/词库）仍在 WebDAV；设置窗口无可视化开关；
  真机未开启验证（需用户指定单篇）。维护入口已在 `paperEnricherApp.noteSync`（push/pull/cleanup）。
- 体量（1本机）：1007/1286 条目有数据；明文 20.83 MB（最大单条 621.3 KB）；压缩后约 3–5 MB。
- 验证：`note-mirror` 6/6、`note-restore` 7/7、`note-sync` 4/4；全量 1564 通过 / 6 条既有基线失败。

## 2026-11-10：0.3.160 云同步瘦身（清理冲突归档 + 重写快照）

- **排查结论**：占用 2.39G 的是 Zotero 自己的 PDF 附件同步（`storage/` PDF 2599.9 MB），
  插件数据只有 ~29 MB。但快照里 `citations` 192 条占 24.43 MB（旧未压缩格式，
  现在 1437 条压缩后仅 8.22 MB），`archive:*` 冲突归档 6.06 MB（界面无入口，且被三方合并永久带上）。
- **新增 `CloudSync.pruneArchives()`**：去掉快照里的 `archive:*` 并同步清理本机 `carry`，
  把键记入 `cloudSync.prune`；`perform()` 在合并后从 `data` 里删掉这些键，diff 会以 `null` 传播删除。
- **强制重写**：`writeIncrementalRemote({compact:true})`；`prune` 非空时自动传。
  旧快照与旧分段在新快照写入成功后才删除；旧 checkpoint 读不到分段时走已有的
  `RemoteFileMissing → forceFull` 回退。
- **失败安全**：`cloudSync.prune` 只在 checkpoint 写完后清空；同步失败保留清单下次重试。
  `createCloudSyncState` 的允许键名扩展为 `checkpoint/backup/carry/prune`。
- **UI**：`windows/cloud-sync-settings.ts` 加「清理冲突归档并重写云端快照」按钮，执行后自动跑一次同步并显示结果。
- **本机清理**：`E:\Zotero\paper-enricher\trash-20261110\`（88.71 MB，含 MANIFEST.txt，可回滚）。
- 验证：`cloud-sync-prune` 3/3、`cloud-sync-incremental` 12/12、云同步全部 66/66；全量 1547 通过 / 6 条既有基线失败。

## 2026-11-10：0.3.159 待确认 PDF 排队，补全不再被弹窗卡住

- **队列**（`src/app/pdf-confirmation-queue.ts`）：`enqueue/ pending/ idle`，内部串行 `while` 循环，
  同一时间只有一个 `ask`；`id`（条目+附件+PDF 题名）去重；`position` 把正在弹窗的那个也算一位。
- **工作流**（`adapters/pdf-identity.ts`）：`decide` 拆成 `applyAnswer`（选完后的应用）+ `decide`（问再应用）。
  `verifyItem` 第 7 个参数是队列：有队列时写待确认记录 → `enqueue` → 立刻返回
  `{ok:false,hasPdf:true,pending:true}`；`settleDecision` 负责「PDF 被移走后重新核对」这步，
  同步路径与队列路径共用。`guardExtract` 因 `ok=false` 自然不读未确认 PDF。
- **组合层**：`createJobContextFactory` 提前到 logger 之后创建（队列要用独立上下文），
  后面的 `createJobContext` 改成引用它，避免重复构造；`onSettled` 写入日志便于排障。
- **扫描控制器**：`pdfBlocked=!check.ok&&!check.pending`；待确认也把说明写进 `fieldMessages.fulltext`，
  但不阻断同一批的其他列。
- **AI 摘要**（`app/ui.ts`）：`pending` 时 `readFulltext=false`，只用摘要，不再抛错整条失败。
- 验证：`pdf-confirmation-queue` 4/4、`scan-pending` 1/1、`pdf-identity` 8/8；全量 1543 通过 / 6 条既有基线失败。

## 2026-11-09：0.3.158 中文期刊与国内学位论文走中文路线

- **路线判定**（`src/app/item-route.ts`）：`international` / `chinese-journal` / `thesis`。
  判据只用 `language`（`zh…`）、`itemType==='thesis'` 与**刊名**中文占比 ≥0.3；
  **不看题名**——英文论文常被改成中文译名，按题名判定会误判（首版这么写，全量测试里
  「场景·仅摘要/仅 PDF/无 DOI/多页引文/限流」5 条用例直接失败，已改正）。
- **服务层按路线切换**（`src/app/route-services.ts` + `composition.ts`）：
  - 摘要/机构：同一套服务建两个实例，中文实例用 `createChinaRouteSettings` 把该字段里的海外内置来源
    （abstract：crossref/openalex/europepmc/semantic_scholar/datacite/pubmed/publisher_page；
    affiliation：openalex/pubmed/crossref）标成 `enabled:false`，自定义来源、本地 PDF、Zotero 翻译器与用户顺序原样保留。
  - 引文：`routeFromIdentity` 判为中文时返回 `not_requested` + 说明，不请求任何来源。
  - 全文：没有自定义全文来源时中文条目直接 `not_found` + 说明；有自定义来源才走原服务（模板需要 DOI/题名）。
- **指标**：`live-metrics` 增加「无刊名直接不适用」；`writeMetrics` 只在 `metrics.length>0` 时写，
  中文刊不再在期刊目录留下空记录（已用「先回退修复、确认用例失败」的方式验证）。
- **学位论文放开**：`SUPPORTED_ITEM_TYPES=['journalArticle','thesis']` 统一替换 5 处硬编码
  （composition 选中过滤、`ui.supportsItem`、AI 材料、原生全文菜单、`importLocalPdf`）。
  `institution-access.findSelected`（批量找全文）仍只跑期刊论文：那是 DOI 流程，学位论文走本地 PDF/中文库。
- **机构权限检索（半自动）**：`src/app/cn-library.ts` 生成 CNKI/万方 检索地址（题名+刊名/学位授予单位+年份），
  扫描窗口 PDF 菜单里给按钮，经 `applyInstitutionProxy`（新增导出）按学校代理模板包装，打开走系统浏览器。
  **不做自动下载**：中文库下载需会话参数、常有验证码，且其条款禁止批量自动下载。
- 验证：`item-route` 10/10、`metrics-route` 2/2、`material-route` 3/3、`scan-route-display` 2/2；
  全量 1537 通过 / 6 条既有基线失败。0.3.157 的 PDF 损坏/空标题改动不受影响。

## 2026-11-09：0.3.157 PDF 核对窗口支持空标题与「PDF损坏」

- **空标题不再点不动**：`src/app/windows/pdf-identity.ts` 的 `split` 按钮去掉了按标题启停的禁用逻辑，
  改为点击时校验——空标题只写状态提示（「请先在下方填写 PDF 题名，再点标题不符」），不关窗；填了才 `choose('split', title)`。
- **新增「PDF损坏」**：`src/ui/content/pdf-identity.xhtml` 在「标题符合」与「保持现状」之间加 `#broken`；
  `PdfIdentityChoice` 增加 `'delete'`；`decide()` 的新分支用 `zotero.Items.trashTx([pdf.id])` 移到回收站
  （可撤销），随后**复查 `fileExists()`**：仍存在则明确报失败并要求手动删除，删掉才清 `issues.write/writeVerified`，
  让下次补全重新取全文。`decide()` 返回 `ok:false` 是刻意的——附件已不在，`verifyItem` 末尾的
  `stillAttached` 检查会把 `hasPdf` 置 false 并继续按「无 PDF」流程走。
- **可测性**：窗口脚本改为导出 `mountPdfIdentityWindow(win)`，只在 `runtime.document` 存在时自动挂载；
  测试用假 document/window 驱动按钮。
- 验证：`pdf-identity-window` 4/4、`pdf-identity` 8/8（含新增 delete 用例：trashTx 被调用、issue 清除、
  文件仍在时报「手动删除」）、`pdf-identity-dialog` 2/2；`packaging` 3/3。

## 2026-11-09：0.3.155 云同步降流量（换目录不重传、压缩看比例）

- **身份别名**：`CloudTransport.identityAliases`（旧目录身份）。`cloud-sync.ts` 的 `sameIdentity`
  接受别名命中，`base` 因此保留，`adoptLegacy` 在目录搬迁后仍会执行 → 首次同步零大文件上传，
  旧目录的 `data-v2.json` 直接成为新目录的快照（只 MOVE，不重传）。
- **采纳失败要说清楚**：MOVE 被拒且旧文件仍在时，报出文件名与手动迁移路径（不静默重传）；
  旧目录确实为空才按空云端首次上传（不再误报「原有云端同步文件已丢失」）。
- **压缩阈值**：`compactThreshold(size) = max(4 MB, size/2)`；`segments >= 64` 仍是另一条触发条件。
  压缩前比对内容哈希，与现有快照相同则只清段并推进 `snapshot.revision`（head 校验要求
  `snapshot.revision + segments 数 = revision`，复用文件时这一项必须一起更新）。
- 实测背景（本机）：checkpoint 29.2 MB / 440 key（record 407）；可同步的四类记录
  `citations` 1257 条 6.5 MB、`metrics` 383 条 1.6 MB、`ai_note` 320 条 0.3 MB、`keyword_index` 14 条 0.03 MB；
  `affiliation`（623 条 5.4 MB）与 `abstract`（417 条）**不参与**云同步。
- 验证：`cloud-webdav-legacy` 4/4、`cloud-sync-incremental` 11/11、云同步 7 个文件 62/62；全量 1515/1521。

### P3 评估：要不要做成「对象级/日志链」同步（本次未改代码）

- 现状已满足「只传变化」：段文件 = 变化的 key 的 diff；空闲同步只 GET 一个小 head。
- 与 Zotero 的真正差距是**粒度**：一次改动会带整条记录（`citations` 单条约 5 KB、`metrics` 类似），
  且压缩时仍要整份快照。要做到字段级，需要把记录拆成按对象不可变文件 + 日志链（head 只指向最新段、
  段内带 `previous`），并把 schema 升到 v4。
- 代价与风险：head/段格式迁移、旧客户端兼容、多机链式读取成本（每个段一次 GET）、压缩逻辑重写；
  收益只在大记录频繁小改时明显（例如引文边逐页追加）。
- 建议触发条件：出现「单条记录 > 1 MB」或「月上传流量持续紧张」时再做；届时按独立版本 + 迁移测试推进。

## 2026-11-09：0.3.149 网盘 403 区分流量与授权

- 排查「坚果云是否因流量上限停止」时发现：`checkCloudStatus()` 把 401 与 403 一律说成
  「WebDAV 授权失败」，而坚果云流量用完返回的正是 403 —— 用户按提示重新验证服务器毫无作用。
- 现在按状态码 + 响应正文分别说明：401 授权失败；403 带上服务器原文并点明流量/配额（正文含
  流量|配额|空间|quota 等字样时给出「多半是流量或配额已用完」）；507 空间已满；503 服务暂不可用；
  412/429 语义不变。正文去标签、压空白、截 160 字。PUT/MOVE/MKCOL 等写入路径都把正文传进来。
- 查证记录：`dav.jianguoyun.com` 未认证 401（服务在线），同步身份
  `https://dav.jianguoyun.com/dav/paper-enricher-sync/` + `2428269641@qq.com`，checkpoint 一致；
  流量用量需账号登录，未提取 Zotero 里的 WebDAV 密码。
- 流量体量：`expanded` 同步包含全部记录，`store.json` 24 MB（记录内容 11.8 MB），
  每次上传后还整篇回读校验；免费版每月上传 1 GB → 约 42–85 次上传即用完。
- 验证：新增 `cloud-status-message` 6/6；`cloud-sync` / `cloud-sync-records` 全通过；
  全量 1492/1498（6 条基线既有失败）。

## 2026-11-09：0.3.147 右键「我的文库」按整个文库处理

- 收藏夹右键原来一律按收藏夹处理：文库根节点没有 collectionKey，`getSelectedCollection(false)` 返回
  `false`，于是收藏夹为 null、条目清单为空 → 弹「请先选择文献或收藏夹。」/窗口报「请从收藏夹右键进入」。
- `app/ui.ts` 现在在取不到收藏夹时用 `ZoteroPane.getSelectedLibraryIDs()[0]`（已核对 `zoteroPane.js`）
  判定文库，并用 `Zotero.Items.getAll(libraryID, true, false, true)` + 逐条 `getAsync` 过滤，
  枚举顶层常规条目（跳过附件/笔记与已删除）。
- 新增范围模式 `library`（`ui/types.ts`）：`validateScope` 只要求文库非空，`describeScope` 显示
  「我的文库（全部 N 篇）」，`scopeToJobScope` 按条目清单提交、不伪造收藏夹。
  补全窗口参数新增 `libraryId` / `libraryName`。
- `runtime.ts` 的 `RuntimeZoteroPane` 增加 `getSelectedLibraryIDs?()`。
- 验证：`bootstrap` 17/17（新增文库右键用例，断言不弹 alert、`mode: 'library'`、条目为全库文献），
  `scope-label` 6/6（新增 3 条），全量 1485/1491（6 条基线既有失败）。

## 2026-11-03：0.3.124 排序不再重置插件列宽

- 症状：条目列表里拖好列宽后，点表头切换正序/倒序，插件列宽全部回到默认值。
- 根因（已读本机 Zotero 10 `omni.ja` 核对）：`ItemTree#_handleColumnSort()` 结束时
  `_storeColumnPrefs()` 会把列缓存作废，下次 `_getColumns()` 用「列定义 + 列偏好」重建；
  而 `virtualized-table.js` 的 `_getColumnPrefsToPersist()` 只保存 `zoteroPersist` 里列出的属性
  （`width` 不在内置的强制保存项里）。插件注册列时没声明，用户拖出的宽度从未入库。
- 修复：`item-tree-columns.ts` 注册列时加 `zoteroPersist: ['width', 'hidden', 'sortDirection']`，
  与内置列一致；只影响插件自己的 9 个列。
- 验证：`tests/integration/item-tree-columns.test.ts` 新增「列宽参与持久化，排序重建列后保留
  用户拖出的宽度」（含不带声明的对照组），该文件 10/10；`tsc` 两个配置 0 错误；
  `dist/content/app.js` 含 `zoteroPersist`；`release/paper-enricher-0.3.124.xpi` 35 条目、两次
  构建同哈希 `a28528cf…a96c`。全量 1419/1424，5 条失败在基线提交 `e6f3c6f` 上同样存在。
- 升级后需重新拖一次列宽：旧宽度从未被保存。

## 2026-10-28：0.3.108 发布整理

- `createPdfIdentityWorkflow.guardExtract` 在「PDF 页面读取通道不可用」（没有 Reader 预览或
  ChromeWorker 的精简环境）时退回 `extractPdfText`，与引入 PDF 核对之前的行为一致；
  核对可用时仍按题名/DOI 核对，核对不通过依旧不抽取。
- `composition.ts` 的 `pluginVersion` 兜底值同步到当前版本（`entry.ts` 本就传 manifest 版本，
  这里只影响直接构造 app 的调用方与测试）。
- 发布前把 0.3.98–0.3.107 的改动整理进一次提交：`tsc` 两个配置 0 错误，全量 1339/1339 通过，
  `python build.py` 两次哈希一致（30 条目）。详见 [发布说明](../../docs/release/0.3.108-release.md)。

## 2026-10-25：0.3.46 设置/列表/AI 总结修复

凭据显示改为固定圆点加末四位；模型列表补充官方 Go 所需路由头；AI 窗口默认只读取摘要，显式全文选项通过 loadAiMaterial 延迟读取 PDF。版本与构建 0.3.46，contracts 不变 1.3.1，无新依赖。全量测试 1027/1027、定向 199/199、类型与导入检查、XPI 两次可重现打包通过。真实 DS Flash 服务连接 HTTP 200；GUI 流程未作目视验收。旧 XPI 已备份；直接替换后 Zotero 仍登记旧版本，正在通过插件管理器确认新版，详见 [发布交接](../../docs/release/0.3.46.md)。

最终安装确认：用户通过插件管理器安装后，登记版本和真实 `/health` 均为 0.3.46，active/ok 均为 true，安装文件与发布包哈希一致。新版运行确认完成；GUI 展示仍未作为自动化验收证据。

## 2026-10-25：0.3.45 Agent 材料读取与审计修复

用户授权本次必要跨模块调试与备份更新安装。`AgentIntegrationOptions.pdfText` 接线已有本地 PDF 读取器，content.readAbstract 复用 storage.readAbstract；新增材料读取工具共计 14 个 MCP 工具。文件后端不再依赖沙箱缺失的 structuredClone，落盘失败向上传递且不提交内存，后续写队列可恢复。contracts 1.3.1、插件 0.3.45，无新增依赖。

验证：typecheck/imports/build 通过，npm test 1016/1016。真实插件已安装并验证摘要/片段读取、分页与限额、审计落盘；原条目摘要/PDF 均已存在，因此补缺返回无待处理项且未创建 jobId、无实际变更。回退备份与完整限制见 [0.3.45 验证记录](../../docs/agent/0.3.45-validation.md)。下文早期“真实端口未验证”等描述为历史状态；本次不将真实缺失字段写入、附件下载或撤销标为已验证。

状态：装配、构建与打包已完成并有自动化证据（含 13 Agent 接入面的接线）；**真实 Zotero 安装、
真实端口与实机共存未验证**（按约束不执行）。

## 1. 导出接口与契约版本

契约版本：**v1.1.3**（`src/contracts/version.ts` 的 `CONTRACTS_VERSION`，已冻结）。
本模块未修改 `src/contracts/**`、`src/core/**`、`src/modules/**`、`src/ui/**`、`types/**`、`AGENTS.md`、`docs/ARCHITECTURE.md`、`legacy/**`。

### 运行入口

| 文件 | 作用 |
| --- | --- |
| `src/bootstrap.js` | Zotero 引导入口。`registerChrome` + `loadSubScript('content/app.js')`，再调 `PaperEnricherRuntime.startup()`；处理主窗口加载/卸载；`shutdown` 先取消任务再停模块。 |
| `src/prefs.js` | 默认 prefs（`extensions.zotero.paper-enricher.*`，只有布尔/字符串/数字）。 |
| `src/manifest.json` | 版本 0.2.1，ID 与 0.1.6 相同（可原地升级 / 回退）。 |
| `src/app/entry.ts` | 打包产物 `content/app.js` 的入口：`startup / shutdown / onMainWindowLoad / onMainWindowUnload / app`。 |
| `src/app/windows/{scan,ai,recommend,settings}.ts` | 四个窗口脚本，自挂载 `src/ui/dom/*`。 |
| `src/app/index.ts` | `src/app` 的公共导出（装配、适配器、凭据、偏好）。 |

### `src/app` 公共导出（供 13 或后续集成复用）

| 领域 | 导出 |
| --- | --- |
| 装配 | `createPaperEnricherApp(options)` → `PaperEnricherApp`；`start/stop/state/onMainWindowLoad/onMainWindowUnload/menuContributions/createJobContext/pdfText/agent` |
| 生命周期 | `startup/shutdown/app`（entry） |
| 运行时契约 | `RuntimeZotero`、`RuntimeItem`、`RuntimeCollection`、`RuntimeMainWindow`、`RuntimeXulDocument`、`RuntimeXulElement`、`RuntimePrefs`、`RuntimeServices`、`RuntimeScope`、`assertRuntimeCapabilities()`、`isSupportedZoteroVersion()` |
| 适配器 | `createZoteroHttpClient`、`createZoteroFileFetcher`、`createZoteroLibraryGateway`、`createCollectionQuery`、`createZoteroFileBackend`、`createZoteroFulltextGateway`、`createPdfTextSource`、`createNotesExtraFieldStore` |
| 设置/偏好 | `createZoteroPrefAccess`、`createMemoryPrefAccess`、`PREF_ROOT`、`createPrefsSettingsStore`、`createPrefsCustomSourceRegistry`、`createPrefsUiPreferenceStore`、`UI_PREFERENCES_KEY` |
| 可选存储能力 | `withStorageStores`、`createBackendMetricsStore`、`createPrefsRecommendationStateStore` |
| 凭据 | `createCredentialStore`（`{backend: 'logins'|'file', resolve, store, remove, list}`）、`createAiCredentialProvider` |
| 界面接线 | `createUiBridge`（菜单注册/撤销、打开窗口）、`collectLocalMaterials`、`toAiWindowItems`、`titlesOf` |
| 日志/任务 | `createAppLogger`、`createZoteroLogSink`、`createJobContextFactory` |
| Agent 接入（13） | `createAgentIntegration`（→ `{ runtime, endpoint, contribution, settings, menuItems, start/stop/status/handleRequest/pairClient/revokeClient }`）、`createAgentEndpoint`、`createAgentEnrichmentPort`、`createAgentLibraryPort`、`createStorageActivityStore`、`createBackendAgentJobStore`、`createPrefsAgentClientStore`、`createAgentCredentialVault`、`createGeckoAgentSocketFactory`、`createZoteroDiscoveryWriter` |

### 服务装配（12 个，全部经 `createServiceContainer()` 注册并 `freeze()`）

| 服务 | 实现来源 | 备注 |
| --- | --- | --- |
| `identity` / `storage` | `02 createStorageServices()` | 注入真实 reader/writer/gateway + 落盘后端；再补 `collections`/`metrics`/`recommendationState` 三个可选能力 |
| `settings` | **本模块** `createPrefsSettingsStore` | 契约里没有模块工厂，prefs 持久化由集成方提供 |
| `abstract` / `affiliation` | `03 createAbstractService/createAffiliationService` | 注入 `HttpClient`、`settings`、`storage`（作为 `AbstractReader`）、自定义来源、凭据解析、`PdfTextSource` |
| `fulltext` | `04 createFulltextService` | 注入 `gateway`（4 个原生调用）、字节级 `FileFetcher`、`config`（含 `customSources`/`resolverMethods`/`resolveCredentialHeaders`）；`allowZoteroAttachmentCreation=false` |
| `citations` | `05 createCitationsService` | 注入 `settings`、`http`、`rateLimiter`（1100ms 间隔 + 60s 限流封禁）、`credentials.resolve` |
| `metrics` | `06 createMetricsService` | 来源 = 设置里的自定义来源（`partition`/`if`），Top 解析器**每次读 prefs**，改完立即生效 |
| `ai` | `07 createAiService` | 配置来自 `ui.preferences.aiConfig`；未配置 baseUrl/model 时 `config=null`（不报错）；凭据走 `AiCredentialProvider` |
| `notes` | `08 createNotesService` | `extra` 用 `createNotesExtraFieldStore(storage.extra)` 适配（整段文本 → 逐行差量） |
| `keywords` | `09 createKeywordsService` | 注入 `ai`、`storage`、`aliases`（prefs 的期刊别名表）、`authorKeywords`（读 `extra` + tags） |
| `recommendations` | `10 createRecommendationsService` | 注入 `citations/keywords/metrics/storage` + `collections` 端口 + `state` 端口 + 权重（prefs） |

模块（`createModuleRegistry()`）：`storage` → `settings` → `abstract`/`fulltext`/`ai`/`citations`/`metrics` → `notes`/`keywords` → `recommendations` → `ui`，共 11 个模块定义，**无循环依赖**（有测试）。服务在容器里预先注册，模块只负责顺序与生命周期事件（`module:started` / `module:stopped`）。

## 2. 真实 Zotero 绑定（`src/app/adapters`）

| 适配器 | 绑定的 Zotero API | 已核对来源 |
| --- | --- | --- |
| `http-client.ts` | `Zotero.HTTP.request(method, url, {responseType, timeout, headers, body, successCodes, followRedirects, errorDelayMax, noRetryOnThrottle})` | 参数按 `types/zotero.d.ts`；`successCodes` 收 100–599，让非 2xx 不抛错（契约要求） |
| `file-fetcher.ts` | 同上 + `responseType:'arraybuffer'` + `response` / `getResponseHeader` | 字节级校验 PDF magic 用 |
| `zotero-library.ts` | `Items.getByLibraryAndKeyAsync`、`Items.getAsync`、`Items.getAll(libraryID, onlyTopLevel, includeDeleted, asIDs)`、`Collections.getByLibraryAndKeyAsync`、`Collections.getByLibrary`、`Collections.get`、`item.getField/setField/saveTx/getTags/addTag/removeTag/getCollections/addToCollection/removeFromCollection/getCreators/setCreators/getAttachments/fileExists/deleted`、`new Zotero.Item(type)`、`Libraries.getAll/get/userLibraryID` | `xpcom/data/items.js:122`（getAll）、`dataObjects.js:338`（getByLibraryAndKeyAsync）、`data/collections.js:72`（getByLibrary）、`data/collection.js:205/230`（getChildCollections/getChildItems）、`data/item.js`（getCreators/addToCollection/removeFromCollection） |
| `file-backend.ts` | `Zotero.DataDirectory.dir`、`Zotero.File.putContentsAsync/getContentsAsync/createDirectoryIfMissingAsync` | `types/zotero.d.ts` 已声明 |
| `fulltext-gateway.ts` | `Attachments.getFileResolvers(item, methods, automatic)`、`Attachments.addFileFromURLs(item, resolvers, {onBeforeRequest, onAccessMethodStart})`、`item.getAttachments()` + `attachmentContentType` + `fileExists()`、`PDFWorker.getFullText(itemID, maxPages, isPriority, password)` | `xpcom/attachments.js:1275/1872`、`xpcom/pdfWorker/manager.js:612`（非 PDF 会抛错 → 转 `null`） |
| `prefs.ts` / `settings-store.ts` / `ui-prefs.ts` | `Zotero.Prefs.get/set`（`extensions.zotero.` 前缀分支） | `xpcom/zotero.js` 的前缀行为；插件默认值由 `xpcom/plugins.js:507 setDefaultPrefs()` 读取 XPI 根 `prefs.js` |
| `credentials.ts` | `Services.logins.searchLogins/addLogin/removeLogin`（探测可用性），否则 `<DataDirectory>/paper-enricher/credentials.json` | **未核对** Zotero 是否初始化 LoginManager；try/catch 探测，失败即退化 |

`ExtraFieldStore` 说明：契约的 `StorageService.extra` 已由 02 实现（按行匹配、可撤销），12 不需要另写
一个读 Zotero 的实现；12 提供的是 `createNotesExtraFieldStore()`——把 08 的"整段 extra 文本"写入适配成
逐行 `writeExtraLine()`（Linter 重排时不丢内容，且不会整段覆盖）。

## 2.5 13（Agent 接入面）的接线

契约 v1.2.0 的 `AgentSurface` 不在 `SERVICE_NAMES` 里，由本模块单独装配（`src/app/agent/`）。

| 组成 | 文件 | 说明 |
| --- | --- | --- |
| 装配 | `src/app/agent/integration.ts` | `createAgentIntegration()` → `{ runtime, endpoint, contribution, settings, menuItems, start/stop/status/handleRequest/pairClient/revokeClient }` |
| HTTP 端点 | `src/app/agent/http-server.ts` | `createAgentEndpoint()`：绑定 → handler → 发现文件；请求解析/限额/超时；`handle()` 供测试直接调用 |
| 补缺端口 | `src/app/agent/enrichment.ts` | `createAgentEnrichmentPort()`：`fill_missing` + 写前重查 + 只填空值 |
| 端口实现 | `src/app/adapters/agent-library.ts`、`agent-store.ts`、`agent-socket.ts` | 文库 / 审计 / 任务 / 客户端 / 凭据 / socket / 发现文件 |
| 设置渲染 | `src/app/windows/agent-settings.ts` + `windows/settings.ts` | 用 11 的 DOM 辅助渲染 13 的 `settingsSections` |

### 13 要求的 6 个端口

| 端口 | 实现 | 关键点 |
| --- | --- | --- |
| `AgentLibraryPort` | `createAgentLibraryPort({ zotero })` | `listSelection` 返回**原始**条目（含笔记/附件/网页），`ignoredCount` 才不会失真；`missing.fulltext` 以"有本地 PDF 文件"为准；`search` 支持 text/collection/missingField + offset/limit |
| `AgentEnrichmentPort` | `createAgentEnrichmentPort({ services })` | 只走 `abstract`/`fulltext` 服务 + `storage.writeAbstract`；写入前重查、只填空值、`needsReview` 不自动写；`operations` 带 `undoToken`；全文只报告来源不下附件 |
| `AgentActivityStore` | `createStorageActivityStore(backend)` | **同一份 storage 数据**：事件/变更写 `provenance` 记录；`item_changed` 额外写入条目 history scope（UI 的 `storage.history()` 能直接看到）；查询按 `at`+id 倒序，`cursor` 支持 `offset:<n>` |
| `AgentJobStore` | `createBackendAgentJobStore(backend)` | 复用 storage 的 `job` 记录种类；`findByKey` 取最近创建 |
| `AgentClientStore` | `createPrefsAgentClientStore(prefs)` | prefs `agent.clients`，只有元数据（无密钥） |
| `AgentCredentialVault` | `createAgentCredentialVault(credentialStore)` | 复用 `adapters/credentials.ts`：系统凭据库 → 独立文件降级 |

### 端点与生命周期

- 绑定：`nsIServerSocket.init(0, loopbackOnly=true)`，**随机端口**；`expectedPort` 传给 13 做 Host 校验；
  真实实现在 `adapters/agent-socket.ts`，测试注入 fake（`tests/integration/helpers/fake-agent.ts`）。
- 发现文件：`discoveryFilePath(<DataDirectory>/paper-enricher)` → `agent-endpoint.json`，
  含 `service: zotero-paper-enricher-agent`、`port`、`url`、协议版本与"不是 8080/23119"的说明；停止时删除。
- 启动顺序：`agent` 模块 `requires: ['identity','storage','abstract','fulltext','settings']`，
  排在 `ui` 之前；`start()` 先 `recoverInterruptedJobs()`（把上次 running 的任务标
  `cancelled` + `interruption.reason='process_restart'`），再起端点，然后重新装配一次菜单。
- 停止：`stop()` 关闭连接与监听、删除发现文件、`whenIdle()`；已配对凭据保留（撤销需用户显式操作）。
- 菜单：13 的 `UiContribution.menuItems`（`agent.pairing-code` / `agent.status` / `agent.revoke`）
  由 `createUiBridge` 的 `extraTools` 装配到工具菜单，13 不接触 `src/ui`。
- 设置：13 的 `settingsSections` 通过窗口参数传给设置窗口，用 11 的 `createElement` 渲染，
  写回 prefs `agent.settings`；`AgentRuntime` 的 limits/auditOnFailure 在启动时快照。

## 3. 配置项

| prefs 键（完整名） | 类型 | 默认 | 用途 |
| --- | --- | --- | --- |
| `extensions.zotero.paper-enricher.logLevel` | string | `info` | 日志级别（当前启动固定 info，键留给排障） |
| `extensions.zotero.paper-enricher.ui.preferences` | string(JSON) | `""` | 界面偏好：Top 名单、别名表、批次、容器容量、AI 配置（只含 credentialRef） |
| `extensions.zotero.paper-enricher.settings.index` | string(JSON) | `""` | 已保存设置的模块列表 |
| `extensions.zotero.paper-enricher.settings.<moduleId>` | string(JSON) | 无 | 模块 → 字段 → 途径（开关/顺序/模板） |
| `extensions.zotero.paper-enricher.sources.<field>` | string(JSON) | 无 | 自定义 HTTP 来源 |
| `extensions.zotero.paper-enricher.recommend.weights` | string(JSON) | `""` | 推荐五项权重覆盖 |
| `extensions.zotero.paper-enricher.state.recommendations` | string(JSON) | `""` | 推荐状态（不感兴趣/已读/稍后读/已忽略） |
| `extensions.zotero.paper-enricher.agent.settings` | string(JSON) | 见 `DEFAULT_AGENT_SETTINGS` | Agent 开关、审计跳过、保留天数、单次上限、快照 TTL、Origin 白名单 |
| `extensions.zotero.paper-enricher.agent.clients` | string(JSON) | `[]` | 已配对客户端元数据（无密钥） |
| `extensions.zotero.paper-enricher.agent.instanceId` | string | 首次生成 | Agent 实例标识；跨实例不得混用任务与快照 |

数据文件：`<Zotero 数据目录>/paper-enricher/store.json`（+ `.bak`）、`credentials.json`、
`agent-endpoint.json`（仅运行期存在）。
**密钥只出现在系统凭据库或 `credentials.json`，不进 prefs、不进日志、不进导出。**

## 4. 依赖版本

| 依赖 | 版本 | 用途 |
| --- | --- | --- |
| TypeScript | `^7.0.2`（安装 7.0.2） | 类型检查与测试编译 |
| `@types/node` | `^24.19.2` | 测试与脚本 |
| **esbuild** | `^0.28.2`（新增 devDependency） | 单文件 IIFE 打包，`target: firefox115` |
| Node | v24.22.1（实测） | 构建/测试 |
| Python | 3.8.5（实测） | `build.py` 打包 |

XPI 内**不含任何 node_modules**：依赖全部内联进 bundle。

## 5. 实际执行的验证命令与结果

环境：Windows，`$env:PATH="E:\nodejs;$env:PATH"`，清空 `HTTP_PROXY`/`HTTPS_PROXY`。

```text
npx tsc -p tsconfig.json                            → exit 0
npm test                                            → tests 886 / pass 886 / fail 0（基线 878 + 新增 8）
node scripts/check-imports.mjs                      → exit 0（10 个范围 = 9 模块 + agent、134 文件、780 导入）
npm run build（node scripts/build.mjs）              → exit 0（5 个 bundle，883 622 B；含 Agent 标记校验）
python build.py（连跑两次）                          → exit 0（12 条目，SHA256 f18b37de…f2dc，两次一致）
node --test "dist-test/tests/integration/*.test.js" → tests 44 / pass 44 / fail 0
```

集成测试清单（`tests/integration/`）：

| 文件 | 覆盖 | 结果 |
| --- | --- | --- |
| `assembly.test.ts` | 12 服务齐全 + 容器冻结、可选能力注入、模块拓扑顺序（含 agent 在 ui 之前）、启动/停止事件与逆序、循环依赖检测、启动回滚、缺依赖拒绝、容器守卫、越界导入（真实目录通过 + 构造夹具被拒） | 12/12 |
| `bootstrap.test.ts` | fake Zotero 下的 startup/shutdown、三处菜单注册与注销、窗口加载/卸载、重复启动不重复菜单、缺 API 快速失败、shutdown 取消在跑任务、菜单命令打开对应窗口并带范围/标题/收藏夹条目、无选中时提示 | 12/12 |
| `scenarios.test.ts` | 仅摘要、仅 PDF、无 DOI、中文扫描件、重复条目、多页引文（游标翻页）、限流（429 后不再请求）、只读文库、用户并发修改 | 9/9 |
| `agent.test.ts` | 13 装配与菜单描述符、未配对 401、缺 `fill_missing` 时 `unauthorized` 且零写入零请求、端点启停（回环 + 随机端口 + 发现文件写/删）、socket 请求→HTTP 响应、非回环 Host 拒绝、重启恢复（`cancelled` + `process_restart`）、审计同源（`storage.history` 含 agent 记录与 `clientId`）、停止后不再接受请求 | 8/8 |
| `packaging.test.ts` | esbuild 产物齐全且无 .md/.gitkeep/.ts/node_modules、IIFE 全局名、XPI 条目集合、两次打包哈希一致、manifest 版本/ID/版本范围、**XPI 内含 Agent 运行时代码** | 3/3 |

### 5.1 真机联调修复（0.3.6 → 0.3.7）：全库扫描误把附件当文献、检索页被清空

真实 Zotero 上通过 MCP 调用 `search_items` 返回 `internal error`，`describeThrown()` 揭示真实消息：

```text
getAttachments() cannot be called on attachment items
```

- 根因 1：`Zotero.Items.getAll(libraryId, false, false, true)` 的 `onlyTopLevel=false` 让它返回
  附件、笔记、批注等子条目；`toEntry()` 对每条都调用 `getAttachments()` 计算
  `missing.fulltext`，附件条目上该调用在 Zotero 内部抛错。
- 修复 1（`src/app/adapters/agent-library.ts`）：
  - 全库扫描改 `getAll(libraryId, true, false, true)`（只取顶层文献），既避开子条目也更快；
  - `hasLocalPdf()` 对非文献条目（`isRegularItem() === false` 或 `isAttachment()`）直接返回
    `false`，并对 `getAttachments()` 兜底 `try/catch`；
  - 新增 `readField()` 包装 `getField()`，字段对条目类型不适用时按空串处理。
- 根因 2（0.3.7）：报错修掉后 `search_items` 返回 `status: success` 但 `items: []`——
  扫描结果含无题名的独立笔记与网页条目，排序时它们（`title` 为空）排在最前，占满
  `limit` 个分页槽位；13 的 `filterBibliographicEntries()` 事后把它们过滤掉，于是**整页被清空**。
- 修复 2：`search()` 只产出文献条目（`isSearchableItem()`：排除
  note/attachment/annotation/webpage/snapshot，与 13 的 `NON_BIBLIOGRAPHIC_ITEM_TYPES` 对齐），
  分页因此不再出现空洞；`listSelection()` 仍返回**原始**条目，13 统计 `ignoredCount` 不受影响
  （契约 13 §7.8）。
- 回归测试：`tests/agent/library-adapter.test.ts`（4 项）——
  扫描参数为 `[1, true, false, true]` 且只返回顶层文献、附件条目作为 `items` 传入时不抛错、
  检索页不含笔记/网页、顶层文献缺 PDF 时 `missing.fulltext === true`。

```text
npx tsc -p tsconfig.json         → exit 0
npx tsc -p tsconfig.test.json    → exit 0
node --test "dist-test/tests/**/*.test.js" → tests 927 / pass 927 / fail 0
node scripts/check-imports.mjs   → exit 0（10 个范围、134 文件、781 导入）
python build.py                  → exit 0（16 条目，0.3.7 SHA256 c8b4e1d9…2d15）
```

**真机证据（0.3.7 实测，Zotero 10.0.6 / 文库 2731 条、1215 篇 journalArticle）**

| 调用 | 结果 |
| --- | --- |
| `initialize` | 200，`protocolVersion 2025-06-18`，`pluginVersion 0.3.7`，`protocolVersion(agent) 1.1.0`，`contractsVersion 1.3.0` |
| `tools/list` | 12 个工具，含 `get_note` / `get_keywords` |
| `search_items { text: null, limit: 2 }` | 200，`items` 2 条 + `nextCursor v1.28868ad2.2`（0.3.6 此处为空） |
| `search_items` 游标翻页（`limit 3`，cursor `…3` → `…6`） | 第 2 页返回不同的 3 条，`nextCursor` 正常推进 |
| `search_items { missingField: "fulltext", limit: 3 }` | 200，只返回缺本地 PDF 的文献 |
| `get_items`（真实 key `TVTM9RW2`、`V3SU7PH7`） | 200，返回真实题名与 DOI（`10.3390/s25154641`、`10.3390/rs18132066`） |
| `get_note`（同一批 key） | 200，`hasNote: false`、`variants: []`、`remark: null`（插件尚未生成简记，属预期） |
| `get_keywords`（同一批 key） | 200，`index: null`（插件尚未生成关键词，属预期） |
| `get_capabilities` | 200，`ready: true`，12 个工具 `available: true` |

数据侧交叉核对：`E:\Zotero\paper-enricher\` 下不存在 `ai_note` 存储文件，因此
`hasNote: false` / `index: null` 是真实状态而非读取失败；两种 AI 通道都尚未产生过内容。

### 5.2 真机反馈修复（0.3.11 / 0.3.12）

- **条目列表列**：`src/app/item-tree-columns.ts` 用 `Zotero.ItemTreeManager.registerColumn()`
  注册 7 列（`peTop` / `peCountry` / `peInstitution` / `peQuartile` / `peImpactFactor` /
  `peNote` / `peKeywords`），列选择器里可见（`showInColumnPicker` + 子菜单），
  `start()` 注册、`stop()` 注销。`dataProvider` 必须同步，所以用内存缓存：
  未命中先返回空串、后台读 storage，读到后 `refreshColumns()` 重画；TTL 30 秒后重新读取，
  因此别的窗口写入后无需跨窗口通知。非文献条目直接返回空，不查库。
- **0.3.12 修正**：Zotero 的列定义校验要求 `width` 是**字符串**（传数字会让
  `registerColumn()` 静默返回 `false`，列选择器里就看不到）；`dataKey` 会被加上插件
  前缀后才传给 `dataProvider`，注销也必须用注册返回的前缀键。两点都已按 Zotero
  `pluginAPI/itemTreeManager.js` 的 `optionTypeDefinition` 与 `pluginAPIBase.mjs`
  的 `_namespacedMainKey()` 核对。
- **AI 总结与补全一致**：列表显示每篇已有简记/标签，默认只勾选缺简记或缺标签的条目，
  执行时只补缺口（已有内容不覆盖并说明）。
- **列表不再显示行内提示**：`cellFromView()`/`titleCell()` 把 `hint` 放进 `title` 与
  `aria-label`，单元格只显示数值本身。
- **0.3.12 补全流程简化**：打开窗口即 `refreshLocal()` 只读载入本地状态（摘要显示字数、
  全文显示有无，空值显示「无」）；只剩「补充缺失」一个动作 = `fillGaps()`（查询缺口 →
  自动写入 → 重新载入本地状态），去掉了「扫描缺口 / 执行写入 / 重试未完成」三个按钮。
- **0.3.13**：范围不再由界面选择——窗口的范围只来自打开方式（选中条目 / 收藏夹），
  `#scope` 下拉已删除；状态行只显示「已选 N 篇 · 待补 M 篇」。
- **0.3.14**：设置面板的供应商排序改成白底词条（chip）样式，序号 1/2/3 标在词条最前；
  AI 区新增「服务商」下拉（`src/ui/ai-providers.ts`：OpenAI / Anthropic / DeepSeek /
  OpenCode Go / 自定义），选中后自动填接口地址。
- **0.3.15**：模型不再写死默认值——`src/app/ai-models.ts` 的 `createAiModelLister()` 用
  `GET {baseUrl}/models` 拉取账号实际可用的模型（凭据与 AI 服务共用同一个
  `AiCredentialProvider`，只传凭据引用），设置里模型变成下拉 + 「获取模型列表」，
  选服务商时自动拉一次，取不到可切「自定义…」手填。OpenCode Go 地址为
  `https://opencode.ai/zen/go/v1`（由用户提供）。
- **0.3.16**：补全列表按反馈重排——去掉「期刊指标」列（Top/分区/IF 已覆盖），
  新增「被引 / 参考文献」两列（本次统计优先，退回已缓存的一跳边数），机构列只显示
  「N 所」（完整列表进 tooltip），标题列加宽到 32% 并单行省略，其余列按内容收窄；
  引用抓取默认开启（否则计数列永远空）。条目列表新增 `peCiting` / `peReferenced` 两列，
  列选择器里通过 `popupshowing` 装饰出一个与「更多列」同级的
  「列（Paper Enricher）」子菜单（Zotero 没有插件扩展点，装饰失败时列仍在顶层不丢失）。

- **0.3.17**：图标接入——`icon.png` 缩成 16/32/48 三份放进 `content/icons/`，
  用在四处：设置侧栏的「论文补全」入口（`PreferencePanes.register({ image })`）、
  文献/收藏夹右键菜单项与工具菜单项（`menuitem-iconic` + `image`，含「AI 接入」）、
  列选择器的「列（Paper Enricher）」子菜单（`menu-iconic` + `image`）。

- **0.3.18**：列选择器分组修正——Zotero 的列列表是 `视图 → 列`（`#column-picker-submenu`），
  每次 `popupshowing` 会 `replaceChildren()` 重建，所以装饰必须放在**冒泡阶段**
  （Zotero 的内联处理器先跑）并配合 `popupshown` 与下一帧重试；同时把列注册改回
  `columnPickerSubMenu: true`，装饰失败时列仍留在内置「更多列」里，不会再散到根目录。
  取不到列下标时用列名兜底（同名列出现多次则不搬）。失败原因写入
  `<数据目录>/paper-enricher/column-picker.log`。

- **0.3.19**：设置窗口不再显示逐项改动提示——`setFieldEnabled` / `setProviderEnabled` /
  `moveProvider` 只写库不刷消息（`persist(mod, null)`），设置顶部不会每点一下就多一条
  「已启用 / 已调整」；只有显式「保存」按钮与错误/警告仍会提示。排序列表行距收紧
  （`line-height:1.7`、去掉竖向 padding），复选框移到行首，序号与名称跟在其后，
  上移/下移改成 18×18 的 `↑` / `↓` 图标按钮（说明放在 `aria-label` 与 `title` 里，
  首行不显示 ↑、末行不显示 ↓）。

- **0.3.20**：设置里可以直接填 API Key——`src/app/ai-credential.ts` 的
  `createAiCredentialManager()` 按服务商分配凭据槽（`pe-ai.<providerId>`），
  密钥本体写进系统凭据库（`Services.logins`，不可用时退回数据目录内独立文件），
  prefs 只留引用，界面只显示遮蔽标签。设置顺序改为 **服务商 → 接口地址 → API Key →
  模型 → 超时**：没有密钥时不允许「获取模型列表」（「保存密钥」成功后自动拉一次），
  切换服务商时按该服务商查询是否已有密钥。保存后通过 `applyAiConfig` 让运行中的
  AI 服务立即改用新配置，不必重启 Zotero。

- **0.3.21**：期刊别名表移除，改为「期刊信息」按钮 + 独立窗口。缓存直接复用 storage 已有的
  `metrics` 记录（键为期刊键），新增 `src/ui/journal-catalog.ts`（`summarizeJournal()`、
  `isJournalCacheFresh()`，纯逻辑）与 `src/app/journal-catalog.ts`（`list()` / `freshMetrics()`）。
  扫描时先查本地缓存：命中且未超过有效期（默认 180 天）就直接用，不再打指标接口；
  `ScannedItem.metricsFromCache` 让 `planWrites()` 跳过重复写入，并说明原因。
  窗口列出期刊名/简称别名/ISSN/分区/IF/Top/指标条数/更新时间，带「更新全部期刊」
  （逐期刊重新查询并写回，可停止）与「刷新列表」。已用 `tests/integration/journal-catalog.test.ts`
  （4 项）覆盖聚合、新鲜度与列表。

- **0.3.22**：菜单图标修正——新版 XUL 不再从 `image` 属性取图标（Zotero 自身也改用
  `list-style-image`，见 `.zotero-menuitem-relate-items`），所以菜单项与列子菜单都同时
  设置 `class="menuitem-iconic"` / `menu-iconic` 与内联
  `style="list-style-image:url(...)"`。另外 `icon.png` 四周是不透明近白底，直接缩到 16px
  在浅色菜单上几乎看不见：改为按背景色抠出透明底、裁到内容框后重出 16/24/32/48 四档。

- **0.3.23**：设置面板交互重做——「推荐、容器与 AI」区块改为**只建一次并复用同一批
  DOM 节点**（模块区块仍每次重画），解决"保存密钥后地址与密钥被清空"（每次写库触发重画，
  输入框被模型旧值覆盖）。AI 区改为：服务商 → 接口地址 → API Key → 模型（**单个可编辑
  文本框 + `datalist` 建议**）→ 超时；去掉「保存密钥 / 清除密钥 / 保存 AI 配置」按钮，
  点 **「获取模型列表」** 即保存密钥与配置并读取模型（模型为空时自动填第一个，之后仍可手改）；
  地址/模型/超时回车或失焦即保存。数字项（每批数量、容器容量、字符上限）去掉保存按钮，
  **回车即保存**。Top 期刊名单也改为一个按钮 + 独立窗口（`top-journals.xhtml`，
  `parseTopJournalList()` 忽略空行与 `#` 注释、按大小写去重，Ctrl/Cmd+S 或「保存名单」写入）。

- **0.3.24**：设置提示按区块就地显示——`UiMessage` 增加可选 `scope`（`'ai'` / `'preferences'`），
  `setAiConfig` 不再推「AI 配置已保存」，`testConnection` 与偏好校验消息带 `scope`；
  设置窗口顶部只渲染**无归属的全局消息**，AI 的保存/连接结果渲染在 AI 区块内、
  偏好校验渲染在「推荐、容器与期刊」区块内（各最多 3 条，`renderScoped()`）。

- **0.3.25**：列菜单分组修正。两个根因：① 这版 Zotero 的方法叫 `ItemTree#getColumns()`
  （没有 `_getColumns`），原来取不到列下标；② 列选择器每次 `popupshowing` 会
  `replaceChildren()` 重建，事件时机不可靠。现在：
  - 用 `MutationObserver` 监听 `#column-picker-submenu > menupopup` 的重建（微任务内触发，
    早于绘制，不会闪），重建后立刻把本插件的 `menuitem` 搬进「列（Paper Enricher）」，
    并与 Zotero 自带「更多列」**同级**（插在它前面）；
  - 列下标来自 `getColumns()`，按 `pluginID` 精确匹配；取不到时按列名唯一匹配兜底；
  - 列仍以 `columnPickerSubMenu: true` 注册，装饰失败时至少留在「更多列」里，不会散到根目录；
  - 挂载与每次装饰都会写 `<数据目录>/paper-enricher/column-picker.log`；
  - `tests/integration/column-picker.test.ts`（2 项）用最小 XUL 假 DOM 钉住分组与去重。

- **0.3.26**：列菜单分组的真正根因——Zotero 的 `plugins.js` 只在**新窗口打开**时回调
  `onMainWindowLoad`，启动时已存在的主窗口不会收到回调，所以 `attachWindow()` 从未执行
  （菜单能用是因为 `ui` 模块启动时调了 `registerAllWindows()`）。修法：`start()` 里对
  `zotero.getMainWindows()` 逐个补挂（`bindColumnPicker`，去重），`onMainWindowLoad` 继续负责
  后续新窗口。另外：诊断日志改为**串行队列**写入（并发读-改-写会互相覆盖只剩最后一行），
  并修掉日志队列变量在声明前使用导致的 TDZ 异常。新增集成测试断言启动后确实写出
  `column-picker.log`。

- **0.3.27**：① 修 AI「当前环境不支持自动获取模型」——`paneHandle` 里键名是 `listAiModels`，
  而面板脚本读 `app.listModels`，改成同名即可；② 内置 Top 名单：把仓库根目录的
  `top-journals-*.json` 裁剪为 `src/ui/top-lists/<scheme>.json`（只留期刊名数组）+
  `index.json`，随插件打包；`src/app/top-lists.ts` 用 `Zotero.File.getContentsFromURL`
  同步读取（缺文件跳过、不抛错），「Top 期刊名单」窗口新增「内置名单」下拉 +
  「一键加入名单」（按大小写去重并入并立即保存）。`mergeTopJournals()` 与读取逻辑有
  `tests/integration/top-lists.test.ts`（4 项）覆盖。当前内置：CCF A（37）、FT50（50）、
  Nature Index（177）、UTD24（24）、中科院 2025 TOP（1789）。

- **0.3.28**：两个窗口的列表改成同一形态：
  - AI 总结去掉勾选框（`setItems` 默认 `selected: true`，执行时仍按 `needsNote`/`needsKeywords` 只补空缺），
    列改为 标题 / 摘要（N 字）/ 全文（N 页）/ 简记（一行）/ 标签（一行）；
  - 补全窗口的全文列改为显示本地 PDF 页数（`localFacts.fulltextPages` ← `PaperMaterial.pageCount`）；
  - 两个窗口都默认单行省略，**点行展开**显示完整内容（摘要正文、简记全文、全部标签、计划说明），
    再点一次折叠；点行内复选框/按钮不会误触发展开（`data-expanded` + `.cell-main/.cell-full`）。
  - 新增 `describeNoteText()`（简记全文）与 `renderCountBriefCell()`。

- **0.3.29**：抓取 / AI 总结 / 推荐三个窗口**取消顶部消息日志**——`#messages` 容器与
  `renderMessages()` 调用全部删除（"选项已改变，请重新扫描预览。""已载入本地状态…"这类
  提示不再出现），对应的 `.messages` 样式一并移除。信息改由状态行承载：AI 与推荐窗口把
  最近一条 **error** 消息接到状态行末尾，抓取窗口原本就在 `failed` 阶段显示最后一条消息。
  状态机内部仍保留 messages（用于失败原因与 AI 新词容器提示），只是不再渲染成日志列表。

- **0.3.30**：删掉设置里所有「回车保存」提示（每批推荐数量、新词容器容量、单批材料字符上限、
  接口地址、超时）。回车/失焦保存的行为不变，只是不再在提示里重复说明。

- **0.3.31**：模型下拉改用 Zotero 原生的 XUL 菜单按钮（`button[type=menu]` + `menupopup`）。
  Zotero 的首选项文档是 XUL 文档，`<datalist>` 不会渲染出下拉，所以之前「获取模型列表」
  拿到了模型却没有可选列表；现在文本框右侧有 `▾`，点开列出全部模型，选中即写入文本框并保存，
  框内仍可手改。缺少 `createXULElement` 的环境自动退化为纯手填。

- **0.3.32**：内置 Top 名单改为**构建期内联**——新增 `scripts/gen-top-lists.mjs`，把
  `src/ui/top-lists/*.json` 生成 `src/app/top-lists-data.ts`，随 bundle 打进 `app.js`。
  不再用 `Zotero.File.getContentsFromURL` 运行时读 JSON：那是同步 XHR +
  `overrideMimeType('text/plain')`（无 charset），中文标签会被按系统字符集解码成乱码，
  下拉里显示错误。XPI 也不再包含 `content/top-lists/`（省 72KB）。下拉项文本改为纯名单名，
  条数与版本放在右侧提示；测试增加了替换字符（`\uFFFD`）检查以钉住乱码问题。

- **0.3.33**：「Top 期刊名单」「期刊信息」两个窗口也取消日志列表——`#messages` 容器、
  `.messages` 样式与 `push()` 全部移除。反馈改走状态行（单行、就地替换，不累加）：
  加入内置名单后显示「已从 X 加入 N 条，共 M 条」，保存后显示「已保存名单：共 N 条」，
  更新完成后显示「更新完成：更新 X，无数据 Y，失败 Z（最近失败：…）」。

- **0.3.34**：设置面板顶部只留「恢复默认设置」按钮——删掉标题状态行（`#config-status`）
  与日志区（`#messages`），按钮文案由「恢复默认」改为「恢复默认设置」并右对齐。
  `mountSettingsWindow` 把这两处改为**可选**（`getElementById`，缺失就不渲染），
  独立设置窗口仍可保留它们。模板校验失败改为 scoped `'modules'` 提示，就地显示在
  模块区块顶部，不再回到页面顶部。

- **0.3.35**：补全窗口列表收紧——删掉「计划」「复核」两列（写入计划不参与判断，复核勾选
  也从未真正阻塞写入，属无效 UI），列数从 14 降为 12；题目列宽度 32% → **44%**，
  表格最小宽度 1180 → 1040px，其余列按内容收窄；表格说明文字同步改为
  「已收录内容（点某一行展开完整内容…）」，并去掉重复的 `.title-text` 规则。

- **0.3.36**：补全窗口再删「简记」「标签」两列（这两项属于 AI总结，条目信息补全既不生成
  也不展示），列数 12 → **10**，题目列 44% → **52%**，表格最小宽度 1040 → 900px。
  相应地把 `StoredFacts` 精简为 `{ affiliation, metrics, citationCounts }`，
  `readStoredFacts()` 不再逐条读 `readNotes` 与 `keywords.readItemIndex`——每个条目少两次
  存储读取，扫描更快。

- **0.3.37**：① 展开方式改为**详情行**——点某行后在其下方插入一整行（`colspan` 跨满）
  显示完整内容，摘要/简记/标签不再被 80~130px 的窄列挤住；标题、摘要全文、全文页数、
  被引/参考文献说明、Top/国家/机构/分区/IF 说明都在详情行里（AI 窗口同款，5 列跨满）。
  ② 重载本地状态时**条目集合与顺序不变**：`scanLocalItems` 读取失败也保留该行（`blankItem`），
  `refreshLocal()` 按 `scope.items` 顺序对齐，且本次没读到数据的条目沿用上一次的结果。
  新增测试钉住「顺序不变 + 读失败沿用旧数据」。

- **0.3.38**：详情行按反馈收紧——只有**标题、简记、标签**在点击后展开完整内容
  （AI 窗口：完整标题 + AI 简记全文 + 全部标签）；**摘要始终显示字数**，点击前后不变，
  全文/被引/Top/国家/机构/分区/IF 也不进详情行。补全窗口的详情行只显示完整标题。

- **0.3.39**：修「模型正确但连接测试 400 / 返回的数据无法解析」。根因是连接测试发的是
  完整结构化请求（`response_format: json_schema` + `temperature: 0` + `max_tokens`），
  网关只要拒收其中任一项就 400；而原逻辑仅在错误文案同时命中 `response_format`/`json_schema`
  等关键词时才降级，措辞不同的网关一律判失败。现在：
  - `StructuredMode` 增加 `'none'`：只发 `model` + `messages`（不带 response_format /
    temperature / max_tokens），用于连通性探测；
  - json_schema 收到 400/422 **一律降级**为 json_object（不再依赖错误文案）；
  - 连接测试的兜底链：`json_schema` → `json_object` → **最小请求**；最小请求成功即报告
    `ok: true`、`structuredOutput: false`；
  - 其他 4xx 的错误码从 `invalid_response` 改为 `unsupported`（"数据无法解析"会误导，
    真正原因在消息里带的服务端说明），例如「来源不支持该能力：AI 请求被拒绝（HTTP 400）：…」。
  - 新增测试：400 且文案与结构化无关时仍用最小请求复测成功（3 次调用，末次无
    response_format/max_tokens/temperature）。

- **0.3.40**：API Key 输入框在**下次打开设置时回填遮蔽文本**（例如 `sk-…4f2a`），一眼就能
  看出有没有 Key。`AiCredentialManager` 新增 `masked()` + `maskApiKey()`（只露头 3 位与末 4 位；
  短密钥只露末 2 位），面板新增 `maskCredential` 回调；点进输入框即清空并与遮蔽文本区分
  （`keyMask`），没输入就离开会自动恢复遮蔽文本，保存成功后也会回填。摘要判定不受影响：
  `fetchModels()` 明确排除"输入框里只是遮蔽文本"的情况，不会把遮蔽文本当成密钥保存。

- **0.3.41**：**简记自动继承其他插件写下的 `remark:` 行**。此前"简记"只读插件自己的存储，
  Style（zoterostyle）/ Ethereal Style 已经写过的简记在列表里一律显示为「无」。现在
  `enrichAiItems()`（`app/material.ts`）与条目列 `peNote` 都按同一顺序取值：
  插件自己的 AI 简记优先，没有时读 `extra` 的 `remark:` 行（与 Style 共用的那一行，全角冒号也认）。
  继承来的简记同样算「已有简记」，批量生成时按「只补空缺」跳过，不会覆盖别人写的内容。
  共用读取逻辑收在 `app/adapters/remark.ts` 的 `inheritRemark()`（读不到、没有 extra 通道都返回 null）。

- **0.3.42**：「Top 期刊名单」窗口的**内置名单下拉改成自绘列表**。原先用原生 `<select>`，
  在 Zotero 的 chrome 窗口里弹层不可靠（显示异常、选不动其它名单）。现在是一个
  `button`（显示当前名单名 + ▾）加一个 `<div role="listbox">` 按钮列表：
  点开关展开、点条目选中并收起、点窗口其它地方或按 Esc 收起，选中项用 `aria-selected` 标记，
  按钮与「共 N 条 · 版本」提示同步刷新；`一键加入名单` 用当前选中项。
  没有内置名单时开关与按钮都禁用。窗口 DOM 行为新增 fake DOM 测试（5 个用例）。

- **0.3.43**：**设置里的提示只保留最新一条**。原来区块内提示最多留 3 条、设置窗口顶部
  `#messages` 最多留 6 条，连续操作时会越堆越长。现在三处（模块 / 偏好 / AI 区块的
  `section-feedback`，以及设置窗口顶部的全局消息）都只渲染最后一条；`state.messages`
  本身仍保留最近 20 条供逻辑使用，只是不再全部显示。

- **0.3.44**：**补回「手动粘贴摘要」入口**（旧版 `main.js` 有，重构后漏了）。补全窗口里
  摘要为空的行，摘要列显示「无」+ 一个「粘贴」小按钮；点它展开该行详情，里面有
  「打开 DOI 页面」（`Zotero.launchURL`，由主窗口经窗口参数 `openExternal` 提供）和粘贴框、
  「保存摘要」。保存走 `ScanController.manualAbstract()`：校验 40–20000 字符、拒绝网页代码、
  已有摘要一律不覆盖，写入 `abstractNote` 并带 `manual-paste` 来源与 `userConfirmed: true`；
  成功后行内直接变成「N 字」，不必重新扫描。粘贴内容在列表重画时保留（按条目键存的草稿）。

## 6. mock 与真实验证的明确区分

**真实执行（本地、离线）**

- TypeScript 编译、esbuild 打包、Python ZIP 打包与自检、两次打包哈希比对（真实文件字节）；
- 服务装配、模块生命周期、菜单 DOM 装配（fake DOM）、窗口参数（fake `openDialog`）；
- 各模块真实实现跑在 fake 运行时上：真实 `storage`、`abstract`、`fulltext`、`citations`、
  `recommendations` 代码路径；
- **Agent 接入面的真实代码路径**：`createAgentRuntime`、`createAgentHttpHandler`、
  `recoverInterruptedJobs`、审计编排、任务执行器都真跑；只是 socket 换成 fake、
  网络换成 fake `Zotero.HTTP`；
- 网络全部走 fake `Zotero.HTTP`（记录调用、返回预设响应），**没有发出任何真实请求**。

**mock / 未真实执行**

- 真实 Zotero 应用（未安装、未启动）；
- 真实文库读写（全部在 fake 内存文库上）；
- 真实 Crossref / OpenAlex / Semantic Scholar 响应（按源码预期形状构造，未联网核对）；
- 真实 PDFWorker（用 fake 返回文本；扫描件用"抛错"模拟无文本层）；
- `Services.logins`（未在真实 Gecko 上探测过）；
- **`nsIServerSocket` 真实绑定、连接读写、真实 TCP 往返**（用 fake socket + 内存连接）；
- 与 Reference / Style / Zotero IF / Linter 的实机共存；
- 与 cookjohn/zotero-mcp 等其它本机桥接程序的同时运行。

## 7. 已知限制

1. **未在真实 Zotero 中安装运行**：菜单外观、窗口 XHTML 交互、Tab 顺序、长标题折行都未人工验收。
2. **DOI 翻译器未接线**（`DoiTranslator` 传 `null`）：`zotero_translator` 来源会记为未请求；
   原因是 `Zotero.Translate.Search.translate()` 的"只读不保存"语义（`libraryID:false` /
   `saveItems:false`）未能离线核对，宁可降级也不冒"误建条目"的风险。
3. **附件写入未实现**（`StorageService.attachments` 缺省）：04 按契约降级为"不落库"，本版本不下载附件。
4. **机构落库未接线**（`StorageService.affiliations` 缺省）：03 的手动机构编辑只在内存，重启丢失
   （契约 v1.1.1 的可选能力，02 未实现）。
5. **关键词词库/索引未持久化**：09 的 `KeywordIndexStore`/`VocabularyStore` 是同步接口，
   契约 `KeywordStore` 是异步接口，无法直接桥接；当前用内存实现，重启丢失
   （`storage.keywords` 能力已具备但未被 09 使用）。
6. **推荐状态存 prefs**：`StorageBackend` 没有对应记录种类，写在
   `extensions.zotero.paper-enricher.state.recommendations`；条目很多时会变大，后续应迁移到 store.json。
7. **自定义指标来源不支持凭据模板**：`createCustomMetricsProvider` 只接受静态 `credential`，
   当前传 `null`；带 `credentialRef` 的自定义指标来源会以空凭据请求。
8. **自定义来源与推荐权重是启动时快照**：修改后需重启 Zotero 生效
   （Top 名单与别名表每次读 prefs，立即生效）。
9. **`findByIdentifiers` / `listItemsWithTag` 走全库扫描**：前者用于"加入文库前查重"，
   后者只用于标签剔除计划；文库很大时较慢。
10. **`Zotero.Item` 构造器在测试里是简化实现**：真实 `saveTx()` 的字段校验、条目键生成由 Zotero 负责，
    未在真实环境验证。
11. **`getChildItems(asIDs, includeTrashed)` 的第二参数是"含回收站"**，不是"含子收藏夹"；
    子收藏夹由 `getChildCollections()` 递归处理（已按 omni.ja 源码修正）。
12. **旧 `run-*.json` 只读保留**：0.2.1 不读取、不导入为新版历史。
13. **菜单不用 `Zotero.MenuManager`**：它只支持 `l10nID`（需要把 FTL 注册进主窗口的
    DOMLocalization，未验证），因此改为按 `MENU_CONTRIBUTIONS[].label` 直接装配 `<menuitem>`。
    代价是菜单没有本地化，文案固定为描述符里的中文。
14. **Agent 端点未在真实 Zotero 上开过端口**：`nsIServerSocket` 绑定、`nsIScriptableInputStream`
    读取循环、发现文件写删只在 fake 层验证；真实环境的阻塞读/超时行为需实机确认。
15. **13 没有 HTTP 配对路由**：`src/agent` 只导出 `auth.createPairingCode()/pair()`，没有 `/pair`
    端点。0.2.1 因此采用"菜单内生成配对码并立即配对 + 弹窗显示一次性凭据"的流程，
    与 `docs/agent/protocol.md` 描述的"Agent 端输入配对码"不完全一致；配对码与凭据都不落盘。
16. **02 忽略 `AbstractWriteRequest.actor/clientId/requestId`**：因此 storage 自己那条
    `write_abstract` 历史记录 actor 仍是 `plugin`。Agent 归属由审计端口写入**同一份 history**
    的 `agent:item_changed` / `agent:operation` 记录表达（带 `clientId`/`operationId`），
    两者都能被 `storage.history(ref)` 读到，不存在第二份审计存储。
17. **Agent 设置是启动时快照**：`limits` 与 `auditOnFailure` 在 `createAgentRuntime` 时确定，
    改设置需重启 Zotero；`enabled` 也一样（端点启动时判断）。
18. **`AgentJobStore` 直接使用 `StorageBackend`**：契约 `StorageService` 没有 jobs/activity 端口，
    12 复用 storage 的 `job` / `provenance` 记录种类（同一 backend、`exportJson` 可见）。
19. **Agent 文库检索是全库扫描**：`searchItems` 会遍历条目并按题名/DOI/摘要/extra 过滤，
    默认上限 5000 条；大文库下较慢。

## 8. 待接线 / 未验证项（保持未勾选）

- [ ] 真实 Zotero 10.0.6 安装 → 菜单/窗口/设置页人工验收。
- [ ] 真实 `Services.logins` 可用性（不可用时确认文件降级路径的权限与备份策略）。
- [ ] DOI 翻译器只读语义核对后接线（`libraryID:false`、`saveAttachments:false`）。
- [ ] 引文来源端点与字段在联网窗口复核（05 已列清单）。
- [ ] 附件下载/暂存（`AttachmentStore`）与机构落库（`AffiliationStore`）。
- [ ] 09 词库/索引持久化（需要异步端口）。
- [ ] 与 Reference / Style / Zotero IF / Linter 实机共存。
- [ ] 中文扫描件在真实 PDFWorker 下的 `ocrRequired` 行为。
- [ ] `addItemFromIdentity` 在真实用户库 / 群组库的行为（条目键生成、字段校验）。
- [ ] 设置窗口 / 四个 XHTML 的 DOM 交互人工验收（11 的清单）。
- [ ] Agent 端点真实 socket：绑定、请求读取、真实 MCP 客户端 `initialize` → `tools/call` 往返。
- [ ] Agent 配对/撤销在真实 UI 里的完整流程（含弹窗文案与一次性凭据展示）。
- [ ] Agent 审计在 UI 历史面板里的实际呈现（当前只验证 `storage.history()` 数据层同源）。
- [ ] 与 cookjohn/zotero-mcp 等其它本机桥接程序同时运行。

## 9. 回退步骤（摘要，详见 `docs/release/INSTALL.md`）

1. 工具 → 插件 → 移除 0.2.1 → 重启；
2. 安装 `release/paper-enricher-0.1.6.xpi`（SHA256 `a5be72a8…fb40`）→ 重启；
3. 不删除 `paper-enricher/store.json`、`credentials.json` 与 `run-*.json`；
   0.1.6 会忽略它们，再次升级时仍可复用；
4. `src/main.js`、`src/core.js`、`src/content/**` 保留在仓库中，但**不进入 0.2.1 的 XPI**，
   也不能通过替换包内文件来"回到旧入口"。

## 10. 接口变更请求（交 01，公共文件未修改）

1. **可选能力缺少统一装配入口**：`withStorageStores()` 用对象展开补
   `collections/metrics/recommendationState`。若契约把这些能力做成必选（或提供
   `attachCapabilities()`），可以避免集成层"拼对象"。
2. **推荐状态没有记录种类**：`STORAGE_RECORD_KINDS` 无 `recommendation_state`，只能写 prefs。
   请求新增记录种类（避免条目多时 prefs 膨胀）。
3. **`KeywordIndexStore` / `VocabularyStore` 是同步接口，`KeywordStore` 是异步接口**：
   两者无法直接桥接。请求把 09 的 store 改为异步，或提供"同步内存缓存 + 异步落盘"的官方方案。
4. **`SettingsStore` 只有模块→字段→途径**：Top 名单、别名表、批次、容器容量、AI 配置都写在
   `ui.preferences` 这个 JSON blob 里（界面模块的请求 1 仍未解决）。请求正式的偏好接口。
5. **`Zotero.Prefs` / `Zotero.File` / `Zotero.Item` 构造器未写入 `types/zotero.d.ts`**：
   本模块用 `src/app/runtime.ts` 的窄接口承载（不改 `types/**`）。请求把这些成员补进公共类型。
6. **`StorageService.writeNote(item, note: AiNote)`** 仍不接受变体（08 的请求 1）。
7. **`FulltextServiceDeps` 没有 `customSources`**：只能通过 `config.customSources` 传，类型上不直观。
8. **13 缺 HTTP 配对路由**：请求 13 增加 `POST /pair`（一次性配对码 → 凭据一次返回）或明确
   "配对只在界面完成"的协议文本；当前 12 只能走界面内配对。
9. **契约没有 Agent 端点/发现文件的表达**：`AgentDiscoveryInfo` 是 13 自定义结构，
   建议上升为契约类型，避免 12 与 13 各自维护字符串。
10. **`StorageService` 缺 jobs / activity 端口**（13 也提过）：12 现在直接用 `StorageBackend`
    的 `job`/`provenance` 记录种类。请求 02 提供只读+追加端口，避免集成层依赖存储内部结构。
11. **`AbstractWriteRequest.actor/clientId/requestId` 未被 02 使用**：请求 02 在 `historyEntry()`
    里优先采用请求级审计字段，否则 Agent 写入在 UI 历史里只能显示 `plugin`。

## 11. 文件清单（本模块新增/修改）

新增：

```text
src/app/index.ts
src/app/entry.ts
src/app/composition.ts
src/app/runtime.ts
src/app/logger.ts
src/app/job-context.ts
src/app/ui.ts
src/app/material.ts
src/app/windows/{scan,ai,recommend,settings,agent-settings}.ts
src/app/agent/{integration,http-server,enrichment}.ts
src/app/adapters/{http-client,file-fetcher,zotero-library,file-backend,fulltext-gateway,prefs,settings-store,ui-prefs,optional-stores,credentials,extra-fields,agent-library,agent-store,agent-socket}.ts
scripts/build.mjs
scripts/check-imports.mjs
tests/integration/{assembly,bootstrap,scenarios,packaging,agent}.test.ts
tests/integration/helpers/{fake-runtime,fake-agent}.ts
docs/release/{INSTALL,COMPATIBILITY}.md
src/prefs.js
```

修改：

```text
src/bootstrap.js          0.1.6 双脚本入口 → 单文件 bundle 入口
src/manifest.json         0.1.6 → 0.2.1（ID 不变）
build.py                  从 src/ 打包 → 先 esbuild 再从 dist/ 打包 + 可重现哈希自检 + Agent 标记校验
package.json              新增 esbuild、build/check:imports/test:integration 脚本
tsconfig.build.json       outDir 由 dist 改为 work/tsc/build（dist 只放 esbuild 产物）
todolist/12-integration.md
```

## 2026-10-24：右键表头列列表分组修复

- 核对 Zotero 官方 `chrome/content/zotero/itemTree.jsx` 中 `_displayColumnPickerMenu`、`_buildColumnPickerMenu`：右键表头创建 `#zotero-column-picker` 临时弹层，原实现只查菜单栏 `menu#column-picker-submenu`，因此漏掉此入口。
- `src/app/item-tree-columns.ts` 同时处理临时弹层和菜单栏，将本插件的原生显隐复选项搬到与“更多列”同级的“列（Paper Enricher）”。保留原节点、选中状态及原命令处理器；不搬排序/移动列命令，不按同名标签猜测归属。长期观察仅挂菜单栏，临时弹层由打开事件处理。
- 当前涵盖 9 列：Top、被引、参考文献、国家、机构、期刊分区、IF、简记、标签。
- 验证：`npx tsc -p tsconfig.test.json` 通过；`node --test dist-test/tests/integration/column-picker.test.js dist-test/tests/integration/item-tree-columns.test.js` 7/7 通过。新增测试覆盖动态右键弹层、同级位置、原节点及复选状态保留、排除移动列命令；修正测试 DOM 的节点移动行为以符合真实 DOM。
- 未安装插件、未操作真实文库；真实 Zotero 展示与列设置持久化仍待验证。本次未修改现有其他工作区改动。
# 2026-10-25 增补：0.3.47

## 后续 0.3.49：期刊缓存与真实 Top 验证

按用户更正，一刊一条、各体系只留最新有效年度及其学科和来源更新日期，取消有效期；lookupJournal 支持 systems/forceRefresh，补全不按论文年份过滤，已有字段不重复查。期刊目录按 ISSN/别名匹配、冲突拒绝，并支持只有身份/Top 的记录。默认 Top 首次打开合并并保存，按钮改为“更新期刊信息”，逐条更新对应行。contracts 1.3.3，无新增依赖。

1058/1058、类型/导入、25 条目/8 XML 通过。用户退出后备份并写回真实缓存：1856 个 Top 期刊，原有 63 记录及所有引文不变；两篇真实文献期刊匹配/缓存读取通过，真实 MCP 再核 DOI。无外部指标或付费 AI 请求、无 computer use。当前原生仍 0.3.47；0.3.49 待插件管理器安装。完整备份、实际/隔离边界和命令见 docs/release/0.3.49.md。

## 后续 0.3.48 修复

用户要求按顺序实现诊断结论。实际 storage 新增正式 affiliations，composition 将 abstract 的机构存储端口接入；createLiveMetrics 每次读配置/开关/凭据，缺 IF/分区接口直接说明。UI 计数独立保存、逐字段提交刷新，全文后置，失败保留说明。契约 1.3.2，插件 0.3.48，无新增依赖。1053/1053 最终全量、typecheck/imports、25 条目打包/8 XML 通过；新 bundle 隔离复测指定文章得到 20 被引/0 参考，机构来源缺失与指标未配置如实显示。0.3.47 已备份，0.3.48 待用户插件管理器安装；未做 GUI 或新版本真实文库写入验收。见 docs/release/0.3.48.md。

用户随后授权修复历史计数：先备份并等待其退出 Zotero，8 条 references 从 OpenAlex/Crossref 重查后原子落盘；所有 DOI/边/coverage/citations 计数与其他 55 记录保持，重启后 17 图逐项比较通过。指定文章 DOI 10.3788/co.20191206.1195 的来源实际返回 20 被引/0 参考、无机构字段，未配置自定义指标源；另复现空图导致明确零计数不保存、真实 composition 缺 affiliations 接线、全文等待阻塞后续字段。仅完成授权缓存修复及分析，代码缺陷待修；无 computer use 或付费 AI 请求。见 docs/release/0.3.47-citation-repair.md。

安装后更新：真实 /health、MCP capabilities 与 extensions.json 均为 0.3.47、active/ready/ok=true，安装 SHA256 与发布包一致。摘要/PDF 分页只读验证通过，当前无选中条目，使用先前目标文献验证；真实变更 0。安装 bundle 隔离模拟 159 页/199 片段、17 次分段+1 次合并成功，定向回归 204/204。发现历史 8 对引文图的两方向 counts 相同，旧 references 曾复用被引数；新写入虽修正，旧缓存未迁移。没有真实 AI 调用、业务缓存修改或 GUI 验收。详见 docs/release/0.3.47-validation.md。

用户授权必要跨模块调试，禁止 computer-use。完整 PDF 通道新增 CompletePdfTextSource.readAllPages（PDFWorker maxPages=null，取消片段上限）；AI 窗口在显式全文开始时加载。Top 名单保存同步登记已知期刊，独立于指标数据，不产生假指标。全部窗口打包共享 controls.css。

引文保留两个方向的来源计数及关系图。citationRecord 的 count/doiList 读模型将显示总数与后台去重 DOI 分开；主列表纠正 edges.length 冒充计数的问题。推荐注入 withSavedCitationGraphs，优先复用本地关系，保留覆盖不完整及读取预算。契约仍 1.3.1，无新增依赖。

验证：npm run typecheck、npm run check:imports；npm test 1043/1043；python build.py，25 个条目。新增测试位于 tests/integration/{complete-pdf,citation-cache,journal-catalog,item-tree-columns}.test.ts。完整行为、安装/备份与未验项目见 docs/release/0.3.47.md。0.3.47 尚待用户插件管理器安装；未发起真实全文 AI 批量任务，未做 GUI 验收。

## 2026-10-25：0.3.49 实机确认与 0.3.50 期刊缓存修复

用户重新安装后 health、MCP 与扩展登记均确认 0.3.49 active，安装包哈希匹配。真实缓存 1856 条 Top、两个实库样本匹配、原文献及引用记录保持一致；0.3.49 安装 bundle 在隔离数据副本中读取两篇 Top 列回调成功。未使用 computer use。

0.3.50 修复重复复制/扫描全表，目录和存储匹配增加按指标修订失效的快照、ISSN/名称索引，指标存储复用目录；窗口每十条让出事件循环。StorageBackend 新增内部可选 metricsRevision，仅成功指标提交递增；不支持的后端继续重新读取。公开契约 1.3.3、存储格式 1.0.0，无新依赖，无业务有效期。

验证：npm test 1062/1062；typecheck、check:imports 通过；新增 tests/integration/journal-cache-performance.test.ts 覆盖并发、副本隔离、提交失效、磁盘失败、无变化写入与停止响应。真实数据副本的 1856 条窗口更新失败 0，外部请求 0；不是原生 Zotero UI 测试。IF/分区未配置，全部待补，未伪造。详见 docs/release/0.3.50.md。新包待用户从文件安装，未替换运行中的插件。

最终构建补证：期刊专项 8/8，1856 条隔离更新 27.393 秒、失败 0、远端请求及虚拟写入 0；XPI 25 条目、8 个 XHTML 校验通过，SHA256 902c5364fe96941a7e024169e4247882dba2e7a8113531d34a9f0b1833397050。当前 0.3.49 插件备份在 E:\Zotero\paper-enricher\backups\pre-0.3.50-20261025-170021，未替换运行文件。

## 2026-10-25：0.3.50 安装后验证
登记、安装包哈希、health 和已认证 MCP 均确认 0.3.50 active/ready，契约 1.3.3。实库 1856 条 Top 与两个文献匹配通过，原文献及引用记录不变。实际安装 bundle + 真实数据副本隔离测试：第 10 条响应停止，请求后无新增查询，可重新开始；随后 1856/1856、失败 0、38.516 秒，外部请求和虚拟写入均 0。两篇 Top 列回调成功。IF/分区缺少来源仍待补。未使用 computer use；原生期刊窗口点击/绘制未直接验证，证据分层见 docs/release/0.3.50-validation.md。本轮没有修改插件源码或安装文件。

## 2026-10-25：0.3.51 AI 字段与设置修复

本次用户要求及交付详见 `docs/release/0.3.51.md`。新增 AI 关键词生成适配器（摘要 → 预览凭据 → 模型术语），调用 storage.keywords.writeItemIndex 保存独立 AI 标签，所有类别中的 model 术语进入 AI 标签列；不使用普通 Zotero tags 判定已有 AI 标签，也不在总结时写普通 tags。简记列表/展开仅展示 oneLine，保留既有结构化存储。保存后回调主窗口使该条目的列缓存失效。

全文存在性只查 PDF 附件元数据及文件存在性；打开 AI 和补全窗口不读取 PDF。journalArticle 之外的普通条目在两个窗口保留“不支持非期刊论文”行并跳过抓取/生成。两个列表采用内部滚动和 sticky 表头。设置服务商改原生 menulist、预设 URL 固定、修正异步默认 custom 初始化与切换保存，避免跨服务商回填旧凭据。

编译通过，全量 1,067/1,067 测试通过；追加原生下拉断言与保存回调后针对性测试 19/19、34/34、17/17 通过；导入边界检查、构建和 ZIP 校验通过。版本 0.3.51，产物 release/paper-enricher-0.3.51.xpi。没有真实 AI 请求、真实文库操作或安装；原生控件视觉与实际滚动布局仍待真机验收。所有已有工作区改动保留，未提交或推送。

## 2026-10-25：0.3.52 原生实测兼容修复

用户明确授权安装 0.3.51 并使用实库单篇进行真实 AI 生成/写回；又明确选择保留 OpenCode Go + DeepSeek 模型。0.3.51 原生实测发现思考输出截断，修复为 0.3.52；继续实测发现 json_schema 降级时系统提示缺少结构定义，已在同一修订版完善并递增 AI_PROMPT_VERSION 至 ai.structured.v2。DeepSeek v4/Flash 正式结构化请求与连接探测均发送 thinking.type=disabled；json_object 降级仍可在系统提示看到完整 JSON Schema。74/74 AI 测试及全量 1,068/1,068 通过。

最终通过真实 Zotero 菜单/按钮验证单篇 VBDWEVBF：一句话简记、12 个独立 AI 标签保存并重开显示；主条目列表原生列回调也能回读。普通标签、摘要及 extra 未变，PDF 读取计数 0，全部原有插件业务记录原样保留，只新增该条目的 ai_note 和 keyword_index。原生设置重开及正常重启后保持 opencode-go / deepseek-v4.1-flash。没有混用 DeepSeek 官方槽位凭据，没有批量生成或删除数据。

已安装 0.3.52（SHA256 5a2982bbbb79734510f1bc15d5611880056058726764a429bb1198963f6f15d9），原生登记 active=true，正常重启 health 正常。临时本机回环调试端口关闭，调试偏好及启动配置已恢复。详见 docs/release/0.3.52-validation.md；备份 backups/0.3.51-install-20261025；脱敏证据 work/0.3.52-native-validation.json、0.3.52-persistence-check.json、0.3.52-normal-restart.json。无 Git 提交、推送或外部消息发送。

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

接线独立 header-selection 偏好；Fulltext.getPages 仅取缓存页数；推荐复用本地引用及关键词缓存；期刊补缺按缺失体系请求且保留已有值，全部更新 forceRefresh，取消与完成进度保留。真实 0.3.61 安装、哈希、正常重启和调试清理通过。

验证：全量 1091/1091，追加期刊专项 10/10；原生窗口 PDF 抽取和 AI 生成均 0。依赖无新增，详情见 docs/release/0.3.61-validation.md。未提交或推送。

## 2026-10-27：0.3.65 条目列只重画不重载、收藏夹范围跟随子收藏夹开关

- `item-tree-columns`：数据到位后的刷新从 `ItemTreeManager.refreshColumns()` 改为
  `itemsView.invalidateRowCache(true)` + `itemsView.tree.invalidate()`。前者经 notifier
  `itemtree/refresh` 进入 `ItemTree#refreshAndMaintainSelection()`（重新查询列表 + 恢复选中），
  恢复选中会把滚动位置拉回选中条目；后者只重画可见行，选中/滚动/排序都不动。拿不到
  `itemsView` 时不再回退到 refreshColumns（宁可不刷新，也不让列表跳动）；`unregister()` 里多余
  的一次 refresh 一并删除（`unregisterColumn` 内部已通知）。（`runtime.ts` 新增
  `RuntimeItemTreeView` 与 `RuntimeZoteroPane.itemsView`。）
- `ui.ts`：收藏夹右键枚举条目时读 Zotero 的 `recursiveCollections`（即列表上的「显示子收藏夹中
  的条目」），开着时 `includeSubcollections: true` 且 `mode: 'collection_recursive'`，条目数与
  右侧列表一致；适配器本来就支持递归，之前被硬编码成 false；`zotero-library.listCollectionItems`
  顺带按条目 ID 去重（同一篇同时在父、子收藏夹时 Zotero 只显示一次）。
- 验证：全量 1102/1102（新增「只重画不 refreshColumns」「无列表视图也不回退」「递归收藏夹枚举
  父+子条目」三例）。

## 2026-10-27：0.3.66–0.3.67 Top 名单重算与期刊简称补全（接线层）

- `top-reapply.ts`：保存「Top 期刊名单」后按新名单重算已存指标的 `topJournal`（含 Top 伪指标增删），
  只写变化过的期刊；`composition.ts` 以 `applyTopList` 传给该窗口，有更新时刷新条目列，状态行显示
  「更新了 N 个期刊的 Top 标识」。解决「名单里删掉期刊后条目仍显示 TOP」。
- `journal-abbreviations.ts`：读 Zotero 自带缩写表（数据目录 `abbreviations.json` 优先，回退内置
  `resource://zotero/schema/abbreviations.json`），按整刊名精确匹配（归一化同
  `Zotero.Cite.getAbbreviation`）；`writeJournalAbbreviation()` 只填空值、不覆盖。
  `local-item-facts.ts` 一并返回 `journalTitle` / `journalAbbreviation`，经 `material.ts` →
  `ui.ts` 的 `localFacts` 传给补全窗口。
- 已知偏差：条目字段写入本应只由 storage 执行；期刊简称暂在接线层写（已在 `src/ui/HANDOFF.md`
  提接口变更请求 `StorageService.writeItemField`），调用点只有 `writeJournalAbbreviation()` 一处。
- 验证：全量 1119/1119。

## 2026-10-27：0.3.68 关键词删除去掉逐篇重读并支持并行操作

- `keyword-catalog.ts` 的 `rewrite()`：删/合并关键词时不再为每个条目 `readItemIndex()`，
  直接用 `listRecords('keyword_index')` 的快照判断，写入次数不变、读取降为 0；
  新增可选 `onProgress(updated)` 让窗口显示「已更新 N 篇」。
- `ui/keyword-catalog.ts` 的 `remove/merge` 增加可选进度回调参数（内部窗口适配器，非公共契约）。
- 窗口侧（`keyword-catalog-window.ts` / `terms-window.ts`）去掉全局 busy 锁，改为按词条记录
  处理中状态，删除进行中仍可操作其它词条；长操作结束才重载列表。
- 验证：全量 1130/1130（含「删除不再逐篇重读索引并回报进度」）。

## 2026-10-27：0.3.69 期刊信息滚动稳定、期刊名称列（回退简称写入）

- `journals-window`：行改为按内容签名就地更新（不再 `tr.replaceChildren()`），顺序变化用 `append`
  搬运节点，并在每次 render 前后保存/恢复表格容器的 `scrollTop`；`journals.xhtml` 加固定高度滚动
  容器 `#scroller`、状态行固定一行。修正「更新期刊信息时滚动条乱跳」。
- 回退「期刊简称」相关接线：删除 `app/journal-abbreviations.ts`（缩写表读取 + 写入）与
  `local-item-facts` / `material` / `ui.ts` / `windows/scan.ts` 中的简称字段与 `applyTopList` 之外的
  相关参数；条目补全改显示 `publicationTitle`（期刊名称），不再写条目字段。
- 验证：全量 1131/1131。

## 2026-10-27：0.3.70 Top 名单窗口补齐期刊信息列

- `windows/top-journals.ts`：读 `args.catalog.list()` 建「刊名/别名 → 简称、ISSN、分区、IF、
  更新时间」索引，传给窗口；保存名单（含重算 Top 标识）后刷新目录再重画。
- 验证：全量 1133/1133。

## 2026-10-27：0.3.71 期刊记录删除与一键清除

- 新增 `app/journal-maintenance.ts`：`remove(journalKey)` / `clear()` 删后端 `metrics` 记录，
  有变化时回调（装配层接到「刷新条目列」）。只动插件自己的期刊记录，摘要等其它记录不受影响。
- `composition.ts` 通过 `extraWindowArgs` 把 `journalMaintenance` 交给「期刊信息」窗口；
  窗口脚本负责删除后重新载入并把结果写到状态行。
- 验证：全量 1138/1138。

## 2026-10-27：0.3.72 AI 自动加入词表（偏好持久化）

- `adapters/header-selection.ts`：`readAi/writeAi` 增加 `autoAcceptTerms`（默认 false，与 note/keywords/
  useFulltext 同一份偏好）。
- 验证：全量 1144/1144。

## 2026-10-27：0.3.73 期刊一键清除改为整批删除

- `adapters/file-backend.ts` + `modules/storage/backend.ts`：新增 `deleteRecords(kind, keys)`（一次
  clone + 一次落盘）；`journal-maintenance.clear(onProgress)` 优先用它，逐条删仅作兜底并回报进度。
- 一键清除期间窗口显示「正在清除 x/y 个期刊记录…」并禁用「停止」。
- 验证：全量 1146/1146。
# 0.3.74 推荐分页接线（2026-10-26）

0.3.80：引文服务注入storage执行断点续抓；关闭补全窗口会dispose并取消网络，保存已取得页面。OpenAlex基础分页/Bearer兼容已验证；推荐摘要字数列加宽。仅相关测试，原生单篇停止/续抓及限流/宽度验证通过，批量按用户要求停止。见docs/release/0.3.80-citation-resume.md。

0.3.77：期刊目录只列已存储记录，不再从Top/历史名称重建空行；同刊多键单删一并移除。按用户要求后续只测受影响部分，本次4文件21项通过。原生真实空列表及隔离窗口单删/清空/重开通过，见 docs/release/0.3.77-validation.md。

0.3.76：接通 OpenAlex 年度引用与推荐40/60子项，Top总权重15%。契约1.3.4增加可选序列、理由和评分证据，旧记录兼容；已安装插件在线实测引用统计和Top，原生窗口回放核对标签。1155/1155，详见 docs/release/0.3.76-validation.md。

0.3.75：更新推荐引用方向文案、限定选中文献关键词范围并删除候选表格提示；类型、导入边界与 1150 项测试通过，实机记录见 `docs/release/0.3.75-validation.md`。

- 推荐窗口独立持有 `createSession` 会话；重新开始会重置，下一批复用图缓存及已显示标识。
- 保持旧推荐调用兼容，未修改公共 contracts。类型检查、导入边界检查通过，全量测试 1147/1147。
- 实机验证见 `docs/release/0.3.74-validation.md`。

## 2026-10-26：0.3.81 设置与词库 WebDAV 同步

新增 app 内部 createCloudSync / createCloudSyncData、WebDAV 复用适配器和两个设置入口的同步区块；TermLibrary 增加集成专用 withExclusive，共享词库编辑队列，不改公共契约。复用 Zotero 10 WebDAV 配置和异步 getPassword，独立插件目录。启动及热安装先拉取、首次远端优先恢复、空云端只手动首次上传，三方合并与显式冲突处理，条件请求防并发覆盖，密钥/全文/Agent/自定义认证来源不上传。

无新依赖，contracts 不变。测试仅本次 6 文件共 62 个不同测试通过：最终 cloud-sync / cloud-sync-adapters / cloud-sync-settings 27/27，复用同批已通过的 term-library / bootstrap / ui/settings 35/35。tsc test 编译与导入边界通过；python build.py 与 --skip-build 同哈希；27 ZIP 条目、9 XHTML 与包内同步引擎/两个设置入口标记校验通过。0.3.81 XPI SHA256 fbc461ffd06517a8f9d721b6857d0241827b5cdea860e7d48550f1a8d1b814da。

未安装、未访问真实坚果云或文库；真实双机/坚果云条件头兼容与原生 UI 待验收。服务缺强 ETag 或忽略条件头则拒绝上传；旧设置表单在恢复后禁用，需重开。首次恢复前本机无凭据备份保存在 cloudSync.backup。完整范围、限制、官方文档依据和双机首次步骤见 docs/release/0.3.81-cloud-sync.md。保留已有 0.3.80 包及工作区改动，未提交/推送。

## 2026-10-27：0.3.82 坚果云真实同步修复与安装

用户明确授权安装、复用真实坚果云首次上传及回读，不改文献，并禁止 computer use。本轮未使用 computer use；经临时 localhost 调试接口调用 AddonManager 先安装0.3.81，真实发现目录不存在GET409、If-None-Match被忽略及不带引号的ETag。修复为0.3.82并安装：首次采用唯一暂存文件+MOVE Overwrite:F，更新采用服务器原样ETag+If-Match；先用独立文件验证旧ETag412、已有目标MOVE409/412及内容保全，不取消覆盖保护。上传后回读核对再提交基线。无新依赖/公共契约变化。

本轮4文件33个不同测试通过，最后受影响24/24复测，其他9项复用；类型/导入边界通过。真实首次上传ok，回读HTTP200、9370字节/29键，与本机checkpoint完全一致；17词条、1别名、177 Top名单。隔离内存模拟新电脑访问真实云端：1GET/0写入恢复成功，非第二台物理电脑验证。14张文献相关表指纹全部一致、2731 items行保留，插件store.json逐字节不变。调试/自动同步偏好恢复、临时user.js移除、调试端口关闭；正常health0.3.82/ok=true，安装XPI与发布包相同。旧0.3.81包保留。

发布包SHA256 ee5bd61217f00c208a6b8ecce1fd746a929a6f0c4ea4fc1c20178172bf987d5a。详细项目列表、真实请求结果、备份/脱敏证据路径和限制见docs/release/0.3.82-cloud-sync-validation.md。尚未进行第二台真实电脑联调，原生设置页视觉未验收。未提交/推送。

## 2026-10-27 来源 API Key（0.3.83）

新增 createSourceCredentialManager / withSourceCredentials（src/app/source-credentials.ts）及可注入的 SourceCredentialAccess UI port。pe-source.* 独立存储，运行时为 citations 来源配置注入引用；不混用 AI 凭据、不把明文写入设置。设置原生面板与独立窗口均接线，Crossref Plus 请求头生效。无依赖/公共契约变更。四个相关测试文件27/27、类型检查、打包通过；原生顶部字段、单注释、内存凭据保存/重开/清除通过，实际Key及文献未改。详见 docs/release/0.3.83-source-keys.md。

## 2026-10-27：0.3.84 四类插件数据云同步

新增 app 内部 cloud-record-model / cloud-sync-records / cloud-sync-state：createCloudRecordData、createSyncLibraryMapping、combineSyncData、mergeExpandedSync，app-only SyncRecordBackend.applySyncRecords 批量 CAS；无公共 contracts 或兄弟模块变更，无新依赖（沿用 esbuild/TypeScript）。仅同步 ai_note、条目 keyword_index、citations、metrics 及既有安全设置/词库；白名单去掉密钥/任务/全文/历史，用户/群组账户身份映射本地 libraryID。三方合并不同记录/版本/词/边/指标，来源计数不相加，分页游标与进度整体选取，冲突归档双方完整副本，删除/编辑保留编辑内容。未知文库暂存 carry 后再与本机合并。

采用独立 data-v2.json，首次不存在时继承旧 settings-v1.json 安全设置及本机记录，保留 v1 文件。新电脑已有云端时默认设置不入上传路径；checkpoint/backup/carry 独立原子文件。设置删除全部同步说明/按钮/状态，仅默认勾选「开启云同步」，启动与热安装同步，后台每两分钟尝试；上传依 UTF-8 大小延长时限，v2 GET 120秒，CAS/MOVE 保护沿用0.3.82。

仅本次7相关文件66不同测试通过；命令 node node_modules/typescript/bin/tsc -p tsconfig.test.json 后 node --test 逐个指定 cloud-sync、cloud-sync-adapters、cloud-sync-settings、cloud-webdav-atomic、cloud-sync-records、bootstrap、agent-file-backend 编译后的测试路径。最终时限变更仅重跑适配器/原子写15/15；其余复用同批结果，无全量测试。源码类型/导入检查、27 ZIP/9 XHTML/包内仅复选框标记及可重现打包通过。

遵循用户授权无computer-use安装0.3.84并真实复用坚果云上传：210键/11869523字节，14简记、13索引、154引文缓存、17词条及1别名，与本机checkpoint一致，无私密字段或数字libraryID。真实期刊缓存当前0份，其合并仅夹具验证。隔离内存新电脑读取真实云端1GET/0写恢复210项；实际定时轮次成功，无变化0写入。14文献表/2731items行指纹及插件store.json字节保全；安装包哈希一致，临时调试/自动同步配置恢复，user.js移除，正常health0.3.84/ok且调试端口关闭。第二台物理电脑和实际同时冲突、原生设置视觉尚未验证。SHA256 fec3e6c9ce328a1e06a71cdcd3efcb3fcf18f4ebd7633be7298e2ade40cc41b2。范围/首次双机步骤/备份/证据见 docs/release/0.3.84-cloud-sync.md。未提交/推送。

## 2026-10-27 来源Key回车验证（0.3.85）

SourceCredentialAccess新增validate(providerId):Promise<SourceKeyValidation>，app/source-key-validation.ts负责轻量HTTP验证；source-credentials manager从安全存储取值，未新增public contracts或依赖。HTTP适配器读取x-api-pool以确认Crossref Plus。设置移除按钮、改标题/注释、回车保存后验证，行末√/x/?/…及悬停原因；网络和限流不误判为认证失败。四个相关测试文件34/34、类型检查通过，原生设置与独立模拟验证窗口通过，无真实Key写入/文献操作/全文读取。真实有效Key认证尚未测试。详见docs/release/0.3.85-source-key-validation.md。

## 2026-10-27 来源Key申请链接（0.3.86）

SOURCE_CREDENTIAL_FIELDS增加官方signupUrl；UI标签使用a元素，openExternal可选UI port由app facade和extraWindowArgs接入原生pane及独立settings窗口，调用Zotero.launchURL。只修改链接表现及打开路由，未扩展来源Key使用范围（目前citations模块，摘要尚未接入）。无public contracts/依赖变更。类型检查、2个相关UI文件19/19通过；原生两种设置窗口6次拦截路由核验通过，原函数已恢复，无浏览器注册提交/密钥写入/全文读取。详见docs/release/0.3.86-source-key-links.md。

## 2026-10-27 摘要来源共享Key（0.3.87）

withSourceCredentials扩展abstract模块的abstract字段，不改affiliation字段；补齐缺省/空来源列表的凭据注入，clear解除citations及abstract的相应引用。abstract实例接入该运行时settings，3内置摘要适配器通过requestSourceJson使用对应认证头，无Key匿名，错误回显Key脱敏。无依赖/public contracts变化。相关27项与类型检查通过。真实仅一篇NTIFNB57：OpenAlex携Key200、Crossref匿名200且DOI一致，但无摘要；S2匿名429，因此未写回。不能将真实写回列为通过。未读全文/调用AI/改Key。详见docs/release/0.3.87-abstract-source-keys.md。

0.3.87后续单篇真实写回：用户另授权换一篇，仅测试LQSXYTDZ（10.1021/nl500485n，Nano Letters）。OpenAlex携真实Key200、DOI一致、摘要1672字符，storage写入written；字段/数据库/插件存储三处读回一致，仅摘要和dateModified变化。全文读取及尝试均0、AI调用0；未测试第二篇、未修改源码/Key/持久来源设置。真实正向写回证据已取得，见docs/release/0.3.87-single-abstract-write.md和work/0.3.87-single-native-validation.json。

## 2026-10-27 国家机构来源共享Key（0.3.88）

affiliation实例接入withSourceCredentials，对OpenAlex/Crossref使用安全槽pe-source.*；机构请求复用requestSourceJson，无Key匿名。修复UI独立affiliation配置与服务旧abstract字段读取错位：运行时优先独立设置，兼容旧字段和默认；来源开关/顺序保留，清除引用覆盖这两处。UI的pdf_first_page标识兼容local_pdf，但本次原生测试明确禁用且阻断PDF读取。无新依赖或public contracts变更。

4个直接相关文件32/32及类型检查通过。0.3.88真实安装；仅LQSXYTDZ（10.1021/nl500485n）缺国家机构条目，OpenAlex携Key200/Crossref匿名200且DOI一致，存储written并读回一致，列显示3国/5条机构名称（含跨来源别名）。原条目metadata不变、摘要仍1672字符，全文读取及尝试0、AI0。详见docs/release/0.3.88-affiliation-source-keys.md。

## 2026-10-27 内置 Top 名单去掉中科院、Nature Index 置首（0.3.90）

`src/ui/top-lists/` 删除 `cas_top.json`（1789 条中科院 2025 TOP），`index.json` 同步移除并把
`nature_index` 排第一；其余 CCF A / FT50 / UTD24 不变。`scripts/gen-top-lists.mjs` 增加显式顺序
`LIST_ORDER = ['nature_index','ccf','ft50','utd24']`，内置名单不再按中文标签排序，
`builtinTopLists()[0]` 恒为 Nature Index ——「Top 期刊名单」窗口默认选中它，首次打开设置时
`importDefaultTopList()` 导入的也是它（177 条，原为 1789 条）。中科院分区仍作为指标使用
（`cas_major`/`cas_minor` 与 public-metrics 数据不受影响），只是不再作为内置 Top 名单。

验证：重新生成 `top-lists-data.ts` 后打包，解包逐条比对——`content/app.js` 含 4 个 scheme 与全部
288 条期刊名（missing=0），`cas_top`、「中科院 2025 年 TOP」字样消失；XPI 内没有任何名单 JSON，
`getContentsFromURL` 调用为 0（构建期内联，不运行时读文件）。`top-lists.test.ts`、
`journal-cache-flow.test.ts`（默认导入断言改为 177 条 Nature Index）、`top-journals-window.test.ts`
共 25 个用例通过；全量 1247/1251（4 个失败为既有的引文续抓/Top 注册/写入预览遗留项）。

## 2026-10-27 保存 Top 名单时写入期刊信息目录（0.3.91）

用户要求「保存 top 名单的时候需要把 top 名单输入到期刊列表中」。链路已具备一半：`top-reapply.ts`
支持 `topTitles`（为尚无记录的期刊建立指标记录），`composition.ts` 也已把当前名单传进去；缺口在
窗口与验证：

- `app/windows/top-journals.ts` 的保存结果现在明确报告两件事：`新加入期刊信息 N 个` /
  `更新 M 个期刊的 Top 标识` / `期刊信息无变化`；`applyTopList` 的类型补上 `added`。
  保存后顺序为：写偏好 → `applyTopList()`（补建记录 + 重算标识）→ 重读目录 → 重画表格。
- 新增端到端测试 `tests/integration/top-list-save.test.ts`：跑真实窗口脚本，模拟用户在批量编辑里
  改名单后点「保存名单」，断言（1）名单里的期刊进入期刊信息目录且带 TOP、不伪造 IF/分区；
  （2）重复保存不重复添加（状态行显示「期刊信息无变化」）；（3）从名单移除后期刊记录保留、TOP
  标识清除；（4）全程 `zotero.httpCalls` 为 0（不联网）。
- 顺手让两个既有测试与当前语义对齐（都是断言过时，非行为变更）：
  `tests/integration/top-journal-registration.test.ts` 原先没建主窗口（`zotero.windows[0]` 为
  undefined），改用 `addMainWindow`；`tests/ui/write-plan.test.ts` 的跳过文案改为
  「所选方向引文来源已抓完，无需重复抓取」；`tests/integration/scenarios.test.ts` 的 429 场景按
  0.3.80 断点续抓语义改为 `partial` + note 含 rate_limited（不再整体 failed）。
- 验证：全量 **1252/1252 通过**（此前 4 个失败全部消解）。

## 2026-10-27 Top 名单不再自动导入；期刊信息可加入/移出 Top（0.3.92）

- **不再自动导入**：删除 `app/default-top.ts`（`importDefaultTopList` + `top.defaultImported` 标记）与
  窗口里的自动调用。打开「Top 期刊名单」只读已保存名单；为空时状态行提示「选择下方内置名单后点
  『一键加入名单』，或直接在『批量编辑』里填写」。内置名单仍随包内联，是否加入完全由用户决定。
  `cloud-sync-data.ts` 里为「恢复后不被默认导入覆盖」而写的标记一并去掉（已无默认导入）。
- **期刊信息里加入/移出 Top**：`journals-window` 的操作列新增「加入 Top / 移出 Top」按钮（按当前
  `entry.top` 切换文案），`app/windows/journals.ts` 通过 `journalTopList.set(title, inList)` 改名单并
  立即 `reapplyTopFlags()` 同步已存指标的 Top 标识，随后重新载入列表；状态行显示「已把「X」加入/
  移出 Top 名单」。移出只清标识，不删除期刊记录。
- 验证：新增 `tests/integration/journal-top-toggle.test.ts`（真实窗口脚本点按钮 → 偏好名单变化、
  Top 标识同步、移出后记录与 IF 保留、全程不联网）；`tests/integration/top-list-save.test.ts` 增加
  「打开窗口不自动导入、名单为空」断言；`journal-cache-flow.test.ts` 的默认导入用例改写为
  「不再自动导入」；`journals-window.test.ts` 操作列断言改为两个按钮。全量 **1253/1253**。

## 2026-10-27 启动卡顿：拆出 6.5 MB 指标包、云同步限时、Agent 回收延后（0.3.93）

真实环境测量（用户 profile + 插件数据目录）：

- `content/app.js` 打包体积 **7.3 MB**，其中 `public-metrics-data.ts`（内置 JCR/CAS 年度表）占
  **6.9 MB**，随插件在 Zotero 启动时被 `loadSubScript` 同步解析。
- `store.json` **31 MB**：`citations` 记录 12.8 MB、**history 3354 条约 17 MB**、metrics 0.6 MB。
  文件后端任何一次读写都要整份 parse/clone/序列化。
- `store.json` 里配了坚果云 WebDAV（`cloudSync.checkpoint`），而 `app.start()` 是
  `await cloudSync.start()` **且要等它完成**才注册 UI —— 网盘慢/不可达时菜单与设置面板迟迟不出现。

改动：

1. **指标数据独立成包**：`scripts/build.mjs` 新增入口
   `src/app/public-metrics-data.ts → content/public-metrics-data.js`（全局 `PaperEnricherPublicMetrics`）；
   `public-metrics.ts` 增加 `createScriptPublicMetricsLoader(services)`，只有第一次真正查指标时才
   `Services.scriptloader.loadSubScript` 加载它。启动脚本 **7.3 MB → 0.95 MB**（−87%）。
   `build.py` 的 `REQUIRED_ENTRIES` 增加该文件，测试改为显式注入 `loadPublicMetricsData`。
2. **云同步限时 4 秒**（`STARTUP_SYNC_LIMIT_MS`）：超时就先注册 UI，同步继续在后台跑；失败/超时
   只写警告日志，不影响启动。既有「注册 UI 前恢复云端」的顺序在同步能及时完成时保持不变。
3. **Agent 中断任务回收延后 500ms**：它原本 `await` 在启动路径上，第一次就读整份 31 MB 存储；
   现在改为空闲时执行（`stopped` 后不再跑），语义不变（仍标 cancelled + process_restart）。
4. **启动耗时日志**：`app.start()` 记录 `cloudSyncMs / modulesMs / columnsMs / totalMs`，
   卡顿时可直接定位是云同步、模块启动还是列注册。

验证：`tsc` 通过；全量 **1253/1253**；打包 `0.3.93`（28 条目，SHA256 a06636a3…c6b0，两次一致），
解包确认 `app.js` 内已不含指标数据行、改为引用 `content/public-metrics-data.js`（6.9 MB 独立文件）。

## 2026-10-27 撤销快照/审计日志加保留期（0.3.94）

用户问「撤销历史是什么」。实测 `store.json` 31 MB 的构成：

| 部分 | 大小 | 内容 |
| --- | --- | --- |
| `records` | 14.0 MB | 业务数据（引文关系 12.8 MB、指标 0.6 MB、摘要/简记/关键词…） |
| `undo` | **17.9 MB / 3171 条** | 撤销快照：每次写入存一份「写入前/后」**完整记录副本**（引文 291 次＝9.78 MB，指标 2711 次＝7.35 MB） |
| `history` | 1.02 MB / 3354 条 | 审计日志：时间、动作、字段、actor、requestId，**不含内容本体** |

`auditRetentionDays`（默认 90 天）此前只是设置项，**没有任何清理代码**，所以两块一直增长。

改动：

- `StorageBackend` 增加可选 `pruneHistory({ undoBefore, historyBefore })`：内存后端与文件后端都实现，
  只删 `undo`/`history`，**`records`（含引文关系）一条不动**；文件后端一次 clone + 一次落盘。
- 新增 `app/store-retention.ts`：`pruneExpiredHistory()`，默认**撤销快照保留 7 天、审计日志保留 90 天**
  （`UNDO_RETENTION_DAYS` / `HISTORY_RETENTION_DAYS`），失败只记警告。
- `app.start()` 在界面起来 **3 秒后**执行一次清理（不占启动路径），有删除时写一条 debug 日志。
- 未擅自删除用户现有数据：现有 3171 条快照都在 7 天内，按默认策略不会被动。

验证：新增 `tests/integration/store-retention.test.ts`（过期 undo/审计被删、近期保留、业务记录保留、
后端不支持时安全跳过、文件后端同样生效）；全量 **1258/1258**。

## 2026-10-27 撤销快照只留小记录（0.3.95）

用户问「没有复原手段，这些读写记录难道是用来同步的」。核对结果：`undo` 全插件只有一个消费方
（keywords 剔除回滚），云同步快照也**不包含** undo/history。因此 `modules/storage` 改为对
> 64 KB 的记录写入不再存撤销快照（`undoToken: null`），引文关系图的 9.78 MB 副本不再产生；
配合 0.3.94 的 7 天保留期，重启几次后旧快照会被清理。业务记录与审计历史完全不受影响。

## 2026-10-27 停止按钮真正中断在途请求（0.3.96）

用户反馈「按下停止后没有立刻停止，还在运行」。根因在 `app/adapters/http-client.ts`：只做了
`Promise.race` 竞速，调用方拿到取消后底层 `Zotero.HTTP.request` 仍在跑，最长要等到 30 秒超时，
期间仍会发起后续请求并写入结果。

改动：

- `Zotero.HTTP.request` 传入 `cancellerReceiver`，拿到真正的 `cancel()`；`signal` 的 `abort`
  既立刻 reject（`TaskCancelledError`），也调用 `cancel()` 中止底层 fetch。
- 句柄可能**晚于**取消到达（Zotero 的 request 是 async）：`cancellerReceiver` 回调里检查
  `signal.aborted`，已取消则立刻补一次 `cancel()`。
- 取消后不再 `await pending`，而是用「signal 监听 + pending 双路」的 Promise，并在任一路结束后
  移除监听，避免泄漏。
- `ui/scan-controller` 的 `cancel()` 先 `controller.abort()`，再派发 `cancelling` 与
  `fields_active: []`，使「补全中…」标记立刻消失。

验证：`tests/integration/source-key-validation.test.ts` 新增两条（取消真正中止在途请求、
句柄迟到时补中止），`tests/ui/scan-window.test.ts` 新增「取消立刻清掉补全中标记」；全量 **1266/1266**。

## 2026-10-27 分区/被引列去掉文字提示，未查完用 `+` 表示（0.3.96）

用户要求「分区与被引列不要显示提示，没查完时在数字后加 `+`，表示待下次添加」。

- `ui/display.ts`：`renderCitationCountCell(count, kind, pending)` 与
  `renderQuartileCell(metrics, state, template, pending)` 增加 `pending` 参数；
  未查完时文本为 `12+` / `0+` / `无+` / `—+`，`hint` 说明还有未抓完的部分。
- `ui/dom/scan-window.ts`：新增 `quartilePending`（用 `missingJournalSystems` 判断分区体系是否
  还有缺口）；分区列与被引/参考文献列以 `quiet=true` 调用 `withProgress`，不再渲染 `cell-message`
  文字提示；IF 列保留提示（既有行为「未配置 IF 数据源」）。

## 2026-10-27 补全窗口响应（0.3.98）

文件后端不再为每次小写入深拷贝整份文库，改为事务映射副本；历史追加创建新数组，失败后保持已提交内存不变，外部读写仍复制。与补全 UI 帧合并、局部更新和手动摘要最新值核对共同验证，6 个相关测试文件 62 项通过。原生隔离窗口底部距窗口 8px，后台查询等待时手动保存一次成功，未操作真实文献或全文。已安装 0.3.98，健康检查通过；整份 JSON 序列化仍在原进程，未宣称独立工作线程。详见 docs/release/0.3.98-scan-responsiveness.md。

## 2026-10-29 云同步增量化与 zotero/ 目录

新增 app 内部 `cloud-sync-incremental.ts`：远端布局从单个 `data-v2.json` 改为小 `head-v3.json` + 不可变 `snapshot-*.json` / `segment-*.json`。空同步只 GET 小头；单条变化只上传包含该键的段和小头，不再重传整份约 12 MB 数据；每 64 段或段总量 4 MiB 压缩成快照并清理旧引用。首次上传与旧 `data-v2.json` 迁移各只发生一次，迁移优先 MOVE 旧文件、不重传正文。段/快照在头中记录内容哈希与 UTF-8 字节数并在读取时校验；头提交沿用 `MOVE Overwrite:F` 首次创建 + `If-Match` 更新，失败不推进基线。检查点增加 `revision`，兼容旧 `{identity, base}` 检查点。

同步目录从 WebDAV 根下的 `paper-enricher-sync/` 改为 `<WebDAV 根>/zotero/paper-enricher-sync/`；首次建目录先创建父集合 `zotero/`。已同步过的电脑升级时，若新目录为空，会对旧根目录的 `data-v2.json` / `settings-v1.json` 各探测一次并尝试服务器端 `MOVE` 到新目录（`adoptLegacy`），成功后 `data-v2.json` 直接改名为初始快照，不重传正文；只有服务器不支持 `MOVE` 时才提示「云端文件已丢失」并由用户手动移动。全新空云端不做该探测，也不替用户创建目录。

检查点同时保存 `revision` 与 `snapshot` 哈希指纹：指纹不一致（远端被重建/清空后重新出现相同 revision）时强制重新下载快照，避免把旧基线当同步结果。`GET` 遇到 409（父集合不存在）视为「无数据」，读取阶段不建目录。

无公共 contracts 或兄弟模块变更，无新依赖。验证：`npm run typecheck`、`npm run check-imports`、`npm run build`；cloud-sync 直接相关 6 个测试文件 **55/55** 通过（含新增 8 项增量/迁移/压缩/损坏/竞争测试），假 WebDAV，无真实网盘访问。详见 `docs/release/2026-10-29-cloud-sync-incremental.md`。真实坚果云、第二台电脑与原生设置视觉验收未执行。

## 2026-10-28 后台存储（0.3.99）

新增 ChromeWorker 长期持有文件后端，RPC 白名单串行提交变更；整库解析、比较、复制、序列化及 IOUtils 原子落盘在后台，停用前 drain。打包新增 storage-worker.js，原存储格式/备份和云同步 CAS 保留。StorageBackend 可选后台比较、快照大小判断与 close 接入，原生面板句柄 storageBackend 供只读诊断。121 项不同相关测试通过（119 原组合加 2 故障恢复）；原生约32MB合成库三次写入与手动摘要并行，主线程子窗口最大响应间隔36ms、输入/滚动稳定，生产后端确认为 zotero-file-worker。测试窗口隐藏，未计为前台帧率验收；未读全文或写真实文献。版本已安装，详见 docs/release/0.3.99-background-storage.md。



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


## 2026-10-28：0.3.107 已确认PDF跨任务复用

- [x] 没有全文*且确认未失效的条目，不重复首页题名核验；所有自动核验入口共用持久化查询。
- [x] 4文件15项相关测试、类型/导入/打包通过；取消及身份/附件/文件变化覆盖。
- [x] 安装0.3.107 active=true；仅一篇两个新任务均复用，预览/全文提取/AI次数均0。
- [x] 正常重启health.ok=true、version=0.3.107；临时user.js移除，调试配置恢复，安装包哈希一致。

见 docs/release/0.3.107-reuse-pdf-verification.md。

## 2026-10-29：0.3.109 抓取前 PDF 三选确认

- [x] 全文待确认星号抓取前核验，全文列未勾选也执行；符合保存去星、不符显示非模态比较窗口，支持打开 PDF 查阅。
- [x] 人工三选：拆分、符合、暂缓；暂缓/关闭/停止留星，下一任务再询问；人工符合替换旧任务错配缓存，确认期间复核归属/身份/文件。
- [x] 6文件41个不同相关测试通过，类型/导入/打包通过；不全量测试。
- [x] 安装0.3.109 active=true；同一错配文献两个任务及真实补全按钮均触发弹窗，全文未勾选照常提示；暂缓保留11页*，字段及PDF归属不变。真实拆分仍由用户判断。

详见 docs/release/0.3.109-pdf-confirmation.md。

## 2026-10-29：0.3.110 PDF拆分条目与紧凑弹窗

- [x] 紧凑两行标题、四个短按钮、内容自适应；PDF书目信息只读解析后事务建立新条目、加入当前收藏夹。
- [x] 自动补全和菜单两路径返回 createdItems，新行紧接原行，全行蓝色加粗；刷新/后续更新保留标记和题名。
- [x] 5文件41个不同相关测试通过，类型/导入/打包通过；只追加重测受影响的3个元数据用例。
- [x] 安装0.3.110 active=true；原生弹窗116px；隔离新行12格均蓝色且字重600；实际DOI只读解析期刊/年份/5作者成功，真实既有条目/PDF归属不变。

见 docs/release/0.3.110-pdf-split-ui.md。

## 2026-10-29：0.3.111 正文附件、手动题名与颜色保留

- [x] Zotero默认主附件优先，正文流程过滤明确的补充/审稿PDF；页数/缓存/排序/全文共用选择顺序。
- [x] 标题文本框、手动题名随选择回传并用于独立新条目；宽度稳定760px、高度按内容调整。
- [x] 单元格蓝绿加粗标记在任务结束、刷新及再次补全后保留。
- [x] 8文件55个不同相关测试、类型/导入/构建通过；后续仅重跑受影响2项。
- [x] 安装0.3.111 active=true；只验证一篇4附件文献的默认主PDF，核验成功；原生隔离窗口宽度/可编辑按钮/两轮完成颜色保留通过。
- [x] 新增每版本自动发布规则与私有GitHub Release脚本；凭据只在进程内使用。

见 docs/release/0.3.111-pdf-attachments.md。

## 2026-11-02：0.3.112 作者机构只读接口

新增 get_affiliations / AgentSurface.getAffiliations / AgentContentReader 可选 readAffiliation / AgentAffiliationView（契约 1.3.9）。13 只处理权限、参数、文献资格、批量状态和审计；12 注入 StorageService.affiliations.readAffiliation，不读取 university，不抓取、不调用 AI。保留国家/机构配对、ROR、原始机构字符串、通讯标记、来源和手工编辑状态；缺失、失败和未接线各自表达。READ_TOOLS 与 MCP readOnlyHint 均标只读。

依赖版本不变：TypeScript ^7.0.2、esbuild ^0.28.2、@types/node ^24.19.2；MCP 2025-06-18，Agent 协议 1.1.0。没有新增依赖。

验证：npx tsc -p tsconfig.test.json；node --test dist-test/tests/agent/affiliations.test.js dist-test/tests/agent/capabilities.test.js dist-test/tests/agent/protocol.test.js dist-test/tests/integration/agent-affiliations.test.js。4 文件 26 个不同用例通过（能力/协议/集成复用通过结果，机构文件修复测试夹具并增加取消异常用例后重跑10/10），未执行全量。npm run check:imports、python build.py、32 ZIP条目/10 XHTML解析通过。详见 docs/release/0.3.112-author-affiliations.md。

限制：存储没有逐作者-机构映射，不推断；当前客户端只调用 get_items 不会得到机构，需重新发现工具并调用 get_affiliations。原生安装和 MCP 单篇验证在完成前保持未验证，不将包内测试算作已安装验证。

0.3.112实机补证：用户安装后，登记active、manifest、MCP运行版本及包哈希一致。只读一篇1/3BZPGAVX，get_affiliations可发现，返回2机构/1国家；完整数据与插件存储一致、读取前后不变，无抓取或AI。证据work/0.3.112-native-affiliation-verification.json。发布分支codex/author-affiliations-0.3.112保留远端main独立云同步改动；补入此前误忽略的两个构建必需凭据模块源码，保持本机已测实现，不含真实密钥。

## 2026-11-02：0.3.113 参考文献手动排序

- [x] 带 * 的参考文献新增排序入口，独立窗口编号移动、上下调整、留空和打开PDF。
- [x] 确认经已有存储写回并核验后去 *，保留 + 与更新颜色；取消/停止不确认、旧草稿冲突保护，已有历史与撤销。
- [x] 每页100行；3文件41个不同相关测试、类型/导入/构建和11 XHTML检查通过。未改公共契约，无新增依赖。
- [x] 0.3.113 active=true；单篇真实40编号打开/取消不写入，原生隔离编号调整/空位/确认去*保留+及绿色600字重通过，无PDF读取。

见 docs/release/0.3.113-manual-reference-order.md。
## 2026-11-02：0.3.114 参考文献排序元数据

- [x] 排序窗口增加标题、年份、期刊列，保留DOI与原有编号调整；标题完整展示，期刊悬停可见全名。
- [x] 复用Zotero无保存DOI元数据检索，本地同DOI优先、只补缺失、强DOI核对；临时显示缓存，不扩大引文持久化数据。
- [x] 当前页并行2次，异步单元格更新不重绘或丢焦点，取消停止排队；12项相关测试、类型/导入/打包/11 XHTML检查通过，无新增依赖/契约修改。
- [x] 安装0.3.114 active=true；单篇真实窗口只取一个参考DOI，标题/2020/期刊成功显示，取消前后图不变；原生隔离三行移动、并发、焦点与DOM稳定、无横向溢出通过。

见 docs/release/0.3.114-reference-order-metadata.md。
## 2026-11-02：0.3.115 无题名参考文献的书目组合匹配

- [x] 补充第一作者、期刊缩写、年份、卷号、起页/文章号五项核对，兼容括号年和常见紧凑排列；原有DOI与完整题名核对保留。
- [x] API只临时补充组合字段，歧义和DOI冲突保留空编号，先+后*流程不变。
- [x] 3文件18个不同相关测试通过，新增父文献reference兼容用例后仅重跑compact7项；类型/导入/构建/11 XHTML检查通过，无新增依赖或公共契约修改。
- [x] 截图第一条真实Crossref检索3候选唯一匹配10.1002/andp.19474360704；非整篇PDF排序实测，没有写入真实引文。
- [x] 已安装0.3.115，active=true。

见 docs/release/0.3.115-compact-reference-matching.md。
## 2026-11-02：0.3.116 自动处理后手动补齐编号

- [x] 非零参考文献始终提供排序按钮，修复复用DOM行时完成后按钮仍禁用。
- [x] 保留已定位编号和空位，未定位DOI单列并可指定编号；不再任意填入空位。
- [x] 3文件43个不同相关用例通过，按变动只重跑相应文件；类型/导入/构建/11 XHTML检查通过。
- [x] 原生隔离自动处理后按钮可用、手动补第2位、保存后再次打开通过；安装0.3.116 active=true。
- [x] 用户授权的毕业论文548条生产参考文献/PDF排序批量检查与失败分析已完成，修复复验见0.3.117。

见 docs/release/0.3.116-reopen-reference-order.md。
## 2026-11-02：0.3.117 毕业论文参考文献批量诊断与修复

- [x] ACS装饰标题、References and links、APL上标紧贴作者、跨行页码与DOI编号误判、作者年份式卷期误判修复；无证据不覆盖缓存。
- [x] 当前页已有完整参考文献时停止反向扫正文，OCR/无显式编号给出具体原因，保留手动排序入口。
- [x] 4文件31个不同相关用例通过，按变动分批复验，未运行全量；类型/导入/打包/11 XHTML检查通过。
- [x] 毕业论文及子收藏夹548条生产首轮完成，119条排序失败复跑，41条转为确认顺序。合并103条排序确认、253条缺PDF、9条来源0、78条接口待续、78条排序待核对、4条PDF待确认、23条非期刊跳过。
- [x] 12条零匹配写入路径记录按本轮前备份恢复，DOI保留且有历史撤销；最终QNRRV22V实机41→41、图不变、API请求0。
- [x] 最终0.3.117安装及正常重启健康/哈希验证通过，临时调试配置恢复，端口关闭。无AI或其他信息补全，无PDF移动/拆分。

完整私人明细只在work/graduation-20261102/report.md；版本说明见docs/release/0.3.117-graduation-reference-fixes.md。没有新增依赖或公共契约修改。
## 2026-11-02：0.3.118 文献与排序独立开关

- [x] 补全窗口增加独立排序列与表头复选框，文献列只显示数量/+，排序列*/✓及手动入口，13列紧凑布局。
- [x] 窗口注入原始抓取与PDF排序两个通道；只抓不读PDF、只排不补抓，两项选中先+后排序；新排序默认关闭并独立持久化。
- [x] 7文件78个不同相关用例通过，类型/导入/构建/11 XHTML检查通过；未改公共契约，无新增依赖。
- [x] 安装0.3.118；单篇原生13列表头、独立勾选重开、仅文献零PDF读取/核验/学术请求通过；隔离排序窗verify→order、绿色标记、手动按钮及无横向溢出通过，真实引文图不变。

见docs/release/0.3.118-reference-order-columns.md。
## 2026-11-03：0.3.119 含括号DOI与标题显示

- [x] 用户指出完整标题变为内部编号；定位为Extra/URL提取在右括号截断DOI造成假冲突，最小修正storage/doi并保留真实冲突保护。
- [x] 标识待复核时显示已有本地标题并保留原因，仍不组装可发送材料。
- [x] 仅identity与window-materials两文件34项相关测试通过；类型/导入/15 bundle/34 ZIP构建通过。
- [x] 安装active=true；单篇B4UY6YIK身份success、无冲突，原生窗口题名正常，Crossref实际API题名一致，标题/DOI未改写，未读PDF。
- [x] 正常重启健康ok、版本0.3.119、安装包哈希一致；临时user.js移除、原调试首选项恢复、64051端口关闭。

见docs/release/0.3.119-parenthesized-doi-title.md。

## 2026-11-03：0.3.120 毕业论文标题/DOI来源检查

- [x] 用户指定生产范围只读检查549条（含子收藏夹去重），无空题名、实际内部编号题名、DOI题名、不平衡括号或当前DOI冲突，无需改写字段。
- [x] 复现旧规则影响8篇；7篇Crossref题名与DOI一致，1篇404保留原值。私人明细仅保存在work/title-audit-20261103/report.md。
- [x] 追查重复提取规则：app布局/编号与后台worker复用storage公开extractDoiCandidates，保留内部括号和分号、清理外层标点；真冲突保护不变。
- [x] 4文件51项直接相关测试通过；测试编译/导入/15bundle/34ZIP构建通过，未读真实PDF，未新增公共契约或依赖。
- [x] 安装0.3.120 active=true；原生549身份全部success，PDF读取0；单篇窗口标题正确且字段不变。正常重启健康/哈希一致，临时调试恢复。

见docs/release/0.3.120-doi-source-audit.md。

## 2026-11-03：0.3.121 机构认证与全文获取

- [x] 全文来源下增加科技云、CARSI、机构代理，配置即时/回车保存、关窗重开恢复；官方入口及代理DOI模板校验接线，普通DOI不伪造统一认证回调。
- [x] 显式查找所选期刊全文，已有本地PDF跳过，原生解析保存；可停止后续请求/条目，关设置停止；信息补全原行为不变，不自动读正文。
- [x] 本机50条配置/登录页/查找结果记录不含账号密码、Cookie或正文；不声称永久认证或浏览器会话共享。
- [x] 2文件5个相关测试通过，类型/导入/15bundle/34ZIP构建通过。仅UI与集成内接口，无公共契约/依赖变更。
- [x] 安装active=true，原生窗口位置/选项重开/官方入口/代理接线/单篇原生调用通过；拦截网络保存/打开浏览器，下载0/正文读取0，未验证用户机构权限。
- [x] 正常重启健康ok/0.3.121，安装包哈希一致；临时user.js移除、原调试首选项恢复、64051关闭。

见docs/release/0.3.121-institution-access.md。

## 2026-11-03：0.3.122 单篇机构下载诊断与来源范围

- [x] 用户授权只选一篇缺PDF期刊实测；初始附件为空，出版社403、浏览器人机验证受阻。原附件0、顶层ID集合不变，题名/DOI未改，PDF正文提取0。
- [x] 发现custom/OA混入机构查找及停止回调覆盖限制；限定doi/url，保留显式机构代理，不修改用户Zotero来源设置。
- [x] 仅institution-access4项相关测试、编译/导入/构建通过；安装active=true，原生传参methods复核通过，未假称真实下载成功。
- [x] 后续用户浏览器访问PDF并提供下载文件，定向导入原条目验证通过：文件哈希一致、原父条目下一个PDF、顶层ID集合/题名/DOI不变；实际正文提取0，自动提取尝试1次已拦截。
- [ ] 后台机构会话自动复用和下载验收：有效期内的CDN签名链接仍返回403；本次用户浏览器下载后导入成功不替代此项。
- [x] 正常重启健康ok/0.3.122，安装包哈希一致，临时user.js移除、原调试首选项恢复、64051关闭。

私人过程见work/institution-live-20261103/report.md；版本说明见docs/release/0.3.122-institution-resolver-scope.md。

## CSTCloud 会话交接（0.3.125）

`createCstBatch` 提供 UI 内接口 `CstAccess`，`createCstNativeGateway` 隔离浏览器、actor 和同会话二进制下载，`createCstVault` 仅允许 NSS 密文写入。公共 contracts 不变，未新增依赖。CST 接线在 composition/institution-access；条目补全勾选全文仍只检查附件。

直接测试：`npx tsc -p tsconfig.test.json`，再运行 dist-test 下 integration/cst-access、cst-actor、institution-access 和 ui/institution-settings，共14个不同用例通过（按变化分批运行）；`npm run check:imports`通过。原生 NSS 往返、actor 元数据、单篇 Elsevier 暂停验证通过，未读取正文。尚未完成网站人机验证及真实共享会话自动下载；不得把选择器配置或 mock 导入测试作为逐出版社下载验收。

## 0.3.128 全文列获取 / 认证设置精简

UI内接口`InstitutionAccess.ensureFulltext`经scan窗口参数接至控制器全文列，CST `ensureFulltext`在当前列表编号下执行单字段下载；无需修改公共contracts。验证码等待使用原生viewer内的继续/跳过按钮，主窗口取消信号贯穿页面query、XHR及人工等待。设置组件仅配置和测试认证，关闭设置不取消条目下载。旧的独立CST设置控制组件已删除，旧批量方法仅为内部兼容保留。

23个不同直接相关测试通过：integration/cst-access、cst-actor、institution-access、ui/institution-settings、scan-fulltext，分批复验，未运行全量。原生设置两按钮/无复选框、已保存凭据保留；隐藏退出链接导致的认证误判已修复，严格检测结果为待完成机构登录，不能标记真实CST认证通过。一篇Scientific Reports在仅全文勾选的补全窗口自动保存原父条目附件，DOI题名不变，正文提取0、显示有*。其余平台清单未全完成；Elsevier页面能开但PDF验证循环仍受阻。

机构当前固定国科大（CSTCloud），Springer使用CSTCloud ID。认证链接/表单强制同会话；SAML的j_username和proceed提交按钮保留，跳转等待独立于PDF身份校验。23个直接相关测试含同窗口路由、SAML表单提交和隐藏退出链接误判回归。82篇清单前12篇已按用户操作记录验证受阻；批量已停止，待认证问题确认后从第14篇接续，不能标为完整验收。

第14篇单篇接续：用户已手动完成CST手机绑定及Information Release授权，回到Springer原论文详情页。PDF链接同会话XHR返回200/text/html；原viewer直接打开同链接也回到详情页，无附件写入、无正文提取。单篇ensureFulltext仍等待人工继续/跳过；等待用户反馈机构访问状态，不应自动循环认证或宣称PDF下载成功。私人状态见work/0.3.128-after-phone-status.mjs和phone-page.mjs；这些文件不得提交。

后续确认：用户反馈页面显示机构，关闭Cookie弹层后手动Download PDF成功。其本机保存文件已核对%PDF-并导入原父条目，约6.19MB，禁用该父条目导入索引并恢复原函数，未新建文献条目。原单篇等待任务已取消；后台XHR仍返回HTML，不应归为认证失败，也不能标为后台自动下载通过。不要重新打开独立settings.xhtml测试窗口，用户要求只通过原生Zotero设置配置。按钮状态已改为保存/测试各自绿√、蓝?、红x，编辑凭据撤销旧确认；针对设置测试1例复验通过（其余此前相关结果复用）。

最终修复：`captureCstClickDownload`（app内部接口）接管当前Springer PDF链接的原生保存位置，actor以正常鼠标事件点击链接；普通脚本click和XHR均不足。原始试验及正式源码模块均自动取得6,186,942字节有效PDF，未弹出另存为；正式源码核验保存器恢复、临时文件清理均成功，未重复导入已有附件。停止传入AbortSignal取消实际下载，其他URL转交原保存器；超过100MB、HTML或下载错误拒绝导入。只在Springer背景请求返回非PDF时启用，不泛化到其他出版商。

本轮`npx tsc -p tsconfig.test.json`、cst-click-download/cst-actor/cst-access/institution-settings共20例、`npm run check:imports`通过；累计6文件27个不同相关用例（此前无改动文件不重跑）。0.3.128已原生安装激活，安装包SHA256 d9171e1394ed680af475526ad8708b660cc55eb457bde2a6254e3df9cf7ca210，已保存机构凭据保留，原条目PDF附件仅1个。独立临时设置窗口已关闭，不再打开。

发布收尾完成：源码7768729推送至原分支，私人GitHub Release v0.3.128及XPI上传成功。Agent /health报告0.3.128；恢复原4项devtools偏好、关闭64051监听，逐字节确认后移除本任务临时user.js。未完成各出版商82篇清单，不应自动恢复大批测试；本轮只测试同一篇Springer。

## 0.3.139 全文补全入口

- 内部 InstitutionAccess 增加 ensureScanFulltext 和 importLocalPdf，公共 contracts 不变。扫描窗口自动下载调用前者，原生菜单仍使用共用 ensureFulltext。
- 来源限制为五组已实测成功出版社 DOI 前缀，不代表整个出版社均有权限。全文格展开状态与 DOI 浏览器入口。缺附件时，原生文件选择器选择 PDF 后只验五字节头，并在保存前重查原条目 DOI 与附件，禁用该父条目的正文索引。
- Chrome 自动下载回传尚未提供。用户选择文件后挂到原条目，不能声称自动捕获浏览器下载。
- npx tsc -p tsconfig.test.json 通过。node --test 指定 institution-access、native-fulltext-menu、manual-pdf-import、scan-fulltext、scan-window 五个测试文件，共 48 项通过。python build.py 生成 0.3.139，35 个条目。
- 本机安装核验版本 0.3.139 激活。ZRIBIWYB 未授权来源自动下载跳过，附件 0→0。真实补全窗口全文格展开三个按钮正常，未发起全文解析。实际原生文件选择写入尚待用户选择文件验证，隔离测试已覆盖保存路径。

## 0.3.140 Connector 全文挂靠

- 新增内部适配器 connector-handoff.ts。institutionAccess.openFulltext 为全文格打开浏览器前准备接收任务。Connector 端点原型钩子在应用 start 注册、stop 还原。
- 对显式任务的单篇 DOI 匹配直接建立原条目的 Connector 会话映射，不调用原生新条目保存，也不调用会覆盖标签、收藏夹的 session.addItem/update。其他保存沿原流程。
- 接收 saveAttachment/saveStandaloneAttachment 的 PDF 流写入临时文件，只读 5 字节头，经条目 DOI/附件再次核对后用 cstImportWithoutIndex 保存到原条目。直接 PDF 缺可核对标识需用户确认，不解析正文或触发识别。绑定会话忽略快照和其他后台全文解析。
- 内部 subscribeFulltext 通知扫描窗口，controller.refreshFulltext 只读附件事实刷新对应行。共享公共 contracts 不变。
- 任务保留 2 小时，操作日志最近 100 条保留在 fulltext.connector.history 及 Zotero 数据目录 paper-enricher/connector-handoff-log.json，不存 Cookie、签名地址或 PDF 文本。
- 依据本机 Zotero 10.0.6 app/omni.ja 的 server/server_connector.js、saveSession.js、attachments.js 核对接口，同时核对 Zotero 官方 GitHub main。依赖当前 SessionManager/_items 及端点原型，需要随 Zotero 升级回归。
- npx tsc -p tsconfig.test.json 通过。Connector 6、原机构 5、手动导入 3、全文扫描 3、补全窗口 37，共 54 项直接相关测试通过，窗口断言修正空格及 fake DOM 子节点读取后复跑该文件 37 项通过。
- 已安装 0.3.140。真实原条目 WNBNL8GV、DOI 10.1016/j.optcom.2010.03.002，无附件，唯一匹配期刊条目 1 个，保留原收藏夹 5 个。已准备接收并打开单篇正常补全窗口，待用户点击浏览器 Connector 后继续验收，不将准备状态称为下载成功。


22 号实测已完成。用户在浏览器 PDF 页面点击 Connector 后，PDF 附件 Y6S32L3L 自动保存到原条目 WNBNL8GV（父条目 ID 3075），本地文件存在。同 DOI 期刊条目仍只有 1 个，原收藏夹 5 个保持一致，全文列自动从“无”更新为“有*”。日志包含 pdf_saved，正文索引页数为 0，未读取正文。星号保留表示尚未执行 PDF 与条目的题名核验。

## 0.3.141 四家自动全文禁用策略

- cst-policy.ts 统一维护用户禁用 DOI 前缀及手动补充提示。Optica 10.1364、APS 10.1103、AIP 10.1063、Taylor & Francis 10.1080。保留出版商定义供手动入口识别。
- institution-access 的共用 ensureFulltext/ensureScanFulltext/findSelected、cst-native 的 attempt、fulltext-gateway 的 getFileResolvers/addFileFromURLs 均在发请求/开页面前跳过。已有 PDF 检查优先，手动 Connector 与本地导入不应用自动禁用规则。
- 本轮四篇测试均未新增 PDF，原条目快照不变，同 DOI 期刊条目均为 1。安全测试日志 E:/Zotero/paper-enricher/publisher-four-20261105.json，项目私有副本 work/publisher-four-20261105。用户确认反复验证并要求取消，不再重试。
- npx tsc -p tsconfig.test.json 通过；node --test 指定 automatic-pdf-policy、institution-access、cst-access、connector-handoff 四个直接相关文件，共 27 项通过。未读取正文，未更改普通 Zotero 标签。
- 本机 0.3.141 激活核验通过，四条真实条目均跳过，原生解析器请求和 CSTCloud 请求均为 0。未重试下载或读取正文，Connector 入口保留。

## 0.3.142 专用明细列表

- manual-reference-order 接受可选 CitationDirection，复用专用列表窗口展示引用/被引 DOI。reference-metadata 默认仅本地读取；显式 fillMetadata 才走 DOI 检索，合并选中缺失字段，单独持久化最多 2000 条 title/year/journal，保持引文缓存仅 DOI/编号。表头选择按方向保存。
- reference-list UI 提供行选择、字段勾选、补全与停止、分页；参考方向额外提供编号、空位、确认状态与保存，被引方向只读顺序。默认不发外部请求或导入文献。
- 新增 manual-affiliation-list、affiliation-list 窗口及 bundle。仅通过 StorageService.affiliations 写入，保存前重查条目身份和数据快照，手动标记保留来源/通讯属性，使用既有历史和撤销通道，不直接写 Zotero 数据库。
- 为实现用户要求的 √→* 持久化，仅调整 storage/citation-cache 编码：manual-reference-order 首位计数且明确未确认时保持 false，不再凭已有编号自动确认；缓存格式、公共契约不变。
- npx tsc -p tsconfig.test.json 通过。直接相关 70 项（metadata 6、manual-reference-order 6、manual-affiliation-list 3、reference-order UI 5、scan-window 38、reference-list 4、affiliation-list 1、两份 citation-cache 7）通过。变动后的窗口/适配器及单个确认标记用例已增量复跑，未跑全套。
- 未读取 PDF 正文，未自动发起 AI 或下载请求。待本机安装与窗口行为核验。

## 0.3.143 默认文献列表与实机验收

- 对尚未分配编号的参考文献，默认列表隐藏空编号，仅展示已有 DOI 文献。新增排序模式切换，显式进入后仍显示原编号空位和未定位池；scan 排序列通过内部 sorting 参数直接进入此模式。不改变 DOI 数据与排序确认状态。
- 复用先前 70 项直接相关结果，新增默认列表/排序切换测试；显示变动后增量复跑 reference-list、scan-window、manual-reference-order 共 49 项通过，合计 71 个不同相关用例，无全量测试。
- 原生 0.3.142 已验证四类专用窗口：打开无外查、通用详情未展开。勾选 10.1364/josa.54.001190 后 API 元数据查询 1 次，补齐 Total Reflection: A New Evaluation of the Goos–Hänchen Shift、Journal of the Optical Society of America、1964；进度 1/1，未创建该 DOI 条目，PDF 读取 0。
- 国家/机构原生窗口已验证添加与输入可编辑，取消后原数据完全一致；保存、冲突及撤销由隔离存储集成测试覆盖，没有为窗口测试改写真实机构国家。
- 0.3.143 已安装激活，默认参考列表 27 条，排序视图 55 行（28 编号+27 未定位 DOI），集合不丢失。主表排序列直接进入编号模式，打开/切换远程查询 0、PDF 正文读取 0。日志位于私有 work/lists-142 下。

## 0.3.144 排序常显与黄绿方块

- reference-list 不再区分折叠列表模式，参考方向直接显示编号输入、空位及调整操作；移除 sort-mode/cancel 控件依赖和 XHTML 按钮，窗口 unload 仍执行既有 dispose/cancel，保存提交行为保留。
- ui/reference-order 导出 REFERENCE_ORDER_ICONS，按用户确认映射为 🟨/🟩，供列表、scan、display 和 item-tree-columns 复用；自动排序提示同步。PDF 核验 *、机构/API Key 的 √ 及续抓 + 不变，Storage 布尔状态、DOI 数据与编号不变。
- npx tsc -p tsconfig.test.json 通过。增量测试 reference-list 5、scan-window 单个排序状态 1、display/scan-columns 指定 2、reference-order/item-tree-columns 指定 2，共 10 项通过；未跑全套，也未读取真实 PDF 正文。
- 本机 0.3.144 激活，真实 SPR 条目列表 79 行均直接显示编号；两按钮已删除，黄绿切换及原生窗口关闭取消正常，关闭后未改原确认状态，查询/PDF 正文读取 0。

## 0.5.7 MDPI 解析及 Frontiers 重试（2026-11-13）

新增 app 内部 publisher-file-resolvers：mdpiPdfUrl、mdpiFileResolver、frontiersRetryHooks。无公共契约/依赖变更。findNativePdf 将 MDPI DOI canonical 跳转推导的 /pdf 候选交给原生下载；Frontiers 只对已识别的超时、网络失败、5xx 额外重试一次，退避支持取消。补全窗口增加 Frontiers 来源。四家禁用策略、已有附件保护、导入前 DOI 复查、文件头校验、暂存清理、正文索引隔离沿用。

核对本机 Zotero 10.0.6 原生 attachments.js/http.js 接口；五文件23个不同直接相关测试通过，超时结构修正后10项复验通过，TypeScript编译/导入检查通过。新MDPI解析器两篇真实后台HTTP均产生正确PDF地址，但HTTP绑定由Node提供，不声称真实Zotero落库通过。包39条目，SHA256 d334d805157fd304b628519c98e30bd9b1e0af1dc34b72d9f5efe5601f908ce3。后台安装有旧XPI和启动元数据备份；实际激活及发布结果见release说明。全程未操作UI，未读取/导入真实PDF或修改文库；当前机构通道none、无CST凭据，机构认证仍待用户配置。

## 0.5.8 OpenCode Go 设置修复

新Key失焦/回车保存并获取模型，连接测试等待同一请求；服务商切换清空模型且忽略过期异步结果。Go改用官方Chat Completions地址，目录用独立models端点并按api.chat-completions过滤；异常Key脱敏。三个相关文件28项通过，TypeScript/导入/打包通过，公开目录实际筛选19个兼容模型，无用户Key读取/推理请求/UI操作。后台安装有备份，账号认证和真实推理仍未验证。见docs/release/0.5.8-opencode-go-settings.md。

## 0.5.9 原生Go网络诊断

显式本地一次性标记触发Gecko原生代理解析和既有模型接口，不发送推理，不输出凭据。真实Zotero核验系统代理模式5、HTTP 127.0.0.1:7897；模型请求错误MOZILLA_PKIX_ERROR_INSUFFICIENT_CERTIFICATE_TRANSPARENCY。未改代理/证书设置。settings、go-network-diagnostic、ai-models共27个不同测试通过，宿主绑定修正后2项复验；TypeScript/导入/构建通过。后台安装0.5.9及原生诊断已执行，见docs/release/0.5.9-go-network-diagnostic.md。

## 0.5.10 CST会话监测

内部CstAccess新增可选authenticationStatus，认证结果由运行时保存、订阅更新。已启用且保存自动登录凭据时60秒检查同会话IdP，普通失效有限重连；需人工时只被动检查，下载与监测串行，凭据变化撤销旧结果，dispose取消定时器与请求。IdP退出文案增加账号/账户/系统，保留可见性与可信来源校验。无公共contracts/依赖变化。五文件43项通过，竞态修正后cst-access13项复验，编译/导入/构建通过；真实认证未操作。详见docs/release/0.5.10-cst-session-ui.md。

## 0.6.8 合并 0.5.7–0.5.10（2026-11-27）

主线 0.6.7 与 fulltext 分支（0.5.6 起 4 个提交）分叉，本版合并：保留 0.6.x 的 101 个提交与全部新流程（浏览器下载检测、出版社探测、外部交接），并入 MDPI PDF 解析、Frontiers 有界重试、AI Key/模型获取修复、机构认证三行设置与圆点状态、CST 会话后台静默检查。

对齐取舍：沿用 0.6.x 已取消的四家停用名单与前缀白名单，旧测试改写为“统一进入下载流程、失败转外部兜底”，不再硬编码拦截。

验证：typecheck 与导入检查通过；集成 497/499、模块 556/557、core+agent 253/254、UI 275/277。剩余 6 项在未合并的 0.6.7 上同样失败，属既有问题。真实 Zotero 安装与机构认证视觉/登录效果未在合并后验收。见 docs/release/0.6.8.md。

## 0.6.9 待合并清理与重复 PDF（2026-11-27）

真实文库只读核查发现两条 `pe/待合并PDF` 记录早已有父条目、且 storage 目录里只剩 .zotero-ft-cache（文件已丢），属于“已合并/死记录仍留在虚拟收藏夹”。原因：此前只在“查找全文”整轮结束时清一次，运行中断或手动合并都不会触发；且文件丢失不在清理条件内。

修法：staging-search 增加 shouldLeaveStaging（有父条目或 fileExists 为 false），启动时无条件 clearMergedStagingTags；新增 createStagingMergeWatcher，在 item 修改通知里即时摘标签；native-fulltext-menu 把下载去重键持久化到 prefs（最近 200 条），并对识别出同 DOI 且已有 PDF 的新导入副本调用 trashTx。

验证：typecheck、导入检查通过；集成 500/502（2 项为 0.6.7 既有失败）；staging-merged-cleanup 5 项通过。已安装 0.6.9 后复查标签应清零。真实“两个 PDF”历史记录未删除，只清理待合并标签与后续导入去重。

## 0.6.10 下载扫描只看本次任务（2026-11-27）

用户指出 0.6.9 跨运行去重方向错误：下载目录是通用 Downloads，历史 PDF 很多。复查确认原 findNewPdf 在文件名命中标题时无视时间窗（!matched && time <= since 才跳过），会把旧文件当新下载；0.6.9 的持久化键是在错误筛选上打补丁。

改为：任务启动时记录 scanStartedAt，只接受 lastModified 严格晚于它的 PDF；删除目录快照与跨运行偏好键；标题匹配不再绕过时间条件。保留单任务内去重、同 DOI 已有 PDF 时移入回收站、合并即摘标签与启动清理。

验证：pickNewestAfter 5 项纯函数测试 + 原生全文菜单 + 待合并清理共 11 项通过；typecheck/导入检查通过。已安装 0.6.10，health 正常。

## 0.6.11 云端 PDF 先取回（2026-11-27）

用户查明此前“条目有 PDF 但本地没文件”是 WebDAV 未接入所致。新增 cloud-file-restore：调用 Zotero.Sync.Runner.downloadFile(item) 按需取回，失败不抛错并 5 分钟退避；primaryLocalPdf 先取回再判“无全文”；补全入口遇到“有附件记录、文件取不回”直接提示先同步，不再去出版社下载；fulltext-gateway.listLocalAttachments 同步应用。新增 6 项测试（取回/二次不请求/未接同步/拒绝退避/超时/入口不重复下载）；集成 511/513（2 项为 0.6.7 既有失败）。已安装 0.6.11，health 正常。

## 0.6.12 有记录即视为已有（2026-11-27）

按用户要求回退 0.6.11 的云端取回：删除 cloud-file-restore 及测试，fulltext-gateway 恢复只读本地文件状态；primary-pdf 改为 primaryLocalPdf（仅文件存在）+ hasPdfAttachmentRecord（有 PDF 附件记录即真）；补全入口遇到“有记录、无文件”返回 ok:true/added:false 并提示按已有处理、不下载。新增 1 项测试（不查找来源、不建下载请求）；institution-access 6 项通过；集成 506/508（2 项既有）。已安装 0.6.12。限制：文件未同步时 AI/Agent 仍读不到正文。

## 0.6.13 收藏夹递归与推荐文库判定（2026-11-27）

1) 补全窗口只列少量条目：listCollectionItems 原先直接调 getChildItems/getChildCollections，集合子数据未加载会抛错；也没有与「显示子收藏夹中的条目」同源。改为先 loadDataType，优先 getDescendents(false,'collection')，退化 parentID/parentKey 拼树，最后 childCollections 递归；未勾选只取直接条目。
2) 推荐显示“不在文库”：候选从未回绑文库，work.item 恒空。改为进入可见列表前按标识符调 findByWorkIdentity 回绑。
3) 加入后仍显示“不在文库”：导入成功只记 importedKeys，未更新候选。改为用返回条目更新 work.item、重算状态与色调；加入当前收藏夹时并入 collectionItemKeys。

验证：新增 collection-recursive 3 项、service 回绑 1 项、ai-recommend 加入后状态断言；相关 48 项通过；集成 509/511、UI 275/277（4 项为 0.6.7 既有失败）。已安装 0.6.13，health 正常。真实文库的条目数/推荐徽标仍需用户目视确认。

## 0.6.20 补全全文只做本地检测（2026-11-28）

用户要求区分条目右键「查找全文」与「条目信息补全」的全文：补全只检测已有 PDF 的页数、可用性以及是否匹配，下载仍由右键入口负责。

- 补全扫描不再调用 `services.fulltext.findFulltext`：`scan-needs` 不再把 fulltext 列为缺口，`scan.ts` 删除该查询分支，补全预览与执行都不再产生全文来源请求。
- 补全的全文列在 `scan-controller` 内单独检测：`refreshLocalFacts` 给出是否有可读 PDF、页数、是否有 PDF 附件记录；`readPdfIssue`/`readPdfVerified` 给出题名/DOI 核对状态。文案覆盖无 PDF、仅有附件记录（文件未同步）、页数未知、已核对一致、不符待确认、尚未核对。
- 内部接口删除 `InstitutionAccess.ensureScanFulltext` 及 `windows/scan` 的接线；补全窗口不再持有下载通道。右键 `ensureFulltext` 不变（原生来源、CST、Connector）。
- `local-item-facts` 增加 `hasPdfRecord`；缺 PDF 不再记成失败，只标注缺失并指向右键「查找全文」。
- 界面：全文列表头 tooltip、全文格提示、展开菜单的「暂无本地 PDF」与设置说明都改为「只检测，不下载」；「在浏览器中打开」「导入已下载 PDF」手动入口保留。
- 验证：`npx tsc -p tsconfig.json`、`npx tsc -p tsconfig.test.json`、`npm run check:imports` 通过；scan-fulltext 5、scan-flow 16、scan-metadata 7、scan-window 45、column-selection 3、display 22、institution-access 6、automatic-pdf-policy 4、publisher-fulltext 10，共 118 项通过。未对真实文库下载，未读取 PDF 正文。
- 限制：旧接口 `ensureScanFulltext` 不再存在，外部若有自建调用需改用 `ensureFulltext`（仅右键链路）。

见 docs/release/0.6.20-fulltext-detect-only.md。

## 0.6.21 收藏夹子条目完整枚举（2026-11-28）

用户反馈：右键收藏夹「条目信息补全」时，即使已开「显示子收藏夹中的条目」，窗口也没有完整的子收藏夹文献。

- 根因：Zotero 10 `Collection.getDescendents(false, 'collection')` 返回 `{id,key,name,type}` 描述对象，不是 Collection 实例。`listCollectionItems` 把描述对象当实例调用 `getChildItems`，异常被 catch 吞掉；且描述数组非空不会进入 parentID 兜底，所以只枚举到当前收藏夹的直接条目。
- 修复：按 `id`（失败再按 `key`）把描述对象解析为真实 Collection；解析不到时保持 parentID / childCollections 兜底。`RuntimeCollection.getDescendents` 类型补充描述对象。
- 回归测试：`collection-recursive` 的假 Zotero 改为返回描述对象，旧实现只能读到 1 条；3 项通过。typecheck 通过。
- 真实文库只读核对（副本 DB）：毕业论文递归 604 条（直接 83），第 2 章递归 44 条（直接 43）。窗口实际条数待安装后目视确认。

见 docs/release/0.6.21-collection-subitems.md。

## 0.6.22 多条 PDF：正文选择与损坏检测（2026-11-28）

用户追问：主 PDF 可能是别的附件（SI/审稿回复）而正文不是它；非主 PDF 损坏时也发现不了。按用户选择“自动选匹配的正文 + 损坏检测”实现。

- `verifyItem` 改为多候选：按附件顺序逐份读首页题名/DOI，第一份不符继续核对后面的，第一个匹配的附件记为正文；全部不符才把第一份放进人工确认队列。
- 核实记录绑定具体附件：`readPdfVerified` 按记录里的附件键校验（附件更换/文件消失/题名或 DOI 变化即失效），新增 `readPreferredPdf` 返回已核实正文。
- `articlePdf(zotero,parent,preferred)` 统一解析正文；`inspectLocalItem` 支持 `preferredPdf`（页数按正文统计）与 `pdfHealth`（逐份检查 0 字节/读不出/前 1024 字节无 `%PDF-`，输出 damagedPdfCount/Names）。文件未同步仍按“不可用”而非损坏。
- 下游统一使用正文：`createPdfTextSource.preferredAttachment`（AI/笔记全文）、`guardExtract`（核对把正文换到另一份时拒绝读取旧候选）、`withPdfReferenceOrder` 排序、排序窗口“打开 PDF”。
- 补全的全文说明在 PDF 待确认时保留确认队列文案，并追加“另有 N 份 PDF 损坏或无法读取（文件名）”。
- 验证：typecheck、导入检查通过；pdf-identity 8、pdf-verification 3、primary-pdf 3、complete-pdf 3、pdf-confirmation-queue 4、reference-order 9、manual-reference-order 6、scan-fulltext 6、scan-window 45、scan-pending 2，共 89 项通过；集成 513/515（2 项为既有失败）。
- 限制：补充材料若无可识别标记且首页含论文题名，仍可能被判匹配；此时需人工确认或拆分。排序与 AI 全文依赖核实记录，首次核实前仍按最佳附件读取。

见 docs/release/0.6.22-multi-pdf.md。

## 0.6.25 未勾选全文不做 PDF 比对（2026-11-28）

用户要求：只要没勾「全文」就不比对 PDF 标题，勾了摘要不勾全文也不比对。

- 补全的前置 `verifyPdf('全文')` 改为仅在 `columnEnabled(fields,'fulltext')` 时执行；`verifyPdf` 内部也加了同样的门，排序分支不会绕过。
- `JobContext` 增加可选 `skipPdfIdentity`；补全未勾全文时通过 `itemCtx` 传入：
  - `guardExtract` 直接返回 null：摘要的本地 PDF 兜底、任何“读前必须核对”的通道都不再读未核对 PDF；
  - `withPdfReferenceOrder` 仍解析 PDF 版面生成顺序，但不传 identity，因此不做题名/DOI 比对。
- 勾选全文时保持 0.6.22 的多候选核对、正文选择与损坏检测。
- 验证：typecheck/导入检查通过；scan 相关 91 项、pdf/排序 33 项（含 skipPdfIdentity 2 项）通过。

见 docs/release/0.6.25-pdf-verify-gate.md。

## 0.6.26 未勾全文时仍可抽本地 PDF 摘要（2026-11-28）

用户指出 0.6.25 矫枉过正：勾摘要、不勾全文时也应能从本地 PDF 抽摘要。

- `guardExtract` 在 `ctx.skipPdfIdentity` 时不再一律返回 null：只校验附件是 PDF 且文件存在，随后直接 `extractPdfText`，不读首页题名、不比对、不写核实记录。
- 未勾全文时仍保持：无前置核对、排序不比对；只放开“本地 PDF 抽摘要”这一条读取路径。
- 勾选全文时行为不变（多候选核对、正文选择、损坏检测）。
- 验证：typecheck 通过；pdf-identity、scan-fulltext、scan-window 共 61 项通过。

见 docs/release/0.6.26-abstract-from-pdf.md。

## 0.6.35 无效 DOI 预检与负缓存（2026-11-29）

用户要求：示例/测试 DOI 补全前跳过（不发请求）；全来源 404 记负缓存（TTL + 手动重查）；行内原因与汇总区分「标识无效/测试条目」；补全时 DOI 无效条目标红。

- 新增 `src/contracts/identity.ts` 纯函数：`assessDoi`（valid/missing/malformed/placeholder，识别 10.1000、10.5555、10.0000 前缀与 test/dummy/fake/placeholder/self-test/zoterotest 等后缀）、`looksLikeTestItem`、`doiIssueOf`、`identityIssueReason`。不联网。
- 新增 `src/app/doi-negative-cache.ts`：按规范化 DOI 记「全来源无记录」，默认 TTL 7 天、最多 500 条；`clearAll` 供窗口手动重查。
- 补全窗口：`localFacts`/`refreshLocalFacts` 增加 doi/title；`scan.ts` 预览阶段与 `scan-controller.ts` 执行前都会判定，命中则整条跳过（不发任何外部请求），汇总单列 `invalidDoi`；全来源 404 且无写入时写负缓存；「清除无效 DOI 缓存（N）」按钮清除后重查。
- UI：`ScannedItem.identityIssue`，行加 `data-doi-issue` 整行标红（scan.xhtml CSS），详情行新增 DOI 原因；`RunSummary.invalidDoi` 进入状态行与完成消息。
- 测试：新增 doi-classification 3、doi-negative-cache 2、scan-doi-skip 3；UI 290（288 通过，2 项既有 XHTML 失败）、模块 558（557 通过，1 项既有失败）、集成 518（516 通过，2 项既有失败）。
- 限制：`example/sample` 字样不再单独判示例（避免误伤真实文献），只认前缀与明确测试词；负缓存按 DOI 生效，同 DOI 的新真实条目也会被跳过到 TTL 到期或手动清除。

见 docs/release/0.6.35-doi-guard.md。
## 2026-12-01：隐式状态机治理 P3（单飞原语与云同步落地）

背景见 [docs/implicit-state-machines-review.md](../../docs/implicit-state-machines-review.md) 第 5.3、6.3 节。

- 新增 `src/core/exclusive.ts`（`createExclusiveTask`，三种语义：`share` 共享进行中的 Promise / `reject` 拒绝新请求 / `coalesce` 立即返回占位值并通知调用方安排补跑），由 core 导出。
- `src/app/cloud-sync.ts`：删除私有 `running: Promise | null` 与 `sync()` 里的手工单飞，改用 `createExclusiveTask<SyncStatus>({ mode: 'share' })`；`stop()` 改为 `await syncTask.idle()`。行为不变：并发 `sync()` 仍拿到同一个结果，`stop()` 仍等待当前流程结束。
- `src/app/note-sync.ts`：删除 `pushing` 布尔与手写 finally，`push()`/`pushAll()` 共用 `createExclusiveTask<NotePushStats>({ mode: 'coalesce' })`；`pushAgain` 保留为调用方策略（本次结束后 1 秒补跑一次），通过 `onCoalesce`/`onSettled` 接回原行为。为避免 `onSettled` 里拿不到 `this`，对象先赋给 `noteSyncApi` 再由闭包持有。
- `src/app/pdf-confirmation-queue.ts`：**不是单飞**（是串行队列），未套用 `createExclusiveTask`；但修掉一个真实风险——`onSettled` 抛错会打断 drain 循环、让剩余已排队的确认永远不再弹窗，现在观察者异常被隔离并继续处理。
- `src/app/adapters/cst-batch.ts`：**不是单飞**（是跨 `ensureFulltext`/`run`/`testAuthentication` 的全局忙锁，`epoch` 还负责丢弃过期轮次回调），且文件为 `// @ts-nocheck` 遗留实现，本次不改，避免在弱测试覆盖下改动机构下载流程。
- 验证：`npm run typecheck` 通过；`note-sync*.test` + `pdf-confirmation-queue.test` **21 / 21**；全量 integration **482 / 487**（5 项既有失败）、core **117 / 118**（1 项既有权限断言）、ui **286 / 288**（2 项既有 xhtml 失败）；`cloud-*.test` 72/72。

单飞收敛结论：4 处中 2 处真正是单飞（云同步 share、笔记镜像 coalesce，已迁移）；另外 2 处语义不同（机构下载是全局忙锁、PDF 确认是串行队列），强行套用会改变用户可见行为，保持原实现并记录理由。

## 2026-12-01：隐式状态机治理 P4（一次性迁移台账）

背景见 [docs/implicit-state-machines-review.md](../../docs/implicit-state-machines-review.md) 第 5.4 节。

- 新增 `src/app/migration-ledger.ts`：`createMigrationLedger()`（`applied/lastAttempt/markApplied/runOnce/snapshot`）。台账是 `{ applied, attempted }` 的版本化视图；`runOnce` 先记 `attempted` 再执行，成功才写 `applied`；失败不写完成态，下次启动自然重试。
  - 存储后端两种（v1.7.0 起优先前者）：`createStorageLedgerStore()` 用 storage 的 `state` 标记记录（每条迁移两个 key：`applied:<id>` / `attempted:<id>`，随插件数据跨设备同步）；`createPrefLedgerStore()` 保留为降级路径与旧版本兼容。
  - 选择按 key 独立存储而不是整份 JSON：云同步按 key 三路合并，多端各自完成不同迁移时会自然取并集；整份 JSON 会互相覆盖。
  - 读取失败时**抛错而不是当空台账**，避免把“读不到”误判成“没做过”而重跑全量迁移。
- `composition.ts` 新增 `runMigrationOnce(id, legacyKey, action)`：
  - 旧 prefs 键优先；旧键为 `true` 时把该迁移**采纳**进台账（不重复执行）；
  - 执行成功后同时写台账与旧键——降级回旧版本时仍看到“已做过”，不会重跑。
- 已接入 4 个长期迁移：`note-sync-webdav-settings`（设置迁到笔记）、`note-sync-legacy-state`、`note-sync-orphans`、`keyword-index-purged`。`migrateSettingsToNotes()` 不再自己写 prefs；`cloudSyncSettings.note.setEnabled(true)` 走台账，**第二次起不再重复全量推送**（一次性迁移的应有语义）。
- 应用句柄新增 `migrations`（诊断用）；启动结束的 debug 日志输出 `applied` 与 `attemptedOnly`，排障先看这一条。
- 未接入（记录理由，不强行统一）：
  - `fulltext.stagingClearedV1`：0.7.0 计划删除的版本闸门临时段，迁移价值低于改动风险；
  - `fulltext.cstcloud.blockedSeededV1`：在 `cst-batch`（`@ts-nocheck` 遗留实现）内部，且与认证探测耦合；
  - `pairingUpgraded`：agent 设置读取是**同步**路径，异步台账无法直接接入；
  - `retention.lastPruned`：按天节流的运行节奏，不是“只做一次”的迁移。
- 契约 v1.7.0（2026-12-01，纯新增）：`STORAGE_RECORD_KINDS` 增加 `state`，`StorageService.state?: StateMarkerStore`；`app/cloud-record-model.ts` 的 `SYNC_RECORD_KINDS` 增加 `state`，并校验 key 必须匹配 `^(applied|attempted):[A-Za-z0-9._:-]{1,160}$`、载荷必须为空。同步文档会有新增的 `record:state:*` 键，三路合并按 key 处理。
- 云同步状态并入 canonical 词汇：`SyncStatus` 新增 `phase`/`outcome`/`reason`/`canResume`，由导出的 `SYNC_LIFECYCLE` 从兼容字段 `kind` 派生（`syncing→running`、`ok→done`、`error→stopped+failed`、`conflict→paused+conflict`、`empty→done+not_found`、`disabled→idle+not_requested`）。旧字段 `kind` 标记为 deprecated，界面/测试仍可读，但不再作为唯一真相。
- 迁移台账 `attempted` 清理策略（2026-12-02）：`pruneAttemptedBefore(cutoff)` 只删过期尝试标记、`applied` 永久保留；启动时按 90 天保留期清理一次（`composition.start()`，失败只 warn 不阻断）。`MigrationLedgerStore` 增加 `remove()`：prefs 后端从 JSON 删除键，storage 后端调用 `state.removeMarker()`（标记不存在视为成功）。
  - 这样“试过但失败”的诊断信息不会无限增长，也不会长期占用云同步记录；清理不影响重试语义（失败迁移下次仍会重试）。
  - 测试：`tests/integration/migration-ledger.test.ts` 新增 prefs/storage 两种后端的清理用例与非法时间用例。
- 验证：`tests/integration/migration-ledger.test.ts` **9/9**（含 storage 标记台账并集、读取失败抛错、云同步记录校验）；`tests/modules/storage/state-markers.test.ts` **3/3**；integration **491/496**（5 项既有失败）；core 118/119、ui 286/288、agent 163/163；storage 模块 120/121（1 项既有图标期望失败）；`npm run typecheck`、`npm run check:imports` 通过。
