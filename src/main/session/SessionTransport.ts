import type { TransportKind } from '../../shared/types';

export type TransportFailureReason = 'timeout' | 'network' | 'canceled' | 'size';

/** 传输层失败（由各业务层映射为自己的错误码，不直接暴露给用户）。 */
export class TransportError extends Error {
  readonly reason: TransportFailureReason;
  readonly httpStatus?: number;

  constructor(reason: TransportFailureReason, message: string, options?: { httpStatus?: number; cause?: unknown }) {
    super(message, options?.cause === undefined ? undefined : { cause: options.cause });
    this.name = 'TransportError';
    this.reason = reason;
    this.httpStatus = options?.httpStatus;
  }
}

export interface HttpRequestOptions {
  headers?: Record<string, string>;
  /** Range: end 省略表示直到资源末尾（bytes=start-） */
  range?: { start: number; end?: number };
  /** 等待响应头的总超时 */
  timeoutMs?: number;
  /** 读取响应体的空闲超时（每次收到数据后重置） */
  idleTimeoutMs?: number;
  signal?: AbortSignal;
  maxBytes?: number;
}

export interface HttpResponse {
  status: number;
  headers: Headers;
  url: string;
  body: AsyncIterable<Uint8Array>;
}

export interface SessionTransport {
  readonly kind: TransportKind;
  request(url: string, options?: HttpRequestOptions): Promise<HttpResponse>;
}

export function contentLengthOf(response: HttpResponse): number | undefined {
  const raw = response.headers.get('content-length');
  if (raw === null) return undefined;
  const value = Number(raw);
  return Number.isFinite(value) && value >= 0 ? value : undefined;
}

export function contentTypeOf(response: HttpResponse): string | undefined {
  return response.headers.get('content-type') ?? undefined;
}

/** 读取整个响应体（默认最多 32 MiB），超过上限抛 TransportError('size')。 */
export async function readResponseBuffer(response: HttpResponse, maxBytes = 32 * 1024 * 1024): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of response.body) {
    total += chunk.byteLength;
    if (total > maxBytes) {
      throw new TransportError('size', `响应体超过上限（${maxBytes} 字节）`);
    }
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks, total);
}

export function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}
