import { randomUUID } from 'node:crypto';
import { mkdir, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { DownloadSettings } from '../../shared/settings';
import type {
  DownloadTask,
  EngineSettings,
  MediaCandidate,
  OperationResult,
  StartDownloadRequest,
  StartDownloadResult,
  TaskStatus,
  TaskView,
} from '../../shared/types';
import { isAppError, makeError } from '../../shared/errors';
import {
  DownloadEngine,
  defaultEngineSettings,
  loadTaskFile,
  saveTaskFile,
  type StartTaskInput,
} from '../download/DownloadEngine';
import type { PreparedDownload } from '../session/SessionManager';
import { errorMessage } from '../session/SessionTransport';
import type { SettingsStore } from '../app/SettingsStore';
import type { Logger } from '../diagnostics/Logger';

/** TaskService 所需的最小会话能力；SessionManager 天然满足。 */
export interface DownloadSessionProvider {
  prepareDownload(
    candidateId: string,
    variantIndex?: number,
    audioIndex?: number,
    subtitleIndex?: number,
  ): Promise<PreparedDownload>;
  createEngineForDownload(
    candidate: MediaCandidate,
    settings?: Partial<EngineSettings>,
    onProgress?: (task: DownloadTask) => void,
  ): Promise<DownloadEngine>;
  createEngineForSession(
    settings?: Partial<EngineSettings>,
    onProgress?: (task: DownloadTask) => void,
  ): Promise<DownloadEngine>;
  findCandidateByPlaylistUrl(playlistUrl: string): MediaCandidate | undefined;
}

export interface TaskServiceOptions {
  /** 每个任务一个子目录：<tasksRoot>/<taskId>/files */
  tasksRoot: string;
  defaultOutputDir: string;
  settingsStore: SettingsStore;
  sessionManager: DownloadSessionProvider;
  logger?: Logger;
  notify?: (title: string, body: string) => void;
  /** 在文件管理器中显示输出文件 */
  openFolder?: (outputPath: string) => void;
  /** 用默认程序打开输出文件；返回空字符串表示成功 */
  openOutput?: (outputPath: string) => Promise<string>;
  now?: () => number;
}

interface TaskEntry {
  taskDir: string;
  view: TaskView;
  engine?: DownloadEngine;
  speedSample?: { time: number; bytes: number };
}

const ACTIVE_STATUSES = new Set<TaskStatus>(['downloading', 'merging', 'remuxing']);
const PREPARING_STATUSES = new Set<TaskStatus>(['queued', 'resolving-key']);

function buildView(
  task: DownloadTask,
  options: { hasEngine: boolean; speed?: number; eta?: number },
): TaskView {
  const active = ACTIVE_STATUSES.has(task.status);
  const resumable = !options.hasEngine && (task.status === 'paused' || task.status === 'failed');
  const view: TaskView = {
    task,
    canPause: options.hasEngine && active,
    canResume: resumable,
    canRetry: resumable,
    canCancel: active ? options.hasEngine : task.status === 'paused' || task.status === 'failed',
  };
  if (task.status === 'downloading' && options.speed !== undefined && Number.isFinite(options.speed)) {
    view.speedBytesPerSec = Math.max(0, Math.round(options.speed));
  }
  if (task.status === 'downloading' && options.eta !== undefined && Number.isFinite(options.eta)) {
    view.etaSec = Math.max(0, Math.round(options.eta));
  }
  return view;
}

function estimateEta(task: DownloadTask, speed?: number): number | undefined {
  if (speed === undefined || speed <= 0 || task.completedUnits <= 0) return undefined;
  const remaining = task.totalUnits - task.completedUnits;
  if (remaining <= 0) return 0;
  const averageBytesPerUnit = task.bytesDownloaded / task.completedUnits;
  if (!Number.isFinite(averageBytesPerUnit) || averageBytesPerUnit <= 0) return undefined;
  return Math.max(0, Math.round((remaining * averageBytesPerUnit) / speed));
}

function describeError(error: unknown): string {
  return isAppError(error) ? error.message : errorMessage(error);
}

function toEngineSettings(settings: DownloadSettings): EngineSettings {
  return defaultEngineSettings({
    concurrency: settings.concurrency,
    retries: settings.retries,
    timeoutMs: settings.timeoutMs,
    idleTimeoutMs: settings.idleTimeoutMs,
    backoffBaseMs: settings.backoffBaseMs,
    ffmpegPath: settings.ffmpegPath,
    ffmpegEnabled: settings.ffmpegEnabled,
    liveMaxDurationSec: settings.liveMaxDurationSec,
  });
}

/** 去掉文件系统不允许的字符，并限制长度。 */
export function sanitizeFileTitle(raw: string): string {
  let out = '';
  for (const ch of raw) {
    const code = ch.codePointAt(0) ?? 0;
    if (code < 0x20 || code === 0x7f || '\\/:*?"<>|'.includes(ch)) {
      out += '_';
    } else {
      out += ch;
    }
  }
  return out.replace(/\s+/g, ' ').replace(/[. ]+$/g, '').trim().slice(0, 80);
}

export class TaskService {
  private readonly options: TaskServiceOptions;
  private readonly entries = new Map<string, TaskEntry>();
  private readonly listeners = new Set<(views: TaskView[]) => void>();
  private emitTimer: NodeJS.Timeout | undefined;
  private readonly now: () => number;

  constructor(options: TaskServiceOptions) {
    this.options = options;
    this.now = options.now ?? Date.now;
  }

  /** 读取上次运行留下的任务目录；中断的任务转为可继续状态。 */
  async init(): Promise<void> {
    await mkdir(this.options.tasksRoot, { recursive: true });
    let names: string[] = [];
    try {
      const items = await readdir(this.options.tasksRoot, { withFileTypes: true });
      names = items.filter((item) => item.isDirectory()).map((item) => item.name);
    } catch (error) {
      this.options.logger?.warn('tasks', `读取任务目录失败：${errorMessage(error)}`);
    }
    for (const name of names) {
      const taskDir = join(this.options.tasksRoot, name);
      const workDir = join(taskDir, 'files');
      try {
        const task = await loadTaskFile(workDir);
        if (ACTIVE_STATUSES.has(task.status)) {
          task.status = 'paused';
          task.updatedAt = this.now();
          task.error = undefined;
          await saveTaskFile(task);
        } else if (PREPARING_STATUSES.has(task.status)) {
          task.status = 'failed';
          task.updatedAt = this.now();
          task.error = { code: 'INTERNAL', message: '任务在准备阶段中断，请点击重试。' };
          await saveTaskFile(task);
        }
        const entry: TaskEntry = { taskDir, view: buildView(task, { hasEngine: false }) };
        this.entries.set(task.id, entry);
      } catch (error) {
        this.options.logger?.warn('tasks', `跳过无法读取的任务目录 ${name}：${errorMessage(error)}`);
      }
    }
    this.emitNow();
  }

  onChange(listener: (views: TaskView[]) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  listTasks(): TaskView[] {
    return [...this.entries.values()]
      .map((entry) => entry.view)
      .sort((a, b) => b.task.updatedAt - a.task.updatedAt);
  }

  getTask(taskId: string): TaskView | undefined {
    return this.entries.get(taskId)?.view;
  }

  async startDownload(request: StartDownloadRequest): Promise<StartDownloadResult> {
    let prepared: PreparedDownload;
    try {
      prepared = await this.options.sessionManager.prepareDownload(
        request.candidateId,
        request.variantIndex,
        request.audioIndex,
        request.subtitleIndex,
      );
    } catch (error) {
      const message = describeError(error);
      this.options.logger?.warn('tasks', `准备下载失败：${message}`);
      return { ok: false, error: message };
    }

    const settings = this.options.settingsStore.get();
    const title = sanitizeFileTitle(request.title ?? '') || sanitizeFileTitle(prepared.title) || 'video';
    const outputDir = settings.downloads.outputDir.trim() || this.options.defaultOutputDir;
    try {
      await mkdir(outputDir, { recursive: true });
    } catch (error) {
      return { ok: false, error: `无法创建下载目录：${errorMessage(error)}` };
    }

    const taskId = randomUUID();
    const taskDir = join(this.options.tasksRoot, taskId);
    const workDir = join(taskDir, 'files');
    const engineSettings = toEngineSettings(settings.downloads);
    const now = this.now();
    const placeholder: DownloadTask = {
      id: taskId,
      playlistUrl: prepared.playlistUrl,
      ...(prepared.pageUrl !== undefined ? { pageUrl: prepared.pageUrl } : {}),
      title,
      createdAt: now,
      updatedAt: now,
      status: 'resolving-key',
      workDir,
      outputBasePath: join(outputDir, title),
      units: [],
      playlist: prepared.media,
      ...(prepared.extraTracks && prepared.extraTracks.length > 0
        ? { extraTracks: prepared.extraTracks }
        : {}),
      drm: prepared.media.drm,
      settings: engineSettings,
      keys: [],
      warnings: [],
      bytesDownloaded: 0,
      totalDurationSec: prepared.media.totalDuration,
      completedUnits: 0,
      totalUnits: prepared.media.segments.length,
    };
    const entry: TaskEntry = { taskDir, view: buildView(placeholder, { hasEngine: false }) };
    this.entries.set(taskId, entry);
    this.options.logger?.info('tasks', `开始准备下载「${title}」`);
    this.emitNow();

    void this.runStart(entry, prepared, engineSettings);
    return { ok: true, taskId };
  }

  async pause(taskId: string): Promise<OperationResult> {
    const entry = this.entries.get(taskId);
    if (!entry) return { ok: false, error: '任务不存在。' };
    const engine = entry.engine;
    if (!engine || !engine.isActive(taskId)) {
      if (entry.view.task.status === 'paused') return { ok: true };
      return { ok: false, error: '任务当前未在下载，无法暂停。' };
    }
    await engine.pauseTask(taskId);
    entry.engine = undefined;
    entry.speedSample = undefined;
    if (!ACTIVE_STATUSES.has(entry.view.task.status)) {
      entry.view = buildView(entry.view.task, { hasEngine: false });
    }
    this.emitNow();
    return { ok: true };
  }

  async resume(taskId: string): Promise<OperationResult> {
    const entry = this.entries.get(taskId);
    if (!entry) return { ok: false, error: '任务不存在。' };
    const current = entry.view.task;
    if (current.status === 'completed') return { ok: true };
    if (current.status === 'canceled') return { ok: false, error: '任务已取消，请重新创建下载。' };
    if (entry.engine?.isActive(taskId)) return { ok: true };
    if (PREPARING_STATUSES.has(current.status)) {
      return { ok: false, error: '任务正在准备中，请稍候。' };
    }
    if (ACTIVE_STATUSES.has(current.status)) {
      return { ok: false, error: '任务正在运行。' };
    }

    const settings = this.options.settingsStore.get();
    const engineSettings = toEngineSettings(settings.downloads);
    const candidate = this.options.sessionManager.findCandidateByPlaylistUrl(current.playlistUrl);
    const resolving: DownloadTask = { ...current, status: 'resolving-key', updatedAt: this.now() };
    delete resolving.error;
    entry.speedSample = undefined;
    entry.view = buildView(resolving, { hasEngine: false });
    this.options.logger?.info('tasks', `继续下载「${current.title}」`);
    this.emitNow();

    void (async () => {
      try {
        const onProgress = (task: DownloadTask): void => this.handleProgress(task.id, task);
        const engine = candidate
          ? await this.options.sessionManager.createEngineForDownload(candidate, engineSettings, onProgress)
          : await this.options.sessionManager.createEngineForSession(engineSettings, onProgress);
        entry.engine = engine;
        const finalTask = await engine.resumeTask(entry.view.task.workDir);
        this.handleFinal(entry, finalTask);
      } catch (error) {
        this.handleStartError(entry, error);
      }
    })();
    return { ok: true };
  }

  async retry(taskId: string): Promise<OperationResult> {
    return this.resume(taskId);
  }

  async cancel(taskId: string): Promise<OperationResult> {
    const entry = this.entries.get(taskId);
    if (!entry) return { ok: false, error: '任务不存在。' };
    const task = entry.view.task;
    const engine = entry.engine;
    if (engine?.isActive(taskId)) {
      await engine.cancelTask(taskId);
      entry.engine = undefined;
      entry.speedSample = undefined;
      entry.view = buildView(entry.view.task, { hasEngine: false });
      await rm(entry.taskDir, { recursive: true, force: true }).catch(() => undefined);
      this.emitNow();
      this.options.logger?.info('tasks', `已取消并清理「${task.title}」`);
      return { ok: true };
    }
    if (PREPARING_STATUSES.has(task.status)) {
      return { ok: false, error: '任务正在准备中，请稍候再试。' };
    }
    if (task.status === 'completed') return { ok: false, error: '任务已完成，无需取消。' };
    if (task.status === 'canceled') return { ok: true };
    if (!ACTIVE_STATUSES.has(task.status) && task.status !== 'paused' && task.status !== 'failed') {
      return { ok: false, error: '任务当前状态无法取消。' };
    }
    const canceled: DownloadTask = {
      ...task,
      status: 'canceled',
      updatedAt: this.now(),
      error: { code: 'TASK_CANCELED', message: '已取消' },
    };
    entry.speedSample = undefined;
    entry.view = buildView(canceled, { hasEngine: false });
    await rm(entry.taskDir, { recursive: true, force: true }).catch(() => undefined);
    this.emitNow();
    this.options.logger?.info('tasks', `已取消并清理「${task.title}」`);
    return { ok: true };
  }

  async remove(taskId: string): Promise<OperationResult> {
    const entry = this.entries.get(taskId);
    if (!entry) return { ok: false, error: '任务不存在。' };
    const status = entry.view.task.status;
    if (ACTIVE_STATUSES.has(status) || PREPARING_STATUSES.has(status)) {
      return { ok: false, error: '任务正在进行中，请先取消或等待完成。' };
    }
    this.entries.delete(taskId);
    await rm(entry.taskDir, { recursive: true, force: true }).catch(() => undefined);
    this.emitNow();
    this.options.logger?.info('tasks', `已删除任务记录「${entry.view.task.title}」`);
    return { ok: true };
  }

  openFolder(taskId: string): OperationResult {
    const entry = this.entries.get(taskId);
    if (!entry) return { ok: false, error: '任务不存在。' };
    const path = entry.view.task.outputPath ?? entry.view.task.mergedPath;
    if (!path) return { ok: false, error: '任务还没有生成输出文件。' };
    if (!this.options.openFolder) return { ok: false, error: '当前环境不支持打开文件夹。' };
    this.options.openFolder(path);
    return { ok: true, path };
  }

  async openOutput(taskId: string): Promise<OperationResult> {
    const entry = this.entries.get(taskId);
    if (!entry) return { ok: false, error: '任务不存在。' };
    const path = entry.view.task.outputPath;
    if (!path) return { ok: false, error: '任务还没有输出文件。' };
    if (!this.options.openOutput) return { ok: false, error: '当前环境不支持打开输出文件。' };
    const problem = await this.options.openOutput(path).catch((error: unknown) => errorMessage(error));
    if (problem) return { ok: false, error: `无法打开输出文件：${problem}` };
    return { ok: true, path };
  }

  /** 退出前把正在运行的任务安置为暂停，避免下次启动当作中断。 */
  async shutdown(): Promise<void> {
    for (const [taskId, entry] of this.entries) {
      if (!entry.engine?.isActive(taskId)) continue;
      try {
        await entry.engine.pauseTask(taskId);
      } catch (error) {
        this.options.logger?.warn('tasks', `退出前暂停任务失败：${errorMessage(error)}`);
      }
      entry.engine = undefined;
      entry.view = buildView(entry.view.task, { hasEngine: false });
    }
    this.emitNow();
  }

  private async runStart(
    entry: TaskEntry,
    prepared: PreparedDownload,
    engineSettings: EngineSettings,
  ): Promise<void> {
    const taskId = entry.view.task.id;
    try {
      const engine = await this.options.sessionManager.createEngineForDownload(
        prepared.candidate,
        engineSettings,
        (task) => this.handleProgress(task.id, task),
      );
      entry.engine = engine;
      const input: StartTaskInput = {
        playlistUrl: prepared.playlistUrl,
        media: prepared.media,
        workDir: entry.view.task.workDir,
        outputBasePath: entry.view.task.outputBasePath,
        title: entry.view.task.title,
        taskId,
        settings: engineSettings,
        ...(prepared.pageUrl !== undefined ? { pageUrl: prepared.pageUrl } : {}),
        ...(prepared.extraTracks && prepared.extraTracks.length > 0
          ? { extraTracks: prepared.extraTracks }
          : {}),
      };
      const finalTask = await engine.startTask(input);
      this.handleFinal(entry, finalTask);
    } catch (error) {
      this.handleStartError(entry, error);
    }
  }

  private handleProgress(taskId: string, task: DownloadTask): void {
    const entry = this.entries.get(taskId);
    if (!entry) return;
    const now = this.now();
    let speed = entry.view.speedBytesPerSec;
    let eta: number | undefined;
    if (task.status === 'downloading') {
      const sample = entry.speedSample;
      if (sample) {
        const elapsed = now - sample.time;
        if (elapsed >= 500) {
          const delta = task.bytesDownloaded - sample.bytes;
          if (delta >= 0) speed = (delta * 1000) / elapsed;
          entry.speedSample = { time: now, bytes: task.bytesDownloaded };
        }
      } else {
        entry.speedSample = { time: now, bytes: task.bytesDownloaded };
      }
      eta = estimateEta(task, speed);
    } else {
      entry.speedSample = undefined;
      speed = undefined;
    }
    entry.view = buildView(task, {
      hasEngine: entry.engine !== undefined,
      ...(speed !== undefined ? { speed } : {}),
      ...(eta !== undefined ? { eta } : {}),
    });
    this.scheduleEmit();
  }

  private handleFinal(entry: TaskEntry, finalTask: DownloadTask): void {
    entry.engine = undefined;
    entry.speedSample = undefined;
    entry.view = buildView(finalTask, { hasEngine: false });
    const logger = this.options.logger;
    const notify = this.options.notify;
    if (finalTask.status === 'completed') {
      logger?.info('tasks', `下载完成：${finalTask.outputPath ?? finalTask.title}`);
      notify?.('下载完成', finalTask.title);
      if (
        this.options.settingsStore.get().downloads.openFolderOnComplete &&
        finalTask.outputPath &&
        this.options.openFolder
      ) {
        this.options.openFolder(finalTask.outputPath);
      }
    } else if (finalTask.status === 'failed') {
      const message = finalTask.error?.message ?? '未知错误';
      logger?.warn('tasks', `下载失败「${finalTask.title}」：${message}`);
      notify?.('下载失败', `${finalTask.title}：${message}`);
    } else if (finalTask.status === 'paused') {
      logger?.info('tasks', `已暂停「${finalTask.title}」`);
    }
    this.emitNow();
  }

  private handleStartError(entry: TaskEntry, error: unknown): void {
    const failure = isAppError(error) ? error : makeError('INTERNAL', errorMessage(error));
    const task: DownloadTask = {
      ...entry.view.task,
      status: 'failed',
      updatedAt: this.now(),
      error: {
        code: failure.code,
        message: failure.message,
        ...(failure.detail !== undefined ? { detail: failure.detail } : {}),
      },
    };
    entry.engine = undefined;
    entry.speedSample = undefined;
    entry.view = buildView(task, { hasEngine: false });
    this.options.logger?.warn('tasks', `下载任务失败「${task.title}」：${failure.message}`);
    this.options.notify?.('下载失败', `${task.title}：${failure.message}`);
    this.emitNow();
  }

  private scheduleEmit(): void {
    if (this.emitTimer) return;
    this.emitTimer = setTimeout(() => {
      this.emitTimer = undefined;
      this.emitNow();
    }, 250);
    if (typeof this.emitTimer.unref === 'function') this.emitTimer.unref();
  }

  private emitNow(): void {
    if (this.emitTimer) {
      clearTimeout(this.emitTimer);
      this.emitTimer = undefined;
    }
    const views = this.listTasks();
    for (const listener of [...this.listeners]) {
      try {
        listener(views);
      } catch {
        // 监听器异常不影响任务处理
      }
    }
  }
}
