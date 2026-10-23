# 安装与回退（0.2.0）

本文件只描述构建与安装步骤。**安装必须由用户明确发起**；构建、打包与测试都不等于授权安装到真实 Zotero。

## 1. 产物

| 项 | 值 |
| --- | --- |
| 包名 | `paper-enricher-0.2.0.xpi`（仓库根目录） |
| 插件 ID | `paper-enricher@local.research`（与 0.1.6 相同，可原地升级） |
| 支持版本 | `strict_min_version=10.0`、`strict_max_version=10.*`（Zotero 10.0.6 / BuildID 20261007 核对） |
| XPI 条目 | 12 个：`manifest.json`、`bootstrap.js`、`prefs.js`、`content/app.js`、四个 `content/*-window.js`、四个 `content/*.xhtml` |
| 运行入口 | 仅 `content/app.js`（esbuild 单文件 IIFE，`var PaperEnricherRuntime`） |

## 2. 构建与打包（不安装）

```powershell
$env:PATH="E:\nodejs;$env:PATH"
$env:HTTP_PROXY=""; $env:HTTPS_PROXY=""

npm ci                     # 或 npm install（需要 esbuild 0.28.x，见 package.json）
npx tsc -p tsconfig.json   # 类型检查，必须 exit 0
npm test                   # 单元 + 集成测试
node scripts/check-imports.mjs
node scripts/build.mjs     # esbuild → dist/
python build.py            # 先 build 再打包，并自检 ZIP；也可 --skip-build 复用 dist/
```

`build.py` 会打印 XPI 路径与 SHA256，并断言：

- `zipfile.testzip()` 无损坏条目；
- 必需条目齐全（12 个）；
- 不含 `node_modules`、`.md`、`.gitkeep`、`.map`；
- 固定的时间戳（1980-01-01）、排序与权限位 → **同一输入两次打包哈希一致**。

## 3. 哈希

| 版本 | 文件 | SHA256 |
| --- | --- | --- |
| 0.2.0 | `paper-enricher-0.2.0.xpi` | `9eeaca9fb9046c7ce5fb75a1d8294953754a03cc5c42fa1f507297e4219748f6` |
| 0.1.6（回退用） | `paper-enricher-0.1.6.xpi` | `a5be72a8a3512fe8bda8a5a9fa273adf418f4312c4e14151b1437d0d8d6efb40` |

哈希随源码变化；重新构建后请以 `python build.py` 的输出为准，并更新本表。
校验方式：`Get-FileHash paper-enricher-0.2.0.xpi -Algorithm SHA256`。

## 4. 安装（由用户执行）

Zotero 10 的手动安装路径：

1. Zotero → 工具 → 插件；
2. 右上角齿轮 → “Install Add-on From File…”；
3. 选择 `paper-enricher-0.2.0.xpi`；
4. 重启 Zotero；
5. 打开 工具 → 论文补全设置…，确认配置窗口能打开。

安装后自检：

- 文献列表右键应出现三项：补全摘要/全文/引用与期刊指标、生成 AI 简记与关键词、推荐相关文献；
- 收藏夹右键应出现同样三项；
- 工具菜单应出现“论文补全设置…”；
- 帮助 → 调试输出日志（Debug Output）里应出现 `[paper-enricher] 已启动 0.2.0（模块 11 个）`。

## 5. 数据位置与迁移

| 数据 | 位置 | 说明 |
| --- | --- | --- |
| 模块设置、界面偏好、推荐状态 | prefs `extensions.zotero.paper-enricher.*` | 默认值在 XPI 的 `prefs.js`；密钥不在这里 |
| 插件业务记录（摘要记录、指标、引文图、AI 简记、撤销/历史） | `<Zotero 数据目录>/paper-enricher/store.json` | 与 Zotero 数据库分离，不随 Zotero 同步；写入前保留 `store.json.bak` |
| AI 凭据 | 系统凭据库（`Services.logins`，可用时）；否则 `<Zotero 数据目录>/paper-enricher/credentials.json` | prefs 只保存 `credentialId` 引用；导出功能不读该文件 |
| 0.1.6 运行日志 | `<Zotero 数据目录>/paper-enricher/run-*.json` | **只读保留**，0.2.0 不读取、不导入为新版历史 |

0.1.6 的条目字段（如已写入的 `abstractNote`）保持原样：0.2.0 只在字段为空时写入，
已有内容需用户在窗口里显式确认才会覆盖。

## 6. 回退到 0.1.6

1. 工具 → 插件 → 选中“论文摘要与全文补全” → 移除（0.2.0）；
2. 重启 Zotero；
3. “Install Add-on From File…” 选择仓库里的 `paper-enricher-0.1.6.xpi`；
4. 重启 Zotero。

回退时的注意点：

- 插件 ID 相同，Zotero 会视为同一插件的降级安装；若界面按钮置灰，先移除再安装。
- 0.1.6 不认识 `paper-enricher/store.json` 与 `credentials.json`，**不要删除它们**：
  再次升级到 0.2.0 时仍会复用；如需彻底清理，请先备份再删除。
- 0.1.6 不认识 `extensions.zotero.paper-enricher.*` 这些 prefs；它们会被忽略，
  再次升级后仍然生效。
- 0.1.6 的入口是 `bootstrap.js + core.js + main.js + content/ui.xhtml`；这些文件仍保留在
  `src/` 中，但 0.2.0 的 `bootstrap.js` **不再加载它们**。要回到旧入口，必须安装 0.1.6 的 XPI，
  而不是替换 0.2.0 包里的文件。

## 7. 已知限制（详见 `docs/release/COMPATIBILITY.md` 与 `src/app/HANDOFF.md`）

- 未在真实 Zotero 中安装验证（本轮只做静态核对 + fake 运行时测试）；
- 与其它插件（Reference、Style、Zotero IF、Linter）只做静态检查，未实机共存；
- 引文来源端点注释中的路径需在联网窗口复核后才能放行真实请求；
- DOI 翻译器、附件写入、关键词词库持久化尚未接线，相关能力按契约降级。
