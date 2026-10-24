import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const repoRoot = path.resolve(process.cwd());
const dist = path.join(repoRoot, 'dist');
/** 所有版本的安装包统一放在 release/。 */
const releaseDir = path.join(repoRoot, 'release');

function run(command: string, args: string[]): { status: number | null; stdout: string; stderr: string } {
  const result = spawnSync(command, args, { cwd: repoRoot, encoding: 'utf8' });
  return { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}

function pythonCommand(): string | null {
  for (const candidate of ['python', 'python3', 'py']) {
    const probe = run(candidate, ['--version']);
    if (probe.status === 0) return candidate;
  }
  return null;
}

function sha256(file: string): string {
  return createHash('sha256').update(readFileSync(file)).digest('hex');
}

function listDistFiles(directory: string, prefix = ''): string[] {
  const names: string[] = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) names.push(...listDistFiles(path.join(directory, entry.name), relative));
    // dist/.gitkeep 是仓库占位，build.py 会跳过它。
    else if (entry.name !== '.gitkeep') names.push(relative);
  }
  return names.sort();
}

test('打包：esbuild 产物齐全且不含源码/占位/依赖目录', (t) => {
  const build = run(process.execPath, [path.join(repoRoot, 'scripts', 'build.mjs')]);
  if (build.status !== 0) {
    t.diagnostic(build.stderr);
    assert.fail('esbuild 构建失败');
  }
  const names = listDistFiles(dist);
  const required = [
    'bootstrap.js',
    'content/ai-window.js',
    'content/ai.xhtml',
    'content/app.js',
    'content/recommend-window.js',
    'content/recommend.xhtml',
    'content/scan-window.js',
    'content/scan.xhtml',
    'content/settings-window.js',
    'content/settings.xhtml',
    'manifest.json',
    'prefs.js',
  ];
  for (const name of required) assert.ok(names.includes(name), `dist 缺少 ${name}`);
  assert.deepEqual(
    names.filter((name) => name.endsWith('.md') || name.endsWith('.gitkeep') || name.endsWith('.ts')),
    [],
    'dist 不得包含 .md/.gitkeep/TypeScript 源码',
  );
  assert.ok(!names.some((name) => name.startsWith('node_modules/')), 'dist 不得包含 node_modules');

  // 单文件 IIFE：主入口必须能在 loadSubScript 下取到全局名，且不含 ESM 语法。
  const appBundle = readFileSync(path.join(dist, 'content', 'app.js'), 'utf8');
  assert.match(appBundle, /var PaperEnricherRuntime\s*=/, '主入口必须是暴露全局名的 IIFE');
  assert.ok(!/^\s*import\s/m.test(appBundle), '产物不得残留 import 语句');
  assert.ok(!/^\s*export\s/m.test(appBundle), '产物不得残留 export 语句');
  assert.ok(statSync(path.join(dist, 'content', 'app.js')).size > 10_000);

  // 13（Agent 接入面）必须一起打进主 bundle。
  for (const marker of ['zotero-paper-enricher-agent', 'recoverInterruptedJobs', 'agent-endpoint.json']) {
    assert.ok(appBundle.includes(marker), `content/app.js 缺少 Agent 标记 ${marker}`);
  }
});

test('打包：XPI 条目集合正确、可重现（两次构建哈希一致）', (t) => {
  const python = pythonCommand();
  if (!python) {
    t.skip('未找到 python，跳过 XPI 打包验证');
    return;
  }

  const first = run(python, [path.join(repoRoot, 'build.py')]);
  assert.equal(first.status, 0, first.stderr);
  const firstHash = /SHA256: ([0-9a-f]{64})/.exec(first.stdout)?.[1];
  assert.ok(firstHash, `未解析到哈希：${first.stdout}`);

  const manifest = JSON.parse(readFileSync(path.join(dist, 'manifest.json'), 'utf8')) as { version: string };
  const xpiPath = path.join(releaseDir, `paper-enricher-${manifest.version}.xpi`);
  assert.ok(existsSync(xpiPath), `未生成 ${xpiPath}`);
  assert.equal(sha256(xpiPath), firstHash, '脚本报告的哈希与实际文件不一致');

  const namesJson = run(python, [
    '-c',
    'import zipfile,sys,json;print(json.dumps(sorted(zipfile.ZipFile(sys.argv[1]).namelist())))',
    xpiPath,
  ]);
  assert.equal(namesJson.status, 0, namesJson.stderr);
  const names = JSON.parse(namesJson.stdout) as string[];
  assert.deepEqual(names, listDistFiles(dist), 'XPI 条目应与 dist/ 文件集合一致');
  assert.ok(names.includes('manifest.json'));
  assert.ok(names.includes('bootstrap.js'));
  assert.ok(names.includes('prefs.js'));
  assert.ok(names.includes('content/app.js'));
  assert.ok(!names.some((name) => name.includes('node_modules')));
  assert.ok(!names.some((name) => name.endsWith('.md') || name.endsWith('.gitkeep')));

  // Agent 运行时代码随 content/app.js 发布，XPI 里不需要额外的 agent bundle。
  const appBundleText = readFileSync(path.join(dist, 'content', 'app.js'), 'utf8');
  assert.ok(appBundleText.includes('zotero-paper-enricher-agent'), 'XPI 内必须包含 Agent 接入面');

  // 第二次构建必须得到同一哈希（固定时间戳 + 排序 + 固定权限位）。
  const second = run(python, [path.join(repoRoot, 'build.py'), '--skip-build']);
  assert.equal(second.status, 0, second.stderr);
  const secondHash = /SHA256: ([0-9a-f]{64})/.exec(second.stdout)?.[1];
  assert.equal(secondHash, firstHash, '打包必须可重现');
  assert.equal(sha256(xpiPath), firstHash);

  t.diagnostic(`XPI: ${xpiPath}`);
  t.diagnostic(`SHA256: ${firstHash}`);
  t.diagnostic(`条目数: ${names.length}`);
});

test('打包：manifest 版本与 XPI 文件名一致，且声明 Zotero 10 支持范围', () => {
  const manifest = JSON.parse(readFileSync(path.join(dist, 'manifest.json'), 'utf8')) as {
    version: string;
    applications: { zotero: { id: string; strict_min_version: string; strict_max_version: string } };
  };
  const xpiFiles = readdirSync(releaseDir).filter((name) => name.startsWith('paper-enricher-') && name.endsWith('.xpi'));
  assert.ok(xpiFiles.includes(`paper-enricher-${manifest.version}.xpi`));
  assert.equal(manifest.applications.zotero.id, 'paper-enricher@local.research');
  assert.equal(manifest.applications.zotero.strict_min_version, '10.0');
  assert.equal(manifest.applications.zotero.strict_max_version, '10.*');
  // 0.1.6 的旧入口仍在仓库里以便回退，但不再被打包。
  assert.ok(existsSync(path.join(repoRoot, 'src', 'main.js')));
  assert.ok(!existsSync(path.join(dist, 'main.js')), '旧入口不得进入新包');
});
