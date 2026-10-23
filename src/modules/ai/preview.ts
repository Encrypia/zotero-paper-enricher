import { AI_MAX_PREVIEW_TICKETS } from './config.js';
import { stableHash } from './prompt.js';

export interface PreviewTicket {
  previewId: string;
  fingerprint: string;
  characters: number;
  estimatedInputTokens: number;
  createdAt: string;
  expiresAtMs: number;
}

export interface PreviewValidation {
  ok: boolean;
  reason: string | null;
}

export interface PreviewIssueInput {
  fingerprint: string;
  characters: number;
  estimatedInputTokens: number;
  nowIso: string;
}

export interface PreviewRegistry {
  issue(input: PreviewIssueInput): PreviewTicket;
  verify(previewId: string, fingerprint: string): PreviewValidation;
  size(): number;
  clear(): void;
}

export interface PreviewRegistryOptions {
  ttlMs: number;
  nowMs: () => number;
}

/**
 * 预览凭据登记表（会话内存）。
 *
 * previewId 绑定请求指纹：材料、结构或预算在预览后发生变化时，旧凭据不再有效。
 * 凭据在过期前可复用（批量重试仍持有同一份确认），过期或被清理后必须重新预览。
 */
export function createPreviewRegistry(options: PreviewRegistryOptions): PreviewRegistry {
  const tickets = new Map<string, PreviewTicket>();
  let counter = 0;

  const evictIfNeeded = (): void => {
    if (tickets.size <= AI_MAX_PREVIEW_TICKETS) return;
    const now = options.nowMs();
    for (const [id, ticket] of tickets) {
      if (ticket.expiresAtMs < now) tickets.delete(id);
    }
    while (tickets.size > AI_MAX_PREVIEW_TICKETS) {
      const oldest = tickets.keys().next();
      if (oldest.done) return;
      tickets.delete(oldest.value);
    }
  };

  return {
    issue(input: PreviewIssueInput): PreviewTicket {
      counter += 1;
      const previewId = `pv-${counter.toString(36)}-${stableHash(`${input.fingerprint}:${counter}`).slice(0, 8)}`;
      const ticket: PreviewTicket = {
        previewId,
        fingerprint: input.fingerprint,
        characters: input.characters,
        estimatedInputTokens: input.estimatedInputTokens,
        createdAt: input.nowIso,
        expiresAtMs: options.nowMs() + Math.max(0, options.ttlMs),
      };
      tickets.set(previewId, ticket);
      evictIfNeeded();
      return ticket;
    },
    verify(previewId: string, fingerprint: string): PreviewValidation {
      const id = previewId.trim();
      if (!id) return { ok: false, reason: '未提供材料预览确认，已拒绝发送' };
      const ticket = tickets.get(id);
      if (!ticket) return { ok: false, reason: '材料预览编号无效，已拒绝发送；请重新预览并确认' };
      if (options.nowMs() > ticket.expiresAtMs) {
        tickets.delete(id);
        return { ok: false, reason: '材料预览已过期，已拒绝发送；请重新预览并确认' };
      }
      if (ticket.fingerprint !== fingerprint) {
        return { ok: false, reason: '材料在预览后发生变化，已拒绝发送；请重新预览并确认' };
      }
      return { ok: true, reason: null };
    },
    size(): number {
      return tickets.size;
    },
    clear(): void {
      tickets.clear();
    },
  };
}
