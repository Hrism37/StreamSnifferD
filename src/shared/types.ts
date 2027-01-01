import type { AppErrorShape, ErrorCode } from './errors';

export type SessionSource =
  | 'embedded'
  | 'cdp:chrome'
  | 'cdp:edge'
  | 'cdp:yandex'
  | 'cdp:custom'
  | 'manual'
  | 'clipboard';

export type TransportKind = 'observed' | 'electron-session' | 'node' | 'cdp-inpage';

/** 从浏览器导出的 Cookie（含手动导入/导出的统一形态）。 */
export interface CookieRecord {
  name: string;
  value: string;
  domain: string;
  path?: string;
  secure?: boolean;
  httpOnly?: boolean;
  /** Unix 秒；省略表示会话 Cookie */
  expires?: number;
}

/** 会话上下文：一次嗅探/下载所需的所有授权会话信息（不含 Cookie 明文）。 */
export interface SessionContext {
  source: SessionSource;
  browserName?: string;
  pageUrl?: string;
  userAgent: string;
  /** 仅在会话中实际观察到、且只对匹配主机回放的头（不含 Cookie）。 */
  hostHeaders: Record<string, Record<string, string>>;
  cookieDomainHint?: string;
  cdp?: { wsUrl: string; targetId: string; sessionId?: string };
  partition?: string;
}

export interface KeyInfo {
  method: 'AES-128' | 'NONE';
  uri?: string;
  ivHex?: string;
  keyFormat?: string;
  declaredDrm?: boolean;
}

export interface ByteRange {
  length: number;
  offset: number;
}

export interface Segment {
  index: number;
  mediaSequence: number;
  uri: string;
  duration: number;
  byteRange?: ByteRange;
  key?: KeyInfo;
  discontinuity?: boolean;
  map?: { uri: string; byteRange?: ByteRange };
}

export interface DrmInfo {
  type: 'widevine' | 'fairplay' | 'playready' | 'sample-aes' | 'session-key' | 'other';
  method?: string;
  keyFormat?: string;
  message: string;
}

export interface MediaPlaylist {
  kind: 'media';
  targetDuration: number;
  mediaSequence: number;
  endList: boolean;
  playlistType?: 'VOD' | 'EVENT';
  segments: Segment[];
  totalDuration: number;
  drm: DrmInfo | null;
}

/** 独立下载的音轨 / 字幕轨（来自主播放列表的 EXT-X-MEDIA） */
export interface ExtraTrack {
  kind: 'audio' | 'subtitle';
  playlist: MediaPlaylist;
}

export interface Variant {
  uri: string;
  bandwidth?: number;
  resolution?: string;
  codecs?: string;
  audio?: string;
  subtitles?: string;
}

export interface Rendition {
  type: 'AUDIO' | 'SUBTITLES';
  groupId: string;
  name: string;
  uri?: string;
  language?: string;
  default?: boolean;
}

export interface MasterPlaylist {
  kind: 'master';
  variants: Variant[];
  audioRenditions: Rendition[];
  subtitleRenditions: Rendition[];
  drm: DrmInfo | null;
}

export type ParsedPlaylist = MasterPlaylist | MediaPlaylist;

export interface MediaCandidate {
  id: string;
  url: string;
  kind: 'hls' | 'dash' | 'fragment' | 'key' | 'license';
  source: SessionSource;
  discoveredAt: number;
  session: SessionContext;
  playlist?: ParsedPlaylist;
  summary?: {
    resolution?: string;
    bandwidth?: number;
    segmentCount?: number;
    durationSec?: number;
    estimatedBytes?: number;
    encrypted: boolean;
  };
  drm?: DrmInfo | null;
  status: 'parsing' | 'parsed' | 'unsupported' | 'error';
  error?: { code: ErrorCode; message: string; detail?: string };
}

export type TaskStatus =
  | 'queued'
  | 'resolving-key'
  | 'downloading'
  | 'paused'
  | 'merging'
  | 'remuxing'
  | 'completed'
  | 'failed'
  | 'canceled';

export type KeySource = 'observed' | 'refetch' | 'bridge' | 'manual';

export interface KeyRecord {
  uri: string;
  source: KeySource;
  status: 'needed' | 'resolved' | 'failed';
  fingerprint?: string;
  usedSegments: number;
  errorCode?: ErrorCode;
}

export type UnitStatus = 'pending' | 'downloading' | 'done' | 'failed';

export interface TaskUnitState {
  id: string;
  kind: 'init' | 'segment';
  status: UnitStatus;
  bytes?: number;
  attempts?: number;
  error?: { code: ErrorCode; message: string; detail?: string };
}

export interface EngineSettings {
  concurrency: number;
  retries: number;
  timeoutMs: number;
  idleTimeoutMs: number;
  backoffBaseMs: number;
  ffmpegPath: string;
  ffmpegEnabled: boolean;
  /** 直播（无 ENDLIST）最长录制秒数，达到后停止并保存已下载内容 */
  liveMaxDurationSec: number;
  /** 直播轮询播放列表的间隔 */
  livePollIntervalMs: number;
}

/** 持久化到任务目录 task.json 的完整任务快照。 */
export interface DownloadTask {
  id: string;
  playlistUrl: string;
  pageUrl?: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  status: TaskStatus;
  workDir: string;
  /** 输出文件绝对路径去掉扩展名 */
  outputBasePath: string;
  outputPath?: string;
  mergedPath?: string;
  units: TaskUnitState[];
  playlist: MediaPlaylist;
  /** 额外下载并合并的音轨 / 字幕轨（可选） */
  extraTracks?: ExtraTrack[];
  drm: DrmInfo | null;
  settings: EngineSettings;
  keys: KeyRecord[];
  error?: AppErrorShape;
  warnings: AppErrorShape[];
  bytesDownloaded: number;
  totalBytes?: number;
  totalDurationSec?: number;
  completedUnits: number;
  totalUnits: number;
}

/** 界面任务视图：在任务快照上附带派生信息（速度、ETA、可执行操作）。 */
export interface TaskView {
  task: DownloadTask;
  speedBytesPerSec?: number;
  etaSec?: number;
  canPause: boolean;
  canResume: boolean;
  canCancel: boolean;
  canRetry: boolean;
}

/** 密钥页汇总行（只含指纹，不含密钥明文）。 */
export interface KeySummary {
  uri: string;
  source: KeySource;
  available: boolean;
  fingerprint?: string;
  usedSegments: number;
  fallback?: boolean;
  error?: string;
}

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

export interface LogEntry {
  time: string;
  level: LogLevel;
  module: string;
  message: string;
}

/** IPC 操作结果：失败时给出可直接展示的中文说明。 */
export interface OperationResult {
  ok: boolean;
  error?: string;
  cancelled?: boolean;
  message?: string;
  path?: string;
}

export interface StartDownloadRequest {
  candidateId: string;
  variantIndex?: number;
  /** 主播放列表 audioRenditions 中的序号（省略表示不额外合并音轨） */
  audioIndex?: number;
  /** 主播放列表 subtitleRenditions 中的序号（省略表示不合并字幕） */
  subtitleIndex?: number;
  title?: string;
}

export interface StartDownloadResult extends OperationResult {
  taskId?: string;
}

export interface ManualImportRequest {
  url: string;
  referer?: string;
  userAgent?: string;
  cookie?: string;
}

export interface ManualImportResult extends OperationResult {
  candidate?: MediaCandidate;
}

export type ManualKeyFormat = 'auto' | 'hex' | 'base64' | 'raw';

export interface ManualKeyInput {
  uri: string;
  key: string;
  format: ManualKeyFormat;
}

export interface ManualKeyResult extends OperationResult {
  fingerprint?: string;
}
