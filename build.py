"""Build a dependency-free Zotero XPI. Run with Python 3."""
from pathlib import Path
import json, zipfile, xml.etree.ElementTree as ET

root=Path(__file__).resolve().parent
src=root/'src'
manifest=json.loads((src/'manifest.json').read_text(encoding='utf-8'))
ET.parse(src/'content/ui.xhtml')
output=root/f'paper-enricher-{manifest["version"]}.xpi'
with zipfile.ZipFile(output,'w',zipfile.ZIP_DEFLATED) as z:
    for p in sorted(src.rglob('*')):
        if p.is_file(): z.write(p,p.relative_to(src).as_posix())
with zipfile.ZipFile(output) as z:
    assert z.testzip() is None
    assert 'manifest.json' in z.namelist() and 'bootstrap.js' in z.namelist()
print(output)
