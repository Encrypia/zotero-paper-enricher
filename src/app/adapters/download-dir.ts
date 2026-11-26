/** 浏览器下载目录探测与设置持久化（设置页与查找全文共用）。 */

export interface DownloadDirState {
  /** 是否启用“浏览器下载 PDF 检测”。 */
  enabled: boolean;
  /** 实际目录（自动探测或保留上次结果）。 */
  dir: string;
}

const DIR_KEY = 'fulltext.downloadDir';
const ENABLED_KEY = 'fulltext.downloadDetect';

type PrefAccess = {
  get(key: string): unknown;
  set(key: string, value: unknown): void;
};

export function readDownloadState(prefs: PrefAccess): DownloadDirState {
  const enabled = prefs.get(ENABLED_KEY) !== false;
  const raw = prefs.get(DIR_KEY);
  return { enabled, dir: typeof raw === 'string' ? raw : '' };
}

export function saveDownloadState(prefs: PrefAccess, state: Partial<DownloadDirState>): DownloadDirState {
  const current = readDownloadState(prefs);
  const next: DownloadDirState = {
    enabled: state.enabled ?? current.enabled,
    dir: state.dir ?? current.dir,
  };
  prefs.set(ENABLED_KEY, next.enabled);
  prefs.set(DIR_KEY, next.dir);
  return next;
}

interface FsApi {
  join: (...parts: string[]) => string;
  getChildren: (path: string) => Promise<string[]>;
  stat: (path: string) => Promise<{ lastModified?: number }>;
  readUTF8: (path: string) => Promise<string>;
  env: (name: string) => string | null;
  home: string;
}

function fs(): FsApi | null {
  try {
    const g = globalThis as unknown as {
      ChromeUtils?: { importESModule?(url: string): Record<string, unknown> };
      Services?: { env?: { get(name: string): string | null } };
    };
    const load = (url: string): Record<string, unknown> => {
      try { return g.ChromeUtils?.importESModule?.(url) ?? {}; } catch { return {}; }
    };
    const puModule = load('resource://gre/modules/PathUtils.sys.mjs') as { PathUtils?: { join(...p: string[]): string; homeDir?: string } };
    const ioModule = load('resource://gre/modules/IOUtils.sys.mjs') as {
      IOUtils?: {
        getChildren(p: string): Promise<string[]>;
        stat(p: string): Promise<{ lastModified?: number }>;
        readUTF8(p: string): Promise<string>;
      };
    };
    const globals = globalThis as unknown as {
      PathUtils?: { join(...p: string[]): string; homeDir?: string };
      IOUtils?: {
        getChildren(p: string): Promise<string[]>;
        stat(p: string): Promise<{ lastModified?: number }>;
        readUTF8(p: string): Promise<string>;
      };
    };
    const PU = puModule.PathUtils ?? globals.PathUtils;
    const IO = ioModule.IOUtils ?? globals.IOUtils;
    if (!PU || !IO) return null;
    return {
      join: PU.join.bind(PU),
      getChildren: IO.getChildren.bind(IO),
      stat: IO.stat.bind(IO),
      readUTF8: IO.readUTF8.bind(IO),
      env: (name: string) => g.Services?.env?.get(name) ?? null,
      home: PU.homeDir ?? '',
    };
  } catch {
    return null;
  }
}

/** 读取 Chrome/Edge 配置里的下载目录；没有则回落到 ~/Downloads、~/下载。 */
export async function detectDownloadDir(): Promise<string> {
  const api = fs();
  if (!api) return '';
  const localAppData = api.env('LOCALAPPDATA') ?? '';
  const profile = api.env('USERPROFILE') ?? api.home;
  const candidates: string[] = [];
  for (const browser of [
    ['Microsoft', 'Edge', 'User Data'],
    ['Google', 'Chrome', 'User Data'],
  ]) {
    for (const name of ['Default', 'Profile 1', 'Profile 2']) {
      candidates.push(api.join(localAppData, ...browser, name, 'Preferences'));
    }
  }
  for (const file of candidates) {
    try {
      const parsed = JSON.parse(await api.readUTF8(file)) as {
        download?: { default_directory?: string };
        savefile?: { default_directory?: string };
      };
      const dir = parsed.download?.default_directory ?? parsed.savefile?.default_directory;
      if (dir) return dir;
    } catch {
      // 该浏览器未安装或无配置。
    }
  }
  for (const name of ['Downloads', '下载']) {
    const dir = api.join(profile, name);
    try {
      await api.getChildren(dir);
      return dir;
    } catch {
      // 目录不存在。
    }
  }
  return '';
}

/** 扫描目录里指定时间之后（或文件名命中标题）的 PDF。 */
export async function findNewPdf(
  dir: string,
  since: number,
  title: string,
): Promise<{ file: string; time: number } | null> {
  const api = fs();
  if (!api || !dir) return null;
  const tokens = String(title)
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fff]+/g, ' ')
    .split(' ')
    .filter((word) => word.length >= 4)
    .slice(0, 6);
  const need = Math.max(2, Math.ceil(tokens.length * 0.6));
  let names: string[] = [];
  try {
    names = await api.getChildren(dir);
  } catch {
    return null;
  }
  let best: { file: string; time: number } | null = null;
  for (const name of names) {
    if (!/\.pdf$/i.test(name)) continue;
    let time = 0;
    try {
      time = (await api.stat(name)).lastModified ?? 0;
    } catch {
      continue;
    }
    const base = String(name).split(/[\\/]/).pop() ?? '';
    const hits = tokens.filter((token) => base.toLowerCase().includes(token)).length;
    const matched = tokens.length > 0 && hits >= need;
    if (!matched && time <= since) continue;
    if (!best || time > best.time) best = { file: name, time };
  }
  return best;
}


/** 目录是否可读（存在且能列出内容）。 */
export async function isDirReadable(dir: string): Promise<boolean> {
  const api = fs();
  if (!api || !dir) return false;
  try {
    await api.getChildren(dir);
    return true;
  } catch {
    return false;
  }
}

export interface DownloadProbeResult {
  dir: string;
  /** 失败原因（成功时为空串）。 */
  error: string;
}

/** 自动探测并说明失败原因（设置页「获取」用）。 */
export async function probeDownloadDir(): Promise<DownloadProbeResult> {
  const api = fs();
  if (!api) return { dir: '', error: '文件系统接口不可用（PathUtils/IOUtils 未加载）' };
  const dir = await detectDownloadDir();
  if (dir) return { dir, error: '' };
  return { dir: '', error: '未在浏览器配置或默认目录中找到可用的下载目录，请手动填写' };
}
