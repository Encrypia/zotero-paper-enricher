import assert from 'node:assert/strict';
import test from 'node:test';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

/** 通过文件 URL 动态加载脚本里的纯函数（避免 tsc 解析 .mjs 模块）。 */
const manifestUrl = pathToFileURL(path.join(process.cwd(), 'scripts', 'updates-manifest.mjs')).href;
const load = async (): Promise<Record<string, (...args: never[]) => unknown>> => await import(manifestUrl);

const SHA = 'a'.repeat(64);

test('createUpdateEntry：生成 Zotero/Firefox 更新清单条目', async () => {
  const mod = await load();
  const entry = (mod.createUpdateEntry as unknown as (value: Record<string, unknown>) => Record<string, unknown>)({
    version: '0.7.21',
    updateLink: 'https://github.com/Encrypia/zotero-paper-enricher/releases/download/v0.7.21/paper-enricher-0.7.21.xpi',
    sha256: SHA.toUpperCase(),
    strictMinVersion: '10.0',
    strictMaxVersion: '10.*',
  });
  assert.equal(entry.version, '0.7.21');
  assert.match(String(entry.update_link), /paper-enricher-0\.7\.21\.xpi$/);
  assert.equal(entry.update_hash, 'sha256:' + SHA);
  assert.deepEqual(entry.applications, { zotero: { strict_min_version: '10.0', strict_max_version: '10.*' } });
});

test('mergeUpdatesManifest：保留历史、同版本覆盖、按版本升序', async () => {
  const mod = await load();
  const merge = mod.mergeUpdatesManifest as unknown as (
    existing: unknown,
    addonId: string,
    entry: unknown,
  ) => { addons: Record<string, { updates: Array<{ version: string }> }> };
  const existing = {
    addons: {
      'paper-enricher@local.research': {
        updates: [
          { version: '0.7.19', update_link: 'https://example.test/19.xpi', update_hash: 'sha256:' + SHA, applications: { zotero: { strict_min_version: '10.0', strict_max_version: '10.*' } } },
          { version: '0.7.20', update_link: 'https://example.test/20.xpi', update_hash: 'sha256:' + SHA, applications: { zotero: { strict_min_version: '10.0', strict_max_version: '10.*' } } },
        ],
      },
      'other@addon': { updates: [] },
    },
  };
  const entry = {
    version: '0.7.20',
    update_link: 'https://example.test/20-rebuilt.xpi',
    update_hash: 'sha256:' + SHA,
    applications: { zotero: { strict_min_version: '10.0', strict_max_version: '10.*' } },
  };
  const merged = merge(existing, 'paper-enricher@local.research', entry);
  assert.deepEqual(
    merged.addons['paper-enricher@local.research']!.updates.map((row) => row.version),
    ['0.7.19', '0.7.20'],
  );
  const rebuilt = merged.addons['paper-enricher@local.research']!.updates.find((row) => row.version === '0.7.20') as unknown as { update_link: string };
  assert.equal(rebuilt.update_link, 'https://example.test/20-rebuilt.xpi', '同版本覆盖为最新地址');
  assert.deepEqual(existing.addons['paper-enricher@local.research']!.updates.map((row) => row.version), ['0.7.19', '0.7.20'], '不修改输入对象');
});

test('mergeUpdatesManifest：超过上限时只保留最新若干条', async () => {
  const mod = await load();
  const merge = mod.mergeUpdatesManifest as unknown as (
    existing: unknown,
    addonId: string,
    entry: unknown,
    options: { limit: number },
  ) => { addons: Record<string, { updates: Array<{ version: string }> }> };
  const existing = { addons: {} };
  let current: unknown = existing;
  for (let index = 1; index <= 5; index += 1) {
    current = merge(current, 'paper-enricher@local.research', {
      version: `0.7.${index}`,
      update_link: 'https://example.test/a.xpi',
      update_hash: 'sha256:' + SHA,
      applications: { zotero: { strict_min_version: '10.0', strict_max_version: '10.*' } },
    }, { limit: 3 });
  }
  const versions = (current as { addons: Record<string, { updates: Array<{ version: string }> }> }).addons['paper-enricher@local.research']!.updates.map((row) => row.version);
  assert.deepEqual(versions, ['0.7.3', '0.7.4', '0.7.5']);
});

test('validateUpdatesManifest：缺 update_hash / 非 https 链接直接拒绝', async () => {
  const mod = await load();
  const validate = mod.validateUpdatesManifest as unknown as (manifest: unknown, addonId: string) => boolean;
  const good = {
    addons: {
      'paper-enricher@local.research': {
        updates: [
          {
            version: '0.7.21',
            update_link: 'https://example.test/a.xpi',
            update_hash: 'sha256:' + SHA,
            applications: { zotero: { strict_min_version: '10.0', strict_max_version: '10.*' } },
          },
        ],
      },
    },
  };
  assert.equal(validate(good, 'paper-enricher@local.research'), true);
  assert.throws(() =>
    validate({ addons: { 'paper-enricher@local.research': { updates: [{ version: '1', update_link: 'http://x.test/a.xpi', update_hash: 'sha256:' + SHA, applications: { zotero: { strict_min_version: '10.0', strict_max_version: '10.*' } } }] } } }, 'paper-enricher@local.research'),
  );
  assert.throws(() =>
    validate({ addons: { 'paper-enricher@local.research': { updates: [{ version: '1', update_link: 'https://x.test/a.xpi', applications: { zotero: { strict_min_version: '10.0', strict_max_version: '10.*' } } }] } } }, 'paper-enricher@local.research'),
  );
});
