# 兼容性与共存检查（0.3.5）

本文件是**静态检查 + 文档说明**，不是实机共存验证。按任务约束，本轮不安装全部插件、
不访问真实文库、不修改任何已安装插件。

## 1. 与本插件的接口面

| 面 | 0.3.5 的做法 | 冲突风险 |
| --- | --- | --- |
| 条目字段 | 只写 `abstractNote`（空值才写，非空需用户确认）、`extra` 的 `remark:` / `keywords:` 行、`tags` 的 `pe/` 命名空间；v0.3.67 起在「条目补全」里**只填空值**地写 `journalAbbreviation`（期刊简称，来自 Zotero 自带缩写表） | 低；见下文 Linter 一条 |
| 条目字段（只读拒绝） | 从不写 `libraryCatalog` / `callNumber`（storage 有 `FieldOwnershipError` 守卫） | 无 |
| 收藏夹 | 只读枚举（`getChildItems` / `getChildCollections`），写入只在用户确认“加入收藏夹”时发生 | 低 |
| 附件 | 不创建、不删除、不重命名附件；全文只读取本地 PDF 文本层 | 无 |
| Zotero 内部对象 | 只调用 `Zotero.Items/Libraries/Collections/Prefs/HTTP/File/DataDirectory/PDFWorker/Attachments` 的公开方法与属性；不 patch 原型、不接管 `ZoteroPane` | 低 |
| 菜单 | 在 `#zotero-itemmenu`、`#zotero-collectionmenu` 追加 `<menuitem>`；Agent 接入的单个条目放在 `#developer-menu`（工具 → 开发者）里，卸载时按 id 精确移除 | 低 |
| prefs | 只在 `extensions.zotero.paper-enricher.*` 下读写 | 无 |
| 数据库 | 不建表、不写 Zotero 表；业务记录在 `<数据目录>/paper-enricher/store.json` | 无 |
| 网络 | 只由各模块的注入 `HttpClient` 发起，`Zotero.HTTP` 统一超时/限速；默认无请求 | 无 |
| 本机端口 | Agent 接入只绑定 `127.0.0.1` 的**随机端口**（`port: 0`），端口写进 `agent-endpoint.json`；不占用 23119，也不用 8080 | 见 §2.5 |

## 2. 与四个插件的关系（静态判断）

### Ethereal Style（Style）
- 共享的只有 `extra` 的 `remark:` 行。
- 本项目按**行匹配**读写 `remark:`（`storage` 内 `findExtraLine()` 按 `键:` 匹配，不依赖行号）。
- 若 Style 也写 `remark:`：本插件只在用户确认时覆盖，并且写入前重新读取比对；
  当前值与本插件上次写入值不一致时返回 `conflict`，不覆盖。
- **读取方向完全共享**：列表「简记」列与 AI 总结窗口在没有本插件简记时，直接显示 Style
  写下的 `remark:` 行，并视为「已有简记」——批量生成按「只补空缺」跳过，不会覆盖它。
- 未验证：Style 是否会在自己写入时清空其它 `键: 值` 行。**需要人工确认一次**。

### Linter（zotero-format-metadata）
- Linter 会重排 / 规范化 `extra` 的顺序与空行。
- 本插件所有 extra 读写都是按行匹配，**不按位置**，因此重排本身不会破坏 `remark:` / `keywords:`。
- 风险点：Linter 若"整理"`remark:` 内容（例如合并多行、去掉前缀），本插件会把它当成
  用户修改，从而在下次写入时返回 `conflict`。这是保守行为（不覆盖用户数据），但会表现为
  "写不进去"。处理办法：在 Linter 设置里关闭对 `extra` 的重排，或接受冲突提示后人工确认。
- 本条为已知风险，**未实机验证**。

### Reference / Zotero IF
- 两者都可能写 `extra` 或条目字段（如影响因子、分区）。
- 本插件不写 IF/分区到条目字段：指标保存在自己的 `store.json`，UI 单独显示；
  不使用 `libraryCatalog` / `callNumber`，因此不会与它们的"字段借用"方案冲突。
- 若 Reference 写入 `extra` 的自定义键，本插件按行读写不会触碰这些键。

## 2.5 本机端口与 cookjohn/zotero-mcp 等多插件的共存

Agent 接入面（13）在 0.3.5 里由 12 接线，只监听回环与随机端口：

| 关注点 | 本插件的行为 | 与其它实现的区别 |
| --- | --- | --- |
| 端口选择 | `nsIServerSocket.init(0, loopbackOnly=true)`，由内核分配随机端口 | 不写死 8080，也不占用 Zotero 自身的 23119（Zotero 本地 API） |
| 端口发现 | 每次启动写 `<数据目录>/paper-enricher/agent-endpoint.json`，含 `service: "zotero-paper-enricher-agent"`、`port`、`url`、协议版本 | cookjohn/zotero-mcp 等固定端口方案不会写这个文件；客户端必须按 `service` 判别，不能只看端口 |
| 冲突处理 | 端口由内核分配，不会与其它插件冲突；发现文件在停止时删除 | 多个 MCP 桥接可同时运行，各自读自己的发现文件 |
| 安全边界 | 只回环；`Origin` 白名单默认空（拒绝一切浏览器来源）；必须配对凭据；Host 端口校验 | "来自 localhost" 不是授权，任何请求都要 Bearer 凭据 |
| 与 Zotero 23119 | 完全不使用该端口，也不调用 Zotero 本地 API | 23119 属于 Zotero 自身，本插件不占用也不修改 |
| 与 cookjohn/zotero-mcp 的 8080 | 不使用 8080；其它工具占用 8080 不影响本插件 | 客户端配置里两个服务可以并存，各有自己的 URL 与凭据 |

建议的客户端配置方式：读 `agent-endpoint.json` → 取 `url` 与 `service` → 用配对得到的凭据
放进 `Authorization` 头。**不要把端口写死**，Zotero 重启后端口会变。

## 3. 推荐开关组合（不是强制）

| 场景 | 建议 |
| --- | --- |
| 同时使用 Linter | 关闭 Linter 对 `extra` 的重排；本插件的 `pe/` 标签可保留 |
| 同时使用 Style | 保留 `remark:` 共享；不要在两处同时自动生成一句话概括 |
| 同时使用 Zotero IF / Reference | 本插件不写 IF/分区字段，二者可以共存；若二者也写 `extra`，注意不要占用 `keywords:` 键 |
| 只想要摘要补全 | 设置里只开 `abstract` 字段，关闭 fulltext/citations/metrics，减少请求 |

不自动卸载或关闭其它插件；以上只是文档建议。

## 4. 版本差异隔离

- Zotero 最低 10.0：`manifest.json` 已声明；`assertRuntimeCapabilities()` 在启动时检查
  `Items/Libraries/Collections/Prefs/HTTP/Item/getMainWindows`，缺失即抛出可读错误，
  不会半初始化。
- `getCreators()`、`addToCollection()`、`isPDFAttachment()`、`getAll()` 都做了能力探测：
  缺失时降级（作者为空 / 不加入收藏夹 / 按非 PDF 处理 / 全库扫描不可用）而不是崩溃。
- `Zotero.PDFWorker.getFullText` 对非 PDF 会抛错；适配器转成 `null`，由上层记为"无文本层 / 需 OCR"。
- `Zotero.Prefs` 是 `extensions.zotero.` 前缀分支（已核对 `xpcom/zotero.js`）；
  因此默认值写在 XPI 根目录 `prefs.js`，键名带完整 `extensions.zotero.` 前缀。

## 5. 未验证清单

- 真实 Zotero 10.0.6 上的安装、菜单外观、窗口打开与关闭；
- 与 Reference / Style / Zotero IF / Linter 的实机共存；
- `Services.logins` 是否可用（不可用时自动退化为文件凭据）；
- 群组文库（只读 / 可写）的真实权限行为（用 fake 文库验证了 `denied` 路径）；
- **Agent 端点的真实 socket 行为**：`nsIServerSocket` 绑定、`nsIScriptableInputStream`
  读取循环、发现文件写入/删除只在 fake 层验证，未在真实 Zotero 上开过端口；
- 与 cookjohn/zotero-mcp 或其它占用 8080 的桥接程序**同时运行**未实测（端口不冲突是设计保证，
  但未实机验证）。
