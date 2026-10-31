import type { AiCredentialProvider } from './types.js';

/**
 * 内存凭据提供者：测试，或调用方已自行取出密钥的场景。
 *
 * 只做 credentialId → 密钥的查表，不持久化、不记录日志；
 * 缺失或空串返回 null，避免空白密钥被当成有效凭据发请求。
 */
export function createMemoryCredentialProvider(
  secrets: Record<string, string | null | undefined> = {},
): AiCredentialProvider {
  return {
    resolve(credentialId) {
      const secret = secrets[credentialId];
      return typeof secret === 'string' && secret.trim() ? secret : null;
    },
  };
}
