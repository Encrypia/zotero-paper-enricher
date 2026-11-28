#!/usr/bin/env node
/**
 * 通过 Zotero Connector 协议，批量把条目导入指定收藏夹。
 *
 * 背景：Zotero 10 的 `/connector/saveItems` 不使用请求里的 target，它按「Zotero 界面
 * 当前选中的那一行」保存；能指定目标的是随后的 `/connector/updateSession`，target 用
 * treeViewID（`C80` = collectionID 80，`L1` = 文库根）。
 *
 * 所以正确顺序是：
 *   1) POST /connector/saveItems        （sessionID + items，返回 201）
 *   2) POST /connector/updateSession    （sessionID + target=C80，返回 200）
 *
 * 用法：
 *   node scripts/connector-import.mjs --items items.json --target C80
 *   node scripts/connector-import.mjs --items items.json --target C80 --dry-run
 *   node scripts/connector-import.mjs --items items.json --target C80 --port 23119
 *
 * items.json 形如：
 *   { "items": [ { "itemType": "journalArticle", "title": "...", "DOI": "..." }, ... ],
 *     "uri": "https://example.org/referrer" }
 */
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import process from 'node:process';

export const DEFAULT_PORT = 23119;
const TARGET_RE = /^[LC]\d+$/;

/** 只允许本机 Connector 地址，避免把条目推到外部服务。 */
export function connectorBase(port = DEFAULT_PORT) {
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error(`端口不合法：${port}`);
  return `http://127.0.0.1:${port}`;
}

export function validateTarget(target) {
  if (typeof target !== 'string' || !TARGET_RE.test(target)) {
    throw new Error(`target 必须是 treeViewID（如 C80 表示 collectionID 80，L1 表示文库根），收到：${target}`);
  }
  return target;
}

export function parseItemsFile(raw) {
  const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
  const items = Array.isArray(parsed) ? parsed : parsed?.items;
  if (!Array.isArray(items) || !items.length) throw new Error('items.json 里没有条目');
  for (const [index, item] of items.entries()) {
    if (!item || typeof item !== 'object') throw new Error(`第 ${index + 1} 条不是对象`);
    if (!item.itemType) throw new Error(`第 ${index + 1} 条缺少 itemType（Connector 需要标准条目类型）`);
  }
  return { items, uri: (Array.isArray(parsed) ? null : parsed?.uri) ?? null };
}

/** 生成 saveItems → updateSession 的两次请求体，便于测试与 dry-run。 */
export function buildRequests({ items, uri, target, sessionID = randomUUID(), tags = null, note = null }) {
  validateTarget(target);
  // Connector 会话用 items[].id 作为每条的唯一键；缺 id 会互相覆盖，导致 updateSession 只移动最后一条。
  const seen = new Set();
  const withIds = items.map((item, index) => {
    const id = Number.isInteger(item?.id) && item.id > 0 ? item.id : index + 1;
    if (seen.has(id)) throw new Error(`items[].id 重复：${id}`);
    seen.add(id);
    return { ...item, id };
  });
  const saveBody = { sessionID, items: withIds, ...(uri ? { uri } : {}) };
  const updateBody = { sessionID, target, ...(tags ? { tags } : {}), ...(note ? { note } : {}) };
  return { sessionID, saveBody, updateBody };
}

async function postJson(fetchImpl, url, body) {
  const response = await fetchImpl(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const text = await response.text().catch(() => '');
  return { status: response.status, text };
}

/**
 * 两步导入。saveItems 建条目/复用已有条目，updateSession 把它们放进目标收藏夹。
 * 返回实际 HTTP 状态，调用方据此判断是否 201 + 200。
 */
export async function importToCollection(options) {
  const { items, uri, target, port = DEFAULT_PORT, tags = null, note = null, fetchImpl = fetch, sessionID } = options;
  const { saveBody, updateBody } = buildRequests({ items, uri, target, sessionID, tags, note });
  const base = connectorBase(port);

  const saved = await postJson(fetchImpl, `${base}/connector/saveItems`, saveBody);
  if (saved.status !== 201) {
    throw new Error(`saveItems 失败：HTTP ${saved.status} ${saved.text.slice(0, 200)}`);
  }
  const updated = await postJson(fetchImpl, `${base}/connector/updateSession`, updateBody);
  if (updated.status !== 200) {
    throw new Error(`updateSession 失败：HTTP ${updated.status} ${updated.text.slice(0, 200)}（条目已创建，但未进入 ${target}）`);
  }
  return { sessionID: updateBody.sessionID, saved: saved.status, updated: updated.status, target, count: items.length };
}

function parseArgs(argv) {
  const args = { port: DEFAULT_PORT, dryRun: false };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--items') args.items = argv[++index];
    else if (arg === '--target') args.target = argv[++index];
    else if (arg === '--port') args.port = Number(argv[++index]);
    else if (arg === '--uri') args.uri = argv[++index];
    else if (arg === '--tags') args.tags = argv[++index];
    else if (arg === '--note') args.note = argv[++index];
    else if (arg === '--dry-run') args.dryRun = true;
  }
  return args;
}

const isMain = process.argv[1] && import.meta.url === new URL(`file://${process.argv[1].replace(/\\/g, '/')}`).href;
if (isMain) {
  try {
    const args = parseArgs(process.argv.slice(2));
    if (!args.items) throw new Error('缺少 --items <items.json>');
    const parsed = parseItemsFile(await readFile(args.items, 'utf8'));
    const target = validateTarget(args.target ?? '');
    const requests = buildRequests({ ...parsed, uri: args.uri ?? parsed.uri, target, tags: args.tags, note: args.note });
    if (args.dryRun) {
      console.log(JSON.stringify({ dryRun: true, target, count: parsed.items.length, requests }, null, 2));
    } else {
      const result = await importToCollection({ ...parsed, target, port: args.port, tags: args.tags, note: args.note });
      console.log(JSON.stringify(result, null, 2));
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
