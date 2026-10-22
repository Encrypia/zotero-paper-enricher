# 多对话任务总览

每个文件可作为一个独立对话的任务入口。用户自行开启对话；本次只创建规划与目录骨架，没有实现或安装插件。

## 开始顺序

1. **先做 01**：恢复旧源码、工程初始化、冻结 contracts v1，提供 mock。完成这些前，其他对话只做自己目录内不依赖签名的准备。
2. **随后可同时开展**：02 存储、03 摘要、04 全文、05 引文、06 指标、07 AI、11 UI。使用 mock 消除实现等待，真实联调仍须等依赖就绪。
3. **有接口后开展**：08 简记、09 关键词；10 推荐在图、索引契约可用后开展。
4. **最后做 12**：集中组装、兼容检查、隔离文库验证和打包。

## 模块与文件归属

| 任务 | 对话主要修改目录 |
| --- | --- |
| [01-foundation：基础架构与公共契约](01-foundation.md) | src/core、src/contracts、types、tests/core；初始工程配置及根目录入口仅本任务建立 |
| [02-storage：身份匹配、持久化与统一写入](02-storage.md) | src/modules/storage、tests/modules/storage |
| [03-abstract：原文摘要补全](03-abstract.md) | src/modules/abstract、tests/modules/abstract |
| [04-fulltext：全文查找与附件管理](04-fulltext.md) | src/modules/fulltext、tests/modules/fulltext |
| [05-citations：引用与被引网络](05-citations.md) | src/modules/citations、tests/modules/citations |
| [06-metrics：期刊影响因子与分区](06-metrics.md) | src/modules/metrics、tests/modules/metrics |
| [07-ai：AI API 接口与生成任务](07-ai.md) | src/modules/ai、tests/modules/ai |
| [08-notes：AI 简记与证据定位](08-notes.md) | src/modules/notes、tests/modules/notes |
| [09-keywords：关键词与 AI 检索索引](09-keywords.md) | src/modules/keywords、tests/modules/keywords |
| [10-recommendations：引文网络下一篇推荐](10-recommendations.md) | src/modules/recommendations、tests/modules/recommendations |
| [11-ui：统一界面与模块编排](11-ui.md) | src/ui、tests/ui |
| [12-integration：集成、兼容性与发布](12-integration.md) | src/app、tests/integration、scripts、docs/release；基础完成后接管根入口及构建配置 |

01 和 12 的根文件写入权需交接，不能同时操作。业务任务可以更新自己的任务清单与 HANDOFF，不修改本总览的公共安排。

## 新对话启动用语

> 请在当前项目执行 todolist/XX-模块.md。先阅读 AGENTS.md 和 docs/ARCHITECTURE.md。只修改任务授权目录和自己的任务清单，使用已冻结的公共契约，不改其他模块。遇到公共接口缺失，把请求写入本模块 HANDOFF.md；完成模块内可独立完成的部分，记录测试与限制，不替其他模块实现。不要安装到真实 Zotero，也不要操作真实文库。

将 XX-模块.md 换成表中实际文件名。01 与 12 使用各自任务说明中的根文件权限。

## 交付标准

- [ ] 模块内代码、相关测试及配置样例已交付，不含密钥。
- [ ] 测试结果真实记录，mock 验证和真实外部接口验证明确区分。
- [ ] HANDOFF.md 写明导出接口、契约版本、配置、失败状态及待集成事项。
- [ ] 任务单只勾选真正完成项，未实现部分及外部限制保留说明。
- [ ] 不承诺数据源之外的“全文全覆盖”“完整被引”或模型无误。

