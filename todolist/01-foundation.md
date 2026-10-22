# 01-foundation — 基础架构与公共契约

状态：待开始。此清单是开发任务，不代表功能已实现。

## 文件归属

允许修改：src/core、src/contracts、types、tests/core；初始工程配置及根目录入口仅本任务建立，以及本任务清单和 src/core/HANDOFF.md。

禁止改动兄弟模块及其他任务清单；公共接口缺失通过 HANDOFF 请求协调。初始目录为空，不能假定已有可运行工程。

## 前置依赖

无；必须先完成公共契约，再启动业务模块。

## To-do

- [ ] 只读提取本机 paper-enricher@local.research.xpi 0.1.2，记录来源、版本和摘要哈希；保留原始快照于 legacy/0.1.2，不改动已安装插件或文库。若安装包不存在，明确记录阻塞，不伪造源码。
- [ ] 检查现有代码后建立 TypeScript 工程，目标首先为本机 Zotero 10.0.6；将旧插件能力迁入模块体系，旧代码只作参考，不让多个入口同时运行。
- [ ] 定义共享 contracts：WorkIdentity、Evidence、Provenance、Job、ProviderResult、AbstractResult、FulltextResult、CitationEdge、JournalMetric、AiNote、KeywordIndex、Recommendation。字段含义、可空值、错误和版本必须写文档。
- [ ] 统一结果状态：not_requested、running、success、partial、not_found、failed、cancelled；数值缺失为 null，真实零值为 0。保存 fetchedAt、provider、sourceUrl、schemaVersion。
- [ ] 建立模块注册、依赖注入、事件总线和生命周期；业务模块不得通过其他模块内部文件或 Zotero 全局对象互相耦合。
- [ ] 建立任务队列、按服务商限速、退避重试、取消、幂等任务键、进度和脱敏日志；区分可重试错误与身份不匹配。
- [ ] 规定 Zotero 写入必须经过 storage 模块；AI 网络请求通过 ai 模块。提供各模块 mock 接口，使模块无需真实服务即可开发。
- [ ] 完成 contracts v1 并在 README 标记冻结版本；随后公共接口变更由本任务集中处理，不由业务模块直接修改。
- [ ] 添加针对失败和边界行为的测试，记录实际执行命令及结果；不以只匹配实现的测试充数。
- [ ] 完成 HANDOFF.md，列明接口、契约版本、配置、测试、限制与待集成事项。

## 验收

契约类型检查通过；生命周期、任务取消与重试有有意义的测试；旧版本源码可追溯；不触发真实文库写入或自动安装。

## 交接记录

- 公共契约版本：待填写
- 实际修改范围：待填写
- 已执行验证：待填写
- 未解决事项：待填写

