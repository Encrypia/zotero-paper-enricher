import { parentPort } from 'node:worker_threads';
import { mkdir, readFile, writeFile, rename, readdir, unlink } from 'node:fs/promises';
import {join} from 'node:path';
const scope = globalThis as unknown as {
  IOUtils: unknown;
  onmessage: (event: { data: unknown }) => void;
  postMessage: (message: unknown) => void;
};
let failNextWrite = false;
scope.IOUtils = {
  makeDirectory: (path: string) => mkdir(path, { recursive: true }),
  readUTF8: (path: string) => readFile(path, 'utf8'),
  getChildren: async (path: string) => (await readdir(path)).map(name=>join(path,name)),
  remove: (path: string) => unlink(path),
  async writeUTF8(path: string, text: string, options: { tmpPath: string }) {
    if (failNextWrite && (path.endsWith('store.json') || /store\.json\.journal[/\\]\d+\.json$/.test(path))) { failNextWrite = false; throw Error('simulated disk failure'); }
    await writeFile(options.tmpPath, text, 'utf8'); await rename(options.tmpPath, path); return text.length;
  },
};
scope.postMessage = message => parentPort!.postMessage(message);
await import('../../../src/app/workers/storage.js');
parentPort!.on('message', data => {
  if (data.method === '__testFailNextWrite') { failNextWrite = true; return; }
  scope.onmessage({ data });
});
