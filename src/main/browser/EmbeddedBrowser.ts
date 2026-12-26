import { BrowserWindow, WebContentsView, session as electronSession } from 'electron';
import type { Session as ElectronSession, WebContents } from 'electron';
import type { BrowserState } from '../../shared/api';
import type { SessionSniffer } from '../session/SessionSniffer';

/** 与渲染器工具栏高度（src/renderer/styles.css 的 --toolbar-h）保持一致 */
export const TOOLBAR_HEIGHT = 56;
/** P2 调试视图右侧候选列表宽度 */
export const SIDEBAR_WIDTH = 320;

export const DEFAULT_EMBEDDED_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

export interface EmbeddedBrowserOptions {
  preloadPath: string;
  toolbarUrl: string;
  homeUrl?: string;
  partition?: string;
  sniffer: SessionSniffer;
  onDebuggerDetached?: (reason: string) => void;
}

const EMPTY_STATE: BrowserState = {
  url: '',
  title: '',
  canGoBack: false,
  canGoForward: false,
  loading: false,
};

/** 规范化地址栏输入：补协议、拒绝非 http(s) 协议。 */
export function normalizeBrowserUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) throw new Error('请输入要打开的网址。');
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  if (/^about:blank$/i.test(trimmed)) return 'about:blank';
  if (/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$)/i.test(trimmed)) return `http://${trimmed}`;
  if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed)) throw new Error('只支持 http/https 地址。');
  if (/\s/.test(trimmed)) throw new Error('网址不能包含空白字符。');
  return `https://${trimmed}`;
}

/**
 * 内置 Chromium 会话浏览器：主窗口承载工具栏（渲染器），子 WebContentsView 承载目标页面。
 * WebContentsView 与工具栏窗口共享 persist 分区；通过内置 debugger 把网络事件交给 SessionSniffer。
 */
export class EmbeddedBrowser {
  readonly session: ElectronSession;

  private readonly sniffer: SessionSniffer;
  private readonly options: EmbeddedBrowserOptions;
  private window?: BrowserWindow;
  private view?: WebContentsView;
  private toolbarReady = false;
  private debuggerListeners?: {
    onMessage: (event: unknown, method: string, params: Record<string, unknown>, sessionId?: string) => void;
    onDetach: (event: unknown, reason: string) => void;
  };

  constructor(options: EmbeddedBrowserOptions) {
    this.options = options;
    this.sniffer = options.sniffer;
    const partition = options.partition ?? 'persist:streamsniffer-embedded';
    this.session = electronSession.fromPartition(partition);
    // 默认不授予任何网页权限（摄像头、地理位置、通知等）。
    this.session.setPermissionRequestHandler((_webContents, _permission, callback) => callback(false));
    this.session.setPermissionCheckHandler(() => false);
    this.session.setUserAgent(DEFAULT_EMBEDDED_UA);
  }

  async open(url?: string): Promise<void> {
    await this.ensureWindow();
    const target = url?.trim() || this.options.homeUrl?.trim();
    if (target) {
      await this.loadUrl(target);
      return;
    }
    await this.ensureView();
    this.sendState();
  }

  async loadUrl(raw: string): Promise<void> {
    const url = normalizeBrowserUrl(raw);
    await this.ensureWindow();
    const view = await this.ensureView();
    await view.webContents.loadURL(url);
    this.sendState();
  }

  navigate(raw: string): void {
    void this.loadUrl(raw).catch((error: unknown) => {
      console.warn(
        '[browser] 导航失败：',
        error instanceof Error ? error.message : String(error),
      );
    });
  }

  goBack(): void {
    const wc = this.view?.webContents;
    if (wc && !wc.isDestroyed() && wc.navigationHistory.canGoBack()) {
      wc.navigationHistory.goBack();
    }
  }

  goForward(): void {
    const wc = this.view?.webContents;
    if (wc && !wc.isDestroyed() && wc.navigationHistory.canGoForward()) {
      wc.navigationHistory.goForward();
    }
  }

  reload(): void {
    const wc = this.view?.webContents;
    if (wc && !wc.isDestroyed()) wc.reload();
  }

  async clear(): Promise<void> {
    await this.session.clearStorageData();
    await this.session.clearCache();
    const wc = this.view?.webContents;
    if (wc && !wc.isDestroyed()) {
      try {
        await wc.loadURL('about:blank');
      } catch {
        // 页面已关闭时忽略
      }
    }
    this.sendState();
  }

  getState(): BrowserState {
    const wc = this.view?.webContents;
    if (!wc || wc.isDestroyed()) return { ...EMPTY_STATE };
    return {
      url: wc.getURL(),
      title: wc.getTitle(),
      canGoBack: wc.navigationHistory.canGoBack(),
      canGoForward: wc.navigationHistory.canGoForward(),
      loading: wc.isLoading(),
    };
  }

  /** 页面当前地址（供会话上下文补 pageUrl 等） */
  get currentUrl(): string | undefined {
    const url = this.view?.webContents.getURL();
    return url && url !== 'about:blank' ? url : undefined;
  }

  dispose(): void {
    const win = this.window;
    this.window = undefined;
    this.teardownView();
    if (win && !win.isDestroyed()) win.destroy();
  }

  private async ensureWindow(): Promise<BrowserWindow> {
    if (this.window && !this.window.isDestroyed()) {
      if (!this.window.isVisible()) this.window.show();
      return this.window;
    }
    const win = new BrowserWindow({
      width: 1280,
      height: 860,
      minWidth: 900,
      minHeight: 560,
      title: 'StreamSnifferD — 会话浏览器',
      backgroundColor: '#ffffff',
      show: false,
      webPreferences: {
        preload: this.options.preloadPath,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });
    this.window = win;
    this.toolbarReady = false;
    win.removeMenu();
    win.once('ready-to-show', () => {
      if (!win.isDestroyed()) win.show();
    });
    win.on('resize', () => this.layout());
    win.on('maximize', () => this.layout());
    win.on('unmaximize', () => this.layout());
    win.on('closed', () => {
      this.teardownView();
      this.window = undefined;
      this.toolbarReady = false;
    });
    win.webContents.setWindowOpenHandler(({ url }) => {
      if (/^https?:\/\//i.test(url)) {
        void this.loadUrl(url).catch(() => {
          // 导航失败会通过 state 反馈（P3 加错误提示）
        });
      }
      return { action: 'deny' };
    });
    win.webContents.on('did-finish-load', () => {
      this.toolbarReady = true;
      this.sendState();
    });
    await win.loadURL(this.options.toolbarUrl);
    return win;
  }

  private async ensureView(): Promise<WebContentsView> {
    if (this.view) return this.view;
    const win = this.window;
    if (!win || win.isDestroyed()) throw new Error('会话浏览器窗口不可用。');
    const view = new WebContentsView({
      webPreferences: {
        session: this.session,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });
    this.view = view;
    const wc = view.webContents;
    wc.setUserAgent(DEFAULT_EMBEDDED_UA);
    wc.setWindowOpenHandler(({ url }) => {
      if (/^https?:\/\//i.test(url)) {
        void wc.loadURL(url).catch(() => {
          // 忽略弹窗导航失败
        });
      }
      return { action: 'deny' };
    });
    wc.on('did-start-loading', () => this.sendState());
    wc.on('did-stop-loading', () => this.sendState());
    wc.on('did-navigate', () => this.sendState());
    wc.on('did-navigate-in-page', () => this.sendState());
    wc.on('page-title-updated', () => this.sendState());
    wc.on('did-fail-load', (_event, _code, _desc, _url, isMainFrame) => {
      if (isMainFrame) this.sendState();
    });
    wc.on('destroyed', () => {
      if (this.view === view) this.view = undefined;
    });
    win.contentView.addChildView(view);
    this.layout();
    // Electron 的 WebContentsView 在首次导航前还没有 renderer 进程，
    // 此时 debugger.sendCommand() 的 Promise 会一直不返回（Electron 45 实测）。
    // 先加载一次 about:blank 让 renderer 起来，再附加调试器并启用 Network/Page/Runtime，
    // 这样随后 loadURL 目标页面时能收到全部网络事件。
    await wc.loadURL('about:blank');
    await this.attachDebugger(wc);
    return view;
  }

  private async attachDebugger(wc: WebContents): Promise<void> {
    const dbg = wc.debugger;
    if (!dbg.isAttached()) dbg.attach('1.3');
    const onMessage = (
      _event: unknown,
      method: string,
      params: Record<string, unknown>,
      sessionId?: string,
    ) => {
      this.sniffer.handleCdpEvent(method, params ?? {}, sessionId ? { sessionId } : {});
    };
    const onDetach = (_event: unknown, reason: string) => {
      this.debuggerListeners = undefined;
      this.sniffer.setBodyFetcher(undefined);
      console.warn('[browser] 网络调试器已断开：', reason);
      this.options.onDebuggerDetached?.(reason);
    };
    this.debuggerListeners = { onMessage, onDetach };
    dbg.on('message', onMessage);
    dbg.on('detach', onDetach);
    this.sniffer.setBodyFetcher(async (requestId) => {
      if (!this.view || this.view.webContents.isDestroyed()) {
        throw new Error('内置浏览器页面不可用。');
      }
      const result = (await this.view.webContents.debugger.sendCommand('Network.getResponseBody', {
        requestId,
      })) as { body: string; base64Encoded?: boolean };
      return { body: result.body, base64Encoded: result.base64Encoded === true };
    });
    await dbg.sendCommand('Network.enable');
    await dbg.sendCommand('Page.enable');
    await dbg.sendCommand('Runtime.enable');
  }

  private layout(): void {
    const win = this.window;
    const view = this.view;
    if (!win || win.isDestroyed() || !view) return;
    const { width, height } = win.getContentBounds();
    view.setBounds({
      x: 0,
      y: TOOLBAR_HEIGHT,
      width: Math.max(0, width - SIDEBAR_WIDTH),
      height: Math.max(0, height - TOOLBAR_HEIGHT),
    });
  }

  private teardownView(): void {
    const view = this.view;
    this.view = undefined;
    this.debuggerListeners = undefined;
    this.sniffer.setBodyFetcher(undefined);
    if (!view) return;
    try {
      if (!view.webContents.isDestroyed()) view.webContents.close();
    } catch {
      // 已销毁
    }
  }

  private sendState(): void {
    const win = this.window;
    if (!win || win.isDestroyed() || !this.toolbarReady) return;
    try {
      win.webContents.send('browser:state', this.getState());
    } catch {
      // 窗口关闭过程中
    }
  }
}
