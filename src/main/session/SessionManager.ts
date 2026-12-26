import type {
  AttachCdpRequest,
  AttachCdpResult,
  BrowserState,
} from '../../shared/api';
import { makeError } from '../../shared/errors';
import type {
  DownloadTask,
  EngineSettings,
  MediaCandidate,
  MediaPlaylist,
  SessionContext,
  SessionSource,
} from '../../shared/types';
import { DEFAULT_EMBEDDED_UA, EmbeddedBrowser } from '../browser/EmbeddedBrowser';
import { DownloadEngine } from '../download/DownloadEngine';
import { parsePlaylist } from '../hls/HlsParser';
import { KeyManager } from '../keys/KeyManager';
import { attachCdpPage } from './CdpClient';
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
import type { SessionTransport } from './SessionTransport';

export const EMBEDDED_PARTITION = 'persist:streamsniffer-embedded';

export interface SessionManagerOptions {
  preloadPath: string;
  toolbarUrl: string;
  homeUrl?: string;
}

interface ActiveCdp {
  client: Awaited<ReturnType<typeof attachCdpPage>>['client'];
  sessionId: string;
  targetId: string;
  wsUrl: string;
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

  constructor(options: SessionManagerOptions) {
    this.options = options;
    this.unsubscribeLibrary = this.library.onChange((list) => this.emitCandidates(list));
  }

  listCandidates(): MediaCandidate[] {
    return this.library.list();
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
    const session = sniffer.sessionContext();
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
