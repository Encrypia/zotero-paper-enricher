import type { AiCredentialProvider } from '../../modules/ai/index.js';
import type { RuntimeServices, RuntimeZotero } from '../runtime.js';
import { joinLocalPath } from './local-path.js';

/** 系统凭据库中的一条记录（只声明本项目用到的字段）。 */
interface LoginRecord {
  username?: unknown;
  password?: unknown;
}

export type CredentialBackend = 'logins' | 'file';

export interface CredentialStore {
  readonly backend: CredentialBackend;
  /** 取回密钥本体；没有时返回 null（非字符串同样视为没有）。 */
  resolve(credentialId: string): Promise<string | null>;
  store(credentialId: string, secret: string): Promise<void>;
  remove(credentialId: string): Promise<void>;
  /** 已保存的 credentialId 列表；不含密钥本体。 */
  list(): Promise<string[]>;
}

export interface CredentialStoreOptions {
  zotero: RuntimeZotero;
  services?: RuntimeServices;
  /** 强制使用系统凭据库（测试用）；默认先探测，不可用则退化到文件。 */
  prefer?: 'logins';
  /** 凭据文件目录；默认 `<DataDirectory>/paper-enricher`。 */
  directory?: string;
}

const LOGIN_ORIGIN = 'https://paper-enricher.invalid/';
const LOGIN_REALM = 'paper-enricher';
const CREDENTIALS_FILE = 'credentials.json';

/** 已核对：`Services.logins` 在部分宿主尚未初始化，必须 try/catch 探测后降级。 */
function probeLogins(services?: RuntimeServices): boolean {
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
 * 密钥只进系统凭据库（`Services.logins`），不可用时退回
 * `<DataDirectory>/paper-enricher/credentials.json`；偏好设置只保存 credentialId 引用。
 */
export function createCredentialStore(options: CredentialStoreOptions): CredentialStore {
  const { zotero, services } = options;
  const loginsAvailable = options.prefer === 'logins' ? true : probeLogins(services);
  const backend: CredentialBackend = loginsAvailable ? 'logins' : 'file';
  const directory =
    options.directory ??
    (zotero.DataDirectory?.dir ? joinLocalPath(zotero.DataDirectory.dir, 'paper-enricher') : null);
  const filePath = directory ? joinLocalPath(directory, CREDENTIALS_FILE) : null;
  let fileCache: Record<string, unknown> | null = null;

  const readFile = async (): Promise<Record<string, unknown>> => {
    if (fileCache) return fileCache;
    const file = zotero.File;
    if (!filePath || !file?.getContentsAsync) {
      fileCache = {};
      return fileCache;
    }
    try {
      const text = await file.getContentsAsync(filePath);
      const parsed: unknown = JSON.parse(text);
      fileCache = parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
    } catch {
      fileCache = {};
    }
    return fileCache;
  };

  const writeFile = async (values: Record<string, unknown>): Promise<void> => {
    const file = zotero.File;
    if (!filePath || !file?.putContentsAsync) throw new Error('无法写入凭据文件（Zotero.File 不可用）');
    if (directory) await file.createDirectoryIfMissingAsync?.(directory);
    await file.putContentsAsync(filePath, JSON.stringify(values, null, 2));
    fileCache = values;
  };

  const findLogin = (credentialId: string): LoginRecord | null => {
    const logins = services?.logins;
    if (!logins) return null;
    try {
      const found = logins.searchLogins({ origin: LOGIN_ORIGIN, httpRealm: LOGIN_REALM }) as LoginRecord[];
      return found.find((entry) => entry.username === credentialId) ?? null;
    } catch {
      return null;
    }
  };

  return {
    backend,
    async resolve(credentialId) {
      if (!credentialId) return null;
      if (backend === 'logins') {
        const password = findLogin(credentialId)?.password;
        return typeof password === 'string' ? password : null;
      }
      const value = (await readFile())[credentialId];
      return typeof value === 'string' ? value : null;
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
      await writeFile({ ...(await readFile()), [credentialId]: secret });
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
          const found = logins.searchLogins({ origin: LOGIN_ORIGIN, httpRealm: LOGIN_REALM }) as LoginRecord[];
          return found.map((entry) => entry.username).filter((id): id is string => typeof id === 'string');
        } catch {
          return [];
        }
      }
      return Object.keys(await readFile());
    },
  };
}

/** 把 CredentialStore 适配成 07 需要的凭据提供者；只转发 credentialId，不暴露存储实现。 */
export function createAiCredentialProvider(store: CredentialStore): AiCredentialProvider {
  return {
    resolve(credentialId) {
      return store.resolve(credentialId);
    },
  };
}
