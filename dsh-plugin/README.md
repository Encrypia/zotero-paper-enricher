# dsh-zotero-paper-enricher（DSH 插件）

把 Zotero 的「论文摘要与全文补全」插件接成 DeepSeek Harness 工具：读文献与插件附加信息，用引文网络发现相关文献，并把选中的文献加入收藏夹。

## 它做什么 / 不做什么

| 做 | 不做 |
| --- | --- |
| 自动发现本机 MCP 端点（读 `agent-endpoint.json`，不写死端口） | 不解析 PDF、不抓取元数据、不算推荐排序 |
| 自动取配对凭据（prefs 配对记录 + 插件凭据存储，逐个让端点鉴权） | 不把凭据写进日志、返回值或仓库 |
| 把 8 个工具转成 MCP 调用并渲染成可读结论 | 不绕过 Zotero 插件的审计与权限 |

数据与业务全部在 Zotero 插件里；本插件只做调用与呈现。因此**必须安装 Zotero 插件 0.5.0+**（新增了条目详情、收藏夹、引文网络、推荐与加入收藏夹 5 个工具）。

## 工具

| 工具 | 作用 |
| --- | --- |
| `zotero_connect` | 连接诊断：端点、插件版本、协议/契约版本、就绪状态、权限、可用工具 |
| `zotero_search_items` | 按题名/DOI/收藏夹检索，拿 `itemKey` |
| `zotero_item_details` | Zotero 原始字段 + 插件附加信息（简记、关键词、机构、IF/分区/Top、引文计数） |
| `zotero_collections` | 列出收藏夹与成员数，拿 `collectionKey` |
| `zotero_citation_network` | 读已保存的参考文献/被引网络（计数 + DOI 邻居，分页） |
| `zotero_recommend_items` | 以收藏夹或种子文献找相关文献（带理由事实） |
| `zotero_add_to_collection` | 写入：加入收藏夹（已有条目只加成员关系，未入库的按 DOI 新建） |

推荐 → 加入收藏夹的典型流程：`zotero_search_items` 或 `zotero_collections` 拿键 → `zotero_recommend_items` 拿候选 → 用户确认 → `zotero_add_to_collection` 逐条写入。

## 安装与首次连接（不需要手填识别码）

```powershell
cd $env:USERPROFILE\.dsh\profiles\desktop
pnpm add "file:E:\data\Zotero-paper-enricher\dsh-plugin"
```

再把 `dsh-zotero-paper-enricher` 加进 profile `package.json` 的 `dsh.profile.bundles`，重启 DSH。

**首次调用任意 `zotero_*` 工具时会自动配对**：

1. 插件读 `agent-endpoint.json` 找到本机端口；
2. 没有可用凭据时向端点 `POST /pair` 申请；
3. **Zotero 里弹出确认框**，显示请求方名称与来源地址，你点「允许」；
4. 凭据只返回一次，插件保存到 `<DSH_HOME>/storages/zotero-paper-enricher/token.json`（权限 0600），之后不再弹框。

想在 Zotero 里**免确认自动放行**：设置 → 论文补全 → Agent 接入 → 打开「本机程序自助接入时不再弹框确认」。默认关闭；打开后任何本机程序都能自行接入，请只在你信任本机环境时使用。凭据可随时在「AI 接入」窗口撤销。

同一个来源 60 秒内只弹一次确认框，避免被反复骚扰；`POST /pair` 还按来源地址限流。

## 手动指定（可选）

**默认零配置**：插件自己读 Zotero 的发现文件与配对记录，多客户端时优先用**有写权限、最近配对**的那个。装好插件 + Zotero 已配对即可用。

只有自动发现失败（Zotero 装在非常规目录、或想固定某个客户端）时才需要配置。配置写在 profile 的 `cordis.patch.yml`，**像 `dsh-opencode-go` 的 `apiKeyEnv` 一样只引用环境变量名，不把密钥写进配置**：

```yaml
- id: dsh-zotero-paper-enricher
  name: dsh-zotero-paper-enricher
  config:
    tokenEnv: DSH_ZOTERO_TOKEN   # 只写变量名；密钥放你自己的环境变量里
    # 可选：
    # url: http://127.0.0.1:61592/mcp
    # dataDirectory: E:\Zotero
    # profileDirectory: C:\Users\你\AppData\Roaming\Zotero\Zotero\Profiles\xxxx.default
```

然后在系统里设置该环境变量（Windows 用户级，设置后需重启 DSH）：

```powershell
setx DSH_ZOTERO_TOKEN "peagent1.<clientId>.<secret>"
```

| 环境变量 | 说明 |
| --- | --- |
| `DSH_ZOTERO_TOKEN` | `peagent1.<clientId>.<secret>`；给了就优先使用 |
| `DSH_ZOTERO_URL` | 覆盖端点地址（默认从发现文件读） |
| `DSH_ZOTERO_DATA` | Zotero 数据目录（默认探测 `~/Zotero` 与各盘符 `X:\Zotero`） |
| `DSH_ZOTERO_PROFILE` | Zotero 配置目录（默认扫 `%APPDATA%\Zotero\Zotero\Profiles`） |

## 边界与已知限制

- 只与本机回环地址通信；端点不是回环地址时拒绝使用。
- 写入需要客户端具备 `write_collection` 权限；旧配对客户端没有该权限时，`zotero_connect` 会明确提示重新配对。
- `prefs.js` 里的配对记录只在 Zotero 写偏好时落盘；插件会再用凭据存储兜底，但仍以端点鉴权结果为准。
- 引文网络只读**已保存**的图；未缓存时返回 `not_found`，不会替用户发起抓取。

## 测试

```powershell
cd dsh-plugin
node --test test/*.test.mjs
```

覆盖：prefs 双层 JSON 解析、客户端挑选、凭据格式、SSE/JSON 响应解析、结果信封归一、条目键解析与参数夹取。
