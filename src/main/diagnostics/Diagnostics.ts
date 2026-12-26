import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { deflateRawSync } from 'node:zlib';
import type { DiagnosticsSummary } from '../../shared/api';
import type { LogEntry, MediaCandidate, OperationResult, TaskView } from '../../shared/types';
import type { AppSettings } from '../../shared/settings';
import type { SettingsStore } from '../app/SettingsStore';
import type { Logger } from './Logger';

export interface DiagnosticsEnvironment {
  appVersion: string;
  electronVersion: string;
  chromeVersion: string;
  nodeVersion: string;
  platform: string;
  arch: string;
  osRelease: string;
  locale: string;
}

export interface DiagnosticsOptions {
  logger: Logger;
  settingsStore: SettingsStore;
  environment: DiagnosticsEnvironment;
  getCandidates: () => MediaCandidate[];
  getTasks: () => TaskView[];
  getKeys: () => unknown[];
  checkFfmpeg: (ffmpegPath: string) => Promise<boolean>;
  /** 诊断包输出目录 */
  exportDir: string;
  now?: () => Date;
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? (0xedb88320 ^ (c >>> 1)) >>> 0 : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(data: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of data) {
    crc = (CRC_TABLE[(crc ^ byte) & 0xff] ?? 0) ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/** 生成最小 ZIP（deflate 压缩，无加密），供诊断包使用。 */
export function createZip(files: { name: string; data: string | Buffer }[]): Buffer {
  const localChunks: Buffer[] = [];
  const centralChunks: Buffer[] = [];
  let offset = 0;
  for (const file of files) {
    const name = Buffer.from(file.name, 'utf8');
    const data = typeof file.data === 'string' ? Buffer.from(file.data, 'utf8') : file.data;
    const compressed = deflateRawSync(data);
    const checksum = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(8, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0, 12);
    local.writeUInt32LE(checksum, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    localChunks.push(local, name, compressed);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(8, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0, 14);
    central.writeUInt32LE(checksum, 16);
    central.writeUInt32LE(compressed.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);
    centralChunks.push(central, name);
    offset += local.length + name.length + compressed.length;
  }
  const centralSize = centralChunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(centralSize, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(0, 20);
  return Buffer.concat([...localChunks, ...centralChunks, end]);
}

/** 把文本里的 URL 统一裁掉路径与查询串，避免把带令牌的链接带出去。 */
export function sanitizeUrls(text: string): string {
  return text.replace(/https?:\/\/[^\s"'<>]+/g, (match) => {
    try {
      const parsed = new URL(match);
      return `${parsed.origin}/…`;
    } catch {
      return '<url>';
    }
  });
}

function formatTimestamp(date: Date): string {
  const pad = (value: number): string => String(value).padStart(2, '0');
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
}

export class Diagnostics {
  private readonly options: DiagnosticsOptions;
  private readonly now: () => Date;

  constructor(options: DiagnosticsOptions) {
    this.options = options;
    this.now = options.now ?? (() => new Date());
  }

  async summary(): Promise<DiagnosticsSummary> {
    const settings = this.options.settingsStore.get();
    const ffmpegAvailable = await this.options
      .checkFfmpeg(settings.downloads.ffmpegPath)
      .catch(() => false);
    const logs = this.options.logger.list();
    return {
      generatedAt: this.now().toISOString(),
      ...this.options.environment,
      ffmpegPath: settings.downloads.ffmpegPath,
      ffmpegAvailable,
      candidates: this.options.getCandidates().length,
      tasks: this.options.getTasks().length,
      keys: this.options.getKeys().length,
      recentProblems: logs.filter((entry) => entry.level === 'warn' || entry.level === 'error').length,
    };
  }

  getLogs(): LogEntry[] {
    return this.options.logger.list();
  }

  clearLogs(): void {
    this.options.logger.clear();
  }

  summaryText(summary: DiagnosticsSummary): string {
    const lines = [
      'StreamSnifferD 诊断摘要',
      `生成时间：${summary.generatedAt}`,
      `应用版本：${summary.appVersion}`,
      `Electron：${summary.electronVersion}`,
      `Chromium：${summary.chromeVersion}`,
      `Node：${summary.nodeVersion}`,
      `系统：${summary.platform} ${summary.arch} (${summary.osRelease})`,
      `语言：${summary.locale}`,
      `ffmpeg：${summary.ffmpegPath}（${summary.ffmpegAvailable ? '可用' : '不可用'}）`,
      `候选：${summary.candidates}，任务：${summary.tasks}，密钥：${summary.keys}`,
      `警告/错误日志：${summary.recentProblems}`,
    ];
    return lines.join('\n');
  }

  redactedSettings(): unknown {
    const settings: AppSettings = this.options.settingsStore.get();
    return {
      ...settings,
      downloads: {
        ...settings.downloads,
        outputDir: settings.downloads.outputDir.trim() ? '<自定义目录>' : '',
        ffmpegPath: settings.downloads.ffmpegPath.trim() && settings.downloads.ffmpegPath.trim() !== 'ffmpeg'
          ? '<自定义 ffmpeg 路径>'
          : settings.downloads.ffmpegPath,
      },
    };
  }

  private redactedTasks(): unknown {
    return this.options.getTasks().map((view) => {
      const task = view.task;
      return {
        id: task.id,
        title: task.title,
        status: task.status,
        createdAt: task.createdAt,
        updatedAt: task.updatedAt,
        completedUnits: task.completedUnits,
        totalUnits: task.totalUnits,
        bytesDownloaded: task.bytesDownloaded,
        totalDurationSec: task.totalDurationSec,
        errorCode: task.error?.code,
        errorMessage: task.error ? sanitizeUrls(task.error.message) : undefined,
      };
    });
  }

  async exportZip(): Promise<OperationResult> {
    try {
      const summary = await this.summary();
      const logText = sanitizeUrls(this.options.logger.toText());
      const files = [
        { name: 'summary.txt', data: this.summaryText(summary) },
        { name: 'logs.txt', data: logText || '（无日志）' },
        { name: 'settings.json', data: JSON.stringify(this.redactedSettings(), null, 2) },
        { name: 'tasks.json', data: JSON.stringify(this.redactedTasks(), null, 2) },
      ];
      const zip = createZip(files);
      await mkdir(this.options.exportDir, { recursive: true });
      const filePath = join(
        this.options.exportDir,
        `streamsniffer-diagnostics-${formatTimestamp(this.now())}.zip`,
      );
      await writeFile(filePath, zip);
      return { ok: true, path: filePath, message: '诊断包已生成。' };
    } catch (error) {
      return { ok: false, error: `导出诊断包失败：${error instanceof Error ? error.message : String(error)}` };
    }
  }
}
