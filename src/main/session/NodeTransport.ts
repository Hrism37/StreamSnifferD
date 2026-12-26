import type { SessionContext } from '../../shared/types';
import {
  TransportError,
  errorMessage,
  type HttpRequestOptions,
  type HttpResponse,
  type SessionTransport,
} from './SessionTransport';

const DEFAULT_TIMEOUT_MS = 20_000;
const DEFAULT_IDLE_TIMEOUT_MS = 30_000;

export interface NodeTransportOptions {
  userAgent?: string;
  referer?: string;
  origin?: string;
  /** 额外固定请求头（例如手动导入的 Cookie 等） */
  headers?: Record<string, string>;
  /** 按 URL 动态生成头（会话回放）；Cookie 会被忽略，避免误泄漏。 */
  headersFor?: (url: string) => Record<string, string>;
  fetchImpl?: typeof fetch;
}

export function headersForSessionUrl(session: SessionContext, url: string): Record<string, string> {
  const result: Record<string, string> = {};
  if (session.userAgent) result['User-Agent'] = session.userAgent;
  if (session.pageUrl) {
    result['Referer'] = session.pageUrl;
    try {
      result['Origin'] = new URL(session.pageUrl).origin;
    } catch {
      // 页面地址非法时忽略 Origin
    }
  }
  let host: string | undefined;
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return result;
  }
  const forHost = session.hostHeaders[host] ?? session.hostHeaders[host.toLowerCase()] ?? session.hostHeaders[host.toUpperCase()];
  if (forHost) {
    for (const [name, value] of Object.entries(forHost)) {
      if (name.toLowerCase() === 'cookie') continue;
      result[name] = value;
    }
  }
  return result;
}

/**
 * 基于 Node 内置 fetch 的传输层：
 * - 支持 Range / 超时 / 空闲超时 / 取消 / maxBytes；
 * - 不自动重试，由下载器与密钥管理器负责重试策略；
 * - 会话头只回放已观察到的同主机请求头（不含 Cookie），Cookie 需显式提供。
 */
export class NodeTransport implements SessionTransport {
  readonly kind = 'node' as const;
  private readonly fetchImpl: typeof fetch;

  constructor(private readonly options: NodeTransportOptions = {}) {
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch;
  }

  async request(url: string, requestOptions: HttpRequestOptions = {}): Promise<HttpResponse> {
    const headers: Record<string, string> = {
      Accept: '*/*',
      'Accept-Encoding': 'identity',
      ...(this.options.headers ?? {}),
    };
    if (this.options.userAgent) headers['User-Agent'] = this.options.userAgent;
    if (this.options.referer) headers['Referer'] = this.options.referer;
    if (this.options.origin) headers['Origin'] = this.options.origin;
    if (this.options.headersFor) {
      for (const [name, value] of Object.entries(this.options.headersFor(url))) {
        if (name.toLowerCase() === 'cookie') continue;
        headers[name] = value;
      }
    }
    for (const [name, value] of Object.entries(requestOptions.headers ?? {})) {
      headers[name] = value;
    }
    if (requestOptions.range) {
      const { start, end } = requestOptions.range;
      headers.Range = end === undefined ? `bytes=${start}-` : `bytes=${start}-${end}`;
    }

    const timeoutMs = requestOptions.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const idleTimeoutMs = requestOptions.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS;
    const externalSignal = requestOptions.signal;
    if (externalSignal?.aborted) {
      throw new TransportError('canceled', '请求已取消');
    }

    const controller = new AbortController();
    const state = { headerTimedOut: false, idleTimedOut: false };
    const onExternalAbort = (): void => controller.abort();
    externalSignal?.addEventListener('abort', onExternalAbort, { once: true });
    const headerTimer = setTimeout(() => {
      state.headerTimedOut = true;
      controller.abort();
    }, timeoutMs);

    let response: Response;
    try {
      response = await this.fetchImpl(url, {
        method: 'GET',
        headers,
        redirect: 'follow',
        signal: controller.signal,
      });
    } catch (error) {
      clearTimeout(headerTimer);
      externalSignal?.removeEventListener('abort', onExternalAbort);
      if (externalSignal?.aborted) throw new TransportError('canceled', '请求已取消', { cause: error });
      if (state.headerTimedOut) {
        throw new TransportError('timeout', `请求超时（${timeoutMs}ms）：${url}`, { cause: error });
      }
      throw new TransportError('network', `网络请求失败：${errorMessage(error)}`, { cause: error });
    }
    clearTimeout(headerTimer);

    const maxBytes = requestOptions.maxBytes;
    const readChunk = async (
      reader: ReadableStreamDefaultReader<Uint8Array>,
    ): Promise<{ done: boolean; value?: Uint8Array }> => {
      if (idleTimeoutMs <= 0) return reader.read();
      let timer: NodeJS.Timeout | undefined;
      const timeoutPromise = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          state.idleTimedOut = true;
          controller.abort();
          reject(new TransportError('timeout', `读取响应超时（空闲 ${idleTimeoutMs}ms）`));
        }, idleTimeoutMs);
      });
      try {
        return await Promise.race([reader.read(), timeoutPromise]);
      } finally {
        if (timer !== undefined) clearTimeout(timer);
      }
    };

    const webBody = response.body;
    const body: AsyncIterable<Uint8Array> = {
      async *[Symbol.asyncIterator](): AsyncGenerator<Uint8Array> {
        if (!webBody) return;
        const reader = webBody.getReader();
        let received = 0;
        let finished = false;
        try {
          while (true) {
            const { done, value } = await readChunk(reader);
            if (done) {
              finished = true;
              break;
            }
            if (value) {
              received += value.byteLength;
              if (maxBytes !== undefined && received > maxBytes) {
                controller.abort();
                throw new TransportError('size', `响应体超过上限（${maxBytes} 字节）`);
              }
              yield value;
            }
          }
        } catch (error) {
          if (error instanceof TransportError) throw error;
          if (state.idleTimedOut) throw new TransportError('timeout', `读取响应超时（空闲 ${idleTimeoutMs}ms）`, { cause: error });
          if (externalSignal?.aborted) throw new TransportError('canceled', '请求已取消', { cause: error });
          throw new TransportError('network', `读取响应失败：${errorMessage(error)}`, { cause: error });
        } finally {
          externalSignal?.removeEventListener('abort', onExternalAbort);
          if (!finished) {
            try {
              await reader.cancel();
            } catch {
              // 忽略取消时的错误
            }
          }
          try {
            reader.releaseLock();
          } catch {
            // 忽略 release 错误
          }
        }
      },
    };

    return {
      status: response.status,
      headers: response.headers,
      url: response.url || url,
      body,
    };
  }
}
