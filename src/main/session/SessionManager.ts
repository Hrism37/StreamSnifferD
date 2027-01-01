import { createHash } from 'node:crypto';
import type { ChildProcess } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import type {
  AttachCdpRequest,
  AttachCdpResult,
  BrowserState,
  CookieFormat,
  CookieExportResult,
  CookieImportResult,
} from '../../shared/api';
import type { ErrorCode } from '../../shared/errors';
import { makeError } from '../../shared/errors';
import type {
  DownloadTask,
  EngineSettings,
  ExtraTrack,
  KeySummary,
  ManualImportRequest,
  ManualImportResult,
  ManualKeyInput,
  ManualKeyResult,
  MediaCandidate,
  MediaPlaylist,
  OperationResult,
  ParsedPlaylist,
  Rendition,
  SessionContext,
  SessionSource,
} from '../../shared/types';
import { DEFAULT_EMBEDDED_UA, EmbeddedBrowser } from '../browser/EmbeddedBrowser';
import { DownloadEngine } from '../download/DownloadEngine';
import { parsePlaylist } from '../hls/HlsParser';
import { buildKeyInventory } from '../keys/KeyInventory';
import { KeyManager } from '../keys/KeyManager';
import { keyFingerprint, parseManualKey } from '../keys/keyFormat';
import { attachCdpPage } from './CdpClient';
import {
  mergeCookies,
  mergeHostHeaders,
  parseCookieImport,
  serializeCookies,
  toCdpCookieParam,
  toElectronCookie,
} from './CookieTransfer';
import {
  isCdpPortReachable,
  launchExternalBrowser,
  openTabInBrowser,
  waitForCdpEndpoint,
} from './CdpLauncher';
import { HeaderScope, type CookieRecord } from './HeaderScope';
import { MediaLibrary } from './MediaLibrary';
import { NodeTransport } from './NodeTransport';
import { fetchPlaylistText } from './PlaylistFetcher';
import {
  CdpInPageTransport,
  ElectronSessionTransport,
  ObservedBodyTransport,
  createSessionHttp,
} from './SessionHttp';
import { SessionSniffer } from './SessionSniffer';
import { errorMessage } from './SessionTransport';
import type { SessionTransport } from './SessionTransport';

export const EMBEDDED_PARTITION = 'persist:streamsniffer-embedded';

export interface SessionManagerOptions {
  preloadPath: string;
  toolbarUrl: string;
  homeUrl?: string;
  /** 外部浏览器专用资料目录的父目录（默认 userData/browser-profiles） */
  profilesRoot?: string;
}

interface ActiveCdp {
  client: Awaited<ReturnType<typeof attachCdpPage>>['client'];
  sessionId: string;
  targetId: string;
  wsUrl: string;
}

interface ManualSession {
  host: string;
  headers: Record<string, string>;
  cookie?: string;
  userAgent: string;
}

export interface PreparedDownload {
  candidate: MediaCandidate;
  media: MediaPlaylist;
  playlistUrl: string;
  title: string;
  pageUrl?: string;
  /** 从主播放列表选出的独立音轨 / 字幕轨 */
  extraTracks?: ExtraTrack[];
}

const EMPTY_BROWSER_STATE: BrowserState = {
  url: '',
  title: '',
  canGoBack: false,
  canGoForward: false,
  loading: false,
};

type CandidateListener = (candidates: MediaCandidate[]) => void;

/**
 * 会话编排：管理内置浏览器与外部 CDP 会话、嗅探器、候选库，
 * 并按当前来源组装下载所需的传输链（observed → electron-session / node → cdp-inpage）。
 */
export class SessionManager {
  private readonly library = new MediaLibrary();
  private readonly observedBodies = new Map<string, Buffer>();
  private readonly options: SessionManagerOptions;
  private readonly candidateListeners = new Set<CandidateListener>();
  private readonly unsubscribeLibrary: () => void;

  private sniffer?: SessionSniffer;
  private browser?: EmbeddedBrowser;
  private cdp?: ActiveCdp;
  private externalBrowserChild?: ChildProcess;
  private readonly manualSessions = new Map<string, ManualSession>();
  private readonly manualKeys = new Map<string, Buffer>();
  /** 导入的 Cookie（在下次连接浏览器前暂存，并在下载传输中合并） */
  private importedCookies: CookieRecord[] = [];
  private importedHostHeaders: Record<string, Record<string, string>> = {};
  private importedUserAgent?: string;
  private importedPageUrl?: string;

  constructor(options: SessionManagerOptions) {
    this.options = options;
    this.unsubscribeLibrary = this.library.onChange((list) => this.emitCandidates(list));
  }

  listCandidates(): MediaCandidate[] {
    return this.library.list();
  }

  removeCandidate(id: string): void {
    this.library.remove(id);
  }

  clearCandidates(): void {
    this.library.clear();
  }

  onCandidates(listener: CandidateListener): () => void {
    this.candidateListeners.add(listener);
    return () => {
      this.candidateListeners.delete(listener);
    };
  }

  private emitCandidates(list: MediaCandidate[]): void {
    for (const listener of [...this.candidateListeners]) {
      try {
        listener(list);
      } catch {
        // 忽略监听器异常
      }
    }
  }

  async openEmbeddedBrowser(url?: string): Promise<void> {
    if (this.browser && this.sniffer) {
      // 已在嵌入式模式：复用现有浏览器/嗅探器，换地址继续。
      await this.browser.open(url);
      return;
    }
    this.closeCdp();
    this.closeSniffer();
    if (this.browser) {
      this.browser.dispose();
      this.browser = undefined;
    }
    const sniffer = new SessionSniffer({
      source: 'embedded',
      userAgent: DEFAULT_EMBEDDED_UA,
      library: this.library,
      observedBodies: this.observedBodies,
      partition: EMBEDDED_PARTITION,
    });
    this.sniffer = sniffer;
    this.browser = new EmbeddedBrowser({
      preloadPath: this.options.preloadPath,
      toolbarUrl: this.options.toolbarUrl,
      ...(this.options.homeUrl ? { homeUrl: this.options.homeUrl } : {}),
      partition: EMBEDDED_PARTITION,
      sniffer,
      onDebuggerDetached: (reason) => {
        console.warn('[session] 内置浏览器网络调试器断开：', reason);
      },
    });
    if (this.importedUserAgent) sniffer.updateUserAgent(this.importedUserAgent);
    if (this.importedPageUrl) sniffer.updatePageUrl(this.importedPageUrl);
    await this.applyImportedCookies();
    await this.browser.open(url);
  }

  async attachCdp(request: AttachCdpRequest): Promise<AttachCdpResult> {
    const port = request.port;
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      return { ok: false, error: '调试端口必须是 1–65535 的整数。' };
    }
    const requested = request.browser;
    const kind: 'chrome' | 'edge' | 'yandex' | 'custom' =
      requested === 'chrome' || requested === 'edge' || requested === 'yandex'
        ? requested
        : 'custom';
    const source: SessionSource =
      kind === 'custom' ? 'cdp:custom' : (`cdp:${kind}` as SessionSource);

    this.closeCdp();
    this.closeEmbedded();
    this.closeSniffer();

    const sniffer = new SessionSniffer({
      source,
      userAgent: DEFAULT_EMBEDDED_UA,
      library: this.library,
      observedBodies: this.observedBodies,
    });
    this.sniffer = sniffer;
    try {
      const page = await attachCdpPage(port);
      const active: ActiveCdp = {
        client: page.client,
        sessionId: page.sessionId,
        targetId: page.targetId,
        wsUrl: page.wsUrl,
      };
      this.cdp = active;
      sniffer.updateBrowserName(kind === 'custom' ? undefined : kind);
      sniffer.updateCdp({
        wsUrl: page.wsUrl,
        targetId: page.targetId,
        sessionId: page.sessionId,
      });
      if (page.url) sniffer.updatePageUrl(page.url);
      // 先订阅事件与断开，再补查 UA，避免漏掉早期网络事件。
      page.client.onEvent((event) => {
        sniffer.handleCdpEvent(
          event.method,
          event.params,
          event.sessionId ? { sessionId: event.sessionId } : {},
        );
      });
      page.client.onDisconnect(() => {
        if (this.cdp?.client !== page.client) return;
        this.closeCdp();
        this.closeSniffer();
      });
      sniffer.setBodyFetcher((requestId, sessionId) =>
        page.client.getResponseBody(requestId, sessionId ?? page.sessionId),
      );
      try {
        const ua = await page.client.evaluate('navigator.userAgent', page.sessionId);
        if (typeof ua === 'string' && ua) sniffer.updateUserAgent(ua);
      } catch {
        // 保持默认 UA
      }
      await this.applyImportedCookies();
      return { ok: true, ...(page.url ? { targetUrl: page.url } : {}) };
    } catch (error) {
      this.closeCdp();
      this.closeSniffer();
      return {
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  async detachCdp(): Promise<void> {
    this.closeCdp();
    this.closeSniffer();
  }

  /**
   * 启动外部浏览器（专用资料目录 + 调试端口）或连接已在调试端口运行的浏览器，
   * 然后接管其标签页嗅探。已运行且提供 url 时，用 /json/new 新开一个标签页。
   */
  async launchExternalBrowser(request: {
    browser: 'chrome' | 'edge' | 'yandex';
    port: number;
    executablePath?: string;
    url?: string;
  }): Promise<AttachCdpResult> {
    const { browser, port, executablePath, url } = request;
    try {
      const running = await isCdpPortReachable(port);
      if (running) {
        if (url) await openTabInBrowser(port, url);
        return await this.attachCdp({ port, browser });
      }
      if (!executablePath) {
        return {
          ok: false,
          error: `未找到 ${browser} 的可执行文件，请在设置中填写浏览器路径。`,
        };
      }
      const profilesRoot =
        this.options.profilesRoot ?? path.join(os.tmpdir(), 'streamsnifferd-profiles');
      const userDataDir = path.join(profilesRoot, browser);
      const launched = await launchExternalBrowser({
        executablePath,
        port,
        userDataDir,
        ...(url ? { url } : {}),
      });
      this.externalBrowserChild = launched.child;
      launched.child.once('exit', () => {
        if (this.externalBrowserChild === launched.child) this.externalBrowserChild = undefined;
      });
      await waitForCdpEndpoint(port);
      return await this.attachCdp({ port, browser });
    } catch (error) {
      return {
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  getBrowserState(): BrowserState {
    return this.browser?.getState() ?? { ...EMPTY_BROWSER_STATE };
  }

  browserNavigate(url: string): void {
    this.browser?.navigate(url);
  }

  browserBack(): void {
    this.browser?.goBack();
  }

  browserForward(): void {
    this.browser?.goForward();
  }

  browserReload(): void {
    this.browser?.reload();
  }

  async clearBrowser(): Promise<void> {
    if (this.browser) await this.browser.clear();
  }

  /** 当前会话上下文（P3 诊断/历史使用）。 */
  sessionContext(): SessionContext | undefined {
    return this.sniffer?.sessionContext();
  }

  /** 密钥页数据：每个密钥 URI 的来源/可用性/指纹/使用分片数（无明文）。 */
  listKeys(): KeySummary[] {
    return buildKeyInventory({
      candidates: this.library.list(),
      observedBodies: this.observedBodies,
      manualKeys: this.manualKeys,
    });
  }

  setManualKey(input: ManualKeyInput): ManualKeyResult {
    const uri = input.uri.trim() || '*';
    try {
      const key = parseManualKey(input.key, input.format);
      this.manualKeys.set(uri, key);
      return { ok: true, fingerprint: keyFingerprint(key) };
    } catch (error) {
      return { ok: false, error: errorMessage(error) };
    }
  }

  clearManualKey(uri?: string): OperationResult {
    if (uri === undefined) this.manualKeys.clear();
    else this.manualKeys.delete(uri);
    return { ok: true };
  }

  /** 导出当前会话 Cookie 为 JSON 文本（附带会话 UA/页面地址/观察头）。 */
  async exportCookies(format: CookieFormat = 'json'): Promise<CookieExportResult> {
    try {
      let cookies: CookieRecord[] = [];
      if (this.browser) {
        const list = await this.browser.session.cookies.get({});
        cookies = list.flatMap((cookie) =>
          cookie.domain
            ? [
                {
                  name: cookie.name,
                  value: cookie.value,
                  domain: cookie.domain,
                  ...(cookie.path ? { path: cookie.path } : {}),
                  ...(cookie.secure ? { secure: true } : {}),
                  ...(cookie.httpOnly ? { httpOnly: true } : {}),
                  ...(typeof cookie.expirationDate === 'number' &&
                  Number.isFinite(cookie.expirationDate)
                    ? { expires: Math.floor(cookie.expirationDate) }
                    : {}),
                },
              ]
            : [],
        );
      } else if (this.cdp) {
        try {
          cookies = await this.cdp.client.getAllCookies(this.cdp.sessionId);
        } catch {
          cookies = [];
        }
      }
      cookies = mergeCookies(cookies, this.importedCookies);
      const session = this.sessionContext();
      return {
        ok: true,
        count: cookies.length,
        json: serializeCookies({ cookies, ...(session ? { session } : {}), format }),
      };
    } catch (error) {
      return { ok: false, error: errorMessage(error) };
    }
  }

  /** 导入 Cookie JSON，写入当前内置浏览器会话或 CDP 会话；未连接时暂存待用。 */
  async importCookies(json: string): Promise<CookieImportResult> {
    try {
      const parsed = parseCookieImport(json);
      this.importedCookies = mergeCookies(this.importedCookies, parsed.cookies);
      if (parsed.hostHeaders) {
        this.importedHostHeaders = mergeHostHeaders(this.importedHostHeaders, parsed.hostHeaders);
      }
      if (parsed.userAgent) this.importedUserAgent = parsed.userAgent;
      if (parsed.pageUrl) this.importedPageUrl = parsed.pageUrl;
      if (this.sniffer) {
        if (parsed.userAgent) this.sniffer.updateUserAgent(parsed.userAgent);
        if (parsed.pageUrl) this.sniffer.updatePageUrl(parsed.pageUrl);
      }
      const failed = await this.applyImportedCookies();
      return {
        ok: true,
        imported: parsed.cookies.length - failed,
        skipped: parsed.skipped + failed,
      };
    } catch (error) {
      return { ok: false, error: errorMessage(error) };
    }
  }

  /** 把暂存的 Cookie 写入活动会话；返回写入失败的数量。 */
  private async applyImportedCookies(): Promise<number> {
    if (this.importedCookies.length === 0) return 0;
    let failures = 0;
    if (this.browser) {
      for (const cookie of this.importedCookies) {
        try {
          await this.browser.session.cookies.set(toElectronCookie(cookie));
        } catch {
          failures += 1;
        }
      }
    } else if (this.cdp) {
      for (const cookie of this.importedCookies) {
        try {
          const result = await this.cdp.client.send(
            'Network.setCookie',
            toCdpCookieParam(cookie),
            this.cdp.sessionId,
          );
          const ok =
            result === undefined ||
            (typeof result === 'object' &&
              result !== null &&
              (result as { success?: boolean }).success !== false);
          if (!ok) failures += 1;
        } catch {
          failures += 1;
        }
      }
    }
    return failures;
  }

  /**
   * 手动导入 m3u8：可选 Referer / UA / Cookie 只会发送给与播放列表完全相同的主机。
   * 解析结果写入候选库，后续下载走手动会话传输。
   */
  async importManual(request: ManualImportRequest): Promise<ManualImportResult> {
    const url = request.url.trim();
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(url);
    } catch {
      return { ok: false, error: '链接格式不正确，请粘贴完整的 http(s) m3u8 地址。' };
    }
    if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
      return { ok: false, error: '只支持 http / https 链接。' };
    }
    const host = parsedUrl.hostname;
    const userAgent = request.userAgent?.trim() || DEFAULT_EMBEDDED_UA;
    const referer = request.referer?.trim() || undefined;
    const cookie = request.cookie?.trim() || undefined;
    const headers: Record<string, string> = referer ? { Referer: referer } : {};
    const transport = new NodeTransport({
      userAgent,
      headersFor: (target) => (hostnameOf(target) === host ? { ...headers } : {}),
      cookieProvider: (target) => (hostnameOf(target) === host ? cookie : undefined),
    });
    try {
      const fetched = await fetchPlaylistText({ url, transport });
      const playlist = parsePlaylist(fetched.text, fetched.baseUrl);
      const id = createHash('sha1').update(`manual|${url}`).digest('hex').slice(0, 16);
      const existing = this.library.get(id);
      const drm = playlist.drm ?? null;
      const summary = summarizeParsedPlaylist(playlist);
      const candidate: MediaCandidate = {
        id,
        url,
        kind: 'hls',
        source: 'manual',
        discoveredAt: existing?.discoveredAt ?? Date.now(),
        session: {
          source: 'manual',
          userAgent,
          pageUrl: referer || url,
          hostHeaders: referer ? { [host]: { ...headers } } : {},
        },
        playlist,
        summary: { ...summary, encrypted: summary.encrypted || drm !== null },
        drm,
        status: drm ? 'unsupported' : 'parsed',
        ...(drm ? { error: { code: 'DRM_DETECTED' as const, message: drm.message } } : {}),
      };
      this.manualSessions.set(id, {
        host,
        headers,
        ...(cookie ? { cookie } : {}),
        userAgent,
      });
      this.library.upsert(candidate);
      return { ok: true, candidate };
    } catch (error) {
      return { ok: false, error: errorMessage(error) };
    }
  }

  /** 解析并选出要下载的媒体播放列表（master 会补拉选中的 variant）。 */
  async prepareDownload(
    candidateId: string,
    variantIndex?: number,
    audioIndex?: number,
    subtitleIndex?: number,
  ): Promise<PreparedDownload> {
    const candidate = this.library.get(candidateId);
    if (!candidate) throw makeError('INTERNAL', `候选不存在：${candidateId}`);
    if (candidate.status === 'parsing') {
      throw makeError('INTERNAL', '候选正在解析，请稍后再试。', { retryable: true });
    }
    if (candidate.status !== 'parsed') {
      const code: ErrorCode = candidate.error?.code ?? 'PLAYLIST_UNSUPPORTED';
      throw makeError(code, candidate.error?.message ?? '该候选暂不支持下载。', {
        retryable: false,
      });
    }
    const playlist = candidate.playlist;
    if (!playlist) throw makeError('INTERNAL', '候选尚未解析完成（缺少播放列表）。');
    const transport = await this.transportForCandidate(candidate);
    let media: MediaPlaylist;
    let playlistUrl = candidate.url;
    const extraTracks: ExtraTrack[] = [];
    if (playlist.kind === 'master') {
      const variants = [...playlist.variants].sort(
        (a, b) => (b.bandwidth ?? 0) - (a.bandwidth ?? 0),
      );
      const variant = variants[variantIndex ?? 0];
      if (!variant) throw makeError('PLAYLIST_UNSUPPORTED', '主播放列表没有可用的清晰度。');
      const fetched = await fetchPlaylistText({ url: variant.uri, transport });
      const parsed = parsePlaylist(fetched.text, fetched.baseUrl);
      if (parsed.kind !== 'media') {
        throw makeError('PLAYLIST_UNSUPPORTED', '选中的清晰度不是媒体播放列表。');
      }
      if (parsed.drm) throw makeError('DRM_DETECTED', parsed.drm.message, { retryable: false });
      media = parsed;
      playlistUrl = variant.uri;

      const pick = async (
        renditions: Rendition[],
        index: number | undefined,
        kind: ExtraTrack['kind'],
        group: string | undefined,
        label: string,
      ): Promise<void> => {
        if (index === undefined) return;
        const rendition = renditions[index];
        if (!rendition) throw makeError('PLAYLIST_UNSUPPORTED', `选中的${label}不存在。`);
        if (!rendition.uri) {
          throw makeError('PLAYLIST_UNSUPPORTED', `选中的${label}没有独立地址，无法单独下载。`);
        }
        if (group && rendition.groupId !== group) {
          throw makeError('PLAYLIST_UNSUPPORTED', `选中的${label}与所选清晰度的轨道组不匹配。`);
        }
        const fetchedTrack = await fetchPlaylistText({ url: rendition.uri, transport });
        const parsedTrack = parsePlaylist(fetchedTrack.text, fetchedTrack.baseUrl);
        if (parsedTrack.kind !== 'media') {
          throw makeError('PLAYLIST_UNSUPPORTED', `选中的${label}不是媒体播放列表。`);
        }
        if (parsedTrack.drm) throw makeError('DRM_DETECTED', parsedTrack.drm.message, { retryable: false });
        if (!parsedTrack.endList) {
          throw makeError('PLAYLIST_UNSUPPORTED', `暂不支持下载直播流的独立${label}。`, { retryable: false });
        }
        extraTracks.push({ kind, playlist: parsedTrack });
      };
      await pick(playlist.audioRenditions, audioIndex, 'audio', variant.audio, '音轨');
      await pick(playlist.subtitleRenditions, subtitleIndex, 'subtitle', variant.subtitles, '字幕');
    } else {
      if (audioIndex !== undefined || subtitleIndex !== undefined) {
        throw makeError('PLAYLIST_UNSUPPORTED', '仅主播放列表支持选择音轨或字幕。', { retryable: false });
      }
      if (playlist.drm) throw makeError('DRM_DETECTED', playlist.drm.message, { retryable: false });
      media = playlist;
    }
    return {
      candidate,
      media,
      playlistUrl,
      title: deriveTitle(playlistUrl, candidate.session.pageUrl),
      ...(candidate.session.pageUrl ? { pageUrl: candidate.session.pageUrl } : {}),
      ...(extraTracks.length > 0 ? { extraTracks } : {}),
    };
  }

  /** 按候选来源创建下载引擎（手动导入候选使用手动会话传输）。 */
  async createEngineForDownload(
    candidate: MediaCandidate,
    settings?: Partial<EngineSettings>,
    onProgress?: (task: DownloadTask) => void,
  ): Promise<DownloadEngine> {
    const transport = await this.transportForCandidate(candidate);
    return this.createEngineWithTransport(transport, settings, onProgress);
  }

  /** 使用当前活动会话的传输创建下载引擎（用于恢复下载任务）。 */
  async createEngineForSession(
    settings?: Partial<EngineSettings>,
    onProgress?: (task: DownloadTask) => void,
  ): Promise<DownloadEngine> {
    const transport = await this.createTransport();
    return this.createEngineWithTransport(transport, settings, onProgress);
  }

  /** 恢复任务时按播放列表地址找回对应候选（主列表或某个 variant）。 */
  findCandidateByPlaylistUrl(playlistUrl: string): MediaCandidate | undefined {
    for (const candidate of this.library.list()) {
      if (candidate.url === playlistUrl) return candidate;
      if (
        candidate.playlist?.kind === 'master' &&
        candidate.playlist.variants.some((variant) => variant.uri === playlistUrl)
      ) {
        return candidate;
      }
    }
    return undefined;
  }

  private createEngineWithTransport(
    transport: SessionTransport,
    settings?: Partial<EngineSettings>,
    onProgress?: (task: DownloadTask) => void,
  ): DownloadEngine {
    const keyManager = new KeyManager({
      transport,
      observedBodies: this.observedBodies,
      manualKeys: Object.fromEntries(this.manualKeys),
    });
    return new DownloadEngine({
      transport,
      keyManager,
      ...(settings ? { settings } : {}),
      ...(onProgress ? { onProgress } : {}),
    });
  }

  private async transportForCandidate(candidate: MediaCandidate): Promise<SessionTransport> {
    const manual = this.manualSessions.get(candidate.id);
    if (manual) {
      const node = new NodeTransport({
        userAgent: manual.userAgent,
        headersFor: (target) =>
          hostnameOf(target) === manual.host ? { ...manual.headers } : {},
        cookieProvider: (target) => (hostnameOf(target) === manual.host ? manual.cookie : undefined),
      });
      return createSessionHttp([new ObservedBodyTransport(this.observedBodies), node]);
    }
    return this.createTransport();
  }

  /**
   * 按当前来源组装传输链：
   * - embedded：observed → electron-session（内置持久分区，带 Cookie）
   * - cdp：observed → node（回放观察头 + Cookie 快照）→ cdp-inpage（页面内 fetch 兜底）
   */
  async createTransport(): Promise<SessionTransport> {
    const sniffer = this.sniffer;
    if (!sniffer) {
      throw makeError('INTERNAL', '当前没有活动会话，请先打开内置浏览器或连接浏览器调试端口。');
    }
    const baseSession = sniffer.sessionContext();
    const session = {
      ...baseSession,
      hostHeaders: mergeHostHeaders(baseSession.hostHeaders, this.importedHostHeaders),
    };
    const transports: SessionTransport[] = [new ObservedBodyTransport(this.observedBodies)];

    if (this.browser && !this.cdp) {
      const scope = new HeaderScope({ session });
      const browserSession = this.browser.session;
      transports.push(
        new ElectronSessionTransport(async ({ url, headers, signal }) => {
          const init: RequestInit = {
            method: 'GET',
            headers,
            credentials: 'include',
            redirect: 'follow',
          };
          if (signal) init.signal = signal;
          return (await browserSession.fetch(url, init)) as unknown as Response;
        }, scope),
      );
      return createSessionHttp(transports);
    }

    if (this.cdp) {
      let cookies: CookieRecord[];
      try {
        cookies = await this.cdp.client.getAllCookies(this.cdp.sessionId);
      } catch {
        cookies = [];
      }
      cookies = mergeCookies(this.importedCookies, cookies);
      const scope = new HeaderScope({ session, cookies });
      transports.push(
        new NodeTransport({
          userAgent: session.userAgent,
          headersFor: (url) => scope.headersFor(url),
          cookieProvider: (url) => scope.cookieFor(url),
        }),
      );
      transports.push(
        new CdpInPageTransport(this.cdp.client.createInPageFetch(this.cdp.sessionId)),
      );
      return createSessionHttp(transports);
    }

    return createSessionHttp(transports);
  }

  /**
   * P2 调试用：同步下载一个已解析候选（取带宽最大的 variant）。
   * P3 将改为任务队列，这里返回任务对象供 E2E 断言状态/输出路径。
   */
  async downloadCandidate(
    candidateId: string,
    workDir: string,
    outputBasePath: string,
    settings?: Partial<EngineSettings>,
  ): Promise<DownloadTask> {
    const candidate = this.library.get(candidateId);
    if (!candidate) throw makeError('INTERNAL', `候选不存在：${candidateId}`);
    const playlist = candidate.playlist;
    if (!playlist) throw makeError('INTERNAL', '候选尚未解析完成（缺少播放列表）。');

    const transport = await this.createTransport();
    const keyManager = new KeyManager({ transport, observedBodies: this.observedBodies });

    let media: MediaPlaylist;
    let playlistUrl = candidate.url;
    if (playlist.kind === 'master') {
      const variant = [...playlist.variants].sort(
        (a, b) => (b.bandwidth ?? 0) - (a.bandwidth ?? 0),
      )[0];
      if (!variant) throw makeError('PLAYLIST_UNSUPPORTED', '主播放列表没有可用清晰度。');
      const fetched = await fetchPlaylistText({ url: variant.uri, transport });
      const parsed = parsePlaylist(fetched.text, fetched.baseUrl);
      if (parsed.kind !== 'media') {
        throw makeError('PLAYLIST_UNSUPPORTED', '选中的清晰度不是媒体播放列表。');
      }
      media = parsed;
      playlistUrl = variant.uri;
    } else {
      media = playlist;
    }

    const engine = new DownloadEngine({
      transport,
      keyManager,
      ...(settings ? { settings } : {}),
    });
    const title = candidate.url.split('/').filter(Boolean).pop() || 'download';
    return engine.startTask({
      playlistUrl,
      media,
      workDir,
      outputBasePath,
      title,
      ...(candidate.session.pageUrl ? { pageUrl: candidate.session.pageUrl } : {}),
      ...(settings ? { settings } : {}),
    });
  }

  dispose(): void {
    this.closeCdp();
    this.closeEmbedded();
    this.closeSniffer();
    const child = this.externalBrowserChild;
    this.externalBrowserChild = undefined;
    if (child && child.exitCode === null && !child.killed) {
      try {
        child.kill();
      } catch {
        // 已退出
      }
    }
    this.unsubscribeLibrary();
    this.candidateListeners.clear();
  }

  private closeEmbedded(): void {
    const browser = this.browser;
    this.browser = undefined;
    if (browser) browser.dispose();
  }

  private closeCdp(): void {
    const cdp = this.cdp;
    this.cdp = undefined;
    if (!cdp) return;
    try {
      cdp.client.close();
    } catch {
      // 已关闭
    }
  }

  private closeSniffer(): void {
    if (this.sniffer) this.sniffer.setBodyFetcher(undefined);
    this.sniffer = undefined;
  }
}

function hostnameOf(url: string): string | undefined {
  try {
    return new URL(url).hostname;
  } catch {
    return undefined;
  }
}

function deriveTitle(url: string, pageUrl?: string): string {
  const pick = (value?: string): string | undefined => {
    if (!value) return undefined;
    try {
      const parts = new URL(value).pathname.split('/').filter(Boolean);
      const last = parts[parts.length - 1];
      if (!last) return undefined;
      const stripped = decodeURIComponent(last)
        .replace(/\.(m3u8|mpd|ts)$/i, '')
        .trim();
      return stripped || undefined;
    } catch {
      return undefined;
    }
  };
  const generic = /^(index|master|playlist|media)$/i;
  const direct = pick(url);
  if (direct && !generic.test(direct)) return direct;
  const page = pick(pageUrl);
  if (page && !generic.test(page)) return page;
  return 'video';
}

function summarizeParsedPlaylist(playlist: ParsedPlaylist): NonNullable<MediaCandidate['summary']> {
  if (playlist.kind === 'master') {
    const best = [...playlist.variants].sort(
      (a, b) => (b.bandwidth ?? 0) - (a.bandwidth ?? 0),
    )[0];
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
