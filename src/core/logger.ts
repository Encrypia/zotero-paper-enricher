import { redactSecrets } from '../contracts/errors.js';
import type { JobLogger, LogEntry, LogFields, LogLevel, LogSink } from '../contracts/logging.js';

/** 字段名命中这些模式时整值丢弃，避免密钥、令牌、凭据进入日志。 */
const SENSITIVE_FIELD_PATTERN = /(api[_-]?key|secret|token|password|credential|authorization)/i;

/** 单值最大长度；避免把摘要或全文写进日志。 */
const MAX_FIELD_LENGTH = 500;

export interface LoggerOptions {
  sink: LogSink;
  scope?: string;
  jobId?: string | null;
  /** 低于该级别的日志被丢弃。默认 'info'。 */
  level?: LogLevel;
  now?: () => string;
}

const LEVEL_ORDER: Readonly<Record<LogLevel, number>> = { debug: 10, info: 20, warn: 30, error: 40 };

function sanitizeValue(value: unknown, depth = 0): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') return redactSecrets(value).slice(0, MAX_FIELD_LENGTH);
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (value instanceof Error) return redactSecrets(value.message).slice(0, MAX_FIELD_LENGTH);
  if (Array.isArray(value)) return value.slice(0, 50).map((item) => sanitizeValue(item, depth + 1));
  if (typeof value === 'object') {
    if (depth >= 3) return '[depth-limit]';
    const result: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      result[key] = SENSITIVE_FIELD_PATTERN.test(key) ? '[REDACTED]' : sanitizeValue(item, depth + 1);
    }
    return result;
  }
  return String(value);
}

function sanitizeFields(fields: LogFields | undefined): LogFields {
  if (!fields) return {};
  return sanitizeValue(fields) as LogFields;
}

/** 日志器：所有输出先脱敏再交给 sink，测试会校验密钥不会出现在条目里。 */
export function createLogger(options: LoggerOptions): JobLogger {
  const scope = options.scope ?? 'core';
  const jobId = options.jobId ?? null;
  const threshold = LEVEL_ORDER[options.level ?? 'info'];
  const now = options.now ?? (() => new Date().toISOString());

  const write = (level: LogLevel, message: string, fields?: LogFields): void => {
    if (LEVEL_ORDER[level] < threshold) return;
    const entry: LogEntry = {
      level,
      message: redactSecrets(message).slice(0, MAX_FIELD_LENGTH),
      scope,
      at: now(),
      jobId,
      fields: sanitizeFields(fields),
    };
    options.sink.write(entry);
  };

  const logger: JobLogger = {
    debug: (message, fields) => write('debug', message, fields),
    info: (message, fields) => write('info', message, fields),
    warn: (message, fields) => write('warn', message, fields),
    error: (message, fields) => write('error', message, fields),
    child: (childScope) => createLogger({ ...options, scope: `${scope}.${childScope}` }),
  };
  return logger;
}

export interface MemorySink extends LogSink {
  readonly entries: LogEntry[];
  clear(): void;
}

/** 内存 sink：测试与本地诊断使用，不写文件。 */
export function createMemorySink(): MemorySink {
  const entries: LogEntry[] = [];
  return {
    entries,
    write(entry) {
      entries.push(entry);
    },
    clear() {
      entries.length = 0;
    },
  };
}
