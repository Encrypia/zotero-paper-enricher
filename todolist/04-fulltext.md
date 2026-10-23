# 04-fulltext — 全文查找与附件管理

状态：模块内实现与离线测试已完成；真实绑定与附件落库待集成。此清单是开发任务，不代表功能已全部实现。

## 文件归属

允许修改：src/modules/fulltext、tests/modules/fulltext，以及本任务清单和 src/modules/fulltext/HANDOFF.md。

禁止改动兄弟模块及其他任务清单；公共接口缺失通过 HANDOFF 请求协调。初始目录为空，不能假定已有可运行工程。

## 前置依赖

01 契约；02 可用 mock。

## To-do

- [x] 迁移 0.1.2 对 Zotero DOI、URL、OA resolver 的调用，隔离版本相关 API 到本目录适配器。
- [x] 优先检查可用本地附件，区分附件记录存在、文件丢失、非 PDF 和真正可读文件。
- [x] 保留后续额外来源的 provider 接口；只获取可访问全文，权限受限时返回明确结果。
- [x] 验证下载内容类型和实际文件，避免 HTML 登录页被误认为 PDF；记录来源、版本和文件校验信息。
- [ ] 通过 storage 管理附件落库；定义下载暂存、失败清理、取消和重复下载去重。
  - 已完成：取消（`JobContext.signal`）、单轮并发去重（`itemKey|provider|urlHash`）、`addFileFromURLs` 默认关闭。
  - 未完成：附件落库 / 暂存 / 失败清理。`StorageService` 没有附件写入方法（契约缺口，见 HANDOFF 请求 2），本模块只返回候选，不建附件。
- [x] 为 AI 提供带页码/章节位置的文本抽取接口；扫描件标记需要 OCR，OCR 可作为后续扩展，首版不得伪称已实现。
  - 页码策略：`locator.kind='fragment'`、`page=null`，用 `charStart/charEnd` 与章节标题定位；不伪造页码。
- [x] 添加针对失败和边界行为的测试，记录实际执行命令及结果；不以只匹配实现的测试充数。
- [x] 完成 HANDOFF.md，列明接口、契约版本、配置、测试、限制与待集成事项。

## 验收

已有有效 PDF 不重复下载；失效附件、HTML 响应、超时取消、非 PDF 全文得到正确状态；明确外部登录与机构访问边界。

## 交接记录

- 公共契约版本：`src/contracts` v1.1.0（只读，未修改）
- 实际修改范围：`src/modules/fulltext/**`（errors、gateway、fetcher、pdf-validation、local-attachments、text-location、providers、service、fakes、index、HANDOFF）、`tests/modules/fulltext/**`、本任务清单
- 已执行验证：
  - `npx tsc -p tsconfig.json`：本模块 0 错误（同仓 abstract/ai/metrics 仍有其自身错误，非本模块引入）
  - `npx tsc -p tsconfig.test.json --outDir work/tsc/m04`：本模块 0 错误
  - `node --test "work/tsc/m04/tests/modules/fulltext/*.test.js"`：43 tests / 7 suites / 43 pass / 0 fail
  - 全部为 Fake 适配器离线验证；未联网、未操作 Zotero 或真实文库
- 未解决事项：真实 `FulltextGateway` / `FileFetcher` 绑定、附件落库与失败清理（依赖 02 与 12）；自定义来源持久化与凭据解析接口待基础任务补契约；见 HANDOFF「接口变更请求」

