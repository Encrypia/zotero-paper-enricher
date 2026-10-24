# 基础架构与公共契约交接

状态：**contracts v1.2.0 已冻结**；框架能力与 mock 已交付并有测试；`types/zotero.d.ts` 已按 Zotero 10.0.6 实际源码补齐；尚未接入真实 Zotero 运行时。

## 导出接口与契约版本

- 契约版本：`1.2.0`（[src/contracts/version.ts](../contracts/version.ts) 的 `CONTRACTS_VERSION`、`SCHEMA_VERSION`）
- 契约文档：[src/contracts/README.md](../contracts/README.md)（含 v1.1.0 的 16 项、v1.1.1 的 4 项、v1.1.2 的 6 项、v1.1.3 的 9 项、v1.2.0 的 13 项增补）
- 契约入口：`src/contracts/index.ts`（全部类型与工厂函数）
- 服务接口：`ServiceMap` 十二个服务 —— `identity`、`storage`、`settings`、`abstract`、`affiliation`、`fulltext`、`citations`、`metrics`、`ai`、`notes`、`keywords`、`recommendations`；由 `SERVICE_NAMES` 固定，DI 容器拒绝未声明名称。
- 新增文件：`http.ts`（`HttpClient`）、`settings.ts`（来源开关/顺序/模板/自定义来源）、`affiliation.ts`（机构与国家）。
- Zotero 类型：`types/zotero.d.ts`，只声明用到的成员，依据 `E:\Zotero\app\omni.ja`（Zotero 10.0.6，BuildID 20261007）实际源码核对。
- 核心能力（`src/core/index.ts`）：
  - `createServiceContainer()`：只注册契约声明的服务，重复注册/冻结后注册报错。
  - `createModuleRegistry()`：按 `provides`/`requires` 拓扑排序，循环依赖、缺依赖、启动失败回滚均报错。
  - `createEventBus<AppEvents>()`：`AppEvents` 定义 job/module/provider 事件；订阅者异常隔离。
  - `createJobQueue()`：幂等键去重、并发上限、按来源限速、限流跳过、取消、进度事件。
  - `withRetry()` / `backoffDelay()`：只重试超时与 5xx，指数退避有上限，等待期间可取消。
  - `createRateLimiter()`、`createLogger()`、`createMemorySink()`。
- Mock：`src/contracts/mocks/index.ts` —— `createMockServices()`（带调用记录）、`createMockJobContext()`（固定时钟、可取消）、`fixture*` 样例数据。

## 配置与依赖

- 运行/构建：Node v24.22.1（`E:\nodejs`）、TypeScript 7.0.2、`@types/node` 24.x（`devDependencies`，无运行期第三方依赖）。
- 编译配置：`tsconfig.json`（`noEmit` 类型检查，`strict` + `noUncheckedIndexedAccess`）、`tsconfig.build.json`（→ `dist/`）、`tsconfig.test.json`（→ `dist-test/`）。
- 命令：`npm run typecheck`、`npx tsc -p tsconfig.build.json`、`npm test`。
- 无密钥、无 Zotero 写入、无网络请求。

## 验证结果

| 命令 | 结果 |
| --- | --- |
| `npm run typecheck` | 通过（exit 0） |
| `npm test` | **760 tests / 760 pass / 0 fail**（Node v24.22.1，TypeScript 7.0.2；含 01 自身 92 项与批次 1–4 各模块） |
| `python build.py`（0.1.6 基线回归） | 生成的 XPI SHA256 与 `startup-verification.json` 记录的 `a5be72a8…` 一致 |

测试覆盖的失败与边界行为（`tests/core/`）：

- 状态：非终态判定、`partial` 必须带说明、未知状态字符串被拒。
- 错误：5xx/超时可重试，429/403 跳过来源，身份不匹配与取消不重试；消息里密钥被替换且 ≤300 字符。
- provenance：`2026` 这类年份串被拒，必须带时间的 ISO 8601。
- `ProviderResult`：`value`/`provenance` 只在 success/partial 存在，failed 必须带 error。
- 证据：非正页码、空章节名报错；超长 quote 截断到 2000。
- 身份：仅题名匹配不得自动写入；强标识符但置信度不足仍需复核。
- 队列：幂等键重复入队被拒；429 后同批次跳过该来源；取消排队与运行中任务；进度事件递增。
- 重试：退避序列 `[100, 200]`、上限封顶、等待中取消。
- 生命周期：拓扑顺序与逆序停止、循环依赖、缺依赖、启动失败回滚。
- 日志：敏感字段整值替换、消息密钥替换、级别过滤、子作用域。

## 已知限制与待集成事项

- **未接入 Zotero**：契约与核心为纯 TS，无 `Zotero.*` 调用；`types/zotero.d.ts` 已声明用到的 API（依据 10.0.6 源码核对），未声明的 API 使用前必须重新核对。
- **测试输出目录可并行**：`npx tsc -p tsconfig.test.json --outDir work/tsc/<模块>` 已验证可用（`work/` 已 gitignore），并行子 agent 不会争用 `dist-test/`。
- **写入与 AI 的强制隔离靠接口约定**：`StorageService` 是唯一声明写入的服务，`AiService.generateStructured` 是唯一声明 AI 出网的接口；静态越界导入检查留待 12（集成）。
- **无持久化实现**：存储迁移、导入导出、撤销只有契约与 mock，真实实现在 02。
- **0.1.2 快照来源**：已安装包被 0.1.6 覆盖，快照取自 `backups/paper-enricher-before-20261023-014640.xpi`，哈希与来源见 [legacy/0.1.2/SOURCE.md](../../legacy/0.1.2/SOURCE.md)。
- **根入口未改**：`src/main.js` 等 0.1.6 单体入口保持原样，`build.py` 仍按 0.1.6 构建；切换到模块化入口由 12 负责。

## 接口变更请求

暂无；公共文件不得由业务模块自行修改。业务模块需要的契约补充请写在本模块 HANDOFF 的“接口变更请求”，由本任务集中修订并提升 `CONTRACTS_VERSION`。

