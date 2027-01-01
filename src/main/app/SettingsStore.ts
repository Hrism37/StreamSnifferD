import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import {
  appSettingsSchema,
  defaultAppSettings,
  mergeAppSettings,
  type AppSettings,
  type AppSettingsPatch,
} from '../../shared/settings';

type SettingsListener = (settings: AppSettings) => void;

export interface SettingsStoreOptions {
  filePath: string;
}

/**
 * 应用设置存储：JSON 文件持久化、zod 校验、patch 深合并、非法值拒绝写入。
 * 读取到损坏文件时备份为 *.bad-<时间戳> 并回退默认值。
 */
export class SettingsStore {
  private current: AppSettings = defaultAppSettings();
  private readonly listeners = new Set<SettingsListener>();
  private readonly filePath: string;
  private writeQueue: Promise<void> = Promise.resolve();

  constructor(options: SettingsStoreOptions) {
    this.filePath = options.filePath;
  }

  async init(): Promise<AppSettings> {
    let raw: string | undefined;
    try {
      raw = await readFile(this.filePath, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        await this.backupCorrupt().catch(() => undefined);
      }
      this.current = defaultAppSettings();
      await this.persist();
      return this.current;
    }
    try {
      const parsed = JSON.parse(raw) as unknown;
      const withDefaults = mergeStoredDefaults(this.current, parsed);
      this.current = appSettingsSchema.parse(withDefaults);
    } catch {
      await this.backupCorrupt().catch(() => undefined);
      this.current = defaultAppSettings();
      await this.persist();
    }
    return this.current;
  }

  get(): AppSettings {
    return cloneSettings(this.current);
  }

  onChanged(listener: SettingsListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  async update(patch: AppSettingsPatch): Promise<AppSettings> {
    const merged = mergeAppSettings(this.current, patch);
    let parsed: AppSettings;
    try {
      parsed = appSettingsSchema.parse(merged);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      throw new Error(`设置值不合法：${detail}`, { cause: error });
    }
    this.current = parsed;
    await this.persist();
    this.emit();
    return this.get();
  }

  async reset(): Promise<AppSettings> {
    this.current = defaultAppSettings();
    await this.persist();
    this.emit();
    return this.get();
  }

  async setComplianceAccepted(): Promise<AppSettings> {
    return this.update({ complianceAcceptedAt: new Date().toISOString() });
  }

  private async persist(): Promise<void> {
    const content = `${JSON.stringify(this.current, null, 2)}\n`;
    const target = this.filePath;
    this.writeQueue = this.writeQueue
      .catch(() => undefined)
      .then(async () => {
        await mkdir(dirname(target), { recursive: true });
        const tmp = `${target}.tmp-${process.pid}`;
        await writeFile(tmp, content, 'utf8');
        await rename(tmp, target);
      });
    await this.writeQueue;
  }

  private async backupCorrupt(): Promise<void> {
    const backup = `${this.filePath}.bad-${Date.now()}`;
    await rename(this.filePath, backup);
  }

  private emit(): void {
    const snapshot = this.get();
    for (const listener of [...this.listeners]) {
      try {
        listener(snapshot);
      } catch {
        // 忽略监听器异常
      }
    }
  }
}

function cloneSettings(settings: AppSettings): AppSettings {
  return {
    ...settings,
    downloads: { ...settings.downloads },
    ...(settings.complianceAcceptedAt !== undefined
      ? { complianceAcceptedAt: settings.complianceAcceptedAt }
      : {}),
  };
}

/** 读取的 JSON 可能是旧版本或缺字段：用 defaults 打底后合并。 */
function mergeStoredDefaults(defaults: AppSettings, parsed: unknown): unknown {
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return parsed;
  const value = parsed as Record<string, unknown>;
  const downloads =
    typeof value.downloads === 'object' && value.downloads !== null && !Array.isArray(value.downloads)
      ? { ...defaults.downloads, ...(value.downloads as Record<string, unknown>) }
      : defaults.downloads;
  return { ...defaults, ...value, downloads };
}
