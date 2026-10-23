/**
 * 日志契约。写入前必须脱敏：不得出现密钥、凭据、全文正文。
 */
export const LOG_LEVELS = ['debug', 'info', 'warn', 'error'] as const;

export type LogLevel = (typeof LOG_LEVELS)[number];

export interface LogFields {
  [key: string]: unknown;
}

export interface JobLogger {
  debug(message: string, fields?: LogFields): void;
  info(message: string, fields?: LogFields): void;
  warn(message: string, fields?: LogFields): void;
  error(message: string, fields?: LogFields): void;
  /** 派生带作用域的子日志器，例如 child('queue')。 */
  child(scope: string): JobLogger;
}

export interface LogEntry {
  level: LogLevel;
  /** 已脱敏的消息。 */
  message: string;
  /** 作用域，例如 'core.queue'。 */
  scope: string;
  at: string;
  jobId: string | null;
  fields: LogFields;
}

export interface LogSink {
  write(entry: LogEntry): void;
}

/** 测试与离线运行使用的空实现。 */
export function createNullLogger(): JobLogger {
  const noop = (): void => undefined;
  const logger: JobLogger = {
    debug: noop,
    info: noop,
    warn: noop,
    error: noop,
    child: () => logger,
  };
  return logger;
}
