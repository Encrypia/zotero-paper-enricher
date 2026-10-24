# 12-integration — 集成、兼容性与发布

状态：装配、构建与打包已完成（有自动化证据）；真实 Zotero 安装、实机共存与部分能力接线未完成（下方保持未勾选）。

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
