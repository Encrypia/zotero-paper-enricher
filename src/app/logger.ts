import { createLogger, type LoggerOptions } from '../core/index.js';
import type { JobLogger, LogEntry, LogLevel } from '../contracts/logging.js';
import type { RuntimeZotero } from './runtime.js';

const LEVEL_NUMBERS: Readonly<Record<LogLevel, number>> = {
  debug: 2,
  info: 3,
  warn: 4,
  error: 5,
};

/**
 * 把已脱敏的日志条目写到 Zotero 调试输出。
 *
 * 脱敏在 `createLogger()` 内完成，本 sink 只做格式转换；
 * 因此即使 sink 被替换也不会把密钥写出去（条目已是脱敏后的值）。
 */
export function createZoteroLogSink(zotero: RuntimeZotero) {
  return {
    write(entry: LogEntry): void {
      const fields = Object.keys(entry.fields).length ? ` ${JSON.stringify(entry.fields)}` : '';
      const line = `[paper-enricher] ${entry.scope} ${entry.level}: ${entry.message}${fields}`;
      if (zotero.debug) zotero.debug(line, LEVEL_NUMBERS[entry.level]);
      else if (entry.level === 'error' && zotero.logError) zotero.logError(new Error(line));
    },
  };
}

export interface AppLoggerOptions {
  zotero: RuntimeZotero;
  level?: LogLevel;
  scope?: string;
  now?: () => string;
}

/** 与应用生命周期绑定的根日志器。 */
export function createAppLogger(options: AppLoggerOptions): JobLogger {
  const loggerOptions: LoggerOptions = {
    sink: createZoteroLogSink(options.zotero),
    scope: options.scope ?? 'app',
    level: options.level ?? 'info',
    now: options.now,
  };
  return createLogger(loggerOptions);
}
