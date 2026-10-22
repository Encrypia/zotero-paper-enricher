"""Build a dependency-free Zotero XPI. Run with Python 3."""
from pathlib import Path
import json, zipfile, xml.etree.ElementTree as ET

root=Path(__file__).resolve().parent
src=root/'src'
manifest=json.loads((src/'manifest.json').read_text(encoding='utf-8'))
ET.parse(src/'content/ui.xhtml')
output=root/f'paper-enricher-{manifest["version"]}.xpi'
# Task notes and directory placeholders live under src/ but are not part of the addon.
skip_names={'.gitkeep'}
skip_suffixes={'.md'}
def packaged_files():
    for p in sorted(src.rglob('*')):
        if not p.is_file(): continue
        if p.name in skip_names or p.suffix.lower() in skip_suffixes: continue
        yield p
with zipfile.ZipFile(output,'w',zipfile.ZIP_DEFLATED) as z:
    for p in packaged_files(): z.write(p,p.relative_to(src).as_posix())
with zipfile.ZipFile(output) as z:
    assert z.testzip() is None
    names=z.namelist()
    assert 'manifest.json' in names and 'bootstrap.js' in names
    assert not [n for n in names if n.endswith('.md') or n.endswith('.gitkeep')]
print(output)
