import type { AppSettings, AppSettingsPatch } from './settings';
import type {
  KeySummary,
  LogEntry,
  ManualImportRequest,
  ManualImportResult,
  ManualKeyInput,
  ManualKeyResult,
  MediaCandidate,
  OperationResult,
  StartDownloadRequest,
  StartDownloadResult,
  TaskView,
} from './types';

export interface BrowserState {
  url: string;
  title: string;
  canGoBack: boolean;
  canGoForward: boolean;
  loading: boolean;
}

export type CdpBrowserKind = 'chrome' | 'edge' | 'yandex' | 'custom';

export interface AttachCdpRequest {
  port: number;
  browser?: CdpBrowserKind;
}

export interface AttachCdpResult {
  ok: boolean;
  targetUrl?: string;
  error?: string;
}

export interface SniffApi {
  listCandidates(): Promise<MediaCandidate[]>;
  removeCandidate(id: string): Promise<void>;
  clearCandidates(): Promise<void>;
  /** 订阅候选列表变化；返回取消订阅函数 */
  onCandidates(listener: (candidates: MediaCandidate[]) => void): () => void;
  openEmbeddedBrowser(url?: string): Promise<void>;
  attachCdp(request: AttachCdpRequest): Promise<AttachCdpResult>;
  detachCdp(): Promise<void>;
  importManual(request: ManualImportRequest): Promise<ManualImportResult>;
  /** 剪贴板监听到疑似播放列表链接时触发；返回取消订阅函数 */
  onClipboardLink(listener: (url: string) => void): () => void;
}

export interface BrowserApi {
  navigate(url: string): void;
  back(): void;
  forward(): void;
  reload(): void;
  clear(): Promise<void>;
  getState(): Promise<BrowserState>;
  onState(listener: (state: BrowserState) => void): () => void;
}

export interface TasksApi {
  list(): Promise<TaskView[]>;
  onTasks(listener: (tasks: TaskView[]) => void): () => void;
  start(request: StartDownloadRequest): Promise<StartDownloadResult>;
  pause(taskId: string): Promise<OperationResult>;
  resume(taskId: string): Promise<OperationResult>;
  retry(taskId: string): Promise<OperationResult>;
  cancel(taskId: string): Promise<OperationResult>;
  remove(taskId: string): Promise<OperationResult>;
  openFolder(taskId: string): Promise<OperationResult>;
  openOutput(taskId: string): Promise<OperationResult>;
}

export interface KeysApi {
  list(): Promise<KeySummary[]>;
  onKeys(listener: (keys: KeySummary[]) => void): () => void;
  setManual(input: ManualKeyInput): Promise<ManualKeyResult>;
  clearManual(uri?: string): Promise<OperationResult>;
}

export interface SettingsApi {
  get(): Promise<AppSettings>;
  onChanged(listener: (settings: AppSettings) => void): () => void;
  update(patch: AppSettingsPatch): Promise<OperationResult>;
  reset(): Promise<AppSettings>;
  acceptCompliance(): Promise<AppSettings>;
  /** 打开系统目录选择对话框；取消时返回 null */
  pickDirectory(): Promise<string | null>;
}

export interface DiagnosticsSummary {
  generatedAt: string;
  appVersion: string;
  electronVersion: string;
  chromeVersion: string;
  nodeVersion: string;
  platform: string;
  arch: string;
  osRelease: string;
  locale: string;
  ffmpegPath: string;
  ffmpegAvailable: boolean;
  candidates: number;
  tasks: number;
  keys: number;
  recentProblems: number;
}

export interface DiagnosticsApi {
  getSummary(): Promise<DiagnosticsSummary>;
  getLogs(): Promise<LogEntry[]>;
  onLog(listener: (entry: LogEntry) => void): () => void;
  clearLogs(): Promise<void>;
  exportZip(): Promise<OperationResult>;
  copySummary(): Promise<OperationResult>;
}

export interface StreamSnifferApi {
  readonly version: string;
  readonly platform: string;
  ping(): string;
  sniff: SniffApi;
  browser: BrowserApi;
  tasks: TasksApi;
  keys: KeysApi;
  settings: SettingsApi;
  diagnostics: DiagnosticsApi;
}
