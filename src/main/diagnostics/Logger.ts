import type { LogEntry, LogLevel } from '../../shared/types';
import { redactSecrets } from '../../shared/redact';

export interface LoggerOptions {
  capacity?: number;
  now?: () => Date;
  onEntry?: (entry: LogEntry) => void;
}

/** 轻量环形日志缓存：诊断页展示最近记录，敏感信息由调用方负责脱敏。 */
export class Logger {
  private readonly entries: LogEntry[] = [];
  private readonly capacity: number;
  private readonly now: () => Date;
  private readonly onEntry?: (entry: LogEntry) => void;

  constructor(options: LoggerOptions = {}) {
    this.capacity = Math.max(50, Math.trunc(options.capacity ?? 500));
    this.now = options.now ?? (() => new Date());
    if (options.onEntry) this.onEntry = options.onEntry;
  }

  debug(module: string, message: string): void {
    this.write('debug', module, message);
  }

  info(module: string, message: string): void {
    this.write('info', module, message);
  }

  warn(module: string, message: string): void {
    this.write('warn', module, message);
  }

  error(module: string, message: string): void {
    this.write('error', module, message);
  }

  list(): LogEntry[] {
    return [...this.entries];
  }

  clear(): void {
    this.entries.length = 0;
  }

  toText(): string {
    return this.entries
      .map((entry) => `${entry.time} [${entry.level.toUpperCase()}] ${entry.module}: ${entry.message}`)
      .join('\n');
  }

  private write(level: LogLevel, module: string, message: string): void {
    const entry: LogEntry = { time: this.now().toISOString(), level, module, message: redactSecrets(message) };
    this.entries.push(entry);
    if (this.entries.length > this.capacity) {
      this.entries.splice(0, this.entries.length - this.capacity);
    }
    if (this.onEntry) {
      try {
        this.onEntry(entry);
      } catch {
        // 日志监听器异常不应影响主流程
      }
    }
  }
}
