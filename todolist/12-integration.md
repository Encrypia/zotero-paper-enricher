# 12-integration — 集成、兼容性与发布

## 2026-10-25 期刊永久缓存（0.3.49）

- [x] 按用户更正：一刊一条，各体系只留最新有效年度及学科，保留各自更新日期，无有效期；ISSN/别名匹配和冲突拒绝。
- [x] 各体系独立补缺，已知字段复用，主动更新重查；移除论文年份约束。
- [x] 默认 Top 自动合并，按钮改名及逐条刷新；1058/1058、类型/导入、25 条目/8 XML 通过。
- [x] 备份后写回 1856 真实 Top 期刊与历史/撤销，原 63 记录/引文保留；重启再核，2 篇真实文献期刊匹配和实时 MCP DOI 验证通过；外部指标/付费 AI 请求 0。
- [ ] 原生 0.3.49 安装/按钮与列验收；当前实际仍 0.3.47。真实 IF/分区接口尚未配置，不能以 Top 验证替代。

## 2026-10-25 按顺序修复（0.3.48）

- [x] 明确零/总计数独立保存，保留已有 DOI、边、覆盖与计数；关系接口失败显示原因。
- [x] 正式机构/国家存储及 abstract 接线，跨应用重启/手动优先/历史撤销测试通过。
- [x] 逐字段提交刷新、全文后置、字段错误显示并继续、取消保留成果。
- [x] IF/分区未配置提示，来源/开关/安全凭据动态读取；真实数值仍依赖可用接口。
- [x] 1053/1053、类型/导入、25 条目 XPI/8 XML、新 bundle 隔离目标复测通过；旧版备份并核对哈希。
- [ ] 0.3.48 插件管理器安装后核验运行版本和真实字段补全；禁止 computer use，尚未目视验收。

## 2026-10-25 用户增补（0.3.47）

- [x] 完整 PDF 通道及分段总结接线；Top 保存登记已知期刊，静态 CSS 纳入打包。
- [x] 显示计数独立于 DOI 列表，推荐优先复用持久化关系并保留覆盖限制。
- [x] 1043/1043 测试、类型/导入检查、25 条目 XPI 打包通过；无新增依赖，契约 1.3.1。
- [x] 用户安装后核验 0.3.47：extensions.json active=true、真实 /health 与 MCP capabilities 均为 0.3.47，安装包哈希与发布包一致；只读摘要/PDF 分页通过。
- [x] 从实际安装包提取 app.js 在隔离环境验证 159 页/199 片段、17 次分段+1 次合并、末尾保留；204/204 相关回归测试通过，无远端 AI 请求或真实文库写入。
- [ ] 原生窗口目视、真实远端完整 PDF 总结及缺失元数据写入验收（未使用 computer-use）。
- [x] 用户授权备份后修复 8 条历史 references 计数：OpenAlex/Crossref 重新查询成功，退出后原子写入；全部边/DOI/coverage/citations 计数及其余 55 条记录不变。重启 0.3.47 后全部 17 图再次校验通过。见 docs/release/0.3.47-citation-repair.md。
- [x] 单篇诊断发现的零计数保存、机构接线和整篇查询阻塞缺陷已在随后 0.3.48 中修复并通过离线/集成测试，见 docs/release/0.3.48.md；原始诊断见 docs/release/0.3.47-citation-repair.md。真实来源缺字段与指标未配置仍如实提示，实机验收待新包安装。

状态：装配、构建与打包已完成（有自动化证据）；真实 Zotero 安装、实机共存与部分能力接线未完成（下方保持未勾选）。

## 2026-10-25 用户修复增补（0.3.46）

- [x] API Key 显示圆点加后四位；AI 总结接线默认摘要、显式全文延迟读取。
- [x] 版本 0.3.46，契约保持 1.3.1，无新增依赖；1027/1027 测试、类型/导入/XPI 可重现打包验证通过。
- [x] 旧安装包备份并验证哈希；源码/包内 8 份 XHTML 均通过 XML 解析。
- [x] Zotero 插件管理器完成新版登记并确认运行版本（用户安装后 extensions.json 与真实 /health 均为 0.3.46，active/ok=true；安装文件与发布包哈希一致，见 docs/release/0.3.46.md）。

## 文件归属

允许修改：src/app、tests/integration、scripts、docs/release；基础完成后接管根入口及构建配置，以及本任务清单和 src/app/HANDOFF.md。

禁止改动兄弟模块及其他任务清单；公共接口缺失通过 HANDOFF 请求协调。初始目录为空，不能假定已有可运行工程。

## 前置依赖

各模块交付并注明接口版本。（02–11 已交付，契约 v1.1.3 冻结。）

## To-do

- [x] 组装模块注册和 Zotero bootstrap 生命周期；统一配置与模块开关，检查循环依赖及越界导入。
  - 证据：`src/app/composition.ts`（12 服务 + 11 模块定义）、`src/app/entry.ts`、`src/bootstrap.js`；
    `node scripts/check-imports.mjs` → exit 0（9 模块 / 117 文件 / 665 导入）；
    `tests/integration/assembly.test.ts` 12/12（含循环依赖、启动回滚、越界导入被拒）。
- [ ] 迁移旧版配置与日志时采用可回退方案，不把旧版日志误当新版已完成数据；保留用户既有条目。
  - 已做：旧 `paper-enricher/run-*.json` **只读保留**，0.2.0 不读取、不导入；
    条目字段只在空值时写入（`tests/integration/scenarios.test.ts` 的"仅摘要"场景断言）。
  - 未做：0.1.6 与本版没有同名 prefs 键，未实现自动配置迁移；因此本项**保持未勾选**，
    理由见 `src/app/HANDOFF.md` §7。
- [x] 核对 Zotero 10.0.6 的真实 API 行为，隔离版本差异；测试启停、重载、退出与任务取消。
  - 证据：只读解包 `E:\Zotero\app\omni.ja`（BuildID 20261007）核对 `items.js:122`、`dataObjects.js:338`、
    `collections.js:72`、`collection.js:205/230`、`item.js`、`attachments.js:1275/1872`、
    `pdfWorker/manager.js:612`、`plugins.js:507`、`menuManager.js`；
    `tests/integration/bootstrap.test.ts`（startup/shutdown/重载/菜单/取消任务）12/12。
  - 说明：真实应用未安装运行，只做源码级核对 + fake 运行时验证。
- [ ] 在隔离测试配置及样本文库验证流程；不得以生产文库作为默认测试对象。
  - 已做：全部测试使用 fake 内存文库，`inMemory` 模式（内存 prefs + 内存后端），未接触真实文库。
  - 未做：真实 Zotero 隔离配置下的安装与人工验收（需用户发起）。因此保持未勾选。
- [x] 集成测试覆盖仅摘要、仅 PDF、无 DOI、中文扫描件、重复条目、多页引文、限流、只读文库及用户并发修改。
  - 证据：`tests/integration/scenarios.test.ts` 9/9，逐项覆盖上述 9 个场景（fake 适配器端到端）。
- [ ] 验证与 Reference、Style、Zotero IF、Linter 共存；明确推荐开关组合，不自动卸载或关闭其他插件。
  - 已做：静态检查 + `docs/release/COMPATIBILITY.md`（字段/菜单/prefs/数据库/端口接口面、`remark:` 按行匹配、
      Linter 重排风险、推荐开关组合、与 cookjohn/zotero-mcp/23119 的端口共存）。
  - 未做：实机共存验证（按约束不安装全部插件）。因此保持未勾选。
- [x] 检查依赖与复制代码许可证、日志脱敏、配置导出及密钥处理；完成可重现 XPI 打包、校验值和发布说明。
  - 证据：`npm test` 750/750（含日志脱敏与凭据不进 prefs 的既有测试）；
    `src/app/adapters/credentials.ts`（prefs 只存 credentialId，密钥走系统凭据库或独立文件）；
    `python build.py` 两次打包哈希一致（`tests/integration/packaging.test.ts` 3/3）；
    `docs/release/INSTALL.md` 含哈希表。
  - 说明：依赖许可——仅 devDependency（esbuild MIT、TypeScript Apache-2.0、@types/node MIT），
    XPI 内不打包第三方运行时代码；未复制其它插件源码。
- [x] 交付 XPI 及安装/回退说明；开发与打包不等于授权安装到真实 Zotero，安装另由用户明确发起。
  - 证据：`release/paper-enricher-0.2.0.xpi`（12 条目，SHA256 `9eeaca9f…48f6`）、`docs/release/INSTALL.md`
    （含回退到 0.1.6 的步骤与 `a5be72a8…fb40` 哈希）。**未安装到任何 Zotero。**
- [x] 添加针对失败和边界行为的测试，记录实际执行命令及结果；不以只匹配实现的测试充数。
  - 证据：启动回滚、缺依赖、循环依赖、容器守卫、越界导入、缺 API 快速失败、无选中提示、
    只读文库 `denied`、并发修改 `conflict`、限流 `rate_limited`、扫描件 `not_found`、
    重复条目 `linked_existing`；命令与结果见 HANDOFF §5。
- [x] 完成 HANDOFF.md，列明接口、契约版本、配置、测试、限制与待集成事项。
- [x] 返工：接入 13（Agent 接入面，契约 v1.2.0 `AgentSurface`）到装配、构建与打包。
  - 证据：`src/app/agent/{integration,http-server,enrichment}.ts`、
    `src/app/adapters/{agent-library,agent-store,agent-socket}.ts`、`src/app/windows/agent-settings.ts`；
    6 个端口全部注入；`recoverInterruptedJobs()` 在启动时执行；13 的 `UiContribution` 菜单项由
    `createUiBridge` 装配到工具菜单、设置区块用 11 的 DOM 辅助渲染；
    `scripts/check-imports.mjs` 已纳入 `src/agent`（10 个范围 / 134 文件 / 780 导入）；
    `npm run build` 与 `python build.py` 均校验 `content/app.js` 含 Agent 运行时代码；
    `tests/integration/agent.test.ts` 8/8（surface 可调用、未配对 401、无权限 unauthorized、
    端点启停 + 发现文件、重启恢复、审计同源、停止后拒绝新请求）。
  - 未做：真实 `nsIServerSocket` 绑定与真实 MCP 客户端联调（按约束不开端口）。

## 验收

类型检查、模块测试、集成关键路径和 XPI 安装于隔离配置通过；已知限制与未通过验证项明确列出。

- 类型检查：`npx tsc -p tsconfig.json` → exit 0
- 模块测试 + 集成：`npm test` → 750/750
- XPI：已生成并通过 ZIP 完整性 / 条目集合 / 可重现哈希自检
- **XPI 安装于隔离配置：未执行**（需用户明确发起）→ 验收该项未完成。

## 交接记录

- 公共契约版本：v1.2.0（含 Agent 面；本模块未修改 `src/contracts/**`）
- 实际修改范围：`src/app/**`（新增，含 `src/app/agent/**` 与 3 个 agent 适配器）、
  `tests/integration/**`（新增，含 `agent.test.ts` 与 `helpers/fake-agent.ts`）、
  `scripts/{build,check-imports}.mjs`、`docs/release/{INSTALL,COMPATIBILITY}.md`、`src/prefs.js`、
  `src/bootstrap.js`、`src/manifest.json`、`build.py`、`package.json`、`tsconfig.build.json`、
  本清单、`src/app/HANDOFF.md`
- 已执行验证：见 `src/app/HANDOFF.md` §5（tsc / npm test 886 / check-imports 10 范围 /
  esbuild 883 622 B / python build.py 两次同哈希 / 集成 44）
- XPI：`release/paper-enricher-0.2.0.xpi`，SHA256 `f18b37deda45b13f06b856b45d53bcca0767bb2aebf878c34d2ff603d872f2dc`
- 未解决事项：真实安装验收、真实端口与 MCP 客户端联调、实机共存、DOI 翻译器、附件与机构落库、
  09 持久化、13 的 HTTP 配对路由；需求见 `src/app/HANDOFF.md` §8 与 §10

- [x] 0.3.50：确认 0.3.49 实机运行，修复大表期刊缓存重复扫描；全量 1062/1062，真实副本 1856 条更新及两个文献列回调验证，证据与限制见 docs/release/0.3.50.md。原生 0.3.50 安装仍待执行。

- [x] 0.3.50 安装后：实机版本、MCP ready、实库记录保全验证；已安装 bundle 的 1856 条更新、停止后重启及两个文献缓存列回调验证。原生期刊窗口操作未直接验证，详见 docs/release/0.3.50-validation.md。

## 2026-10-26：0.3.81 设置与词库云同步

- [x] 复用 Zotero 已有 HTTPS WebDAV 配置和异步密码接口；设置页提供坚果云填写说明、当前目录、自动同步开关、立即同步与冲突选择。
- [x] 热安装先 GET、已有云端优先恢复，空云端不自动上传默认值；三方合并、删除/编辑冲突、ETag 条件写与服务器条件头探测、本机变化保护及恢复前备份。
- [x] 无新依赖/公共契约变更；6 个相关文件共 62 个不同测试通过，类型/导入检查通过；0.3.81 XPI 两次打包同哈希，ZIP/版本/包内标记/9 XHTML 校验通过。见 docs/release/0.3.81-cloud-sync.md。
- [ ] 真实坚果云往返、原生设置页、两台真实电脑首次恢复与冲突联调；本次未安装或操作真实文库/网盘。

## 2026-10-27：0.3.82 坚果云真实安装验证

- [x] 用户授权无computer-use安装：先0.3.81，修复真实坚果云兼容后安装0.3.82；正常health与安装包哈希确认。
- [x] 唯一暂存文件+禁止覆盖MOVE首次创建、原样ETag条件更新与真实能力探测；4文件33个不同测试通过，无全量测试；类型/导入通过。
- [x] 真实首次上传并独立回读一致：29键/9370字节、17词条/1别名/177 Top名单；隔离内存新设备访问真实云端1GET/0写入恢复。
- [x] 14张文献表指纹及插件store.json保全；临时调试和自动同步配置已恢复，端口关闭。见docs/release/0.3.82-cloud-sync-validation.md。
- [ ] 第二台物理电脑实际首次恢复及双端冲突联调；原生设置页视觉验收未执行。

## 2026-10-27：0.3.84 扩展云同步

- [x] 设置/词库之外加入 AI 简记、条目关键词索引、引文关系及期刊缓存；用户/群组跨设备身份、三方合并/删除/冲突归档、批量 CAS 和未知文库暂存；不改公共契约/文献，不上传密钥/全文/任务/历史。
- [x] 默认仅「开启云同步」复选框，删除同步说明/状态/按钮，热安装/启动及每两分钟后台同步；迁移 v1 保留旧文件，新电脑默认设置不覆盖已有云端。
- [x] 7相关文件66不同测试通过；类型/导入/可重现打包/27ZIP与9XHTML通过。未全量测试，证据见 docs/release/0.3.84-cloud-sync.md。
- [x] 无computer-use安装并真实上传210键/181业务记录，独立回读一致，隔离新电脑1GET/0写恢复；观察定时同步成功且无变化0写入。14文献表和插件store.json不变，已装XPI哈希一致，调试/自动同步配置恢复，正常health及调试端口关闭。
- [ ] 第二台物理电脑及真实同时冲突联调；真实期刊记录上传样本（当前0份）；原生设置视觉验收。
