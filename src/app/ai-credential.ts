import type { CredentialStore } from './adapters/credentials.js';

/**
 * AI 密钥的存取。
 *
 * 约定：
 * - 一个服务商一个凭据槽，切换服务商时各用各的 Key；
 * - 密钥本体只进系统凭据库（`Services.logins`，不可用时退回数据目录内的独立文件），
 *   偏好设置里只保存**引用**（形如 `pe-ai.openai`），界面只显示遮蔽后的标签。
 */
export function aiCredentialId(providerId: string): string {
  const safe = /^[a-z0-9-]+$/i.test(providerId) ? providerId.toLowerCase() : 'custom';
  return `pe-ai.${safe}`;
}

export interface AiCredentialManager {
  /** 该服务商对应的凭据引用（不含密钥本体）。 */
  refFor(providerId: string): string;
  /** 保存密钥并返回引用。 */
  save(providerId: string, secret: string): Promise<string>;
  /** 清除该服务商的密钥。 */
  clear(providerId: string): Promise<void>;
  /** 已有密钥则返回引用，否则 null。 */
  check(providerId: string): Promise<string | null>;
  /** 已保存密钥的遮蔽显示（例如 `sk-…a1b2`）；没有密钥时 null。 */
  masked(providerId: string): Promise<string | null>;
}

/**
 * 密钥的遮蔽显示：保留头部一小段与末 4 位，中间省略。
 * 只用于界面显示，不能反推出密钥本体。
 */
export function maskApiKey(secret: string): string {
  const value = secret.trim();
  if (!value) return '';
  if (value.length <= 12) return `${'•'.repeat(8)}${value.slice(-2)}`;
  return `${value.slice(0, 3)}…${value.slice(-4)}`;
}

export function createAiCredentialManager(store: CredentialStore): AiCredentialManager {
  return {
    refFor: aiCredentialId,
    async save(providerId, secret) {
      const id = aiCredentialId(providerId);
      const trimmed = secret.trim();
      if (!trimmed) throw new Error('API Key 不能为空');
      await store.store(id, trimmed);
      return id;
    },
    async clear(providerId) {
      await store.remove(aiCredentialId(providerId));
    },
    async check(providerId) {
      const id = aiCredentialId(providerId);
      return (await store.resolve(id)) !== null ? id : null;
    },
    async masked(providerId) {
      const secret = await store.resolve(aiCredentialId(providerId));
      return secret ? maskApiKey(secret) : null;
    },
  };
}
