#!/usr/bin/env node
/**
 * 越界导入检查。
 *
 * 规则（与 docs/ARCHITECTURE.md 的模块边界一致）：
 *   src/modules/<X>/** 只允许 import
 *     - 自身目录（./ 或 ../ 落在 src/modules/<X>/ 内）
 *     - src/contracts/**
 *     - src/core/**
 * 任何其它相对导入（兄弟模块、src/ui、src/app、tests、legacy）与非相对导入（npm 包）
 * 都视为越界，退出码非零。
 */
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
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

const scriptRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function resolveRoot(argv) {
  const index = argv.indexOf('--root');
  if (index >= 0 && argv[index + 1]) return path.resolve(argv[index + 1]);
  return scriptRoot;
}

function toPosix(value) {
  return value.split(path.sep).join('/');
}

export async function checkImports({ root = scriptRoot } = {}) {
  const modulesRoot = path.join(root, 'src', 'modules');
  const moduleNames = (await readdir(modulesRoot, { withFileTypes: true }))
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name);

  const violations = [];
  let checkedFiles = 0;
  let checkedImports = 0;

  for (const moduleName of moduleNames) {
    const moduleDirectory = path.join(modulesRoot, moduleName);
    const ownPrefix = `src/modules/${moduleName}/`;
    for (const file of await collectFiles(moduleDirectory)) {
      checkedFiles += 1;
      const source = await readFile(file, 'utf8');
      const relativeFile = toPosix(path.relative(root, file));
      for (const spec of specsOf(source)) {
        checkedImports += 1;
        if (!spec.startsWith('.') && !spec.startsWith('/')) {
          violations.push({ file: relativeFile, spec, reason: '非相对导入（模块不得依赖 npm 包或其他入口）' });
          continue;
        }
        const resolved = toPosix(path.relative(root, path.resolve(path.dirname(file), spec)));
        const normalized = resolved.endsWith('.ts') ? resolved : `${resolved}.ts`;
        const candidate = normalized.startsWith('src/') ? normalized : resolved;
        const inOwnModule = candidate.startsWith(ownPrefix);
        const inAllowed = ALLOWED_PREFIXES.some((prefix) => candidate.startsWith(prefix));
        if (!inOwnModule && !inAllowed) {
          violations.push({
            file: relativeFile,
            spec,
            reason: `跨模块/越界导入（解析为 ${candidate}）`,
          });
        }
      }
    }
  }

  return { violations, checkedFiles, checkedImports, moduleNames };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const root = resolveRoot(process.argv.slice(2));
  checkImports({ root })
    .then(({ violations, checkedFiles, checkedImports, moduleNames }) => {
      if (violations.length) {
        console.error(`越界导入检查失败：${violations.length} 处`);
        for (const violation of violations) {
          console.error(`  ${violation.file}: ${violation.spec} — ${violation.reason}`);
        }
        process.exit(1);
      }
      console.log(
        `导入边界检查通过：${moduleNames.length} 个模块、${checkedFiles} 个文件、${checkedImports} 条导入，全部只依赖 contracts 与 core`,
      );
    })
    .catch((error) => {
      console.error(error instanceof Error ? error.message : error);
      process.exit(1);
    });
}
