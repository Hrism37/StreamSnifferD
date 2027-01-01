import { createHash } from 'node:crypto';
import type { ErrorCode } from '../../shared/errors';
import { isAppError } from '../../shared/errors';
import type {
  MediaCandidate,
  ParsedPlaylist,
  SessionContext,
  SessionSource,
} from '../../shared/types';
import { parsePlaylist } from '../hls/HlsParser';
import { MediaLibrary } from './MediaLibrary';
import { classifyRequest } from './RequestClassifier';
import { observedBodyKey } from './SessionHttp';
import { errorMessage } from './SessionTransport';

export interface BodyFetchResult {
  body: string;
  base64Encoded: boolean;
}

/** 向调试器/页面取响应体（CDP Network.getResponseBody 或 Electron debugger.sendCommand）。 */
export type BodyFetcher = (requestId: string, sessionId?: string) => Promise<BodyFetchResult>;

export interface SessionSnifferOptions {
  source: SessionSource;
  browserName?: string;
  userAgent: string;
  pageUrl?: string;
  library?: MediaLibrary;
  bodyFetcher?: BodyFetcher;
  now?: () => number;
  cookieDomainHint?: string;
  partition?: string;
  cdp?: SessionContext['cdp'];
  /** 可选：跨会话共享的已观察响应体缓存 */
  observedBodies?: Map<string, Buffer>;
  /** 分片响应体缓存上限（避免长视频把内存占满） */
  maxSegmentObservedBytes?: number;
}

interface TrackedRequest {
  requestId: string;
  sessionId?: string;
  url: string;
  responseUrl?: string;
  resourceClass: ReturnType<typeof classifyRequest>;
  mimeType?: string;
  rangeHeader?: string;
  finished: boolean;
  bodyFetched: boolean;
}

const DEFAULT_MAX_SEGMENT_OBSERVED_BYTES = 32 * 1024 * 1024;
const MAX_PLAYLIST_BODY_BYTES = 8 * 1024 * 1024;

const SKIPPED_STORED_HEADERS = new Set([
  'cookie',
  'host',
  'content-length',
  'connection',
  'accept-encoding',
  'transfer-encoding',
  'upgrade',
  'user-agent',
  'range',
  'if-none-match',
  'if-modified-since',
  'cache-control',
  'pragma',
]);

function normalizeHeaders(input: unknown): Record<string, string> {
  const result: Record<string, string> = {};
  if (!input || typeof input !== 'object') return result;
  for (const [name, value] of Object.entries(input as Record<string, unknown>)) {
    if (typeof value === 'string') result[name] = value;
    else if (Array.isArray(value) && value.every((item) => typeof item === 'string')) result[name] = value.join('; ');
  }
  return result;
}

function headerValue(headers: Record<string, string>, name: string): string | undefined {
  const lower = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === lower) return value;
  }
  return undefined;
}

/**
 * 会话嗅探器（纯逻辑，不依赖 Electron 运行时）：
 * 接收来自 CDP/Electron debugger 的 Network 事件，分类 URL、去重入库候选媒体、
 * 解析 m3u8 摘要，并把已观察到的播放列表、密钥与小分片响应体缓存在内存中。
 */
export class SessionSniffer {
  readonly library: MediaLibrary;
  readonly observedBodies: Map<string, Buffer>;

  private readonly source: SessionSource;
  private browserName?: string;
  private pageUrl?: string;
  private userAgent: string;
  private cookieDomainHint?: string;
  private partition?: string;
  private cdp?: SessionContext['cdp'];
  private readonly hostHeaders: Record<string, Record<string, string>> = {};
  private readonly requests = new Map<string, TrackedRequest>();
  private bodyFetcher?: BodyFetcher;
  private readonly now: () => number;
  private readonly maxSegmentObservedBytes: number;
  private observedSegmentBytes = 0;
  private readonly sessionChangedListeners = new Set<() => void>();

  constructor(options: SessionSnifferOptions) {
    this.source = options.source;
    this.browserName = options.browserName;
    this.pageUrl = options.pageUrl;
    this.userAgent = options.userAgent;
    this.cookieDomainHint = options.cookieDomainHint;
    this.partition = options.partition;
    this.cdp = options.cdp;
    this.library = options.library ?? new MediaLibrary();
    this.observedBodies = options.observedBodies ?? new Map<string, Buffer>();
    this.bodyFetcher = options.bodyFetcher;
    this.now = options.now ?? (() => Date.now());
    this.maxSegmentObservedBytes = options.maxSegmentObservedBytes ?? DEFAULT_MAX_SEGMENT_OBSERVED_BYTES;
  }

  setBodyFetcher(fetcher: BodyFetcher | undefined): void {
    this.bodyFetcher = fetcher;
  }

  updateUserAgent(userAgent: string): void {
    this.userAgent = userAgent;
  }

  updatePageUrl(pageUrl: string): void {
    this.pageUrl = pageUrl;
    this.notifySessionChanged();
  }

  updateBrowserName(browserName: string | undefined): void {
    this.browserName = browserName;
    this.notifySessionChanged();
  }

  updateCdp(cdp: SessionContext['cdp']): void {
    this.cdp = cdp;
    this.notifySessionChanged();
  }

  onSessionChanged(listener: () => void): () => void {
    this.sessionChangedListeners.add(listener);
    return () => {
      this.sessionChangedListeners.delete(listener);
    };
  }

  private notifySessionChanged(): void {
    for (const listener of [...this.sessionChangedListeners]) {
      try {
        listener();
      } catch {
        // 忽略监听器异常
      }
    }
  }

  /** 当前会话上下文快照（每次返回克隆，避免调用方改动内部状态）。 */
  sessionContext(): SessionContext {
    const hostHeaders: Record<string, Record<string, string>> = {};
    for (const [host, headers] of Object.entries(this.hostHeaders)) hostHeaders[host] = { ...headers };
    return {
      source: this.source,
      ...(this.browserName ? { browserName: this.browserName } : {}),
      ...(this.pageUrl ? { pageUrl: this.pageUrl } : {}),
      userAgent: this.userAgent,
      hostHeaders,
      ...(this.cookieDomainHint ? { cookieDomainHint: this.cookieDomainHint } : {}),
      ...(this.partition ? { partition: this.partition } : {}),
      ...(this.cdp ? { cdp: this.cdp } : {}),
    };
  }

  private requestKey(requestId: string, sessionId?: string): string {
    return `${sessionId ?? ''}|${requestId}`;
  }

  private candidateId(url: string): string {
    return createHash('sha1').update(`${this.source}|${url}`).digest('hex').slice(0, 16);
  }

  private rememberHostHeaders(url: string, headers: Record<string, string>): void {
    let host: string;
    try {
      host = new URL(url).hostname.toLowerCase();
    } catch {
      return;
    }
    const stored = this.hostHeaders[host] ?? {};
    for (const [name, value] of Object.entries(headers)) {
      const lower = name.toLowerCase();
      if (SKIPPED_STORED_HEADERS.has(lower) || lower.startsWith('sec-')) continue;
      stored[name] = value;
    }
    if (Object.keys(stored).length > 0) this.hostHeaders[host] = stored;
  }

  /** 处理一条归一化的 CDP 网络事件（Electron debugger 与外部 CDP 共用）。 */
  handleCdpEvent(
    method: string,
    params: Record<string, unknown>,
    options: { sessionId?: string } = {},
  ): void {
    switch (method) {
      case 'Network.requestWillBeSent':
        this.handleRequestWillBeSent(params, options.sessionId);
        break;
      case 'Network.responseReceived':
        this.handleResponseReceived(params, options.sessionId);
        break;
      case 'Network.loadingFinished':
        this.handleLoadingFinished(params, options.sessionId);
        break;
      case 'Page.frameNavigated': {
        const frame = params.frame as { url?: unknown; parentId?: unknown } | undefined;
        if (frame && frame.parentId === undefined && typeof frame.url === 'string') {
          this.updatePageUrl(frame.url);
        }
        break;
      }
      case 'Page.navigatedWithinDocument': {
        if (typeof params.url === 'string') this.updatePageUrl(params.url);
        break;
      }
      default:
        break;
    }
  }

  private handleRequestWillBeSent(params: Record<string, unknown>, sessionId?: string): void {
    const requestId = typeof params.requestId === 'string' ? params.requestId : undefined;
    const request = params.request as { url?: unknown; headers?: unknown } | undefined;
    if (!requestId || !request || typeof request.url !== 'string') return;
    const headers = normalizeHeaders(request.headers);
    this.rememberHostHeaders(request.url, headers);
    const resourceClass = classifyRequest(request.url);
    const tracked: TrackedRequest = {
      requestId,
      ...(sessionId ? { sessionId } : {}),
      url: request.url,
      resourceClass,
      ...(headerValue(headers, 'range') ? { rangeHeader: headerValue(headers, 'range') } : {}),
      finished: false,
      bodyFetched: false,
    };
    this.requests.set(this.requestKey(requestId, sessionId), tracked);
    this.trackDiscoveredMedia(tracked.url, resourceClass);
  }

  private handleResponseReceived(params: Record<string, unknown>, sessionId?: string): void {
    const requestId = typeof params.requestId === 'string' ? params.requestId : undefined;
    const response = params.response as { url?: unknown; mimeType?: unknown } | undefined;
    if (!requestId) return;
    const key = this.requestKey(requestId, sessionId);
    let tracked = this.requests.get(key);
    if (!tracked && typeof response?.url === 'string') {
      tracked = {
        requestId,
        ...(sessionId ? { sessionId } : {}),
        url: response.url,
        resourceClass: 'other',
        finished: false,
        bodyFetched: false,
      };
      this.requests.set(key, tracked);
    }
    if (!tracked || !response) return;
    if (typeof response.mimeType === 'string' && response.mimeType) tracked.mimeType = response.mimeType;
    if (typeof response.url === 'string' && response.url) tracked.responseUrl = response.url;
    const resourceClass = classifyRequest(tracked.url, tracked.mimeType);
    if (resourceClass !== 'other' && resourceClass !== tracked.resourceClass) {
      tracked.resourceClass = resourceClass;
      this.trackDiscoveredMedia(tracked.url, resourceClass);
    }
  }

  private handleLoadingFinished(params: Record<string, unknown>, sessionId?: string): void {
    const requestId = typeof params.requestId === 'string' ? params.requestId : undefined;
    if (!requestId) return;
    const tracked = this.requests.get(this.requestKey(requestId, sessionId));
    if (!tracked || tracked.finished) return;
    tracked.finished = true;
    const cls = tracked.resourceClass;
    if (cls === 'hls-playlist' || cls === 'key') {
      void this.fetchTrackedBody(tracked);
      return;
    }
    if (cls === 'segment') {
      const length = typeof params.encodedDataLength === 'number' ? params.encodedDataLength : undefined;
      if (
        length !== undefined &&
        length <= 8 * 1024 * 1024 &&
        this.observedSegmentBytes + length <= this.maxSegmentObservedBytes
      ) {
        this.observedSegmentBytes += length;
        void this.fetchTrackedBody(tracked);
      }
    }
  }

  private trackDiscoveredMedia(url: string, resourceClass: ReturnType<typeof classifyRequest>): void {
    if (resourceClass === 'hls-playlist') {
      if (!this.library.get(this.candidateId(url))) {
        this.writeCandidate(url, { kind: 'hls', status: 'parsing' });
      }
    } else if (resourceClass === 'dash') {
      if (!this.library.get(this.candidateId(url))) {
        this.writeCandidate(url, {
          kind: 'dash',
          status: 'unsupported',
          error: { code: 'PLAYLIST_UNSUPPORTED', message: 'DASH 播放列表暂不支持下载。' },
        });
      }
    } else if (resourceClass === 'license') {
      if (!this.library.get(this.candidateId(url))) {
        this.writeCandidate(url, {
          kind: 'license',
          status: 'unsupported',
          error: { code: 'DRM_DETECTED', message: '检测到 DRM 许可请求，本工具不支持 DRM 内容。' },
        });
      }
    }
  }

  private async fetchTrackedBody(tracked: TrackedRequest): Promise<void> {
    if (tracked.bodyFetched) return;
    const fetcher = this.bodyFetcher;
    if (!fetcher) {
      if (tracked.resourceClass === 'hls-playlist') {
        this.markPlaylistError(tracked.url, 'PLAYLIST_FETCH_FAILED', '无法读取播放列表响应体（未连接调试器）。');
      }
      return;
    }
    tracked.bodyFetched = true;
    let result: BodyFetchResult;
    try {
      result = await fetcher(tracked.requestId, tracked.sessionId);
    } catch (error) {
      if (tracked.resourceClass === 'hls-playlist') {
        this.markPlaylistError(
          tracked.url,
          'PLAYLIST_FETCH_FAILED',
          `读取播放列表响应体失败：${errorMessage(error)}`,
          errorMessage(error),
        );
      }
      return;
    }
    const buffer = result.base64Encoded
      ? Buffer.from(result.body, 'base64')
      : Buffer.from(result.body, 'utf8');
    if (tracked.resourceClass === 'hls-playlist') {
      if (buffer.byteLength > MAX_PLAYLIST_BODY_BYTES) {
        this.markPlaylistError(tracked.url, 'PLAYLIST_UNSUPPORTED', '播放列表响应体过大。');
        return;
      }
      this.observedBodies.set(tracked.url, buffer);
      this.processPlaylist(tracked.url, tracked.responseUrl ?? tracked.url, buffer.toString('utf8'));
    } else if (tracked.resourceClass === 'key') {
      this.observedBodies.set(tracked.url, buffer);
    } else if (tracked.resourceClass === 'segment') {
      this.observedBodies.set(observedBodyKey(tracked.url, tracked.rangeHeader), buffer);
    }
  }

  private processPlaylist(url: string, baseUrl: string, text: string): void {
    try {
      const playlist = parsePlaylist(text, baseUrl);
      const summary = this.summarizePlaylist(playlist);
      const drm = playlist.drm ?? null;
      this.writeCandidate(url, {
        kind: 'hls',
        status: drm ? 'unsupported' : 'parsed',
        playlist,
        summary: { ...summary, encrypted: summary.encrypted || drm !== null },
        drm,
        ...(drm ? { error: { code: 'DRM_DETECTED' as const, message: drm.message } } : {}),
      });
    } catch (error) {
      if (isAppError(error)) {
        this.markPlaylistError(url, error.code, error.message, error.detail);
      } else {
        this.markPlaylistError(url, 'PLAYLIST_UNSUPPORTED', `解析播放列表失败：${errorMessage(error)}`);
      }
    }
  }

  private summarizePlaylist(playlist: ParsedPlaylist): NonNullable<MediaCandidate['summary']> {
    if (playlist.kind === 'master') {
      const variants = [...playlist.variants].sort((a, b) => (b.bandwidth ?? 0) - (a.bandwidth ?? 0));
      const best = variants[0];
      return {
        ...(best?.resolution !== undefined ? { resolution: best.resolution } : {}),
        ...(best?.bandwidth !== undefined ? { bandwidth: best.bandwidth } : {}),
        encrypted: playlist.drm !== null,
      };
    }
    const encrypted =
      playlist.drm !== null || playlist.segments.some((segment) => segment.key?.method === 'AES-128');
    return {
      segmentCount: playlist.segments.length,
      durationSec: playlist.totalDuration,
      encrypted,
    };
  }

  private markPlaylistError(url: string, code: ErrorCode, message: string, detail?: string): void {
    this.writeCandidate(url, {
      kind: 'hls',
      status: 'error',
      error: { code, message, ...(detail !== undefined ? { detail } : {}) },
    });
  }

  private writeCandidate(
    url: string,
    patch: {
      kind: MediaCandidate['kind'];
      status: MediaCandidate['status'];
      playlist?: ParsedPlaylist;
      summary?: MediaCandidate['summary'];
      drm?: MediaCandidate['drm'];
      error?: MediaCandidate['error'];
    },
  ): MediaCandidate {
    const id = this.candidateId(url);
    const existing = this.library.get(id);
    const candidate: MediaCandidate = {
      id,
      url,
      kind: patch.kind,
      source: this.source,
      discoveredAt: existing?.discoveredAt ?? this.now(),
      session: this.sessionContext(),
      status: patch.status,
      ...(patch.playlist !== undefined ? { playlist: patch.playlist } : {}),
      ...(patch.summary !== undefined ? { summary: patch.summary } : {}),
      ...(patch.drm !== undefined ? { drm: patch.drm } : {}),
      ...(patch.error !== undefined ? { error: patch.error } : {}),
    };
    return this.library.upsert(candidate);
  }
}
