#!/usr/bin/env node
/**
 * 越界导入检查。
 *
 * 规则（与 docs/ARCHITECTURE.md 的模块边界一致）：
 *   src/modules/<X>/** 只允许 import
 *     - 自身目录（./ 或 ../ 落在 src/modules/<X>/ 内）
 *     - src/contracts/**
 *     - src/core/**
 *   src/agent/** 同样只允许自身目录 + src/contracts/** + src/core/**
 *     （Agent 接入面通过注入端口使用业务能力，禁止直接依赖 modules / ui / app）
 * 任何其它相对导入（兄弟模块、src/ui、src/app、tests、legacy）与非相对导入（npm 包）
 * 都视为越界，退出码非零。
 */
import { existsSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ALLOWED_PREFIXES = ['src/contracts/', 'src/core/'];

const IMPORT_PATTERN = /(?:^|[\s;])(?:import|export)\s+(?:type\s+)?[^'"]*?from\s*['"]([^'"]+)['"]/g;
const SIDE_EFFECT_IMPORT = /(?:^|[\s;])import\s*['"]([^'"]+)['"]/g;
const DYNAMIC_IMPORT = /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g;

async function collectFiles(directory) {
  const files = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await collectFiles(full)));
      continue;
    }
    if (entry.name.endsWith('.ts') || entry.name.endsWith('.mts')) files.push(full);
  }
  return files;
}

function specsOf(source) {
  const specs = [];
  for (const pattern of [IMPORT_PATTERN, SIDE_EFFECT_IMPORT, DYNAMIC_IMPORT]) {
    pattern.lastIndex = 0;
    let match;
    while ((match = pattern.exec(source)) !== null) specs.push(match[1]);
  }
  return specs;
}

function toPosix(value) {
  return value.split(path.sep).join('/');
}

function resolveRoot(argv) {
  const index = argv.indexOf('--root');
  if (index >= 0 && argv[index + 1]) return path.resolve(argv[index + 1]);
  return scriptRoot;
}

/** 受检查范围：每个业务模块，以及 Agent 接入面。 */
async function scopesOf(root) {
  const modulesRoot = path.join(root, 'src', 'modules');
  const moduleNames = (await readdir(modulesRoot, { withFileTypes: true }))
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name);
  const scopes = moduleNames.map((name) => ({
    label: `modules/${name}`,
    directory: path.join(modulesRoot, name),
    ownPrefix: `src/modules/${name}/`,
  }));
  const agentDirectory = path.join(root, 'src', 'agent');
  if (existsSync(agentDirectory)) {
    scopes.push({ label: 'agent', directory: agentDirectory, ownPrefix: 'src/agent/' });
  }
  return { scopes, moduleNames };
}

export async function checkImports({ root = scriptRoot } = {}) {
  const { scopes, moduleNames } = await scopesOf(root);

  const violations = [];
  let checkedFiles = 0;
  let checkedImports = 0;

  for (const scope of scopes) {
    for (const file of await collectFiles(scope.directory)) {
      checkedFiles += 1;
      const source = await readFile(file, 'utf8');
      const relativeFile = toPosix(path.relative(root, file));
      for (const spec of specsOf(source)) {
        checkedImports += 1;
        if (!spec.startsWith('.') && !spec.startsWith('/')) {
          violations.push({ file: relativeFile, spec, reason: '非相对导入（不得依赖 npm 包或其他入口）' });
          continue;
        }
        const resolved = toPosix(path.relative(root, path.resolve(path.dirname(file), spec)));
        const normalized = resolved.endsWith('.ts') ? resolved : `${resolved}.ts`;
        const candidate = normalized.startsWith('src/') ? normalized : resolved;
        const inOwnScope = candidate.startsWith(scope.ownPrefix);
        const inAllowed = ALLOWED_PREFIXES.some((prefix) => candidate.startsWith(prefix));
        if (!inOwnScope && !inAllowed) {
          violations.push({
            file: relativeFile,
            spec,
            reason: `跨模块/越界导入（${scope.label} 解析为 ${candidate}）`,
          });
        }
      }
    }
  }

  return { violations, checkedFiles, checkedImports, moduleNames, scopeCount: scopes.length };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const root = resolveRoot(process.argv.slice(2));
  checkImports({ root })
    .then(({ violations, checkedFiles, checkedImports, moduleNames, scopeCount }) => {
      if (violations.length) {
        console.error(`越界导入检查失败：${violations.length} 处`);
        for (const violation of violations) {
          console.error(`  ${violation.file}: ${violation.spec} — ${violation.reason}`);
        }
        process.exit(1);
      }
      console.log(
        `导入边界检查通过：${scopeCount} 个范围（${moduleNames.length} 个模块 + agent）、${checkedFiles} 个文件、${checkedImports} 条导入，全部只依赖 contracts 与 core`,
      );
    })
    .catch((error) => {
      console.error(error instanceof Error ? error.message : error);
      process.exit(1);
    });
}
