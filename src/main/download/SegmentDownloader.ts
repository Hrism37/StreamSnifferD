import { once } from 'node:events';
import { createWriteStream } from 'node:fs';
import { mkdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { isAppError, makeError, type AppError, type AppErrorShape } from '../../shared/errors';
import type { ByteRange } from '../../shared/types';
import { deriveIv } from '../keys/keyFormat';
import {
  TransportError,
  contentLengthOf,
  errorMessage,
  type SessionTransport,
} from '../session/SessionTransport';
import { decryptFile } from './decrypt';
import type { DownloadUnit } from './units';

export interface SegmentPaths {
  dir: string;
  encPart: string;
  encMeta: string;
  plain: string;
}

export function segmentPathsFor(workDir: string, unit: DownloadUnit): SegmentPaths {
  const dir = join(workDir, 'segments');
  return {
    dir,
    encPart: join(dir, `${unit.id}.enc.part`),
    encMeta: join(dir, `${unit.id}.enc.meta.json`),
    plain: join(dir, unit.fileName),
  };
}

interface EncMeta {
  uri: string;
  byteRange?: ByteRange;
  etag?: string;
  lastModified?: string;
  totalLength?: number;
}

interface ContentRange {
  start: number;
  end: number;
  total?: number;
}

function parseContentRange(header: string | null): ContentRange | null {
  if (!header) return null;
  const match = /^bytes\s+(\d+)-(\d+)\/(\d+|\*)$/i.exec(header.trim());
  if (!match) return null;
  const start = Number(match[1]);
  const end = Number(match[2]);
  const total = match[3] === '*' ? undefined : Number(match[3]);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return null;
  if (total !== undefined && (!Number.isFinite(total) || total <= end)) return null;
  return total === undefined ? { start, end } : { start, end, total };
}

async function readMeta(path: string): Promise<EncMeta | undefined> {
  try {
    const parsed: unknown = JSON.parse(await readFile(path, 'utf8'));
    if (!parsed || typeof parsed !== 'object') return undefined;
    const meta = parsed as Partial<EncMeta>;
    if (typeof meta.uri !== 'string') return undefined;
    return meta as EncMeta;
  } catch {
    return undefined;
  }
}

async function writeMeta(path: string, meta: EncMeta): Promise<void> {
  await writeFile(path, JSON.stringify(meta), 'utf8');
}

function sameRange(a: ByteRange | undefined, b: ByteRange | undefined): boolean {
  if (!a || !b) return !a && !b;
  return a.offset === b.offset && a.length === b.length;
}

async function sizeOf(path: string): Promise<number> {
  try {
    return (await stat(path)).size;
  } catch {
    return 0;
  }
}

async function resetParts(paths: SegmentPaths): Promise<void> {
  await unlink(paths.encPart).catch(() => undefined);
  await unlink(paths.encMeta).catch(() => undefined);
}

export function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(makeError('TASK_CANCELED', '已取消', { retryable: false }));
      return;
    }
    const timer = setTimeout(() => {
      cleanup();
      resolve();
    }, ms);
    const onAbort = (): void => {
      clearTimeout(timer);
      cleanup();
      reject(makeError('TASK_CANCELED', '已取消', { retryable: false }));
    };
    const cleanup = (): void => {
      signal?.removeEventListener('abort', onAbort);
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function mapRequestError(error: unknown, unit: DownloadUnit): AppError {
  if (isAppError(error)) return error;
  if (error instanceof TransportError) {
    if (error.reason === 'canceled') return makeError('TASK_CANCELED', '已取消', { retryable: false });
    if (error.reason === 'timeout') {
      return makeError('SEGMENT_TIMEOUT', `分片请求超时：${unit.uri}`, { retryable: true, detail: error.message }, error);
    }
    return makeError('SEGMENT_HTTP', `分片请求失败：${error.message}`, { retryable: true, detail: error.message }, error);
  }
  return makeError('SEGMENT_HTTP', `分片下载失败：${errorMessage(error)}`, { retryable: true, detail: errorMessage(error) }, error);
}

export interface SegmentDownloadOptions {
  unit: DownloadUnit;
  workDir: string;
  transport: SessionTransport;
  /** 已解析的 AES-128 密钥（unit.keyInfo 存在时必须提供）。 */
  key?: Buffer;
  signal?: AbortSignal;
  /** 首次尝试之后的最大重试次数（默认 5） */
  retries?: number;
  timeoutMs?: number;
  idleTimeoutMs?: number;
  backoffBaseMs?: number;
  onAttempt?: (info: { attempt: number; error?: AppErrorShape }) => void;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

export interface SegmentDownloadResult {
  plainPath: string;
  bytes: number;
  attempts: number;
  resumedBytes: number;
}

const DEFAULT_RETRIES = 5;
const DEFAULT_BACKOFF_MS = 500;
const MAX_BACKOFF_MS = 30_000;

/**
 * 下载并（在需要时）解密单个下载单元。支持：
 * - 普通分片、EXT-X-BYTERANGE 分片与初始化段；
 * - 分片内断点续传（保留 `.enc.part` 与 `.enc.meta.json`，通过 HTTP Range 续传）；
 * - 服务器忽略 Range 时自动按字节范围切片；
 * - 指数退避重试；暂停/取消时保留 `.enc.part` 供续传。
 */
export async function downloadSegmentUnit(options: SegmentDownloadOptions): Promise<SegmentDownloadResult> {
  const { unit, workDir, transport, key, signal } = options;
  const retries = Math.max(0, options.retries ?? DEFAULT_RETRIES);
  const backoffBaseMs = options.backoffBaseMs ?? DEFAULT_BACKOFF_MS;
  const sleep = options.sleep ?? abortableSleep;
  const paths = segmentPathsFor(workDir, unit);
  await mkdir(paths.dir, { recursive: true });

  // 已完成的明文分片直接复用（只有原子 rename 完成后才会存在）
  try {
    const existingPlain = (await stat(paths.plain)).size;
    return { plainPath: paths.plain, bytes: existingPlain, attempts: 0, resumedBytes: 0 };
  } catch {
    // 没有已完成分片，继续下载
  }

  const initialResumed = await sizeOf(paths.encPart);
  const totalAttempts = retries + 1;
  let lastError: AppError | undefined;

  const finalize = async (attemptsUsed: number): Promise<SegmentDownloadResult> => {
    if (unit.keyInfo) {
      if (!key) {
        throw makeError('INTERNAL', '内部错误：分片需要 AES-128 密钥，但未提供已解析的密钥。');
      }
      const iv = deriveIv(unit.keyInfo, unit.mediaSequence);
      const tmpPlain = `${paths.plain}.tmp`;
      await decryptFile(paths.encPart, tmpPlain, key, iv);
      await rename(tmpPlain, paths.plain);
      await unlink(paths.encPart).catch(() => undefined);
    } else {
      await rename(paths.encPart, paths.plain);
    }
    await unlink(paths.encMeta).catch(() => undefined);
    const info = await stat(paths.plain);
    return { plainPath: paths.plain, bytes: info.size, attempts: attemptsUsed, resumedBytes: initialResumed };
  };

  for (let attempt = 1; attempt <= totalAttempts; attempt += 1) {
    if (signal?.aborted) throw makeError('TASK_CANCELED', '已取消', { retryable: false });
    try {
      let meta = await readMeta(paths.encMeta);
      let partial = await sizeOf(paths.encPart);
      if (!meta || meta.uri !== unit.uri || !sameRange(meta.byteRange, unit.byteRange)) {
        await resetParts(paths);
        meta = undefined;
        partial = 0;
      }

      const expectedEncSize = unit.byteRange?.length ?? (meta?.totalLength !== undefined ? meta.totalLength : undefined);
      if (expectedEncSize !== undefined) {
        if (partial === expectedEncSize) {
          const result = await finalize(attempt);
          options.onAttempt?.({ attempt });
          return result;
        }
        if (partial > expectedEncSize) {
          await resetParts(paths);
          meta = undefined;
          partial = 0;
        }
      }

      let requestRange: { start: number; end?: number } | undefined;
      if (unit.byteRange) {
        requestRange = {
          start: unit.byteRange.offset + partial,
          end: unit.byteRange.offset + unit.byteRange.length - 1,
        };
      } else if (partial > 0) {
        requestRange = { start: partial };
      }

      const response = await transport.request(unit.uri, {
        ...(requestRange ? { range: requestRange } : {}),
        ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
        ...(options.idleTimeoutMs !== undefined ? { idleTimeoutMs: options.idleTimeoutMs } : {}),
        ...(signal ? { signal } : {}),
      });

      if (response.status === 416) {
        // Range 越界：可能是本地 `.enc.part` 已过期或服务端不支持该范围，清空后重来。
        await resetParts(paths);
        throw makeError('SEGMENT_HTTP', '分片 Range 请求被拒绝（HTTP 416），将从头重新下载。', {
          retryable: true,
          httpStatus: 416,
          detail: unit.uri,
        });
      }
      if (response.status === 401 || response.status === 403) {
        throw makeError('SEGMENT_HTTP', `分片请求被拒绝（HTTP ${response.status}），请检查登录状态或改用导入的 Cookie。`, {
          retryable: false,
          httpStatus: response.status,
          detail: unit.uri,
        });
      }
      if (response.status !== 200 && response.status !== 206) {
        throw makeError('SEGMENT_HTTP', `分片请求失败（HTTP ${response.status}）。`, {
          retryable: response.status >= 500 || response.status === 429,
          httpStatus: response.status,
          detail: unit.uri,
        });
      }
      if (response.status === 206 && !requestRange) {
        throw makeError('SEGMENT_HTTP', '服务器返回了未请求的 206 响应，无法确定分片范围。', {
          retryable: true,
          httpStatus: 206,
          detail: unit.uri,
        });
      }

      const headers = response.headers;
      const etag = headers.get('etag') ?? undefined;
      const lastModified = headers.get('last-modified') ?? undefined;
      let totalLength: number | undefined;
      let mode: 'write' | 'append' = 'write';
      let bodyStartOffset = 0;
      let bodyExpectedBytes: number | undefined;
      let startOffsetInEnc = 0;

      if (response.status === 206) {
        const contentRange = parseContentRange(headers.get('content-range'));
        if (!contentRange || !requestRange) {
          throw makeError('SEGMENT_HTTP', '分片 206 响应缺少有效的 Content-Range。', {
            retryable: true,
            detail: headers.get('content-range') ?? 'missing',
          });
        }
        if (contentRange.start !== requestRange.start) {
          throw makeError('SEGMENT_HTTP', '分片 Content-Range 起点与请求不一致，将重试。', {
            retryable: true,
            detail: `requested=${requestRange.start} got=${contentRange.start}`,
          });
        }
        if (requestRange.end !== undefined && contentRange.end !== requestRange.end) {
          throw makeError('SEGMENT_HTTP', '分片 Content-Range 终点与请求不一致，将重试。', {
            retryable: true,
            detail: `requested=${requestRange.end} got=${contentRange.end}`,
          });
        }
        if (partial > 0 && meta) {
          if (meta.etag && etag && meta.etag !== etag) {
            await resetParts(paths);
            throw makeError('SEGMENT_HTTP', '远端分片已变化（ETag 不一致），将从头重新下载。', { retryable: true });
          }
          if (meta.lastModified && lastModified && meta.lastModified !== lastModified) {
            await resetParts(paths);
            throw makeError('SEGMENT_HTTP', '远端分片已变化（Last-Modified 不一致），将从头重新下载。', { retryable: true });
          }
          if (meta.totalLength !== undefined && contentRange.total !== undefined && meta.totalLength !== contentRange.total) {
            await resetParts(paths);
            throw makeError('SEGMENT_HTTP', '远端分片长度已变化，将从头重新下载。', { retryable: true });
          }
          if (meta.totalLength !== undefined && contentRange.total === undefined && !unit.byteRange) {
            await resetParts(paths);
            throw makeError('SEGMENT_HTTP', '远端不再提供分片总长度，无法安全续传，将从头重新下载。', { retryable: true });
          }
        }

        if (unit.byteRange) {
          if (contentRange.start < unit.byteRange.offset || contentRange.end > unit.byteRange.offset + unit.byteRange.length - 1) {
            throw makeError('SEGMENT_HTTP', '服务器返回的字节范围超出了 EXT-X-BYTERANGE 指定的范围。', { retryable: false });
          }
          startOffsetInEnc = contentRange.start - unit.byteRange.offset;
          bodyExpectedBytes = contentRange.end - contentRange.start + 1;
          const remaining = unit.byteRange.length - startOffsetInEnc;
          if (bodyExpectedBytes !== remaining) {
            throw makeError('SEGMENT_HTTP', '服务器返回的字节范围长度与 EXT-X-BYTERANGE 不一致。', {
              retryable: true,
              detail: `expected=${remaining} got=${bodyExpectedBytes}`,
            });
          }
          totalLength = contentRange.total;
        } else {
          startOffsetInEnc = contentRange.start;
          bodyExpectedBytes = contentRange.end - contentRange.start + 1;
          // 对开放范围请求（bytes=start-），若服务器未给出总长，则 cr.end 即视为资源末尾。
          totalLength = contentRange.total ?? contentRange.end + 1;
        }
        mode = 'append';
      } else {
        // HTTP 200：服务器返回了完整资源（可能忽略了 Range）
        mode = 'write';
        if (unit.byteRange) {
          const resourceLength = contentLengthOf(response);
          if (resourceLength !== undefined && resourceLength < unit.byteRange.offset + unit.byteRange.length) {
            throw makeError('SEGMENT_HTTP', '服务器返回的资源小于 EXT-X-BYTERANGE 所需的字节范围。', {
              retryable: false,
              detail: `content-length=${resourceLength} need=${unit.byteRange.offset + unit.byteRange.length}`,
            });
          }
          bodyStartOffset = unit.byteRange.offset;
          bodyExpectedBytes = unit.byteRange.length;
          totalLength = resourceLength;
        } else {
          totalLength = contentLengthOf(response);
          bodyExpectedBytes = totalLength;
        }
      }

      const newMeta: EncMeta = {
        uri: unit.uri,
        ...(unit.byteRange ? { byteRange: { ...unit.byteRange } } : {}),
        ...(etag ? { etag } : {}),
        ...(lastModified ? { lastModified } : {}),
        ...(totalLength !== undefined ? { totalLength } : {}),
      };
      await writeMeta(paths.encMeta, newMeta);

      const out = createWriteStream(paths.encPart, { flags: mode === 'append' ? 'a' : 'w' });
      let bytesRead = 0;
      let skipped = 0;
      let written = 0;
      try {
        for await (const chunk of response.body) {
          let data = Buffer.from(chunk);
          bytesRead += data.length;
          if (skipped < bodyStartOffset) {
            const need = bodyStartOffset - skipped;
            if (data.length <= need) {
              skipped += data.length;
              continue;
            }
            data = data.subarray(need);
            skipped = bodyStartOffset;
          }
          if (bodyExpectedBytes !== undefined) {
            const remaining = bodyExpectedBytes - written;
            if (remaining <= 0) break;
            if (data.length > remaining) data = data.subarray(0, remaining);
          }
          if (data.length > 0) {
            written += data.length;
            if (!out.write(data)) await once(out, 'drain');
          }
        }
        out.end();
        await once(out, 'finish');
      } catch (error) {
        out.destroy();
        throw error;
      }

      if (bodyExpectedBytes !== undefined && written !== bodyExpectedBytes) {
        throw makeError('SEGMENT_HTTP', '分片下载不完整（连接提前结束或响应体不足），将重试续传。', {
          retryable: true,
          detail: `expected=${bodyExpectedBytes} written=${written} read=${bytesRead}`,
        });
      }

      const finalSize = await sizeOf(paths.encPart);
      const expectedFinalSize = unit.byteRange ? unit.byteRange.length : totalLength;
      if (expectedFinalSize !== undefined && finalSize !== expectedFinalSize) {
        if (finalSize > expectedFinalSize) {
          await resetParts(paths);
        }
        throw makeError('SEGMENT_HTTP', `分片大小与预期不一致，将重试（期望 ${expectedFinalSize} 字节，实际 ${finalSize} 字节）。`, {
          retryable: true,
          detail: `final=${finalSize} expected=${expectedFinalSize}`,
        });
      }

      const result = await finalize(attempt);
      options.onAttempt?.({ attempt });
      return result;
    } catch (error) {
      const appError = mapRequestError(error, unit);
      lastError = appError;
      options.onAttempt?.({ attempt, error: { code: appError.code, message: appError.message, detail: appError.detail } });
      if (appError.code === 'TASK_CANCELED') {
        throw appError;
      }
      if (appError.retryable === false || attempt >= totalAttempts) {
        throw appError;
      }
      const delay = Math.min(MAX_BACKOFF_MS, backoffBaseMs * 2 ** (attempt - 1));
      await sleep(delay, signal);
    }
  }

  throw lastError ?? makeError('SEGMENT_HTTP', '分片下载失败（未知错误）');
}
