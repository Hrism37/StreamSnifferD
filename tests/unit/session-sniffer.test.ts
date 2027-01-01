import { describe, expect, it } from 'vitest';
import { SessionSniffer, type BodyFetcher } from '../../src/main/session/SessionSniffer';
import { observedBodyKey } from '../../src/main/session/SessionHttp';

const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

function makeSniffer(options: Partial<ConstructorParameters<typeof SessionSniffer>[0]> = {}) {
  const sniffer = new SessionSniffer({
    source: 'embedded',
    userAgent: 'TestAgent/1.0',
    now: () => 10_000,
    ...options,
  });
  return sniffer;
}

function request(
  sniffer: SessionSniffer,
  requestId: string,
  url: string,
  headers: Record<string, string> = {},
  sessionId?: string,
): void {
  sniffer.handleCdpEvent(
    'Network.requestWillBeSent',
    { requestId, request: { url, headers } },
    sessionId ? { sessionId } : {},
  );
}

function response(
  sniffer: SessionSniffer,
  requestId: string,
  responseUrl: string,
  mimeType: string,
  sessionId?: string,
): void {
  sniffer.handleCdpEvent(
    'Network.responseReceived',
    { requestId, response: { url: responseUrl, mimeType } },
    sessionId ? { sessionId } : {},
  );
}

function finished(sniffer: SessionSniffer, requestId: string, encodedDataLength?: number, sessionId?: string): void {
  sniffer.handleCdpEvent(
    'Network.loadingFinished',
    encodedDataLength === undefined ? { requestId } : { requestId, encodedDataLength },
    sessionId ? { sessionId } : {},
  );
}

function bodyFetcher(result: { body: string; base64Encoded: boolean }): BodyFetcher & { calls: Array<[string, string | undefined]> } {
  const calls: Array<[string, string | undefined]> = [];
  const fetcher = (async (requestId: string, sessionId?: string) => {
    calls.push([requestId, sessionId]);
    return result;
  }) as BodyFetcher & { calls: typeof calls };
  fetcher.calls = calls;
  return fetcher;
}

const MEDIA_PLAYLIST = [
  '#EXTM3U',
  '#EXT-X-VERSION:3',
  '#EXT-X-TARGETDURATION:4',
  '#EXT-X-MEDIA-SEQUENCE:0',
  '#EXT-X-KEY:METHOD=AES-128,URI="key.bin",IV=0x00000000000000000000000000000000',
  '#EXTINF:4,',
  'seg-0.ts',
  '#EXTINF:2,',
  'seg-1.ts',
  '#EXT-X-ENDLIST',
  '',
].join('\n');

const DRM_PLAYLIST = [
  '#EXTM3U',
  '#EXT-X-TARGETDURATION:4',
  '#EXT-X-KEY:METHOD=SAMPLE-AES,URI="skd://key-id",IV=0x00000000000000000000000000000000',
  '#EXTINF:4,',
  'seg-0.ts',
  '#EXT-X-ENDLIST',
  '',
].join('\n');

describe('SessionSniffer', () => {
  it('parses observed media playlists into candidates, summaries and observed bodies', async () => {
    const pageUrlCalls: string[] = [];
    const playlistUrl = 'https://cdn.example.com/video/index.m3u8';
    const fetcher = bodyFetcher({ body: MEDIA_PLAYLIST, base64Encoded: false });
    const sniffer = makeSniffer({ bodyFetcher: fetcher });
    sniffer.handleCdpEvent('Page.frameNavigated', {
      frame: { url: 'https://www.example.com/watch', parentId: 'parent' },
    });
    expect(sniffer.sessionContext().pageUrl).toBeUndefined();
    sniffer.handleCdpEvent('Page.frameNavigated', { frame: { url: 'https://www.example.com/watch' } });
    expect(sniffer.sessionContext().pageUrl).toBe('https://www.example.com/watch');
    sniffer.onSessionChanged(() => pageUrlCalls.push('changed'));

    request(sniffer, 'r1', playlistUrl, {
      Authorization: 'Bearer abc',
      cookie: 'sid=1',
      'x-custom': 'yes',
      'sec-fetch-mode': 'cors',
      Range: 'bytes=0-10',
    }, 'session-A');
    response(sniffer, 'r1', playlistUrl, 'application/vnd.apple.mpegurl', 'session-A');
    finished(sniffer, 'r1', 100, 'session-A');
    await tick();

    expect(fetcher.calls).toEqual([['r1', 'session-A']]);
    const candidates = sniffer.library.list();
    expect(candidates).toHaveLength(1);
    const candidate = candidates[0]!;
    expect(candidate).toMatchObject({
      url: playlistUrl,
      kind: 'hls',
      source: 'embedded',
      status: 'parsed',
      discoveredAt: 10_000,
    });
    expect(candidate.summary).toEqual({ segmentCount: 2, durationSec: 6, encrypted: true });
    expect(candidate.session.pageUrl).toBe('https://www.example.com/watch');
    expect(candidate.session.hostHeaders['cdn.example.com']).toEqual({
      Authorization: 'Bearer abc',
      'x-custom': 'yes',
    });
    expect(sniffer.observedBodies.get(playlistUrl)?.toString('utf8')).toBe(MEDIA_PLAYLIST);
    expect(pageUrlCalls).toHaveLength(0);
  });

  it('summarizes master playlists using the highest-bandwidth variant', async () => {
    const master = [
      '#EXTM3U',
      '#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360',
      'low/index.m3u8',
      '#EXT-X-STREAM-INF:BANDWIDTH=2400000,RESOLUTION=1280x720',
      'high/index.m3u8',
      '#EXT-X-STREAM-INF:BANDWIDTH=1000000,RESOLUTION=854x480',
      'mid/index.m3u8',
      '',
    ].join('\n');
    const url = 'https://cdn.example.com/master.m3u8';
    const sniffer = makeSniffer({ bodyFetcher: bodyFetcher({ body: master, base64Encoded: false }) });
    request(sniffer, 'm1', url);
    finished(sniffer, 'm1');
    await tick();
    const candidate = sniffer.library.list()[0]!;
    expect(candidate.status).toBe('parsed');
    expect(candidate.summary?.resolution).toBe('1280x720');
    expect(candidate.summary?.bandwidth).toBe(2_400_000);
    expect(candidate.summary?.encrypted).toBe(false);
    expect(candidate.playlist?.kind).toBe('master');
  });

  it('marks DRM HLS playlists as unsupported with DRM_DETECTED', async () => {
    const url = 'https://cdn.example.com/drm/index.m3u8';
    const sniffer = makeSniffer({ bodyFetcher: bodyFetcher({ body: DRM_PLAYLIST, base64Encoded: false }) });
    request(sniffer, 'd1', url);
    finished(sniffer, 'd1');
    await tick();
    const candidate = sniffer.library.list()[0]!;
    expect(candidate.status).toBe('unsupported');
    expect(candidate.error?.code).toBe('DRM_DETECTED');
    expect(candidate.drm).not.toBeNull();
    expect(candidate.summary?.encrypted).toBe(true);
  });

  it('discovers DASH manifests and license endpoints as unsupported candidates', () => {
    const sniffer = makeSniffer();
    const dashUrl = 'https://cdn.example.com/manifest.mpd';
    const licenseUrl = 'https://license.example.com/widevine/license';
    request(sniffer, 'dash', dashUrl, {}, 'S1');
    request(sniffer, 'lic', licenseUrl, {}, 'S1');
    request(sniffer, 'lic2', licenseUrl);
    const list = sniffer.library.list();
    expect(list).toHaveLength(2);
    const dash = list.find((item) => item.url === dashUrl)!;
    expect(dash).toMatchObject({
      kind: 'dash',
      status: 'unsupported',
      error: { code: 'PLAYLIST_UNSUPPORTED', message: 'DASH 播放列表暂不支持下载。' },
    });
    const license = list.find((item) => item.url === licenseUrl)!;
    expect(license).toMatchObject({
      kind: 'license',
      status: 'unsupported',
      error: { code: 'DRM_DETECTED', message: '检测到 DRM 许可请求，本工具不支持 DRM 内容。' },
    });
  });

  it('reclassifies requests using the response mime type', async () => {
    const url = 'https://cdn.example.com/stream/abc';
    const sniffer = makeSniffer({ bodyFetcher: bodyFetcher({ body: MEDIA_PLAYLIST, base64Encoded: false }) });
    request(sniffer, 'r1', url);
    expect(sniffer.library.list()).toHaveLength(0);
    response(sniffer, 'r1', url, 'application/vnd.apple.mpegurl');
    expect(sniffer.library.list()).toHaveLength(1);
    expect(sniffer.library.list()[0]?.status).toBe('parsing');
    finished(sniffer, 'r1');
    await tick();
    expect(sniffer.library.list()[0]?.status).toBe('parsed');
  });

  it('caches observed key bodies decoded from base64', async () => {
    const keyUrl = 'https://cdn.example.com/keys/aes.key';
    const key = Buffer.from('00112233445566778899aabbccddeeff', 'hex');
    const sniffer = makeSniffer({
      bodyFetcher: bodyFetcher({ body: key.toString('base64'), base64Encoded: true }),
    });
    request(sniffer, 'k1', keyUrl);
    finished(sniffer, 'k1');
    await tick();
    expect(sniffer.observedBodies.get(keyUrl)).toEqual(key);
    expect(sniffer.library.list()).toHaveLength(0);
  });

  it('caches small observed segments (and range variants) within limits', async () => {
    const segUrl = 'https://cdn.example.com/segments/seg-0.ts';
    const segData = Buffer.from('segment-bytes');
    const sniffer = makeSniffer({
      bodyFetcher: bodyFetcher({ body: segData.toString('base64'), base64Encoded: true }),
      maxSegmentObservedBytes: 20,
    });
    request(sniffer, 's1', segUrl, { Range: 'bytes=0-10' });
    finished(sniffer, 's1', 13);
    await tick();
    expect(sniffer.observedBodies.get(observedBodyKey(segUrl, 'bytes=0-10'))).toEqual(segData);

    const fetcher = bodyFetcher({ body: 'eA==', base64Encoded: true });
    const limited = makeSniffer({ bodyFetcher: fetcher, maxSegmentObservedBytes: 20 });
    request(limited, 'big', 'https://cdn.example.com/segments/big.ts');
    finished(limited, 'big', 9 * 1024 * 1024);
    request(limited, 's2', 'https://cdn.example.com/segments/s2.ts');
    finished(limited, 's2', 10);
    request(limited, 's3', 'https://cdn.example.com/segments/s3.ts');
    finished(limited, 's3', 15);
    await tick();
    expect(fetcher.calls).toEqual([['s2', undefined]]);
  });

  it('ignores duplicate loadingFinished and duplicate request events', async () => {
    const url = 'https://cdn.example.com/i.m3u8';
    const fetcher = bodyFetcher({ body: MEDIA_PLAYLIST, base64Encoded: false });
    const sniffer = makeSniffer({ bodyFetcher: fetcher });
    request(sniffer, 'r1', url);
    request(sniffer, 'r1', url);
    finished(sniffer, 'r1');
    finished(sniffer, 'r1');
    await tick();
    expect(fetcher.calls).toHaveLength(1);
    expect(sniffer.library.list()).toHaveLength(1);
  });

  it('marks a playlist failed when no body fetcher is connected or fetching fails', async () => {
    const url = 'https://cdn.example.com/no-fetcher.m3u8';
    const sniffer = makeSniffer();
    request(sniffer, 'r1', url);
    finished(sniffer, 'r1');
    await tick();
    expect(sniffer.library.list()[0]).toMatchObject({
      status: 'error',
      error: { code: 'PLAYLIST_FETCH_FAILED', message: '无法读取播放列表响应体（未连接调试器）。' },
    });

    const failingUrl = 'https://cdn.example.com/failing.m3u8';
    const failing = makeSniffer({
      bodyFetcher: async () => {
        throw new Error('boom');
      },
    });
    request(failing, 'r2', failingUrl);
    finished(failing, 'r2');
    await tick();
    expect(failing.library.list()[0]).toMatchObject({
      status: 'error',
      error: {
        code: 'PLAYLIST_FETCH_FAILED',
        message: '读取播放列表响应体失败：boom',
        detail: 'boom',
      },
    });
  });

  it('reports parse failures as PLAYLIST_UNSUPPORTED', async () => {
    const url = 'https://cdn.example.com/broken.m3u8';
    const sniffer = makeSniffer({ bodyFetcher: bodyFetcher({ body: 'not a playlist at all', base64Encoded: false }) });
    request(sniffer, 'r1', url);
    finished(sniffer, 'r1');
    await tick();
    const candidate = sniffer.library.list()[0]!;
    expect(candidate.status).toBe('error');
    expect(candidate.error?.code).toBe('PLAYLIST_UNSUPPORTED');
    expect(candidate.error?.message).toContain('不是有效的 HLS 播放列表');
  });

  it('updates page URLs from Page events and isolates session context snapshots', () => {
    const sniffer = makeSniffer();
    const calls: number[] = [];
    sniffer.onSessionChanged(() => {
      calls.push(1);
      throw new Error('ignored listener error');
    });
    sniffer.onSessionChanged(() => calls.push(2));
    sniffer.handleCdpEvent('Page.navigatedWithinDocument', { url: 'https://www.example.com/next' });
    expect(sniffer.sessionContext().pageUrl).toBe('https://www.example.com/next');
    expect(calls).toEqual([1, 2]);

    sniffer.updateUserAgent('UA-2');
    sniffer.updateBrowserName('chrome');
    sniffer.updateCdp({ port: 9222, kind: 'chrome', targetId: 't' });
    const context = sniffer.sessionContext();
    expect(context).toMatchObject({
      source: 'embedded',
      browserName: 'chrome',
      userAgent: 'UA-2',
      cdp: { port: 9222, kind: 'chrome', targetId: 't' },
    });
    context.hostHeaders['evil.test'] = { a: 'b' };
    expect(sniffer.sessionContext().hostHeaders['evil.test']).toBeUndefined();
  });
});
