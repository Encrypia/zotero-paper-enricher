import assert from 'node:assert/strict';
import test from 'node:test';
import { pickNewestAfter, listNewPdfs, type DownloadEntry } from '../../src/app/adapters/download-dir.js';

const START = Date.UTC(2026, 10, 27, 5, 0, 0);

test('只保留查找全文启动之后写入的 PDF，历史文件一律不算', () => {
  const entries: DownloadEntry[] = [
    { name: 'C:\\Users\\me\\Downloads\\hyperspectral imaging review.pdf', time: START - 86_400_000 },
    { name: 'C:\\Users\\me\\Downloads\\fresh download.pdf', time: START + 2_000 },
  ];
  assert.equal(pickNewestAfter(entries, START)?.name, 'C:\\Users\\me\\Downloads\\fresh download.pdf');
});

test('历史文件即使文件名命中文题也不会被选中', () => {
  const entries: DownloadEntry[] = [
    { name: 'C:\\Users\\me\\Downloads\\hyperspectral imaging review.pdf', time: START - 1_000 },
  ];
  assert.equal(pickNewestAfter(entries, START), null);
});

test('时间等于启动时刻不算（严格晚于）', () => {
  assert.equal(pickNewestAfter([{ name: 'same-time.pdf', time: START }], START), null);
});

test('多个本次新文件取最新的一份', () => {
  const entries: DownloadEntry[] = [
    { name: 'a.pdf', time: START + 1_000 },
    { name: 'b.pdf', time: START + 5_000 },
  ];
  assert.equal(pickNewestAfter(entries, START)?.name, 'b.pdf');
});

test('非 PDF 与空目录返回 null', () => {
  assert.equal(pickNewestAfter([{ name: 'notes.txt', time: START + 1_000 }], START), null);
  assert.equal(pickNewestAfter([], START), null);
});

test('listNewPdfs 一次返回全部本次新 PDF（新的在前，忽略历史文件与非 PDF）', async () => {
  const globals = globalThis as unknown as Record<string, unknown>;
  const saved = {
    ChromeUtils: globals.ChromeUtils,
    PathUtils: globals.PathUtils,
    IOUtils: globals.IOUtils,
    Services: globals.Services,
  };
  const files = [
    { name: '/dl/old.pdf', time: START - 1_000 },
    { name: '/dl/first.pdf', time: START + 2_000 },
    { name: '/dl/second.PDF', time: START + 5_000 },
    { name: '/dl/notes.txt', time: START + 9_000 },
  ];
  globals.ChromeUtils = {
    importESModule: (url: string) =>
      url.includes('PathUtils')
        ? { PathUtils: { join: (...parts: string[]) => parts.join('/'), homeDir: '/home' } }
        : {
            IOUtils: {
              getChildren: async () => files.map((entry) => entry.name),
              stat: async (path: string) => ({ lastModified: files.find((entry) => entry.name === path)?.time ?? 0 }),
              readUTF8: async () => '{}',
            },
          },
  };
  try {
    const list = await listNewPdfs('/dl', START);
    assert.deepEqual(list.map((entry) => entry.file), ['/dl/second.PDF', '/dl/first.pdf']);
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete globals[key];
      else globals[key] = value;
    }
  }
});
