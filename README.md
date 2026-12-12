# Zotero Paper Enricher（论文摘要与全文补全）

> **个人项目声明 · Personal project notice（请先读）**
>
> 这是作者**个人自用**的 Zotero 插件，按“自己够用”的标准维护，**不是**一个提供支持的公共项目：
>
> - **不保证及时处理他人的 issue / pull request**，可能长期不回复、不合并、不解释；
> - **不承诺**接口、数据格式、界面文案或行为向后兼容；升级前请自行备份 Zotero 资料库；
> - 代码按现状提供（AS IS），使用风险自负；需要稳定支持请 fork 后自行维护。
>
> 仓库转为公开只是为了能使用 GitHub Releases / Pages 提供自动更新，方便自己换机器安装；
> 不代表接受需求排期或维护承诺。

功能概览：预览并批量补齐条目摘要、引用与被引、期刊指标、AI 简记、关键词，并支持「查找全文（外部浏览器）」
与引文网络推荐。

## 安装

1. 打开 [Releases](https://github.com/Encrypia/zotero-paper-enricher/releases/latest)，下载最新的
   `paper-enricher-<version>.xpi`；
2. Zotero →「工具 → 插件」→ 齿轮 →「从文件安装插件」，选择该 XPI；
3. 重启 Zotero。

手动替换 XPI 时若插件未生效，可删除 profile 下的 `addonStartup.json.lz4` 缓存后重启。

## 自动更新

插件清单里的 `update_url` 指向：

```text
https://encrypia.github.io/zotero-paper-enricher/updates.json
```

每次发版，`scripts/publish-release.mjs` 会：

- 创建 GitHub Release 并上传 XPI；
- 更新仓库根目录的 `updates.json`（版本、下载地址、SHA256、Zotero 兼容范围；保留最近 20 个版本）；
- 提交并推送该清单；GitHub Pages 在一分钟左右重新发布后，Zotero 的「检查更新」即可看到新版本。

## 目录

- 结构与接口边界：[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)
- 安装/迁移说明：[docs/release/INSTALL.md](docs/release/INSTALL.md)
- 兼容性：[docs/release/COMPATIBILITY.md](docs/release/COMPATIBILITY.md)
- 每次版本改动：[docs/release/](docs/release/)

## 开发

```text
npm run typecheck        # tsc 类型检查
npm test                 # 单元/集成测试（node --test）
python build.py          # 生成 release/paper-enricher-<version>.xpi
node scripts/check-imports.mjs   # 导入边界检查
```

版本号只改 `package.json` 与 `src/manifest.json`；发版流程见 `scripts/publish-release.mjs`。
