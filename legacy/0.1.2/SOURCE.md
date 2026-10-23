# legacy/0.1.2 来源记录

本目录是 0.1.2 插件的只读源码快照，供迁移参考；旧代码不作为运行入口。

| 项目 | 值 |
| --- | --- |
| 版本 | 0.1.2（`manifest.json` 内 `version`） |
| 插件 ID | `paper-enricher@local.research` |
| 提取来源 | `backups/paper-enricher-before-20261023-014640.xpi`（升级到 0.1.3 前的自动备份） |
| 包 SHA256 | `4aab8572d52cf96a8b922d34fef96d2dc99db1a559ead0fe83c3593329687d41` |
| 包大小 | 10,140 字节 |
| 提取时间 | 2026-10-23 |
| 提取方式 | 只读解包（`zipfile.extractall`），未执行包内代码 |

## 注意事项

- 已安装位置 `…/Profiles/yx187mdu.default/extensions/paper-enricher@local.research.xpi` 当前已是 **0.1.6**（SHA256 `a5be72a8…`），0.1.2 原始安装包已被覆盖，因此本快照不是从“已安装插件”取得。
- Git 历史只有一次 0.1.0 提交，无法取得 0.1.2 源码树，故以备份包为唯一可追溯来源。
- 本目录含旧实现细节（如 `content/ui.xhtml` 界面），仅供比对；迁移到新架构时不得直接复制入口逻辑。

## 文件清单

| 文件 | 字节 | 说明 |
| --- | ---: | --- |
| `manifest.json` | 739 | 0.1.2 清单 |
| `bootstrap.js` | 1,058 | 启动/关闭 |
| `core.js` | 2,604 | DOI 规范化、摘要清洗、错误分类 |
| `main.js` | 12,726 | 菜单、选择、Crossref/Europe PMC/出版社/DOI 翻译器/本地 PDF |
| `content/ui.js` | 3,679 | 对话框逻辑 |
| `content/ui.xhtml` | 2,802 | 对话框界面 |
