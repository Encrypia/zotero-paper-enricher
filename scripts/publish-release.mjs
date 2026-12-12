/**
 * Publish the already-tested, committed version. Never logs credentials.
 *
 * 发布步骤：
 * 1. 校验版本、XPI 与提交状态；
 * 2. 创建/校验 GitHub Release 并上传 XPI；
 * 3. 把新版本写入仓库根目录 `updates.json`（Zotero 自动更新清单），
 *    提交并推送（HTTPS 失败时回退 SSH），供插件 `update_url` 使用。
 */
import { readFile, writeFile, readdir } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  createUpdateEntry,
  githubReleaseAssetUrl,
  mergeUpdatesManifest,
  validateUpdatesManifest,
} from './updates-manifest.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim();
const gitTry = (args, options = {}) => {
  try {
    execFileSync('git', args, {
      cwd: root,
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' },
      ...options,
    });
    return true;
  } catch {
    return false;
  }
};
const repository = 'Encrypia/zotero-paper-enricher';

/** 把 updates.json 纳入版本库并推送；失败不阻断发布，只在结果里报告。 */
function commitAndPushFeed(version) {
  const result = { committed: false, pushed: false, commit: null, error: null };
  try {
    git('add', 'updates.json');
    if (git('status', '--porcelain', 'updates.json')) {
      git(
        '-c',
        'user.name=Paper Enricher Bot',
        '-c',
        'user.email=bot@local',
        'commit',
        '-m',
        `chore(updates): record ${version} in update feed`,
      );
      result.committed = true;
    }
    result.commit = git('rev-parse', 'HEAD');
    const pushedOrigin = gitTry(['push', 'origin', 'HEAD:main'], { timeout: 90_000 });
    const pushedSsh = pushedOrigin || gitTry(['push', `git@github.com:${repository}.git`, 'HEAD:main'], { timeout: 90_000 });
    result.pushed = pushedOrigin || pushedSsh;
    if (!result.pushed) result.error = 'push failed (origin and ssh fallback)';
  } catch (error) {
    result.error = error instanceof Error ? error.message : String(error);
  }
  return result;
}

/** 尽力核验公开的更新清单（GitHub Pages 有约 1 分钟构建延迟）。 */
async function verifyPublishedFeed(updateUrl, version) {
  const result = { url: updateUrl, reachable: false, feedHasVersion: false, status: null, error: null };
  for (let attempt = 0; attempt < 4; attempt += 1) {
    try {
      const response = await fetch(updateUrl, {
        method: 'GET',
        headers: { 'User-Agent': 'paper-enricher-publish' },
        signal: AbortSignal.timeout(20_000),
      });
      result.status = response.status;
      if (response.ok) {
        result.reachable = true;
        const text = await response.text();
        result.feedHasVersion = text.includes('"version": "' + version + '"');
        if (result.feedHasVersion) break;
      }
    } catch (error) {
      result.error = error instanceof Error ? error.message : String(error);
    }
    if (attempt < 3) await new Promise((resolve) => setTimeout(resolve, 20_000));
  }
  return result;
}

async function main() {
  const pkg = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
  const manifest = JSON.parse(await readFile(path.join(root, 'src/manifest.json'), 'utf8'));
  if (pkg.version !== manifest.version) throw Error('Package and manifest versions differ');
  if (!/^\d+\.\d+\.\d+$/.test(pkg.version)) throw Error('Invalid release version');
  const version = pkg.version;
  const tag = 'v' + version;
  const name = `paper-enricher-${version}.xpi`;
  const bytes = await readFile(path.join(root, 'release', name));
  const packaged = JSON.parse(
    execFileSync(
      'python',
      [
        '-c',
        "import json,sys,zipfile;print(zipfile.ZipFile(sys.argv[1]).read('manifest.json').decode('utf-8'))",
        path.join(root, 'release', name),
      ],
      { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] },
    ),
  );
  if (packaged.version !== version) throw Error('XPI manifest version differs');
  const hash = createHash('sha256').update(bytes).digest('hex');
  if (git('status', '--porcelain')) throw Error('Commit version changes before publishing; worktree must be clean');
  const remote = git('remote', 'get-url', 'origin');
  if (!remote.includes(repository)) throw Error('Git origin is not the authorized repository');
  let notesPath = process.argv[process.argv.indexOf('--notes') + 1];
  if (!process.argv.includes('--notes')) {
    const candidates = (await readdir(path.join(root, 'docs/release'))).filter(
      (fileName) => fileName.startsWith(version + '-') && fileName.endsWith('.md'),
    );
    if (candidates.length !== 1) throw Error('Supply --notes with this version release notes');
    notesPath = 'docs/release/' + candidates[0];
  }
  const notes = await readFile(path.resolve(root, notesPath), 'utf8');
  let token = process.env.GH_TOKEN || process.env.GITHUB_TOKEN;
  if (!token) {
    try {
      const value = execFileSync(
        'git',
        ['credential', 'fill'],
        {
          cwd: root,
          input: `protocol=https\nhost=github.com\npath=${repository}.git\n\n`,
          encoding: 'utf8',
          stdio: ['pipe', 'pipe', 'pipe'],
          env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' },
          timeout: 15_000,
        },
      );
      token = value.split(/\r?\n/).find((line) => line.startsWith('password='))?.slice(9);
    } catch {
      /* fall through to error below */
    }
  }
  if (!token) throw Error('GitHub authentication unavailable');
  const headers = {
    Authorization: 'Bearer ' + token,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
  };
  const api = async (route, method = 'GET', body) => {
    const response = await fetch('https://api.github.com/repos/' + repository + route, {
      method,
      headers: { ...headers, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(30_000),
    });
    if (response.status === 404) return null;
    if (!response.ok) throw Error(`GitHub ${method} ${route}: HTTP ${response.status}`);
    return response.json();
  };
  const repo = await api('');
  // 仓库已改为 public；这里只校验目标仓库身份，避免把发布包发到错误仓库。
  if (!repo || String(repo.full_name ?? '').toLowerCase() !== repository.toLowerCase()) {
    throw Error('Authorized repository is unavailable or is not the expected repository');
  }
  const revision = git('rev-parse', 'HEAD');
  if (!(await api('/commits/' + revision))) throw Error('Push the version commit before publishing');
  let release = await api('/releases/tags/' + tag);
  if (!release) {
    release = await api('/releases', 'POST', {
      tag_name: tag,
      target_commitish: revision,
      name: tag,
      body: notes + '\n\nXPI SHA256: `' + hash + '`',
      draft: false,
      prerelease: false,
    });
  }
  if (!release) throw Error('Release creation failed');
  let alreadyUploaded = false;
  let asset = release.assets.find((entry) => entry.name === name) ?? null;
  if (asset) {
    if (asset.digest === 'sha256:' + hash) {
      alreadyUploaded = true;
    } else {
      throw Error('An asset with this name already exists; refuse to replace different or unverified bytes');
    }
  } else {
    const upload =
      release.upload_url.replace(/\{.*$/, '') + '?name=' + encodeURIComponent(name) + '&label=' + encodeURIComponent('SHA256 ' + hash);
    const response = await fetch(upload, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/x-xpinstall' },
      body: bytes,
      signal: AbortSignal.timeout(90_000),
    });
    if (!response.ok) throw Error('XPI upload failed: HTTP ' + response.status);
    asset = await response.json();
    if (asset.size !== bytes.length || (asset.digest && asset.digest !== 'sha256:' + hash)) {
      throw Error('Uploaded asset verification failed');
    }
  }

  // —— 自动更新清单：写入 updates.json 并提交/推送 ——
  const addonId = manifest.applications?.zotero?.id;
  if (!addonId) throw Error('Manifest missing applications.zotero.id');
  const feedPath = path.join(root, 'updates.json');
  let feed = {};
  try {
    feed = JSON.parse(await readFile(feedPath, 'utf8'));
  } catch {
    feed = {};
  }
  const entry = createUpdateEntry({
    version,
    updateLink: asset?.browser_download_url ?? githubReleaseAssetUrl(repository, tag, name),
    sha256: hash,
    strictMinVersion: manifest.applications?.zotero?.strict_min_version ?? '10.0',
    strictMaxVersion: manifest.applications?.zotero?.strict_max_version ?? '10.*',
  });
  const merged = mergeUpdatesManifest(feed, addonId, entry);
  validateUpdatesManifest(merged, addonId);
  await writeFile(feedPath, JSON.stringify(merged, null, 2) + '\n', 'utf8');
  const feedResult = commitAndPushFeed(version);
  const feedUrl = manifest.applications?.zotero?.update_url;
  const feedCheck = feedUrl ? await verifyPublishedFeed(feedUrl, version) : null;
  console.log(
    JSON.stringify({
      version,
      url: release.html_url,
      asset: asset?.name ?? name,
      bytes: asset?.size ?? bytes.length,
      sha256: hash,
      ...(alreadyUploaded ? { alreadyUploaded: true } : {}),
      updates: {
        path: 'updates.json',
        entryVersion: version,
        ...feedResult,
        ...(feedCheck
          ? { feedUrl: feedCheck.url, feedReachable: feedCheck.reachable, feedHasVersion: feedCheck.feedHasVersion }
          : {}),
      },
    }),
  );
  if (!feedResult.pushed && feedResult.committed) {
    console.error(
      `警告：updates.json 已在本地提交（${feedResult.commit}），但推送失败；请手动执行 git push origin HEAD:main`,
    );
  }
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
