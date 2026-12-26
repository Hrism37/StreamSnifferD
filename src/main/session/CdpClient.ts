import { TransportError, errorMessage } from './SessionTransport';
import type { CookieRecord } from './HeaderScope';
import {
  buildInPageFetchExpression,
  type InPageFetch,
  type InPageFetchResult,
} from './SessionHttp';

export interface CdpEvent {
  method: string;
  params: Record<string, unknown>;
  sessionId?: string;
}

interface CdpSocketEvent {
  data?: unknown;
}

/** 与 WHATWG WebSocket 结构兼容的最小接口（测试可注入假实现）。 */
export interface CdpWebSocketLike {
  addEventListener(type: string, listener: (event: CdpSocketEvent) => void): void;
  send(data: string): void;
  close(): void;
}

export type CdpWebSocketFactory = (url: string) => CdpWebSocketLike;

export interface CdpClientOptions {
  timeoutMs?: number;
  createSocket?: CdpWebSocketFactory;
  fetchImpl?: typeof fetch;
}

export interface CdpPageTarget {
  sessionId: string;
  targetId: string;
  url: string;
}

interface PendingCall {
  method: string;
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
}

const DEFAULT_TIMEOUT_MS = 15_000;

function defaultSocketFactory(url: string): CdpWebSocketLike {
  const Ctor = (globalThis as { WebSocket?: new (url: string) => unknown }).WebSocket;
  if (!Ctor) throw new Error('当前运行环境没有 WebSocket');
  return new Ctor(url) as CdpWebSocketLike;
}

function eventDataToString(data: unknown): string | undefined {
  if (typeof data === 'string') return data;
  if (data instanceof ArrayBuffer) return Buffer.from(data).toString('utf8');
  if (ArrayBuffer.isView(data)) {
    return Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString('utf8');
  }
  if (Buffer.isBuffer(data)) return data.toString('utf8');
  return undefined;
}

/**
 * 最小 CDP 客户端（零依赖，使用 Node 内置 WebSocket）：
 * - connect/send/事件订阅/断开回调/超时；
 * - attachToPage 自动查找可附加页面并启用 Network/Page/Runtime；
 * - getResponseBody/getAllCookies/evaluate/createInPageFetch 供嗅探与下载使用。
 */
export class CdpClient {
  private readonly timeoutMs: number;
  private readonly createSocket: CdpWebSocketFactory;
  private socket?: CdpWebSocketLike;
  private nextId = 1;
  private open = false;
  private readonly pending = new Map<number, PendingCall>();
  private readonly listeners = new Set<(event: CdpEvent) => void>();
  private readonly disconnectListeners = new Set<() => void>();

  private constructor(options: CdpClientOptions) {
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.createSocket = options.createSocket ?? defaultSocketFactory;
  }

  static async connect(wsUrl: string, options: CdpClientOptions = {}): Promise<CdpClient> {
    const client = new CdpClient(options);
    await client.openSocket(wsUrl);
    return client;
  }

  get connected(): boolean {
    return this.open;
  }

  private openSocket(wsUrl: string): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      let socket: CdpWebSocketLike;
      try {
        socket = this.createSocket(wsUrl);
      } catch (error) {
        reject(new TransportError('network', `无法连接 CDP：${errorMessage(error)}`, { cause: error }));
        return;
      }
      this.socket = socket;
      let opened = false;
      const timer = setTimeout(() => {
        if (opened) return;
        reject(new TransportError('timeout', `连接 CDP 超时（${this.timeoutMs}ms）`));
        try {
          socket.close();
        } catch {
          // 忽略关闭错误
        }
      }, this.timeoutMs);

      socket.addEventListener('open', () => {
        if (opened) return;
        opened = true;
        clearTimeout(timer);
        this.open = true;
        resolve();
      });
      socket.addEventListener('error', () => {
        if (opened) return;
        clearTimeout(timer);
        this.open = false;
        reject(new TransportError('network', `CDP 连接失败：${wsUrl}`));
      });
      socket.addEventListener('close', () => {
        clearTimeout(timer);
        if (!opened) {
          this.open = false;
          reject(new TransportError('network', `CDP 连接已关闭：${wsUrl}`));
        }
        this.handleClose();
      });
      socket.addEventListener('message', (event) => this.handleMessage(event));
    });
  }

  private handleClose(): void {
    const wasOpen = this.open;
    this.open = false;
    for (const [id, call] of this.pending) {
      clearTimeout(call.timer);
      call.reject(new TransportError('network', 'CDP 连接已断开'));
      this.pending.delete(id);
    }
    if (!wasOpen) return;
    for (const listener of [...this.disconnectListeners]) {
      try {
        listener();
      } catch {
        // 忽略回调错误
      }
    }
  }

  private handleMessage(event: CdpSocketEvent): void {
    const raw = eventDataToString(event.data);
    if (raw === undefined) return;
    let message: {
      id?: number;
      method?: string;
      params?: Record<string, unknown>;
      sessionId?: string;
      result?: unknown;
      error?: { message?: string; code?: number };
    };
    try {
      message = JSON.parse(raw) as typeof message;
    } catch {
      return;
    }
    if (typeof message.id === 'number') {
      const call = this.pending.get(message.id);
      if (!call) return;
      this.pending.delete(message.id);
      clearTimeout(call.timer);
      if (message.error) {
        call.reject(new Error(`CDP ${call.method} 失败：${message.error.message ?? '未知错误'}`));
      } else {
        call.resolve(message.result ?? {});
      }
      return;
    }
    if (typeof message.method === 'string') {
      const cdpEvent: CdpEvent = {
        method: message.method,
        params: message.params ?? {},
        ...(message.sessionId ? { sessionId: message.sessionId } : {}),
      };
      for (const listener of [...this.listeners]) {
        try {
          listener(cdpEvent);
        } catch {
          // 某个监听者出错不影响其他监听者
        }
      }
    }
  }

  onEvent(listener: (event: CdpEvent) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  onDisconnect(listener: () => void): () => void {
    this.disconnectListeners.add(listener);
    return () => {
      this.disconnectListeners.delete(listener);
    };
  }

  send(method: string, params: Record<string, unknown> = {}, sessionId?: string, timeoutMs?: number): Promise<unknown> {
    if (!this.open || !this.socket) {
      return Promise.reject(new TransportError('network', 'CDP 连接不可用'));
    }
    const id = this.nextId;
    this.nextId += 1;
    const payload: Record<string, unknown> = { id, method, params };
    if (sessionId) payload.sessionId = sessionId;
    const socket = this.socket;
    return new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new TransportError('timeout', `CDP 调用超时（${timeoutMs ?? this.timeoutMs}ms）：${method}`));
      }, timeoutMs ?? this.timeoutMs);
      this.pending.set(id, { method, resolve, reject, timer });
      try {
        socket.send(JSON.stringify(payload));
      } catch (error) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(new TransportError('network', `发送 CDP 消息失败：${errorMessage(error)}`, { cause: error }));
      }
    });
  }

  async attachToPage(): Promise<CdpPageTarget> {
    const targets = (await this.send('Target.getTargets')) as {
      targetInfos?: Array<{ targetId?: string; type?: string; url?: string; attached?: boolean }>;
    };
    const pages = (targets.targetInfos ?? []).filter((info) => typeof info.targetId === 'string' && info.type === 'page');
    const page =
      pages.find((info) => typeof info.url === 'string' && /^https?:/i.test(info.url)) ?? pages[0];
    if (!page || !page.targetId) throw new Error('未找到可附加的页面目标');
    const attached = (await this.send('Target.attachToTarget', {
      targetId: page.targetId,
      flatten: true,
    })) as { sessionId?: string };
    if (!attached.sessionId) throw new Error('附加页面目标后未返回 sessionId');
    await this.send('Network.enable', {}, attached.sessionId);
    await this.send('Page.enable', {}, attached.sessionId);
    await this.send('Runtime.enable', {}, attached.sessionId);
    return { sessionId: attached.sessionId, targetId: page.targetId, url: page.url ?? '' };
  }

  async getResponseBody(
    requestId: string,
    sessionId?: string,
  ): Promise<{ body: string; base64Encoded: boolean }> {
    const result = (await this.send('Network.getResponseBody', { requestId }, sessionId)) as {
      body?: unknown;
      base64Encoded?: unknown;
    };
    if (typeof result.body !== 'string') throw new Error('CDP 未返回响应体');
    return { body: result.body, base64Encoded: result.base64Encoded === true };
  }

  async getAllCookies(sessionId?: string): Promise<CookieRecord[]> {
    const result = (await this.send('Network.getAllCookies', {}, sessionId)) as {
      cookies?: Array<{
        name?: string;
        value?: string;
        domain?: string;
        path?: string;
        secure?: boolean;
        httpOnly?: boolean;
        expires?: number;
      }>;
    };
    return (result.cookies ?? [])
      .filter((cookie) => typeof cookie.name === 'string' && typeof cookie.value === 'string')
      .map((cookie) => ({
        name: cookie.name as string,
        value: cookie.value as string,
        domain: cookie.domain ?? '',
        ...(cookie.path !== undefined ? { path: cookie.path } : {}),
        ...(cookie.secure !== undefined ? { secure: cookie.secure } : {}),
        ...(cookie.httpOnly !== undefined ? { httpOnly: cookie.httpOnly } : {}),
        ...(cookie.expires !== undefined ? { expires: cookie.expires } : {}),
      }));
  }

  async evaluate(
    expression: string,
    sessionId?: string,
    options: { awaitPromise?: boolean; returnByValue?: boolean; timeoutMs?: number } = {},
  ): Promise<unknown> {
    const response = (await this.send(
      'Runtime.evaluate',
      {
        expression,
        awaitPromise: options.awaitPromise ?? true,
        returnByValue: options.returnByValue ?? true,
      },
      sessionId,
      options.timeoutMs,
    )) as {
      result?: { value?: unknown; description?: string };
      exceptionDetails?: { text?: string; exception?: { description?: string } };
    };
    if (response.exceptionDetails) {
      const description =
        response.exceptionDetails.exception?.description ?? response.exceptionDetails.text ?? '未知异常';
      throw new Error(`页面脚本执行失败：${description}`);
    }
    return response.result?.value;
  }

  createInPageFetch(sessionId?: string, maxBytes = 1024 * 1024): InPageFetch {
    return {
      fetch: async (url: string, headers: Record<string, string>): Promise<InPageFetchResult> => {
        const value = await this.evaluate(buildInPageFetchExpression(url, headers, maxBytes), sessionId, {
          awaitPromise: true,
          returnByValue: true,
        });
        if (!value || typeof value !== 'object') throw new Error('页面内请求未返回有效结果');
        const result = value as Partial<InPageFetchResult>;
        if (result.error) throw new Error(result.error);
        if (typeof result.status !== 'number' || typeof result.bodyBase64 !== 'string') {
          throw new Error('页面内请求结果格式错误');
        }
        return {
          status: result.status,
          headers: result.headers ?? {},
          bodyBase64: result.bodyBase64,
          ...(result.url !== undefined ? { url: result.url } : {}),
        };
      },
    };
  }

  close(): void {
    const socket = this.socket;
    this.socket = undefined;
    if (socket) {
      try {
        socket.close();
      } catch {
        // 忽略关闭错误
      }
    }
    this.handleClose();
  }
}

export interface CdpVersionInfo {
  browser?: string;
  protocolVersion?: string;
  webSocketDebuggerUrl: string;
}

/** 探测本机 CDP 调试端口（仅允许回环地址），返回浏览器 WebSocket 调试地址。 */
export async function discoverCdpEndpoint(
  port: number,
  host = '127.0.0.1',
  fetchImpl: typeof fetch = globalThis.fetch,
  timeoutMs = 5_000,
): Promise<CdpVersionInfo> {
  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    throw new Error(`CDP 端口非法：${String(port)}`);
  }
  const normalizedHost = host.trim().toLowerCase();
  if (normalizedHost !== '127.0.0.1' && normalizedHost !== 'localhost' && normalizedHost !== '[::1]' && normalizedHost !== '::1') {
    throw new Error('仅支持连接本机回环地址上的 CDP 调试端口');
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let response: Response;
  try {
    response = await fetchImpl(`http://${normalizedHost === '::1' ? '[::1]' : normalizedHost}:${port}/json/version`, {
      signal: controller.signal,
    });
  } catch (error) {
    throw new Error(`无法连接 CDP 调试端口 ${port}：${errorMessage(error)}`, { cause: error });
  } finally {
    clearTimeout(timer);
  }
  if (!response.ok) throw new Error(`CDP 调试端口 ${port} 返回 HTTP ${response.status}`);
  let info: { webSocketDebuggerUrl?: unknown; Browser?: unknown; 'Protocol-Version'?: unknown };
  try {
    info = (await response.json()) as typeof info;
  } catch (error) {
    throw new Error('CDP 调试端口返回的不是有效 JSON', { cause: error });
  }
  if (typeof info.webSocketDebuggerUrl !== 'string' || !info.webSocketDebuggerUrl.startsWith('ws://')) {
    throw new Error('CDP 调试端口未提供 webSocketDebuggerUrl');
  }
  return {
    webSocketDebuggerUrl: info.webSocketDebuggerUrl,
    ...(typeof info.Browser === 'string' ? { browser: info.Browser } : {}),
    ...(typeof info['Protocol-Version'] === 'string' ? { protocolVersion: info['Protocol-Version'] } : {}),
  };
}

export interface ConnectedCdpPage extends CdpPageTarget {
  client: CdpClient;
  wsUrl: string;
}

/** 探测端口 → 连接 → 附加页面并启用 Network/Page/Runtime。 */
export async function attachCdpPage(
  port: number,
  host = '127.0.0.1',
  options: CdpClientOptions = {},
): Promise<ConnectedCdpPage> {
  const endpoint = await discoverCdpEndpoint(port, host, options.fetchImpl);
  const client = await CdpClient.connect(endpoint.webSocketDebuggerUrl, options);
  try {
    const page = await client.attachToPage();
    return { ...page, client, wsUrl: endpoint.webSocketDebuggerUrl };
  } catch (error) {
    client.close();
    throw error;
  }
}
