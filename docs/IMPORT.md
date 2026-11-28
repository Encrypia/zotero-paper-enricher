# 外部批量导入到指定收藏夹（Zotero Connector 协议）

## 结论：`saveItems` 不能指定收藏夹

Zotero 10 的 `/connector/saveItems` 处理逻辑（`omni.ja` → `server_connector.js`）：

- 它调用 `Zotero.Server.Connector.getSaveTarget()` 取**当前 Zotero 界面选中的那一行**，
  请求体里的 `target` 不会被读取；
- 条目保存后返回 `201`，**只代表条目创建/复用成功**，不代表放进了某个收藏夹；
- 能改目标的是下一步 `/connector/updateSession`，文档注释写明
  `target - A treeViewID (L1, C23, etc.)`，即 `C + collectionID`。

所以「批量导入到指定收藏夹」必须是**两步**：

```
POST http://127.0.0.1:23119/connector/saveItems
{ "sessionID": "...", "uri": "...", "items": [ { "itemType": "journalArticle", ... } ] }
→ 201

POST http://127.0.0.1:23119/connector/updateSession
{ "sessionID": "...", "target": "C80" }
→ 200
```

`C80` = collectionID 80 的收藏夹；`L1` = 文库根。两个请求必须用**同一个 sessionID**。

## 现成脚本

```powershell
# items.json：{ "items": [ ... ], "uri": "https://example.org/page" }
node scripts/connector-import.mjs --items items.json --target C80 --dry-run   # 只打印两次请求
node scripts/connector-import.mjs --items items.json --target C80             # 真正导入
```

脚本行为：

- 只连 `127.0.0.1:23119`，不访问外部网络；
- 校验 `target` 必须是 `C\d+` / `L\d+`，条目必须有 `itemType`；
- `saveItems` 非 201 直接失败，不继续；
- `updateSession` 非 200 时明确报错“条目已创建，但未进入目标”，便于人工补救；
- `--dry-run` 输出完整两次请求体，便于先核对。

## 已知限制

- 连接器按 DOI/ISBN/PMID 等标准标识符去重；**缺 DOI 的条目重复推送可能新建重复条目**。
- `saveItems` 建完条目后，如果 `updateSession` 失败，条目会留在当前界面选中的位置（通常是上次选中的收藏夹或文库根），需要手动移动或重新走一次 updateSession（session 仍在有效期内）。
- 已经建好但没归档的条目，不能靠协议“补 target”（旧 session 已失效）；需要：
  1) 在 Zotero 里手动拖入目标收藏夹；或
  2) 用插件 AI 端口的 `add_to_collection`（按 item 引用，不新建条目，需先配对）。

## 验证

`tests/tools/connector-import.test.mjs`：5 项（target 校验、请求体、两步顺序、saveItems 失败短路、updateSession 失败提示）。

## 关键细节：items[].id 必须唯一

连接器会话用 `data.items[index].id` 作为每条的唯一键（`Session.addItem`）。缺 `id` 时所有条目写在同一个 key 上，**会话里只剩最后一条**，随后 `updateSession` 只移动最后一条，其余留在初始目标（通常是上次选中的收藏夹）。

脚本已自动补齐 `id = 1..n` 并校验重复；手工发请求时必须自己带唯一 `id`。

## 实测（2026-11-28）

- 7 条先移入回收站，再用本脚本 `--target C80` 重新导入：`saveItems 201` + `updateSession 200`；
- 只读数据库核对：7 条全部在 collectionID 80（第2章），每条只属于该收藏夹，无残留、无重复；
- 本地 API 仅为清理临时开启，测试后已恢复默认关闭。
