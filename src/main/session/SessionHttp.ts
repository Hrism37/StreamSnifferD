import { HeaderScope } from './HeaderScope';
import {
  TransportError,
  errorMessage,
  type HttpRequestOptions,
  type HttpResponse,
  type SessionTransport,
} from './SessionTransport';
import type { TransportKind } from '../../shared/types';

const DEFAULT_TIMEOUT_MS = 20_000;

export function rangeHeaderValue(range: { start: number; end?: number }): string {
  return range.end === undefined ? `bytes=${range.start}-` : `bytes=${range.start}-${range.end}`;
}

/** 会话中观察到的响应体在内存里的键；带 Range 的请求单独存一份。 */
export function observedBodyKey(url: string, rangeHeader?: string): string {
  const normalized = rangeHeader?.trim().toLowerCase();
  return normalized ? `${url}\nrange:${normalized}` : url;
}

/** 表示“该传输没有这个 URL 的已观察响应体”，链式传输应继续回退。 */
export class NotObservedError extends Error {
  constructor(url: string) {
    super(`未观察到响应体：${url}`);
    this.name = 'NotObservedError';
  }
}

export function singleChunkBody(buffer: Buffer): AsyncIterable<Uint8Array> {
  return {
    async *[Symbol.asyncIterator](): AsyncGenerator<Uint8Array> {
      if (buffer.byteLength > 0) yield buffer;
    },
  };
}

function parseRangeHeader(value: string | undefined): { start: number; end?: number } | undefined {
  if (!value) return undefined;
  const match = /^\s*bytes=(\d+)-(\d*)\s*$/i.exec(value);
  if (!match) return undefined;
  const start = Number(match[1]);
  const end = match[2] ? Number(match[2]) : undefined;
  if (!Number.isSafeInteger(start)) return undefined;
  if (end !== undefined && (!Number.isSafeInteger(end) || end < start)) return undefined;
  return { start, ...(end !== undefined ? { end } : {}) };
}

function sliceRange(buffer: Buffer, range: { start: number; end?: number }, url: string): Buffer {
  if (range.start >= buffer.byteLength) {
    throw new TransportError('network', `Range 起点超出已观察响应体：${url}`);
  }
  const end = range.end === undefined ? buffer.byteLength - 1 : Math.min(range.end, buffer.byteLength - 1);
  if (end < range.start) throw new TransportError('network', `Range 非法：${url}`);
  return buffer.subarray(range.start, end + 1);
}

/**
 * 直接回放会话中捕获到的 200 响应体（如 m3u8、key、被嗅探到的分片）。
 * 只覆盖已观察到的 URL；没有时抛 NotObservedError 让链式传输继续回退。
 */
export class ObservedBodyTransport implements SessionTransport {
  readonly kind = 'observed' as const;

  constructor(private readonly bodies: Map<string, Buffer>) {}

  async request(url: string, options: HttpRequestOptions = {}): Promise<HttpResponse> {
    const headerRange = Object.keys(options.headers ?? {}).find((name) => name.toLowerCase() === 'range');
    const rangeHeader = options.range
      ? rangeHeaderValue(options.range)
      : headerRange !== undefined
        ? options.headers?.[headerRange]
        : undefined;

    const range = options.range ?? parseRangeHeader(rangeHeader);
    let body: Buffer | undefined;
    if (rangeHeader) body = this.bodies.get(observedBodyKey(url, rangeHeader));
    if (!body) {
      const full = this.bodies.get(url);
      if (full) body = range ? sliceRange(full, range, url) : full;
    }
    if (!body) throw new NotObservedError(url);
    if (options.maxBytes !== undefined && body.byteLength > options.maxBytes) {
      throw new TransportError('size', `响应体超过上限（${options.maxBytes} 字节）`);
    }
    const headers = new Headers({
      'content-type': 'application/octet-stream',
      'content-length': String(body.byteLength),
    });
    return {
      status: 200,
      headers,
      url,
      body: singleChunkBody(body),
    };
  }
}

export interface ElectronSessionFetchRequest {
  url: string;
  headers: Record<string, string>;
  signal?: AbortSignal;
}

/** Electron 会话传输所需的 fetch 函数（通常是 session.fetch 的适配）。 */
export type ElectronSessionFetch = (request: ElectronSessionFetchRequest) => Promise<Response>;

/**
 * Chromium 会话网络传输：请求自动带上浏览器 cookie jar 中的 Cookie，
 * 并回放 HeaderScope 生成的头（只对同主机/子域回放自定义头）。
 */
export class ElectronSessionTransport implements SessionTransport {
  readonly kind = 'electron-session' as const;

  constructor(
    private readonly fetchImpl: ElectronSessionFetch,
    private readonly scope: HeaderScope,
  ) {}

  async request(url: string, options: HttpRequestOptions = {}): Promise<HttpResponse> {
    const headers: Record<string, string> = {
      ...this.scope.headersFor(url),
      ...(options.headers ?? {}),
    };
    if (options.range) headers['Range'] = rangeHeaderValue(options.range);

    const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const externalSignal = options.signal;
    if (externalSignal?.aborted) throw new TransportError('canceled', '请求已取消');

    const controller = new AbortController();
    const onExternalAbort = (): void => controller.abort();
    externalSignal?.addEventListener('abort', onExternalAbort, { once: true });
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);

    let response: Response;
    try {
      response = await this.fetchImpl({ url, headers, signal: controller.signal });
    } catch (error) {
      clearTimeout(timer);
      externalSignal?.removeEventListener('abort', onExternalAbort);
      if (externalSignal?.aborted) throw new TransportError('canceled', '请求已取消', { cause: error });
      if (timedOut) throw new TransportError('timeout', `请求超时（${timeoutMs}ms）：${url}`, { cause: error });
      throw new TransportError('network', `会话请求失败：${errorMessage(error)}`, { cause: error });
    }
    clearTimeout(timer);

    const maxBytes = options.maxBytes;
    const body: AsyncIterable<Uint8Array> = {
      async *[Symbol.asyncIterator](): AsyncGenerator<Uint8Array> {
        if (!response.body) return;
        const reader = response.body.getReader();
        let received = 0;
        let finished = false;
        try {
          while (true) {
            const { done, value } = await reader.read();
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
          if (externalSignal?.aborted) throw new TransportError('canceled', '请求已取消', { cause: error });
          throw new TransportError('network', `读取会话响应失败：${errorMessage(error)}`, { cause: error });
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

export interface InPageFetchResult {
  status: number;
  headers?: Record<string, string>;
  bodyBase64: string;
  url?: string;
  error?: string;
}

/** 在页面上下文里执行 fetch 的能力（由 CDP Runtime.evaluate 实现）。 */
export interface InPageFetch {
  fetch(url: string, headers: Record<string, string>): Promise<InPageFetchResult>;
}

/**
 * 页面内 fetch 传输：使用目标页面自身的会话（Cookie/Referer 由浏览器自动处理），
 * 返回 base64 响应体。适合浏览器里才带 Cookie 的 key / m3u8，或在 Node 网络被拦截时回退。
 */
export class CdpInPageTransport implements SessionTransport {
  readonly kind = 'cdp-inpage' as const;

  constructor(
    private readonly inPage: InPageFetch,
    private readonly maxBytes = 1024 * 1024,
  ) {}

  async request(url: string, options: HttpRequestOptions = {}): Promise<HttpResponse> {
    const headers: Record<string, string> = { ...(options.headers ?? {}) };
    if (options.range) headers['Range'] = rangeHeaderValue(options.range);
    let result: InPageFetchResult;
    try {
      result = await this.inPage.fetch(url, headers);
    } catch (error) {
      throw new TransportError('network', `页面内请求失败：${errorMessage(error)}`, { cause: error });
    }
    if (result.error) throw new TransportError('network', `页面内请求失败：${result.error}`);
    const body = Buffer.from(result.bodyBase64, 'base64');
    if (body.byteLength > this.maxBytes) {
      throw new TransportError('size', `页面内响应体超过上限（${this.maxBytes} 字节）`);
    }
    if (options.maxBytes !== undefined && body.byteLength > options.maxBytes) {
      throw new TransportError('size', `响应体超过上限（${options.maxBytes} 字节）`);
    }
    return {
      status: result.status,
      headers: new Headers(result.headers ?? {}),
      url: result.url ?? url,
      body: singleChunkBody(body),
    };
  }
}

/** 生成在页面内执行 fetch 并回传 base64 的 JS 表达式（配合 awaitPromise/returnByValue）。 */
export function buildInPageFetchExpression(
  url: string,
  headers: Record<string, string>,
  maxBytes: number,
): string {
  return `(async () => {
  try {
    const res = await fetch(${JSON.stringify(url)}, { method: 'GET', credentials: 'include', redirect: 'follow', headers: ${JSON.stringify(headers)} });
    if (res.status === 204 || res.status === 205) {
      return { status: res.status, headers: {}, bodyBase64: '', url: res.url };
    }
    const buf = await res.arrayBuffer();
    if (buf.byteLength > ${maxBytes}) return { error: 'too-large', status: res.status };
    const bytes = new Uint8Array(buf);
    let binary = '';
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    }
    const responseHeaders = {};
    res.headers.forEach((value, key) => { responseHeaders[key] = value; });
    return { status: res.status, headers: responseHeaders, bodyBase64: btoa(binary), url: res.url };
  } catch (e) {
    return { error: String((e && e.message) || e) };
  }
})()`;
}

/**
 * 链式传输：按顺序尝试各传输；已观察响应体未命中、网络/超时失败或 401/403/407 时回退下一个。
 * 只要最后一个传输返回 401/403/407，就把该响应原样交给上层做错误映射。
 */
export class SessionHttpChain implements SessionTransport {
  readonly kind: TransportKind;

  constructor(private readonly transports: SessionTransport[]) {
    this.kind = transports[0]?.kind ?? 'node';
  }

  async request(url: string, options: HttpRequestOptions = {}): Promise<HttpResponse> {
    if (this.transports.length === 0) throw new TransportError('network', '没有可用的会话传输');
    let lastError: TransportError | undefined;
    for (let i = 0; i < this.transports.length; i += 1) {
      const transport = this.transports[i]!;
      const isLast = i === this.transports.length - 1;
      if (options.signal?.aborted) throw new TransportError('canceled', '请求已取消');
      let response: HttpResponse;
      try {
        response = await transport.request(url, options);
      } catch (error) {
        if (error instanceof NotObservedError) {
          lastError = new TransportError('network', error.message);
          continue;
        }
        if (error instanceof TransportError) {
          if (error.reason === 'canceled') throw error;
          lastError = error;
          if (isLast) throw error;
          continue;
        }
        throw error;
      }
      if ((response.status === 401 || response.status === 403 || response.status === 407) && !isLast) {
        lastError = new TransportError('network', `HTTP ${response.status}`, { httpStatus: response.status });
        continue;
      }
      return response;
    }
    throw lastError ?? new TransportError('network', '所有会话传输均失败');
  }
}

export function createSessionHttp(transports: SessionTransport[]): SessionHttpChain {
  return new SessionHttpChain(transports);
}
