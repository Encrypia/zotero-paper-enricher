# 01-foundation — 基础架构与公共契约

状态：待开始。此清单是开发任务，不代表功能已实现。

## 文件归属

允许修改：src/core、src/contracts、types、tests/core；初始工程配置及根目录入口仅本任务建立，以及本任务清单和 src/core/HANDOFF.md。

禁止改动兄弟模块及其他任务清单；公共接口缺失通过 HANDOFF 请求协调。初始目录为空，不能假定已有可运行工程。

## 前置依赖

无；必须先完成公共契约，再启动业务模块。

## To-do

- [x] 只读提取本机 paper-enricher@local.research.xpi 0.1.2，记录来源、版本和摘要哈希；保留原始快照于 legacy/0.1.2，不改动已安装插件或文库。若安装包不存在，明确记录阻塞，不伪造源码。
  - 证据：已安装包已被 0.1.6 覆盖（当前 SHA256 `a5be72a8…`），0.1.2 取自 `backups/paper-enricher-before-20261023-014640.xpi`（SHA256 `4aab8572…`，10,140 字节），只读解包到 `legacy/0.1.2`；来源与清单见 `legacy/0.1.2/SOURCE.md`。
- [ ] 检查现有代码后建立 TypeScript 工程，目标首先为本机 Zotero 10.0.6；将旧插件能力迁入模块体系，旧代码只作参考，不让多个入口同时运行。
  - 已完成：`package.json`、`tsconfig.json`、`tsconfig.build.json`、`tsconfig.test.json`；TypeScript 7.0.2 编译通过，零运行期依赖。
  - 未完成：旧能力迁入模块体系属 03/04/11 的产出，入口切换属 12；本项在迁移完成后关闭。
- [x] 定义共享 contracts：WorkIdentity、Evidence、Provenance、Job、ProviderResult、AbstractResult、FulltextResult、CitationEdge、JournalMetric、AiNote、KeywordIndex、Recommendation。字段含义、可空值、错误和版本必须写文档。
  - 证据：`src/contracts/*.ts` 共 18 个文件；字段、可空性与错误码文档见 `src/contracts/README.md`。
- [x] 统一结果状态：not_requested、running、success、partial、not_found、failed、cancelled；数值缺失为 null，真实零值为 0。保存 fetchedAt、provider、sourceUrl、schemaVersion。
  - 证据：`status.ts`、`results.ts`、`provenance.ts`；`isValidProviderResult()` 强制不变量，`createProvenance()` 拒绝非 ISO 时间（含 `2026` 这类年份串）。
- [x] 建立模块注册、依赖注入、事件总线和生命周期；业务模块不得通过其他模块内部文件或 Zotero 全局对象互相耦合。
  - 证据：`core/container.ts`、`core/registry.ts`、`core/events.ts`、`core/module.ts`；测试覆盖拓扑排序、循环依赖、缺依赖与启动失败回滚。
- [x] 建立任务队列、按服务商限速、退避重试、取消、幂等任务键、进度和脱敏日志；区分可重试错误与身份不匹配。
  - 证据：`core/queue.ts`、`core/rate-limit.ts`、`core/retry.ts`、`core/cancellation.ts`、`core/logger.ts`；测试覆盖幂等去重、429 后跳过来源、取消、退避序列与密钥脱敏。
- [x] 规定 Zotero 写入必须经过 storage 模块；AI 网络请求通过 ai 模块。提供各模块 mock 接口，使模块无需真实服务即可开发。
  - 证据：`StorageService` 是唯一声明写入的服务，`AiService.generateStructured` 是唯一声明 AI 出网的接口（`src/contracts/services.ts`）；mock 见 `src/contracts/mocks/`（`createMockServices()` 带调用记录）。
- [x] 完成 contracts v1 并在 README 标记冻结版本；随后公共接口变更由本任务集中处理，不由业务模块直接修改。
  - 证据：`CONTRACTS_VERSION = '1.0.0'`；`src/contracts/README.md` 与根 `README.md` 均已标注冻结版本。
- [x] 添加针对失败和边界行为的测试，记录实际执行命令及结果；不以只匹配实现的测试充数。
  - 证据：`npm run typecheck` 通过；`npm test` → 760 tests / 760 pass / 0 fail（Node v24.22.1，含全部已交付模块）。
- [x] 完成 HANDOFF.md，列明接口、契约版本、配置、测试、限制与待集成事项。
  - 证据：`src/core/HANDOFF.md`。

## 验收

契约类型检查通过；生命周期、任务取消与重试有有意义的测试；旧版本源码可追溯；不触发真实文库写入或自动安装。

- 类型检查：`npm run typecheck` exit 0。
- 生命周期/取消/重试测试：`tests/core/core.test.ts`、`tests/core/contracts.test.ts`。
- 旧源码可追溯：`legacy/0.1.2/SOURCE.md`。
- 未触发真实文库写入或安装：仅本地编译与 `node:test`，无 Zotero 调用。

## 交接记录

- 公共契约版本：**1.2.0（已冻结）**；v1.0.0 字段语义未改动；v1.1.0 新增 16 项、v1.1.1 新增 4 项、v1.1.2 新增 6 项、v1.1.3 新增 9 项、v1.2.0 新增 13 项（见 `src/contracts/README.md`）
- 实际修改范围：`src/contracts/`（含 `http.ts`、`settings.ts`、`affiliation.ts`、`mocks/`、`README.md`）、`src/core/`（含 `HANDOFF.md`）、`tests/core/`、`types/zotero.d.ts`、`legacy/0.1.2/`（只读快照 + `SOURCE.md`）、`AGENTS.md`（第 9 条）、根 `package.json`、`tsconfig*.json`、`.gitignore`、根 `README.md`、本任务清单。
- 已执行验证：`npm run typecheck`（exit 0）；`npm test`（65/65 通过，Node v24.22.1）；`npm run build`（39 个 js）；`python build.py` 复核 0.1.6 XPI SHA256 与 `startup-verification.json` 一致；并行测试隔离 `--outDir work/tsc/probe` 实测可编译并跑通 65 项。
- 未解决事项：`types/zotero.d.ts` 只覆盖当前用到的 API，后续模块新增调用需先核对 `omni.ja` 再补声明；旧能力迁移与根入口切换分别归 03/04/11 与 12。

