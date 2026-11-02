import type { AiCredentialProvider } from '../../modules/ai/index.js';
import type { RuntimeServices, RuntimeZotero } from '../runtime.js';

/** 凭据可用的后端。`logins` 为系统凭据库，`file` 为插件数据目录内独立文件。 */
export type CredentialBackendKind = 'logins' | 'file';

export interface CredentialStore {
  readonly backend: CredentialBackendKind;
  resolve(credentialId: string): Promise<string | null>;
  store(credentialId: string, secret: string): Promise<void>;
  remove(credentialId: string): Promise<void>;
  list(): Promise<string[]>;
}

export interface CredentialStoreOptions {
  zotero: RuntimeZotero;
  services?: RuntimeServices;
  /** 强制指定后端（测试或排障用）。 */
  prefer?: CredentialBackendKind;
  /** 文件后端的目录；缺省 `<DataDirectory>/paper-enricher`。 */
  directory?: string;
}

const LOGIN_ORIGIN = 'https://paper-enricher.invalid/';
const LOGIN_REALM = 'paper-enricher';
const CREDENTIALS_FILE = 'credentials.json';

interface LoginInfo {
  username: string;
  password: string;
  origin?: string;
}

import { joinLocalPath } from './local-path.js';

function joinPath(directory: string, name: string): string {
  return joinLocalPath(directory, name);
}

/** 探测系统凭据库：任何异常都视为不可用，绝不让启动失败。 */
function probeLogins(services: RuntimeServices | undefined): boolean {
  const logins = services?.logins;
  if (!logins) return false;
  try {
    logins.searchLogins({ origin: LOGIN_ORIGIN, httpRealm: LOGIN_REALM });
    return true;
  } catch {
    return false;
  }
}

/**
 * 凭据存储。
 *
 * 约定：
 * - prefs 只保存 `credentialId`（引用），密钥本体永不进 prefs、日志或导出；
 * - 优先使用系统凭据库（`Services.logins`）；该服务在某些 Zotero 构建中可能不可用，
 *   此时退化为 `<DataDirectory>/paper-enricher/credentials.json`，
 *   该文件与 Zotero 数据库分离，导出功能不会读取它。
 */
export function createCredentialStore(options: CredentialStoreOptions): CredentialStore {
  const { zotero, services } = options;
  const loginsAvailable = options.prefer === 'logins' ? true : probeLogins(services);
  const backend: CredentialBackendKind = loginsAvailable ? 'logins' : 'file';

  const directory =
    options.directory ?? (zotero.DataDirectory?.dir ? joinPath(zotero.DataDirectory.dir, 'paper-enricher') : null);
  const filePath = directory ? joinPath(directory, CREDENTIALS_FILE) : null;

  let fileCache: Record<string, string> | null = null;

  const readFile = async (): Promise<Record<string, string>> => {
    if (fileCache) return fileCache;
    if (!filePath || !zotero.File?.getContentsAsync) {
      fileCache = {};
      return fileCache;
    }
    try {
      const text = await zotero.File.getContentsAsync(filePath);
      const parsed = JSON.parse(text) as unknown;
      fileCache =
        parsed && typeof parsed === 'object' ? (parsed as Record<string, string>) : {};
    } catch {
      fileCache = {};
    }
    return fileCache;
  };

  const writeFile = async (values: Record<string, string>): Promise<void> => {
    if (!filePath || !zotero.File?.putContentsAsync) {
      throw new Error('无法写入凭据文件（Zotero.File 不可用）');
    }
    await zotero.File.createDirectoryIfMissingAsync?.(directory as string);
    await zotero.File.putContentsAsync(filePath, JSON.stringify(values, null, 2));
    fileCache = values;
  };

  const findLogin = (credentialId: string): LoginInfo | null => {
    const logins = services?.logins;
    if (!logins) return null;
    try {
      const found = logins.searchLogins({
        origin: LOGIN_ORIGIN,
        httpRealm: LOGIN_REALM,
      }) as LoginInfo[];
      return found.find((entry) => entry.username === credentialId) ?? null;
    } catch {
      return null;
    }
  };

  return {
    backend,

    async resolve(credentialId) {
      if (!credentialId) return null;
      if (backend === 'logins') return findLogin(credentialId)?.password ?? null;
      const values = await readFile();
      return values[credentialId] ?? null;
    },

    async store(credentialId, secret) {
      if (!credentialId.trim()) throw new Error('credentialId 不能为空');
      if (backend === 'logins') {
        const logins = services?.logins;
        if (!logins) throw new Error('系统凭据库不可用');
        const existing = findLogin(credentialId);
        if (existing) logins.removeLogin(existing);
        logins.addLogin({
          username: credentialId,
          password: secret,
          origin: LOGIN_ORIGIN,
          httpRealm: LOGIN_REALM,
        });
        return;
      }
      const values = { ...(await readFile()), [credentialId]: secret };
      await writeFile(values);
    },

    async remove(credentialId) {
      if (backend === 'logins') {
        const logins = services?.logins;
        const existing = findLogin(credentialId);
        if (logins && existing) logins.removeLogin(existing);
        return;
      }
      const values = { ...(await readFile()) };
      delete values[credentialId];
      await writeFile(values);
    },

    async list() {
      if (backend === 'logins') {
        const logins = services?.logins;
        if (!logins) return [];
        try {
          const found = logins.searchLogins({
            origin: LOGIN_ORIGIN,
            httpRealm: LOGIN_REALM,
          }) as LoginInfo[];
          return found.map((entry) => entry.username);
        } catch {
          return [];
        }
      }
      return Object.keys(await readFile());
    },
  };
}

/** 供 07 使用的只读凭据提供者：只按 id 取值，不暴露列表。 */
export function createAiCredentialProvider(store: CredentialStore): AiCredentialProvider {
  return {
    resolve(credentialId: string) {
      return store.resolve(credentialId);
    },
  };
}
