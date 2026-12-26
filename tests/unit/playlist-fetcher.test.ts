import { describe, expect, it } from 'vitest';
import { fetchPlaylistText } from '../../src/main/session/PlaylistFetcher';
import {
  TransportError,
  type HttpResponse,
  type SessionTransport,
} from '../../src/main/session/SessionTransport';

function makeResponse(body: string | Buffer, patch: Partial<HttpResponse> = {}): HttpResponse {
  const buffer = typeof body === 'string' ? Buffer.from(body) : body;
  return {
    status: 200,
    headers: new Headers({ 'content-type': 'application/vnd.apple.mpegurl' }),
    url: 'https://cdn.example.com/v/index.m3u8',
    body: {
      async *[Symbol.asyncIterator]() {
        if (buffer.byteLength > 0) yield buffer;
      },
    },
    ...patch,
  };
}

function transport(handler: (url: string, options?: unknown) => HttpResponse | Promise<HttpResponse>): SessionTransport {
  return {
    kind: 'node',
    request: async (url, options) => handler(url, options),
  };
}

describe('fetchPlaylistText', () => {
  it('returns body text with the final URL and strips a BOM', async () => {
    const stub = transport(() =>
      makeResponse(Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('#EXTM3U\n#EXTINF:2,\na.ts\n')]), {
        url: 'https://cdn.example.com/final/index.m3u8',
      }),
    );
    const result = await fetchPlaylistText({ url: 'https://cdn.example.com/start/index.m3u8', transport: stub });
    expect(result.url).toBe('https://cdn.example.com/final/index.m3u8');
    expect(result.baseUrl).toBe('https://cdn.example.com/final/index.m3u8');
    expect(result.text).toBe('#EXTM3U\n#EXTINF:2,\na.ts\n');
  });

  it('passes headers, timeout and maxBytes through to the transport', async () => {
    let seen: { headers?: Record<string, string>; timeoutMs?: number; maxBytes?: number } = {};
    await fetchPlaylistText({
      url: 'https://cdn.example.com/i.m3u8',
      transport: transport((_url, options) => {
        seen = options as typeof seen;
        return makeResponse('#EXTM3U');
      }),
      headers: { Authorization: 'Bearer x' },
      timeoutMs: 1234,
      maxBytes: 2048,
    });
    expect(seen).toEqual({ headers: { Authorization: 'Bearer x' }, timeoutMs: 1234, maxBytes: 2048 });
  });

  it('maps transport failures to PLAYLIST_FETCH_FAILED (timeout marked separately)', async () => {
    await expect(
      fetchPlaylistText({
        url: 'https://cdn.example.com/i.m3u8',
        transport: transport(() => {
          throw new TransportError('timeout', 'slow');
        }),
      }),
    ).rejects.toMatchObject({
      code: 'PLAYLIST_FETCH_FAILED',
      message: '获取播放列表超时',
      detail: 'https://cdn.example.com/i.m3u8',
      retryable: true,
    });

    await expect(
      fetchPlaylistText({
        url: 'https://cdn.example.com/i.m3u8',
        transport: transport(() => {
          throw new TransportError('network', 'refused');
        }),
      }),
    ).rejects.toMatchObject({
      code: 'PLAYLIST_FETCH_FAILED',
      message: '获取播放列表失败：refused',
      retryable: true,
    });
  });

  it('maps non-200 statuses and retryability', async () => {
    await expect(
      fetchPlaylistText({
        url: 'https://cdn.example.com/i.m3u8',
        transport: transport(() => makeResponse('', { status: 404 })),
      }),
    ).rejects.toMatchObject({
      code: 'PLAYLIST_FETCH_FAILED',
      message: '获取播放列表失败（HTTP 404）',
      retryable: false,
    });

    await expect(
      fetchPlaylistText({
        url: 'https://cdn.example.com/i.m3u8',
        transport: transport(() => makeResponse('', { status: 503 })),
      }),
    ).rejects.toMatchObject({ retryable: true });

    await expect(
      fetchPlaylistText({
        url: 'https://cdn.example.com/i.m3u8',
        transport: transport(() => makeResponse('', { status: 429 })),
      }),
    ).rejects.toMatchObject({ retryable: true });
  });

  it('maps body read failures (including size limit) to PLAYLIST_FETCH_FAILED', async () => {
    await expect(
      fetchPlaylistText({
        url: 'https://cdn.example.com/i.m3u8',
        transport: transport(() => makeResponse(Buffer.alloc(64, 65))),
        maxBytes: 10,
      }),
    ).rejects.toMatchObject({
      code: 'PLAYLIST_FETCH_FAILED',
      message: '读取播放列表失败：响应体超过上限（10 字节）',
      retryable: true,
    });

    await expect(
      fetchPlaylistText({
        url: 'https://cdn.example.com/i.m3u8',
        transport: transport(() => ({
          ...makeResponse(''),
          body: {
            [Symbol.asyncIterator]: () => ({
              next: async () => {
                throw new Error('stream broken');
              },
            }),
          } as AsyncIterable<Uint8Array>,
        })),
      }),
    ).rejects.toMatchObject({
      code: 'PLAYLIST_FETCH_FAILED',
      message: '读取播放列表失败：stream broken',
      retryable: true,
    });
  });

  it('falls back to the request URL when the response has no URL', async () => {
    const result = await fetchPlaylistText({
      url: 'https://cdn.example.com/i.m3u8',
      transport: transport(() => makeResponse('#EXTM3U', { url: '' })),
    });
    expect(result.baseUrl).toBe('https://cdn.example.com/i.m3u8');
  });
});
