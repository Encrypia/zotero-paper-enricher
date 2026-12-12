/**
 * Zotero 插件自动更新清单（Firefox updates.json 格式）的纯函数工具。
 *
 * 供 `scripts/publish-release.mjs` 在每次发版后自动把新版本写入仓库根目录的
 * `updates.json`；清单由插件的 `applications.zotero.update_url` 指向。
 *
 * 只做 JSON 结构维护，不访问网络、不读写文件，便于单元测试。
 */

const HASH_PREFIX = 'sha256:';

/** 比较两个点分数字版本（忽略预发布后缀），返回 -1/0/1。 */
export function compareVersions(left, right) {
  const split = (value) =>
    String(value)
      .split(/[.+-]/)
      .slice(0, 3)
      .map((part) => {
        const number = Number.parseInt(part, 10);
        return Number.isFinite(number) ? number : 0;
      });
  const a = split(left);
  const b = split(right);
  for (let index = 0; index < 3; index += 1) {
    const diff = (a[index] ?? 0) - (b[index] ?? 0);
    if (diff !== 0) return diff < 0 ? -1 : 1;
  }
  return 0;
}

/** 构造一条 update 记录；hash 传入的是十六进制 SHA256。 */
export function createUpdateEntry({ version, updateLink, sha256, strictMinVersion, strictMaxVersion }) {
  if (!version || !updateLink || !sha256) throw new Error('update entry requires version/updateLink/sha256');
  return {
    version,
    update_link: updateLink,
    update_hash: HASH_PREFIX + String(sha256).replace(/^sha256:/i, '').toLowerCase(),
    applications: {
      zotero: {
        strict_min_version: strictMinVersion,
        strict_max_version: strictMaxVersion,
      },
    },
  };
}

/**
 * 把一条更新合并进清单：
 * - 同一 addon 保留历史版本（默认最多 20 条）；
 * - 相同 version 覆盖旧记录（比如重新上传了同一版本）；
 * - 按版本号升序排列，Zotero 会自行挑选最高兼容版本。
 */
export function mergeUpdatesManifest(existing, addonId, entry, options = {}) {
  if (!addonId) throw new Error('addonId is required');
  const limit = Math.max(1, Math.trunc(options.limit ?? 20));
  const base =
    existing && typeof existing === 'object' && !Array.isArray(existing) ? JSON.parse(JSON.stringify(existing)) : {};
  if (!base.addons || typeof base.addons !== 'object' || Array.isArray(base.addons)) base.addons = {};
  const addon = base.addons[addonId] && typeof base.addons[addonId] === 'object' ? base.addons[addonId] : {};
  const previous = Array.isArray(addon.updates) ? addon.updates : [];
  const kept = previous.filter(
    (row) => row && typeof row === 'object' && typeof row.version === 'string' && row.version !== entry.version,
  );
  kept.push(entry);
  kept.sort((left, right) => compareVersions(left.version, right.version));
  addon.updates = kept.slice(-limit);
  base.addons[addonId] = addon;
  return base;
}

/** 轻量校验：结构必须能被 Zotero 读取；失败抛出错误（发布脚本会因此中止）。 */
export function validateUpdatesManifest(manifest, addonId) {
  if (!manifest || typeof manifest !== 'object') throw new Error('updates manifest must be an object');
  const addon = manifest.addons?.[addonId];
  if (!addon || typeof addon !== 'object') throw new Error(`updates manifest missing addon ${addonId}`);
  if (!Array.isArray(addon.updates) || !addon.updates.length) throw new Error('updates manifest has no updates');
  for (const row of addon.updates) {
    if (!row || typeof row.version !== 'string' || !row.version) throw new Error('update entry missing version');
    if (typeof row.update_link !== 'string' || !/^https:\/\//i.test(row.update_link)) {
      throw new Error(`update entry ${row.version} missing https update_link`);
    }
    if (typeof row.update_hash !== 'string' || !/^sha256:[0-9a-f]{64}$/i.test(row.update_hash)) {
      throw new Error(`update entry ${row.version} has invalid update_hash`);
    }
    const zotero = row.applications?.zotero;
    if (!zotero || typeof zotero.strict_min_version !== 'string' || typeof zotero.strict_max_version !== 'string') {
      throw new Error(`update entry ${row.version} missing zotero compatibility`);
    }
  }
  return true;
}

/** 生成 GitHub Release 资产地址（同一仓库）。 */
export function githubReleaseAssetUrl(repository, tag, fileName) {
  if (!repository || !tag || !fileName) throw new Error('repository/tag/fileName required');
  return `https://github.com/${repository}/releases/download/${encodeURIComponent(tag)}/${encodeURIComponent(fileName)}`;
}
