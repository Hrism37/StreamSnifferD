import { randomUUID } from 'node:crypto';
import { copyFile, mkdir, readFile, rename, rm, stat, unlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import {
  DEFAULT_CONCURRENCY,
  DEFAULT_CONNECT_TIMEOUT_MS,
  DEFAULT_IDLE_TIMEOUT_MS,
  clampConcurrency,
  clampRetries,
} from '../../shared/constants';
import { isAppError, makeError, type AppError, type AppErrorShape } from '../../shared/errors';
import type {
  DownloadTask,
  EngineSettings,
  MediaPlaylist,
  TaskUnitState,
} from '../../shared/types';
import type { KeyManager } from '../keys/KeyManager';
import type { SessionTransport } from '../session/SessionTransport';
import { mergeFiles } from './merge';
import { remuxToMp4, checkFfmpeg } from './remux';
import { abortableSleep, downloadSegmentUnit } from './SegmentDownloader';
import { buildDownloadUnits, isFmp4Units, type DownloadUnit } from './units';

export interface DownloadEngineDeps {
  transport: SessionTransport;
  keyManager: KeyManager;
  settings?: Partial<EngineSettings>;
  downloadUnit?: typeof downloadSegmentUnit;
  remux?: typeof remuxToMp4;
  checkFfmpeg?: (ffmpegPath: string) => Promise<boolean>;
  onProgress?: (task: DownloadTask) => void;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  now?: () => number;
}

export interface StartTaskInput {
  playlistUrl: string;
  media: MediaPlaylist;
  workDir: string;
  /** 最终输出路径（绝对路径，不含扩展名） */
  outputBasePath: string;
  title?: string;
  pageUrl?: string;
  taskId?: string;
  settings?: Partial<EngineSettings>;
}

type StopReason = 'pause' | 'cancel' | 'fail';

interface ActiveEntry {
  controller: AbortController;
  reason: { value?: StopReason };
  firstFailure?: AppError;
  done: Promise<void>;
  resolveDone: () => void;
}

export function defaultEngineSettings(partial?: Partial<EngineSettings>): EngineSettings {
  return {
    concurrency: clampConcurrency(partial?.concurrency ?? DEFAULT_CONCURRENCY),
    retries: clampRetries(partial?.retries ?? 5),
    timeoutMs: positiveOr(partial?.timeoutMs, DEFAULT_CONNECT_TIMEOUT_MS),
    idleTimeoutMs: positiveOr(partial?.idleTimeoutMs, DEFAULT_IDLE_TIMEOUT_MS),
    backoffBaseMs: nonNegativeOr(partial?.backoffBaseMs, 500),
    ffmpegPath: partial?.ffmpegPath?.trim() || 'ffmpeg',
    ffmpegEnabled: partial?.ffmpegEnabled ?? true,
  };
}

function positiveOr(value: number | undefined, fallback: number): number {
  return value !== undefined && Number.isFinite(value) && value > 0 ? Math.trunc(value) : fallback;
}

function nonNegativeOr(value: number | undefined, fallback: number): number {
  return value !== undefined && Number.isFinite(value) && value >= 0 ? Math.trunc(value) : fallback;
}

function errorShape(error: AppError): AppErrorShape {
  return {
    code: error.code,
    message: error.message,
    ...(error.detail !== undefined ? { detail: error.detail } : {}),
    ...(error.httpStatus !== undefined ? { httpStatus: error.httpStatus } : {}),
    ...(error.retryable !== undefined ? { retryable: error.retryable } : {}),
  };
}

function toAppError(error: unknown): AppError {
  if (isAppError(error)) return error;
  if (error instanceof Error) return makeError('INTERNAL', error.message, { detail: error.stack }, error);
  return makeError('INTERNAL', String(error));
}

export function taskFilePath(workDir: string): string {
  return join(workDir, 'task.json');
}

/** 原子写入任务快照（tmp + rename）。 */
export async function saveTaskFile(task: DownloadTask): Promise<void> {
  const path = taskFilePath(task.workDir);
  await mkdir(task.workDir, { recursive: true });
  const tmp = `${path}.tmp`;
  await writeFile(tmp, JSON.stringify(task, null, 2), 'utf8');
  await rename(tmp, path);
}

export async function loadTaskFile(workDir: string): Promise<DownloadTask> {
  const raw = await readFile(taskFilePath(workDir), 'utf8');
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (cause) {
    throw makeError('INTERNAL', '任务记录损坏，无法恢复任务。', { detail: taskFilePath(workDir) }, cause);
  }
  const task = parsed as Partial<DownloadTask>;
  if (!task || typeof task.id !== 'string' || !task.playlist || !Array.isArray(task.units)) {
    throw makeError('INTERNAL', '任务记录缺少必要字段，无法恢复任务。', { detail: taskFilePath(workDir) });
  }
  return task as DownloadTask;
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

async function uniqueOutputPath(base: string, ext: string): Promise<string> {
  let candidate = `${base}.${ext}`;
  let n = 1;
  while (await pathExists(candidate)) {
    candidate = `${base} (${n}).${ext}`;
    n += 1;
  }
  return candidate;
}

async function moveFile(src: string, dest: string): Promise<void> {
  try {
    await rename(src, dest);
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code !== 'EXDEV') throw cause;
    await copyFile(src, dest);
    await unlink(src).catch(() => undefined);
  }
}

function defaultTitle(playlistUrl: string): string {
  try {
    const path = new URL(playlistUrl).pathname;
    const name = path.split('/').filter(Boolean).pop() ?? '';
    const cleaned = name.replace(/\.(m3u8?|mpd)(\?.*)?$/i, '').trim();
    return cleaned || 'video';
  } catch {
    return 'video';
  }
}

/**
 * HLS 下载引擎：密钥预检 → 分片并发池 → 合并 → ffmpeg remux。
 * 预检错误（DRM / 不支持播放列表 / 密钥获取失败）直接抛出 AppError；
 * 运行期错误（分片下载、合并、remux）记录在任务的 status/error 中并返回。
 */
export class DownloadEngine {
  private readonly active = new Map<string, ActiveEntry>();
  private readonly transport: SessionTransport;
  private readonly keyManager: KeyManager;
  private readonly baseSettings: EngineSettings;
  private readonly downloadUnitFn: typeof downloadSegmentUnit;
  private readonly remuxFn: typeof remuxToMp4;
  private readonly checkFfmpegFn: (ffmpegPath: string) => Promise<boolean>;
  private readonly onProgress?: (task: DownloadTask) => void;
  private readonly sleep: (ms: number, signal?: AbortSignal) => Promise<void>;
  private readonly now: () => number;
  private readonly ffmpegCache = new Map<string, boolean>();

  constructor(deps: DownloadEngineDeps) {
    this.transport = deps.transport;
    this.keyManager = deps.keyManager;
    this.baseSettings = defaultEngineSettings(deps.settings);
    this.downloadUnitFn = deps.downloadUnit ?? downloadSegmentUnit;
    this.remuxFn = deps.remux ?? remuxToMp4;
    this.checkFfmpegFn = deps.checkFfmpeg ?? checkFfmpeg;
    this.onProgress = deps.onProgress;
    this.sleep = deps.sleep ?? abortableSleep;
    this.now = deps.now ?? Date.now;
  }

  private settings(partial?: Partial<EngineSettings>): EngineSettings {
    return defaultEngineSettings({ ...this.baseSettings, ...partial });
  }

  /** 预检 + 启动。预检失败抛 AppError，且不会发起任何分片下载。 */
  async startTask(input: StartTaskInput): Promise<DownloadTask> {
    this.preflight(input.media);
    const settings = this.settings(input.settings);
    const keys = await this.resolveKeys(input.media);
    const units = buildDownloadUnits(input.media);
    const taskId = input.taskId ?? randomUUID();
    const task: DownloadTask = {
      id: taskId,
      playlistUrl: input.playlistUrl,
      ...(input.pageUrl ? { pageUrl: input.pageUrl } : {}),
      title: input.title?.trim() || defaultTitle(input.playlistUrl),
      createdAt: this.now(),
      updatedAt: this.now(),
      status: 'downloading',
      workDir: input.workDir,
      outputBasePath: input.outputBasePath,
      units: units.map((unit): TaskUnitState => ({ id: unit.id, kind: unit.kind, status: 'pending' })),
      playlist: input.media,
      drm: input.media.drm,
      settings,
      keys: this.keyManager.describe(input.media.segments),
      warnings: [],
      bytesDownloaded: 0,
      totalDurationSec: input.media.totalDuration,
      completedUnits: 0,
      totalUnits: units.length,
    };
    if (this.active.has(task.id)) {
      throw makeError('INTERNAL', `任务 ${task.id} 正在运行中`);
    }
    await saveTaskFile(task);
    return this.runTask(task, units, keys);
  }

  /** 从 task.json 恢复已暂停/失败的任务（已完成的直接返回）。 */
  async resumeTask(workDir: string): Promise<DownloadTask> {
    const task = await loadTaskFile(workDir);
    if (task.status === 'completed') return task;
    if (task.status === 'canceled') {
      throw makeError('INTERNAL', '任务已取消（临时文件已清理），请重新创建下载。');
    }
    if (this.active.has(task.id)) {
      throw makeError('INTERNAL', `任务 ${task.id} 正在运行中`);
    }
    this.preflight(task.playlist);
    const keys = await this.resolveKeys(task.playlist);
    const units = buildDownloadUnits(task.playlist);
    const existing = new Map(task.units.map((unit) => [unit.id, unit]));
    task.units = units.map((unit) => {
      const old = existing.get(unit.id);
      if (old && old.status === 'done') return old;
      return { id: unit.id, kind: unit.kind, status: 'pending' as const };
    });
    task.totalUnits = units.length;
    task.completedUnits = task.units.filter((unit) => unit.status === 'done').length;
    task.bytesDownloaded = task.units.reduce((sum, unit) => sum + (unit.bytes ?? 0), 0);
    task.keys = this.keyManager.describe(task.playlist.segments);
    task.error = undefined;
    task.status = 'downloading';
    task.updatedAt = this.now();
    await saveTaskFile(task);
    return this.runTask(task, units, keys);
  }

  async pauseTask(taskId: string): Promise<void> {
    const entry = this.active.get(taskId);
    if (!entry) return;
    entry.reason.value = 'pause';
    entry.controller.abort();
    await entry.done;
  }

  async cancelTask(taskId: string): Promise<void> {
    const entry = this.active.get(taskId);
    if (!entry) return;
    entry.reason.value = 'cancel';
    entry.controller.abort();
    await entry.done;
  }

  isActive(taskId: string): boolean {
    return this.active.has(taskId);
  }

  private preflight(media: MediaPlaylist): void {
    if (media.drm) {
      throw makeError('DRM_DETECTED', media.drm.message || '该视频使用 DRM 保护，本工具不支持下载。', { retryable: false });
    }
    if (media.segments.length === 0) {
      throw makeError('PLAYLIST_UNSUPPORTED', '播放列表没有可下载的分片。', { retryable: false });
    }
    if (!media.endList) {
      throw makeError('PLAYLIST_UNSUPPORTED', '该播放列表缺少 #EXT-X-ENDLIST（直播/进行中），当前版本仅支持已结束的 VOD。');
    }
  }

  private async resolveKeys(media: MediaPlaylist): Promise<Map<string, Buffer>> {
    const resolved = new Map<string, Buffer>();
    const seen = new Set<string>();
    for (const segment of media.segments) {
      const keyInfo = segment.key;
      if (!keyInfo) continue;
      if (keyInfo.declaredDrm || keyInfo.method !== 'AES-128') {
        throw makeError('DRM_DETECTED', '该视频使用 DRM 保护或非基础 AES-128 加密，本工具不支持下载。', { retryable: false });
      }
      if (!keyInfo.uri) {
        throw makeError('KEY_FORMAT_INVALID', '播放列表未给出密钥 URI，无法获取密钥。', { retryable: false });
      }
      if (seen.has(keyInfo.uri)) continue;
      seen.add(keyInfo.uri);
      const key = await this.keyManager.resolve(keyInfo);
      resolved.set(keyInfo.uri, key.key);
    }
    return resolved;
  }

  private async isFfmpegAvailable(ffmpegPath: string): Promise<boolean> {
    const cached = this.ffmpegCache.get(ffmpegPath);
    if (cached !== undefined) return cached;
    const ok = await this.checkFfmpegFn(ffmpegPath).catch(() => false);
    this.ffmpegCache.set(ffmpegPath, ok);
    return ok;
  }

  private notify(task: DownloadTask): void {
    try {
      this.onProgress?.(task);
    } catch {
      // 进度回调失败不影响下载
    }
  }

  private async runTask(task: DownloadTask, units: DownloadUnit[], keys: Map<string, Buffer>): Promise<DownloadTask> {
    const controller = new AbortController();
    let resolveDone: () => void = () => undefined;
    const done = new Promise<void>((resolve) => {
      resolveDone = resolve;
    });
    const entry: ActiveEntry = {
      controller,
      reason: {},
      done,
      resolveDone,
    };
    this.active.set(task.id, entry);
    const unitsSorted = [...units].sort((a, b) => a.order - b.order);
    const stateById = new Map(task.units.map((unit) => [unit.id, unit]));
    let saveChain: Promise<void> = Promise.resolve();
    const persist = (): Promise<void> => {
      saveChain = saveChain.then(() => saveTaskFile(task)).catch((error: unknown) => {
        throw toAppError(error);
      });
      return saveChain;
    };
    const touch = (): void => {
      task.updatedAt = this.now();
      this.notify(task);
    };
    const shapeTaskSnapshot = (): DownloadTask => task;
    void shapeTaskSnapshot;

    const pendingUnits = unitsSorted.filter((unit) => stateById.get(unit.id)?.status !== 'done');
    let nextIndex = 0;
    const concurrency = Math.max(1, Math.min(task.settings.concurrency, pendingUnits.length));

    const runOne = async (unit: DownloadUnit): Promise<void> => {
      const state = stateById.get(unit.id);
      if (!state) return;
      state.status = 'downloading';
      state.error = undefined;
      touch();
      const keyInfo = unit.keyInfo;
      const key = keyInfo?.uri ? keys.get(keyInfo.uri) : undefined;
      try {
        const result = await this.downloadUnitFn({
          unit,
          workDir: task.workDir,
          transport: this.transport,
          ...(key ? { key } : {}),
          signal: controller.signal,
          retries: task.settings.retries,
          timeoutMs: task.settings.timeoutMs,
          idleTimeoutMs: task.settings.idleTimeoutMs,
          backoffBaseMs: task.settings.backoffBaseMs,
          sleep: this.sleep,
          onAttempt: (info) => {
            state.attempts = info.attempt;
            if (info.error) state.error = info.error;
          },
        });
        state.status = 'done';
        state.bytes = result.bytes;
        state.attempts = result.attempts;
        state.error = undefined;
        task.completedUnits += 1;
        task.bytesDownloaded += result.bytes;
        try {
          await persist();
        } catch {
          // 任务记录保存失败不阻断下载，最终保存时会再次尝试
        }
        touch();
      } catch (error) {
        const appError = toAppError(error);
        const aborted = controller.signal.aborted || appError.code === 'TASK_CANCELED';
        if (aborted) {
          state.status = 'pending';
          state.error = undefined;
          throw appError;
        }
        state.status = 'failed';
        state.error = { code: appError.code, message: appError.message, ...(appError.detail ? { detail: appError.detail } : {}) };
        if (!entry.firstFailure) entry.firstFailure = appError;
        if (!entry.reason.value) {
          entry.reason.value = 'fail';
          controller.abort();
        }
        throw appError;
      }
    };

    const worker = async (): Promise<void> => {
      while (true) {
        if (entry.reason.value) return;
        const index = nextIndex;
        nextIndex += 1;
        const unit = pendingUnits[index];
        if (!unit) return;
        try {
          await runOne(unit);
        } catch {
          return;
        }
      }
    };

    try {
      await Promise.all(Array.from({ length: concurrency }, () => worker()));

      if (entry.reason.value === 'cancel') {
        task.status = 'canceled';
        task.error = { code: 'TASK_CANCELED', message: '已取消（已产生的临时文件已清理）' };
        touch();
        await rm(task.workDir, { recursive: true, force: true }).catch(() => undefined);
        return task;
      }
      if (entry.reason.value === 'pause') {
        task.status = 'paused';
        touch();
        await persist();
        return task;
      }
      if (entry.reason.value === 'fail') {
        const failure = entry.firstFailure ?? makeError('INTERNAL', '下载失败（未知原因）');
        task.status = 'failed';
        task.error = errorShape(failure);
        touch();
        await persist();
        return task;
      }

      // 全部分片完成 → 合并 → remux
      const plainPaths = unitsSorted.map((unit) => segmentPathsPlain(task.workDir, unit));
      for (const path of plainPaths) {
        if (!(await pathExists(path))) {
          throw makeError('INTERNAL', '合并失败：分片文件缺失', { detail: path });
        }
      }
      task.status = 'merging';
      touch();
      await persist();

      const fmp4 = isFmp4Units(unitsSorted);
      const mergedPath = join(task.workDir, fmp4 ? 'merged.mp4' : 'merged.ts');
      await mergeFiles(plainPaths, mergedPath);
      await mkdir(dirname(task.outputBasePath), { recursive: true });

      const ffmpegOk = task.settings.ffmpegEnabled && (await this.isFfmpegAvailable(task.settings.ffmpegPath));
      if (!ffmpegOk) {
        const ext = fmp4 ? 'mp4' : 'ts';
        const finalPath = await uniqueOutputPath(task.outputBasePath, ext);
        await moveFile(mergedPath, finalPath);
        task.mergedPath = undefined;
        task.outputPath = finalPath;
        if (!fmp4) {
          task.warnings.push({
            code: 'FFMPEG_MISSING',
            message: '未找到 ffmpeg，已保留合并后的 TS 文件。可安装 ffmpeg 或在设置中指定路径。',
          });
        }
        task.status = 'completed';
        task.updatedAt = this.now();
        await persist();
        this.notify(task);
        return task;
      }

      task.status = 'remuxing';
      touch();
      const mp4FinalPath = await uniqueOutputPath(task.outputBasePath, 'mp4');
      try {
        await this.remuxFn(mergedPath, mp4FinalPath, {
          ffmpegPath: task.settings.ffmpegPath,
          signal: controller.signal,
        });
        await unlink(mergedPath).catch(() => undefined);
        task.outputPath = mp4FinalPath;
        task.mergedPath = undefined;
        task.status = 'completed';
        task.updatedAt = this.now();
        await persist();
        this.notify(task);
        return task;
      } catch (error) {
        const appError = toAppError(error);
        if (entry.reason.value === 'cancel' || entry.reason.value === 'pause' || appError.code === 'TASK_CANCELED') {
          // 暂停/取消在转封装阶段发生时由外层统一收尾（保留 merged 文件）
          throw appError;
        }
        const ext = fmp4 ? 'mp4' : 'ts';
        const fallbackPath = await uniqueOutputPath(task.outputBasePath, ext);
        await moveFile(mergedPath, fallbackPath);
        task.mergedPath = fallbackPath;
        task.outputPath = fallbackPath;
        if (appError.code === 'FFMPEG_MISSING') {
          task.warnings.push(errorShape(appError));
          task.status = 'completed';
        } else {
          task.status = 'failed';
          task.error = errorShape(appError);
        }
        task.updatedAt = this.now();
        await persist();
        this.notify(task);
        return task;
      }
    } catch (error) {
      const appError = toAppError(error);
      if (entry.reason.value === 'cancel') {
        task.status = 'canceled';
        task.error = { code: 'TASK_CANCELED', message: '已取消（已产生的临时文件已清理）' };
        touch();
        await rm(task.workDir, { recursive: true, force: true }).catch(() => undefined);
        return task;
      }
      if (entry.reason.value === 'pause') {
        task.status = 'paused';
        touch();
        await persist();
        return task;
      }
      task.status = 'failed';
      task.error = errorShape(appError);
      touch();
      await persist();
      return task;
    } finally {
      this.active.delete(task.id);
      entry.resolveDone();
    }
  }
}

function segmentPathsPlain(workDir: string, unit: DownloadUnit): string {
  return join(workDir, 'segments', unit.fileName);
}
