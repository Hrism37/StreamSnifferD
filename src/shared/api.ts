import type { AppSettings, AppSettingsPatch } from './settings';
import type {
  KeySummary,
  CookieRecord,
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

/** browsers:discover 返回的外部浏览器安装信息 */
export interface BrowserDiscoveryInfo {
  kind: 'chrome' | 'edge' | 'yandex';
  name: string;
  found: boolean;
  executablePath?: string;
  version?: string;
  source?: 'path' | 'install';
}

export interface LaunchExternalBrowserRequest {
  browser: 'chrome' | 'edge' | 'yandex';
  /** 要播放的视频页面地址（可选） */
  url?: string;
}

/** Cookie 导出文件（JSON）；导入也兼容纯数组与 Playwright storageState（仅 cookies）。 */
export interface CookieExportFile {
  version: 1;
  kind: 'streamsniffer-cookies';
  exportedAt: string;
  browserName?: string;
  userAgent?: string;
  pageUrl?: string;
  hostHeaders?: Record<string, Record<string, string>>;
  cookies: CookieRecord[];
}

export interface CookieExportResult extends OperationResult {
  /** 导出文本（JSON 或 Netscape；会话管理器直接返回时提供） */
  json?: string;
  count?: number;
  /** 主进程保存到磁盘后的文件路径 */
  path?: string;
}

export interface CookieImportResult extends OperationResult {
  imported?: number;
  skipped?: number;
}

export interface CookiePreviewResult extends OperationResult {
  count?: number;
  skipped?: number;
  /** 仅列出去重后的域名（不返回 Cookie 值） */
  domains?: string[];
  userAgent?: string;
  pageUrl?: string;
}

export type CookieFormat = 'json' | 'netscape';

export interface SniffApi {
  listCandidates(): Promise<MediaCandidate[]>;
  removeCandidate(id: string): Promise<void>;
  clearCandidates(): Promise<void>;
  /** 订阅候选列表变化；返回取消订阅函数 */
  onCandidates(listener: (candidates: MediaCandidate[]) => void): () => void;
  openEmbeddedBrowser(url?: string): Promise<void>;
  attachCdp(request: AttachCdpRequest): Promise<AttachCdpResult>;
  detachCdp(): Promise<void>;
  /** 发现本机的 Chrome / Edge / Yandex 安装 */
  discoverBrowsers(): Promise<BrowserDiscoveryInfo[]>;
  /** 以调试端口启动 external 浏览器（已运行时直接连接），并在指定地址打开标签页 */
  launchExternalBrowser(request: LaunchExternalBrowserRequest): Promise<AttachCdpResult>;
  importManual(request: ManualImportRequest): Promise<ManualImportResult>;
  /** 导出当前会话（浏览器/CDP/导入）的 Cookie 为 JSON 或 Netscape 文本 */
  exportCookies(format?: CookieFormat): Promise<CookieExportResult>;
  /** 解析 Cookie 文本并返回数量/域名预览（不落地、不返回 Cookie 值） */
  previewCookies(text: string): Promise<CookiePreviewResult>;
  /** 导入 Cookie（JSON 导出格式 / 数组 / Playwright storageState / Netscape cookies.txt） */
  importCookies(json: string): Promise<CookieImportResult>;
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
  /** 选择本机文件（如浏览器可执行文件）；取消时返回 null */
  pickFile(): Promise<string | null>;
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
