import { z } from 'zod';

export type ThemePreference = 'system' | 'light' | 'dark';
export type BrowserSourcePreference = 'embedded' | 'chrome' | 'edge' | 'yandex';

export interface DownloadSettings {
  concurrency: number;
  retries: number;
  timeoutMs: number;
  idleTimeoutMs: number;
  backoffBaseMs: number;
  liveMaxDurationSec: number;
  ffmpegPath: string;
  ffmpegEnabled: boolean;
  /** 空字符串表示使用系统下载目录下的 StreamSnifferD 文件夹 */
  outputDir: string;
  openFolderOnComplete: boolean;
}

export interface AppSettings {
  downloads: DownloadSettings;
  browserSource: BrowserSourcePreference;
  cdpPort: number;
  /** 可选：自定义外部浏览器可执行文件路径（未填时自动查找） */
  browserCustomPath: string;
  theme: ThemePreference;
  compact: boolean;
  trayEnabled: boolean;
  closeToTray: boolean;
  notificationsEnabled: boolean;
  clipboardWatch: boolean;
  complianceAcceptedAt?: string;
}

export type AppSettingsPatch = {
  [K in keyof AppSettings]?: AppSettings[K] extends object
    ? Partial<AppSettings[K]>
    : AppSettings[K];
};

const downloadSettingsSchema = z.object({
  concurrency: z.number().int().min(1).max(32),
  retries: z.number().int().min(0).max(20),
  timeoutMs: z.number().int().min(1000).max(120000),
  idleTimeoutMs: z.number().int().min(0).max(120000),
  backoffBaseMs: z.number().int().min(0).max(10000),
  liveMaxDurationSec: z.number().int().min(10).max(86400),
  ffmpegPath: z.string().min(1).max(2048),
  ffmpegEnabled: z.boolean(),
  outputDir: z.string().max(2048),
  openFolderOnComplete: z.boolean(),
});

export const appSettingsSchema = z.object({
  downloads: downloadSettingsSchema,
  browserSource: z.enum(['embedded', 'chrome', 'edge', 'yandex']),
  cdpPort: z.number().int().min(1).max(65535),
  browserCustomPath: z.string().max(2048),
  theme: z.enum(['system', 'light', 'dark']),
  compact: z.boolean(),
  trayEnabled: z.boolean(),
  closeToTray: z.boolean(),
  notificationsEnabled: z.boolean(),
  clipboardWatch: z.boolean(),
  complianceAcceptedAt: z.string().optional(),
});

export function defaultDownloadSettings(): DownloadSettings {
  return {
    concurrency: 8,
    retries: 5,
    timeoutMs: 20000,
    idleTimeoutMs: 30000,
    backoffBaseMs: 500,
    liveMaxDurationSec: 1800,
    ffmpegPath: 'ffmpeg',
    ffmpegEnabled: true,
    outputDir: '',
    openFolderOnComplete: false,
  };
}

export function defaultAppSettings(): AppSettings {
  return {
    downloads: defaultDownloadSettings(),
    browserSource: 'embedded',
    cdpPort: 9222,
    browserCustomPath: '',
    theme: 'system',
    compact: false,
    trayEnabled: true,
    closeToTray: false,
    notificationsEnabled: true,
    clipboardWatch: false,
  };
}

/** 将 patch 合并到 base 上（仅深合并 downloads，其余字段直接覆盖）。 */
export function mergeAppSettings(base: AppSettings, patch: AppSettingsPatch): AppSettings {
  const downloads = patch.downloads
    ? { ...base.downloads, ...stripUndefined(patch.downloads) }
    : base.downloads;
  const merged: AppSettings = { ...base, ...stripUndefined(patch), downloads };
  return merged;
}

function stripUndefined<T extends object>(value: T): T {
  const result: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (entry !== undefined) result[key] = entry;
  }
  return result as T;
}
