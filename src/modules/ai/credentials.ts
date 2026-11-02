import type { AiCredentialProvider } from './types.js';

/**
 * 内存凭据表。
 *
 * 生产环境由 12 注入读取 Zotero 安全存储的实现；本实现只用于测试和
 * 调用方已经自行取出密钥后转交的场景。密钥不落盘、不导出。
 */
export function createMemoryCredentialProvider(entries: Readonly<Record<string, string>>): AiCredentialProvider {
  const map = new Map(Object.entries(entries));
  return {
    resolve(credentialId: string): string | null {
      return map.get(credentialId) ?? null;
    },
  };
}
