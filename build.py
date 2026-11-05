"""Build a dependency-free Zotero XPI from the esbuild bundle. Run with Python 3.

流程：esbuild 打包（scripts/build.mjs）→ 从 dist/ 打包 → 自检 ZIP 完整性与条目集合。
打包可重现：条目按名称排序、时间戳固定为 1980-01-01、权限位固定，同一输入得到同一哈希。

用法：
    python build.py                # 先构建再打包
    python build.py --skip-build   # 复用已有 dist/
"""
from pathlib import Path
import hashlib
import json
import os
import subprocess
import sys
import zipfile

root = Path(__file__).resolve().parent
dist = root / 'dist'
FIXED_DATE = (1980, 1, 1, 0, 0, 0)

SKIP_NAMES = {'.gitkeep', '.DS_Store'}
SKIP_SUFFIXES = {'.md', '.map', '.bak'}
FORBIDDEN_PARTS = {'node_modules', '__pycache__'}

REQUIRED_ENTRIES = {
    'content/cst-access-child.mjs',
    'content/reference-order.xhtml',
    'content/reference-order-window.js',
    'content/affiliation-list.xhtml',
    'content/affiliation-list-window.js',
    'content/pdf-identity.xhtml',
    'content/pdf-identity-window.js',
    'content/storage-worker.js',
    'content/reference-layout-worker.js',
    'manifest.json',
    'bootstrap.js',
    'prefs.js',
    'content/app.js',
    'content/scan.xhtml',
    'content/ai.xhtml',
    'content/recommend.xhtml',
    'content/settings.xhtml',
    'content/settings-pane.xhtml',
    'content/agent.xhtml',
    'content/controls.css',
    'content/scan-window.js',
    'content/ai-window.js',
    'content/recommend-window.js',
    'content/settings-window.js',
    'content/settings-pane.js',
    'content/agent-window.js',
    'content/public-metrics-data.js',
}

# 13（Agent 接入面）随 content/app.js 一起发布；缺这些标记说明打包漏了接线代码。
AGENT_BUNDLE_MARKERS = (
    'zotero-paper-enricher-agent',
    'recoverInterruptedJobs',
    'agent-endpoint.json',
)


def run_build():
    npm = 'npm.cmd' if os.name == 'nt' else 'npm'
    subprocess.run([npm, 'run', 'build'], cwd=str(root), check=True)


def packaged_files():
    for path in sorted(dist.rglob('*')):
        if not path.is_file():
            continue
        relative = path.relative_to(dist)
        if any(part in FORBIDDEN_PARTS for part in relative.parts):
            continue
        if path.name in SKIP_NAMES or path.suffix.lower() in SKIP_SUFFIXES:
            continue
        yield path, relative.as_posix()


def write_entry(archive, name, data):
    info = zipfile.ZipInfo(name, date_time=FIXED_DATE)
    info.compress_type = zipfile.ZIP_DEFLATED
    info.create_system = 3
    info.external_attr = 0o644 << 16
    archive.writestr(info, data)


def verify(archive_path, expected_names):
    with zipfile.ZipFile(archive_path) as archive:
        assert archive.testzip() is None, 'ZIP 内容校验失败'
        names = archive.namelist()
    assert len(names) == len(set(names)), 'ZIP 中存在重复条目'
    missing = sorted(REQUIRED_ENTRIES - set(names))
    assert not missing, f'缺少必需条目: {missing}'
    assert set(names) == set(expected_names), 'ZIP 条目集合与预期不一致'
    bad = [
        name
        for name in names
        if name.endswith('.md')
        or name.endswith('.gitkeep')
        or name.endswith('.map')
        or 'node_modules' in name.split('/')
    ]
    assert not bad, f'ZIP 包含不应发布的条目: {bad}'
    return names


def sha256_of(path):
    digest = hashlib.sha256()
    with path.open('rb') as handle:
        for chunk in iter(lambda: handle.read(65536), b''):
            digest.update(chunk)
    return digest.hexdigest()


def main():
    if '--skip-build' not in sys.argv:
        run_build()
    if not dist.exists():
        raise SystemExit('dist/ 不存在；先执行 npm run build 或去掉 --skip-build')

    manifest_path = dist / 'manifest.json'
    manifest = json.loads(manifest_path.read_text(encoding='utf-8'))
    for name in REQUIRED_ENTRIES:
        if not (dist / name).exists():
            raise SystemExit(f'缺少构建产物: {name}')

    output = root / 'release' / f'paper-enricher-{manifest["version"]}.xpi'
    output.parent.mkdir(parents=True, exist_ok=True)
    files = list(packaged_files())
    expected_names = [relative for _path, relative in files]

    # 13 的运行时代码必须在主 bundle 里（不单独出包）。
    app_bundle = (dist / 'content' / 'app.js').read_text(encoding='utf-8')
    missing_markers = [marker for marker in AGENT_BUNDLE_MARKERS if marker not in app_bundle]
    assert not missing_markers, f'content/app.js 缺少 Agent 接入面标记: {missing_markers}'

    with zipfile.ZipFile(output, 'w', zipfile.ZIP_DEFLATED, compresslevel=9) as archive:
        for path, relative in files:
            write_entry(archive, relative, path.read_bytes())

    names = verify(output, expected_names)
    digest = sha256_of(output)
    print(output)
    print(f'  version: {manifest["version"]}')
    print(f'  entries: {len(names)}')
    print(f'  SHA256: {digest}')
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
