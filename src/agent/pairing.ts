import {
  DEFAULT_AGENT_PERMISSIONS,
  PAIRING_CODE_TTL_MS,
  validatePairingPermissions,
  type AgentClientIdentity,
  type AgentError,
  type AgentPairingCode,
} from '../contracts/agent.js';
import type { JobLogger } from '../contracts/logging.js';
import { agentError, invalidRequest, requestError } from './errors.js';
import { createPairingCodeValue, normalizePairingCode, randomId, randomSecret } from './ids.js';
import type { AgentAuthenticator, AgentClientStore, AgentCredentialVault } from './types.js';

/**
 * 客户端配对与凭据。
 *
 * 设计要点：
 * - 配对码一次性、5 分钟有效；用户在自己的 Agent 端输入，不在 URL 或日志里传递；
 * - 配对成功后签发 `clientId` 与密钥；密钥只经系统凭据库（或插件目录独立文件）保存，
 *   配对返回值是唯一一次对外暴露；
 * - 客户端自报的 `displayName` 只用于展示，**不是认证依据**，与 `clientId` 分开存储；
 * - 失败尝试有计数与锁定，避免本机其它进程暴力猜测配对码。
 */

export const CREDENTIAL_TOKEN_PREFIX = 'peagent1';

export function formatCredentialToken(clientId: string, secret: string): string {
  return `${CREDENTIAL_TOKEN_PREFIX}.${clientId}.${secret}`;
}

export function parseCredentialToken(token: string | null): { clientId: string; secret: string } | null {
  if (!token) return null;
  const parts = token.trim().split('.');
  if (parts.length !== 3) return null;
  const [prefix, clientId, secret] = parts;
  if (prefix !== CREDENTIAL_TOKEN_PREFIX || !clientId || !secret) return null;
  if (!/^[A-Za-z0-9-]{4,64}$/.test(clientId) || !/^[A-Za-z0-9]{16,64}$/.test(secret)) return null;
  return { clientId, secret };
}

function secretsEqual(left: string, right: string): boolean {
  if (left.length !== right.length) return false;
  let diff = 0;
  for (let index = 0; index < left.length; index += 1) {
    diff |= left.charCodeAt(index) ^ right.charCodeAt(index);
  }
  return diff === 0;
}

function sanitizeDisplayName(value: string | null): string {
  const cleaned = (value ?? '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 80);
  return cleaned || '未命名客户端';
}

export interface AgentAuthenticatorOptions {
  clients: AgentClientStore;
  credentials: AgentCredentialVault;
  logger: JobLogger;
  now?: () => string;
  ttlMs?: number;
  /** 连续失败次数上限；达到后锁定一段时间。 */
  maxFailures?: number;
  lockoutMs?: number;
  codeFactory?: () => string;
  idFactory?: () => string;
  secretFactory?: () => string;
}

interface CodeEntry {
  normalized: string;
  code: AgentPairingCode;
}

export function createAgentAuthenticator(options: AgentAuthenticatorOptions): AgentAuthenticator {
  const now = options.now ?? (() => new Date().toISOString());
  const ttlMs = options.ttlMs ?? PAIRING_CODE_TTL_MS;
  const maxFailures = Math.max(1, options.maxFailures ?? 8);
  const lockoutMs = options.lockoutMs ?? 60_000;
  const codeFactory = options.codeFactory ?? createPairingCodeValue;
  const idFactory = options.idFactory ?? (() => randomId(10));
  const secretFactory = options.secretFactory ?? (() => randomSecret(32));
  const codes = new Map<string, CodeEntry>();
  let failures = 0;
  let lockoutUntil = 0;

  const prune = (): void => {
    const nowMs = Date.parse(now());
    for (const [key, entry] of codes) {
      if (Date.parse(entry.code.expiresAt) <= nowMs) codes.delete(key);
    }
  };

  const noteFailure = (): AgentError => {
    failures += 1;
    if (failures >= maxFailures) {
      lockoutUntil = Date.parse(now()) + lockoutMs;
      failures = 0;
      options.logger.warn('配对失败次数过多，暂时锁定配对', { lockoutMs });
    }
    return agentError('unauthenticated', '配对码无效或已使用，请重新生成配对码');
  };

  return {
    createPairingCode(grant = {}) {
      const permissions = [...(grant.permissions ?? DEFAULT_AGENT_PERMISSIONS)];
      const issues = validatePairingPermissions(permissions);
      if (issues.length > 0) {
        throw invalidRequest(`配对权限不合法：${issues.join('；')}`, { issues });
      }
      prune();
      const createdAt = now();
      const code: AgentPairingCode = {
        code: codeFactory(),
        createdAt,
        expiresAt: new Date(Date.parse(createdAt) + ttlMs).toISOString(),
        permissions,
      };
      codes.set(normalizePairingCode(code.code), { normalized: normalizePairingCode(code.code), code });
      return code;
    },

    async pair(input) {
      const nowMs = Date.parse(now());
      if (nowMs < lockoutUntil) {
        return {
          ok: false,
          client: null,
          token: null,
          error: agentError('rate_limited', '配对失败次数过多，请稍后再试', {
            retryable: true,
            details: { retryAfterMs: lockoutUntil - nowMs },
          }),
        };
      }
      const normalized = normalizePairingCode(input.code ?? '');
      if (!normalized) {
        return { ok: false, client: null, token: null, error: agentError('invalid_request', '配对码不能为空') };
      }
      // 先查再判过期：这样能区分"码已过期"和"码不存在"，不会把过期误报成伪造。
      const entry = codes.get(normalized);
      if (!entry) {
        return { ok: false, client: null, token: null, error: noteFailure() };
      }
      if (Date.parse(entry.code.expiresAt) <= nowMs) {
        codes.delete(normalized);
        return {
          ok: false,
          client: null,
          token: null,
          error: agentError('invalid_request', '配对码已过期（5 分钟），请重新生成'),
        };
      }

      const clientId = `client-${idFactory()}`;
      const secret = secretFactory();
      const identity: AgentClientIdentity = {
        clientId,
        displayName: sanitizeDisplayName(input.displayName),
        pairedAt: now(),
        permissions: [...entry.code.permissions],
        revokedAt: null,
      };
      await options.clients.save(identity);
      try {
        await options.credentials.put(clientId, secret);
      } catch (error) {
        await options.clients.save({ ...identity, revokedAt: now() });
        options.logger.error('配对凭据保存失败', { clientId });
        throw requestError('internal', `凭据保存失败：${(error as Error).message}`, {
          details: { clientId, retryable: true },
        });
      }
      codes.delete(normalized);
      failures = 0;
      options.logger.info('客户端已配对', { clientId, displayName: identity.displayName });
      return { ok: true, client: identity, token: formatCredentialToken(clientId, secret), error: null };
    },

    async authenticate(token) {
      const parsed = parseCredentialToken(token);
      if (!parsed) return null;
      const identity = await options.clients.get(parsed.clientId);
      if (!identity || identity.revokedAt) return null;
      const stored = await options.credentials.resolve(parsed.clientId);
      if (!stored || !secretsEqual(stored, parsed.secret)) return null;
      return identity;
    },

    async revoke(clientId) {
      const identity = await options.clients.get(clientId);
      if (!identity) return null;
      const revoked: AgentClientIdentity = { ...identity, revokedAt: now() };
      await options.clients.save(revoked);
      try {
        await options.credentials.remove(clientId);
      } catch (error) {
        options.logger.warn('撤销凭据时删除密钥失败', { clientId, reason: (error as Error).message });
      }
      options.logger.info('客户端凭据已撤销', { clientId });
      return revoked;
    },

    async listClients() {
      return options.clients.list();
    },

    pendingPairingCodeCount() {
      prune();
      return codes.size;
    },
  };
}
