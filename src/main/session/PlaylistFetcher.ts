import { makeError } from '../../shared/errors';
import {
  TransportError,
  errorMessage,
  readResponseBuffer,
  type SessionTransport,
} from './SessionTransport';

export interface FetchPlaylistOptions {
  url: string;
  transport: SessionTransport;
  headers?: Record<string, string>;
  timeoutMs?: number;
  maxBytes?: number;
}

export interface FetchedPlaylist {
  /** 响应最终地址（跟随重定向后），作为解析相对地址的基准 */
  url: string;
  baseUrl: string;
  text: string;
}

/** 通过会话传输获取播放列表文本；失败映射为 PLAYLIST_FETCH_FAILED。 */
export async function fetchPlaylistText(options: FetchPlaylistOptions): Promise<FetchedPlaylist> {
  const maxBytes = options.maxBytes ?? 4 * 1024 * 1024;
  const timeoutMs = options.timeoutMs ?? 15_000;
  let response;
  try {
    response = await options.transport.request(options.url, {
      headers: options.headers,
      timeoutMs,
      maxBytes,
    });
  } catch (error) {
    const timedOut = error instanceof TransportError && error.reason === 'timeout';
    throw makeError(
      'PLAYLIST_FETCH_FAILED',
      timedOut ? '获取播放列表超时' : `获取播放列表失败：${errorMessage(error)}`,
      { detail: options.url, retryable: true },
      error,
    );
  }
  if (response.status !== 200) {
    throw makeError('PLAYLIST_FETCH_FAILED', `获取播放列表失败（HTTP ${response.status}）`, {
      detail: options.url,
      retryable: response.status >= 500 || response.status === 429,
    });
  }
  let body: Buffer;
  try {
    body = await readResponseBuffer(response, maxBytes);
  } catch (error) {
    throw makeError(
      'PLAYLIST_FETCH_FAILED',
      `读取播放列表失败：${errorMessage(error)}`,
      { detail: options.url, retryable: true },
      error,
    );
  }
  const text = body.toString('utf8').replace(/^\uFEFF/, '');
  const finalUrl = response.url || options.url;
  return { url: finalUrl, baseUrl: finalUrl, text };
}
