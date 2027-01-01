import { createCipheriv, randomBytes } from 'node:crypto';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DownloadEngine, loadTaskFile } from '../../src/main/download/DownloadEngine';
import { parsePlaylist } from '../../src/main/hls/HlsParser';
import { buildDownloadUnits } from '../../src/main/download/units';
import { segmentPathsFor } from '../../src/main/download/SegmentDownloader';
import { makeError } from '../../src/shared/errors';
import type { KeyInfo, MediaPlaylist, Segment } from '../../src/shared/types';
import {
  TransportError,
  type HttpRequestOptions,
  type HttpResponse,
  type SessionTransport,
} from '../../src/main/session/SessionTransport';
import type { KeyManager } from '../../src/main/keys/KeyManager';

interface FakeResponse {
  status?: number;
  headers?: Record<string, string>;
  body?: Buffer;
}

interface FakeOptions {
  files: Record<string, Buffer>;
  delayMs?: number;
  chunkSize?: number;
  supportRange?: boolean;
  /** 对某个 URL 的第 N 次请求返回指定状态（1 起） */
  failStatus?: { url: string; attempts: number[]; status: number };
  /** 对某个 URL 的首次请求，声明完整 Content-Length 但只发送前半段 */
  truncateFirst?: string;
}

const sleepRaw = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

class FakeTransport implements SessionTransport {
  readonly kind = 'node' as const;
  active = 0;
  maxActive = 0;
  readonly log: { url: string; range?: { start: number; end?: number } }[] = [];
  private readonly counts = new Map<string, number>();
  private readonly options: FakeOptions;

  constructor(options: FakeOptions) {
    this.options = options;
  }

  private async wait(ms: number, signal?: AbortSignal): Promise<void> {
    if (ms <= 0) {
      if (signal?.aborted) throw makeError('TASK_CANCELED', '已取消');
      return;
    }
    await new Promise<void>((resolve, reject) => {
      if (signal?.aborted) {
        reject(makeError('TASK_CANCELED', '已取消'));
        return;
      }
      const timer = setTimeout(() => {
        signal?.removeEventListener('abort', onAbort);
        resolve();
      }, ms);
      const onAbort = (): void => {
        clearTimeout(timer);
        reject(makeError('TASK_CANCELED', '已取消'));
      };
      signal?.addEventListener('abort', onAbort, { once: true });
    });
  }

  async request(url: string, options: HttpRequestOptions = {}): Promise<HttpResponse> {
    this.log.push({ url, ...(options.range ? { range: options.range } : {}) });
    this.active += 1;
    this.maxActive = Math.max(this.maxActive, this.active);
    let released = false;
    const release = (): void => {
      if (released) return;
      released = true;
      this.active -= 1;
    };

    try {
      await this.wait(this.options.delayMs ?? 0, options.signal);
      const count = (this.counts.get(url) ?? 0) + 1;
      this.counts.set(url, count);
      if (
        this.options.failStatus &&
        this.options.failStatus.url === url &&
        this.options.failStatus.attempts.includes(count)
      ) {
        const status = this.options.failStatus.status;
        release();
        return this.wrap(release, [], 1024, options.signal, { status, headers: {} });
      }
      const file = this.options.files[url];
      if (!file) {
        release();
        return this.wrap(release, [], 1024, options.signal, { status: 404, headers: {} });
      }
      if (this.options.truncateFirst === url && count === 1) {
        const half = Math.max(1, Math.floor(file.length / 2));
        return this.wrap(release, [file.subarray(0, half)], 1024, options.signal, {
          status: 200,
          headers: { 'content-length': String(file.length) },
        });
      }
      const range = options.range;
      if (range && this.options.supportRange) {
        const start = range.start;
        const end = range.end ?? file.length - 1;
        if (start >= file.length || start > end) {
          return this.wrap(release, [], 1024, options.signal, {
            status: 416,
            headers: { 'content-range': `bytes */${file.length}` },
          });
        }
        const slice = file.subarray(start, Math.min(end + 1, file.length));
        return this.wrap(release, [slice], this.options.chunkSize ?? 8, options.signal, {
          status: 206,
          headers: {
            'content-range': `bytes ${start}-${start + slice.length - 1}/${file.length}`,
            'content-length': String(slice.length),
            etag: '"v1"',
          },
        });
      }
      return this.wrap(release, [file], this.options.chunkSize ?? 8, options.signal, {
        status: 200,
        headers: { 'content-length': String(file.length), etag: '"v1"' },
      });
    } catch (error) {
      release();
      throw error;
    }
  }

  private wrap(
    release: () => void,
    chunks: Buffer[],
    chunkSize: number,
    signal: AbortSignal | undefined,
    response: FakeResponse,
  ): HttpResponse {
    const bodyChunks = chunks.flatMap((buffer) => {
      const out: Uint8Array[] = [];
      for (let offset = 0; offset < buffer.length; offset += chunkSize) {
        out.push(buffer.subarray(offset, offset + chunkSize));
      }
      return out;
    });
    const waitFor = (ms: number, s?: AbortSignal): Promise<void> => this.wait(ms, s);
    const chunkDelayMs = this.options.delayMs ?? 0;
    const body: AsyncIterable<Uint8Array> = {
      async *[Symbol.asyncIterator]() {
        try {
          for (const chunk of bodyChunks) {
            if (signal?.aborted) throw new TransportError('canceled', '已取消');
            await waitFor(chunkDelayMs, signal);
            yield chunk;
          }
        } finally {
          release();
        }
      },
    };
    return {
      status: response.status ?? 200,
      headers: new Headers(response.headers ?? {}),
      url: '',
      body,
    };
  }
}

function fakeKeyManager(key: Buffer | Error = Buffer.alloc(16, 7)): KeyManager {
  return {
    resolve: async () => {
      if (key instanceof Error) throw key;
      return {
        key,
        source: 'manual',
        fingerprint: key.toString('hex').slice(0, 16),
        uri: 'http://station/key',
      };
    },
    describe: () => [],
    resolveForSegment: async () => {
      throw makeError('INTERNAL', 'not implemented');
    },
    setObservedBody: () => undefined,
    setManualKey: () => undefined,
    clear: () => undefined,
  } as unknown as KeyManager;
}

function makeMedia(
  baseUrl: string,
  names: string[],
  options: { key?: KeyInfo; drm?: MediaPlaylist['drm'] } = {},
): MediaPlaylist {
  const segments: Segment[] = names.map((name, index) => ({
    index,
    mediaSequence: index,
    uri: `${baseUrl}${name}`,
    duration: 2,
    ...(options.key ? { key: options.key } : {}),
  }));
  return {
    kind: 'media',
    targetDuration: 2,
    mediaSequence: 0,
    endList: true,
    segments,
    totalDuration: names.length * 2,
    drm: options.drm ?? null,
  };
}

const tempDirs: string[] = [];
let workDir = '';

async function makeWorkDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'ssnd-engine-'));
  tempDirs.push(dir);
  workDir = join(dir, 'work');
  return workDir;
}

function makeEngine(
  transport: FakeTransport,
  overrides: Partial<ConstructorParameters<typeof DownloadEngine>[0]> = {},
): DownloadEngine {
  return new DownloadEngine({
    transport,
    keyManager: fakeKeyManager(),
    settings: { concurrency: 2, retries: 2, backoffBaseMs: 1, timeoutMs: 1000, idleTimeoutMs: 1000, ffmpegEnabled: false },
    sleep: async () => undefined,
    ...overrides,
  });
}

beforeEach(async () => {
  await makeWorkDir();
});

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});

describe('DownloadEngine', () => {
  it('rejects DRM playlists before making any request', async () => {
    const transport = new FakeTransport({ files: {} });
    const engine = makeEngine(transport);
    const media = makeMedia('http://station/', [], {
      drm: { type: 'widevine', message: 'DRM 保护', method: 'SAMPLE-AES' },
    });
    media.endList = true;
    media.segments = [
      { index: 0, mediaSequence: 1, uri: 'http://station/a.ts', duration: 2, key: { method: 'AES-128', uri: 'http://station/key', keyFormat: 'com.apple.streamingkeydelivery', declaredDrm: true } },
    ];
    await expect(
      engine.startTask({
        playlistUrl: 'http://station/index.m3u8',
        media,
        workDir,
        outputBasePath: join(workDir, 'out'),
      }),
    ).rejects.toMatchObject({ code: 'DRM_DETECTED' });
    expect(transport.log).toHaveLength(0);
  });

  it('rejects non-AES-128 key methods and missing key URIs as DRM', async () => {
    const engine = makeEngine(new FakeTransport({ files: {} }));
    const media = makeMedia('http://station/', ['a.ts'], {
      key: { method: 'AES-128', uri: 'http://station/key' },
    });
    // @ts-expect-error 测试非法 method
    media.segments[0]!.key = { method: 'SAMPLE-AES', uri: 'http://station/key' };
    await expect(
      engine.startTask({ playlistUrl: 'http://station/i.m3u8', media, workDir, outputBasePath: join(workDir, 'o') }),
    ).rejects.toMatchObject({ code: 'DRM_DETECTED' });
  });

  it('rejects bad-length keys before any segment request', async () => {
    const transport = new FakeTransport({ files: { 'http://station/a.ts': Buffer.from('abc') } });
    const engine = makeEngine(transport, {
      keyManager: fakeKeyManager(makeError('KEY_LENGTH_INVALID', '密钥长度不为 16 字节')),
    });
    const media = makeMedia('http://station/', ['a.ts'], { key: { method: 'AES-128', uri: 'http://station/key' } });
    await expect(
      engine.startTask({ playlistUrl: 'http://station/i.m3u8', media, workDir, outputBasePath: join(workDir, 'o') }),
    ).rejects.toMatchObject({ code: 'KEY_LENGTH_INVALID' });
    expect(transport.log).toHaveLength(0);
  });

  it('records a live playlist until the duration limit and saves what was downloaded', async () => {
    const playlistText = '#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:1\n#EXT-X-MEDIA-SEQUENCE:0\n#EXTINF:1,\na.ts\n';
    const transport = new FakeTransport({
      files: { 'http://station/a.ts': Buffer.from('LIVE-A'), 'http://station/i.m3u8': Buffer.from(playlistText) },
    });
    const engine = makeEngine(transport);
    const media = parsePlaylist(playlistText, 'http://station/i.m3u8') as MediaPlaylist;
    const task = await engine.startTask({
      playlistUrl: 'http://station/i.m3u8',
      media,
      workDir,
      outputBasePath: join(workDir, 'live'),
      settings: { liveMaxDurationSec: 1, livePollIntervalMs: 50, ffmpegEnabled: false },
    });
    expect(task.status).toBe('completed');
    expect(task.warnings).toContainEqual(expect.objectContaining({ code: 'LIVE_DURATION_LIMIT' }));
    expect(await readFile(task.outputPath!)).toEqual(Buffer.from('LIVE-A'));
    expect(transport.log.filter((entry) => entry.url === 'http://station/i.m3u8').length).toBeGreaterThanOrEqual(1);
  });

  it('appends segments discovered by polling a live playlist and stops at ENDLIST', async () => {
    const base = new FakeTransport({
      files: {
        'http://station/a.ts': Buffer.from('A'),
        'http://station/b.ts': Buffer.from('B'),
        'http://station/c.ts': Buffer.from('C'),
      },
    });
    let playlistCalls = 0;
    const playlistTexts = [
      '#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:1\n#EXT-X-MEDIA-SEQUENCE:0\n#EXTINF:1,\na.ts\n#EXTINF:1,\nb.ts\n',
      '#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:1\n#EXT-X-MEDIA-SEQUENCE:0\n#EXTINF:1,\na.ts\n#EXTINF:1,\nb.ts\n#EXTINF:1,\nc.ts\n#EXT-X-ENDLIST\n',
    ];
    const transport: SessionTransport = {
      kind: 'node',
      async request(url, options) {
        if (url === 'http://station/i.m3u8') {
          const text = playlistTexts[Math.min(playlistCalls, playlistTexts.length - 1)] ?? '';
          playlistCalls += 1;
          const body = Buffer.from(text);
          return {
            status: 200,
            headers: new Headers({ 'content-length': String(body.length) }),
            url,
            body: (async function* () {
              yield body;
            })(),
          };
        }
        return base.request(url, options);
      },
    };
    const engine = makeEngine(transport);
    const initialText =
      '#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:1\n#EXT-X-MEDIA-SEQUENCE:0\n#EXTINF:1,\na.ts\n';
    const media = parsePlaylist(initialText, 'http://station/i.m3u8') as MediaPlaylist;
    const task = await engine.startTask({
      playlistUrl: 'http://station/i.m3u8',
      media,
      workDir,
      outputBasePath: join(workDir, 'live-grow'),
      settings: { liveMaxDurationSec: 10, livePollIntervalMs: 5, ffmpegEnabled: false },
    });
    expect(task.status).toBe('completed');
    expect(task.warnings).not.toContainEqual(expect.objectContaining({ code: 'LIVE_DURATION_LIMIT' }));
    expect(task.totalUnits).toBe(3);
    expect(await readFile(task.outputPath!)).toEqual(Buffer.from('ABC'));
    expect(playlistCalls).toBe(2);
  });

  it('downloads, decrypts and merges AES-128 segments in order without ffmpeg', async () => {
    const key = randomBytes(16);
    const iv = randomBytes(16);
    const plainParts = [Buffer.from('FIRST-segment-'.repeat(40)), Buffer.from('SECOND-'.repeat(60)), Buffer.from('THIRD-'.repeat(30))];
    const files: Record<string, Buffer> = {};
    const names: string[] = [];
    plainParts.forEach((plain, index) => {
      const cipher = createCipheriv('aes-128-cbc', key, iv);
      files[`http://station/s${index}.ts`] = Buffer.concat([cipher.update(plain), cipher.final()]);
      names.push(`s${index}.ts`);
    });
    const transport = new FakeTransport({ files, delayMs: 3, chunkSize: 64 });
    const keyInfo: KeyInfo = { method: 'AES-128', uri: 'http://station/key', ivHex: iv.toString('hex') };
    const media = makeMedia('http://station/', names, { key: keyInfo });
    const engine = makeEngine(transport, {
      keyManager: fakeKeyManager(key),
      settings: { concurrency: 2, retries: 1, backoffBaseMs: 1, timeoutMs: 1000, idleTimeoutMs: 1000, ffmpegEnabled: false },
    });
    const task = await engine.startTask({
      playlistUrl: 'http://station/i.m3u8',
      media,
      workDir,
      outputBasePath: join(workDir, 'out', 'final'),
      title: '测试视频',
    });
    expect(task.status).toBe('completed');
    expect(task.outputPath?.endsWith('.ts')).toBe(true);
    expect(task.warnings.map((w) => w.code)).toContain('FFMPEG_MISSING');
    expect(task.completedUnits).toBe(3);
    expect(task.totalUnits).toBe(3);
    expect(transport.maxActive).toBeLessThanOrEqual(2);
    const concatenated = Buffer.concat(plainParts);
    const output = await readFile(task.outputPath!);
    expect(output.equals(concatenated)).toBe(true);
    expect(task.bytesDownloaded).toBe(concatenated.length);
    // 任务快照已持久化
    const saved = await loadTaskFile(workDir);
    expect(saved.status).toBe('completed');
    expect(saved.outputPath).toBe(task.outputPath);
    // 每个分片的 enc.part 已清理
    const paths = segmentPathsFor(workDir, buildDownloadUnits(media)[0]!);
    await expect(stat(paths.encPart)).rejects.toThrow();
  });

  it('limits concurrency and retries flaky segments with backoff', async () => {
    const names = ['a.ts', 'b.ts', 'c.ts', 'd.ts', 'e.ts', 'f.ts'];
    const files: Record<string, Buffer> = {};
    for (const [index, name] of names.entries()) {
      files[`http://station/${name}`] = Buffer.from(`${name}:${index}:`.repeat(50));
    }
    const transport = new FakeTransport({
      files,
      delayMs: 4,
      chunkSize: 128,
      failStatus: { url: 'http://station/c.ts', attempts: [1, 2], status: 500 },
    });
    const engine = makeEngine(transport, {
      settings: { concurrency: 2, retries: 3, backoffBaseMs: 1, timeoutMs: 1000, idleTimeoutMs: 1000, ffmpegEnabled: false },
    });
    const task = await engine.startTask({
      playlistUrl: 'http://station/i.m3u8',
      media: makeMedia('http://station/', names),
      workDir,
      outputBasePath: join(workDir, 'out'),
    });
    expect(task.status).toBe('completed');
    expect(transport.maxActive).toBeLessThanOrEqual(2);
    expect(transport.maxActive).toBeGreaterThanOrEqual(1);
    const state = task.units.find((unit) => unit.id === 'seg-000003');
    expect(state?.attempts).toBe(3);
    const requestsForC = transport.log.filter((entry) => entry.url === 'http://station/c.ts');
    expect(requestsForC).toHaveLength(3);
    const output = await readFile(task.outputPath!);
    expect(output.length).toBe(names.reduce((sum, name) => sum + files[`http://station/${name}`]!.length, 0));
  });

  it('runs at most 32 concurrent segment downloads and clamps larger values', async () => {
    const names = Array.from({ length: 40 }, (_, index) => `p${String(index).padStart(3, '0')}.ts`);
    const files: Record<string, Buffer> = {};
    for (const name of names) files[`http://station/${name}`] = Buffer.from(`payload-${name}`);
    const transport = new FakeTransport({ files, delayMs: 10, chunkSize: 1_000_000 });
    const engine = makeEngine(transport, {
      settings: {
        concurrency: 99,
        retries: 1,
        backoffBaseMs: 1,
        timeoutMs: 2500,
        idleTimeoutMs: 2500,
        ffmpegEnabled: false,
      },
    });
    const task = await engine.startTask({
      playlistUrl: 'http://station/i.m3u8',
      media: makeMedia('http://station/', names),
      workDir,
      outputBasePath: join(workDir, 'busy'),
    });
    expect(task.status).toBe('completed');
    expect(task.units).toHaveLength(40);
    expect(task.units.every((unit) => unit.status === 'done')).toBe(true);
    expect(transport.maxActive).toBe(32);
    expect(transport.log).toHaveLength(40);
    const output = await readFile(task.outputPath!);
    expect(output.length).toBe(
      names.reduce((sum, name) => sum + files[`http://station/${name}`]!.length, 0),
    );
  }, 20_000);

  it('marks the task failed when a segment keeps failing', async () => {
    const files = { 'http://station/a.ts': Buffer.from('aaaa'), 'http://station/b.ts': Buffer.from('bbbb') };
    const transport = new FakeTransport({ files, delayMs: 1, failStatus: { url: 'http://station/a.ts', attempts: [1, 2, 3], status: 503 } });
    const engine = makeEngine(transport);
    const task = await engine.startTask({
      playlistUrl: 'http://station/i.m3u8',
      media: makeMedia('http://station/', ['a.ts', 'b.ts']),
      workDir,
      outputBasePath: join(workDir, 'out'),
    });
    expect(task.status).toBe('failed');
    expect(task.error?.code).toBe('SEGMENT_HTTP');
    const saved = await loadTaskFile(workDir);
    expect(saved.status).toBe('failed');
    expect(saved.error?.code).toBe('SEGMENT_HTTP');
    const unit = task.units.find((u) => u.id === 'seg-000001');
    expect(unit?.status).toBe('failed');
    // 已成功的分片保留为 done，可恢复
    const other = task.units.find((u) => u.id === 'seg-000002');
    expect(other?.status).toBe('done');
  });

  it('pauses and resumes a task, producing the complete output', async () => {
    const names = ['a.ts', 'b.ts', 'c.ts', 'd.ts'];
    const files: Record<string, Buffer> = {};
    names.forEach((name, index) => {
      files[`http://station/${name}`] = Buffer.from(`${name}-${index}-`.repeat(400));
    });
    const transport = new FakeTransport({ files, delayMs: 6, chunkSize: 64, supportRange: true });
    let paused = false;
    const engine: DownloadEngine = new DownloadEngine({
      transport,
      keyManager: fakeKeyManager(),
      settings: { concurrency: 2, retries: 1, backoffBaseMs: 1, timeoutMs: 1000, idleTimeoutMs: 1000, ffmpegEnabled: false },
      onProgress: (snapshot) => {
        if (!paused && snapshot.completedUnits >= 1) {
          paused = true;
          void engine.pauseTask(snapshot.id);
        }
      },
    });
    const pausedTask = await engine.startTask({
      playlistUrl: 'http://station/i.m3u8',
      media: makeMedia('http://station/', names),
      workDir,
      outputBasePath: join(workDir, 'out'),
    });
    expect(pausedTask.status).toBe('paused');
    expect(pausedTask.completedUnits).toBeGreaterThanOrEqual(1);
    expect(pausedTask.completedUnits).toBeLessThan(names.length);
    await expect(stat(pausedTask.outputPath ?? pausedTask.outputBasePath)).rejects.toThrow();

    const resumedTask = await engine.resumeTask(workDir);
    expect(resumedTask.status).toBe('completed');
    expect(resumedTask.completedUnits).toBe(names.length);
    const output = await readFile(resumedTask.outputPath!);
    const expected = Buffer.concat(names.map((name) => files[`http://station/${name}`]!));
    expect(output.equals(expected)).toBe(true);
  });

  it('cancels a task and cleans its work directory', async () => {
    const files: Record<string, Buffer> = {};
    const names = ['a.ts', 'b.ts', 'c.ts', 'd.ts'];
    names.forEach((name) => {
      files[`http://station/${name}`] = Buffer.from('x'.repeat(4096));
    });
    const transport = new FakeTransport({ files, delayMs: 20, chunkSize: 64 });
    const engine = makeEngine(transport, {
      settings: { concurrency: 2, retries: 1, backoffBaseMs: 1, timeoutMs: 1000, idleTimeoutMs: 1000, ffmpegEnabled: false },
    });
    const promise = engine.startTask({
      taskId: 'cancel-me',
      playlistUrl: 'http://station/i.m3u8',
      media: makeMedia('http://station/', names),
      workDir,
      outputBasePath: join(workDir, 'out'),
    });
    // 等任务开始并发起若干请求
    for (let i = 0; i < 50 && transport.log.length === 0; i += 1) {
      await sleepRaw(5);
    }
    await engine.cancelTask('cancel-me');
    const task = await promise;
    expect(task.status).toBe('canceled');
    expect(task.error?.code).toBe('TASK_CANCELED');
    await expect(stat(workDir)).rejects.toThrow();
  });

  it('resumes a truncated segment using HTTP Range and byte slicing on 200 fallback', async () => {
    const names = ['a.ts', 'b.ts'];
    const files: Record<string, Buffer> = {};
    names.forEach((name, index) => {
      files[`http://station/${name}`] = Buffer.from(`${name}-${index}-`.repeat(300));
    });
    // 第一次请求 a.ts 返回声明全长但只给一半，第二次带 Range 请求成功
    const transport = new FakeTransport({ files, delayMs: 1, chunkSize: 256, supportRange: true, truncateFirst: 'http://station/a.ts' });
    const engine = makeEngine(transport, {
      settings: { concurrency: 1, retries: 3, backoffBaseMs: 1, timeoutMs: 1000, idleTimeoutMs: 1000, ffmpegEnabled: false },
    });
    const task = await engine.startTask({
      playlistUrl: 'http://station/i.m3u8',
      media: makeMedia('http://station/', names),
      workDir,
      outputBasePath: join(workDir, 'out'),
    });
    expect(task.status).toBe('completed');
    const requestsForA = transport.log.filter((entry) => entry.url === 'http://station/a.ts');
    expect(requestsForA.length).toBe(2);
    expect(requestsForA[1]!.range).toBeDefined();
    expect((requestsForA[1]!.range?.start ?? 0)).toBeGreaterThan(0);
    const output = await readFile(task.outputPath!);
    expect(output.equals(Buffer.concat(names.map((name) => files[`http://station/${name}`]!)))).toBe(true);
  });

  it('falls back to full re-download when a ranged request gets 200', async () => {
    const files = {
      'http://station/a.ts': Buffer.from('A'.repeat(500)),
      'http://station/b.ts': Buffer.from('B'.repeat(500)),
    };
    const transport = new FakeTransport({ files, delayMs: 1, chunkSize: 128, supportRange: false, truncateFirst: 'http://station/a.ts' });
    const engine = makeEngine(transport, {
      settings: { concurrency: 1, retries: 3, backoffBaseMs: 1, timeoutMs: 1000, idleTimeoutMs: 1000, ffmpegEnabled: false },
    });
    const task = await engine.startTask({
      playlistUrl: 'http://station/i.m3u8',
      media: makeMedia('http://station/', ['a.ts', 'b.ts']),
      workDir,
      outputBasePath: join(workDir, 'out'),
    });
    expect(task.status).toBe('completed');
    const output = await readFile(task.outputPath!);
    expect(output.equals(Buffer.concat([files['http://station/a.ts']!, files['http://station/b.ts']!]))).toBe(true);
  });

  it('merges via injected remux and deletes the intermediate file', async () => {
    const files = {
      'http://station/a.ts': Buffer.from('AAAA'),
      'http://station/b.ts': Buffer.from('BBBB'),
    };
    const transport = new FakeTransport({ files, delayMs: 1 });
    let remuxArgs: { input: string; output: string } | null = null;
    const engine = makeEngine(transport, {
      settings: { concurrency: 2, retries: 1, backoffBaseMs: 1, timeoutMs: 1000, idleTimeoutMs: 1000, ffmpegEnabled: true },
      checkFfmpeg: async () => true,
      remux: async (input, output) => {
        remuxArgs = { input, output };
        await writeFile(output, Buffer.concat([await readFile(input), Buffer.from('remuxed')]));
        return { outputPath: output, bytes: 11, durationMs: 1, args: ['-c', 'copy'] };
      },
    });
    const task = await engine.startTask({
      playlistUrl: 'http://station/i.m3u8',
      media: makeMedia('http://station/', ['a.ts', 'b.ts']),
      workDir,
      outputBasePath: join(workDir, 'final'),
    });
    expect(task.status).toBe('completed');
    expect(task.outputPath?.endsWith('.mp4')).toBe(true);
    expect(remuxArgs).not.toBeNull();
    expect((await readFile(task.outputPath!)).toString()).toBe('AAAABBBBremuxed');
    // 合并中间文件已删除
    await expect(stat(join(workDir, 'merged.ts'))).rejects.toThrow();
  });

  it('keeps the merged TS when remux fails', async () => {
    const files = { 'http://station/a.ts': Buffer.from('AAAA') };
    const transport = new FakeTransport({ files, delayMs: 1 });
    const engine = makeEngine(transport, {
      settings: { concurrency: 1, retries: 1, backoffBaseMs: 1, timeoutMs: 1000, idleTimeoutMs: 1000, ffmpegEnabled: true },
      checkFfmpeg: async () => true,
      remux: async () => {
        throw makeError('FFMPEG_FAILED', '转封装失败（已保留合并文件）');
      },
    });
    const task = await engine.startTask({
      playlistUrl: 'http://station/i.m3u8',
      media: makeMedia('http://station/', ['a.ts']),
      workDir,
      outputBasePath: join(workDir, 'final'),
    });
    expect(task.status).toBe('failed');
    expect(task.error?.code).toBe('FFMPEG_FAILED');
    expect(task.outputPath?.endsWith('.ts')).toBe(true);
    expect((await readFile(task.outputPath!)).toString()).toBe('AAAA');
  });

  it('rejects a live extra track before downloading segments', async () => {
    const transport = new FakeTransport({ files: {} });
    const engine = makeEngine(transport);
    const liveExtra = parsePlaylist(
      '#EXTM3U\n#EXT-X-TARGETDURATION:1\n#EXT-X-MEDIA-SEQUENCE:0\n#EXTINF:1,\naudio.ts\n',
      'http://station/audio.m3u8',
    ) as MediaPlaylist;
    await expect(
      engine.startTask({
        playlistUrl: 'http://station/i.m3u8',
        media: makeMedia('http://station/', ['a.ts']),
        extraTracks: [{ kind: 'audio', playlist: liveExtra }],
        workDir,
        outputBasePath: join(workDir, 'out'),
      }),
    ).rejects.toMatchObject({ code: 'PLAYLIST_UNSUPPORTED' });
    expect(transport.log).toHaveLength(0);
  });

  it('downloads selected audio and subtitle tracks and passes them to remux', async () => {
    const audioMedia = parsePlaylist(
      '#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXT-X-MEDIA-SEQUENCE:0\n#EXTINF:2,\naudio.ts\n#EXT-X-ENDLIST\n',
      'http://station/audio.m3u8',
    ) as MediaPlaylist;
    const subtitleMedia = parsePlaylist(
      '#EXTM3U\n#EXT-X-TARGETDURATION:4\n#EXT-X-MEDIA-SEQUENCE:0\n#EXTINF:4,\nsubs.vtt\n#EXT-X-ENDLIST\n',
      'http://station/subtitle.m3u8',
    ) as MediaPlaylist;
    const transport = new FakeTransport({
      files: {
        'http://station/a.ts': Buffer.from('MAIN'),
        'http://station/audio.ts': Buffer.from('AUDIO'),
        'http://station/subs.vtt': Buffer.from('WEBVTT\n\n00:00:00.000 --> 00:00:01.000\nHi\n'),
      },
    });
    let captured: { paths: string[]; extraInputs: unknown; output: string } | undefined;
    const engine = makeEngine(transport, {
      settings: {
        concurrency: 2,
        retries: 1,
        backoffBaseMs: 1,
        timeoutMs: 1000,
        idleTimeoutMs: 1000,
        ffmpegEnabled: true,
      },
      checkFfmpeg: async () => true,
      remux: async (input, output, options) => {
        captured = {
          paths: [input],
          extraInputs: options.extraInputs,
          output,
        };
        for (const extra of options.extraInputs ?? []) {
          captured.paths.push(extra.path);
        }
        await writeFile(output, 'REMUXED');
        return { outputPath: output, bytes: 7, durationMs: 1, args: [] };
      },
    });
    const task = await engine.startTask({
      playlistUrl: 'http://station/i.m3u8',
      media: makeMedia('http://station/', ['a.ts']),
      extraTracks: [
        { kind: 'audio', playlist: audioMedia },
        { kind: 'subtitle', playlist: subtitleMedia },
      ],
      workDir,
      outputBasePath: join(workDir, 'final'),
    });
    expect(task.status).toBe('completed');
    expect(task.extraTracks).toHaveLength(2);
    expect(captured?.extraInputs).toEqual([
      { kind: 'audio', path: join(workDir, 'audio.ts'), format: 'ts' },
      { kind: 'subtitle', path: join(workDir, 'subtitle.vtt'), format: 'webvtt' },
    ]);
    expect(await readFile(join(workDir, 'audio.ts'))).toEqual(Buffer.from('AUDIO'));
    expect((await readFile(join(workDir, 'subtitle.vtt'), 'utf8')).startsWith('WEBVTT')).toBe(true);
    expect(await readFile(task.outputPath!)).toEqual(Buffer.from('REMUXED'));
    const saved = await loadTaskFile(workDir);
    expect(saved.extraTracks).toHaveLength(2);
  });

  it('saves extra tracks next to the output when ffmpeg is unavailable', async () => {
    const audioMedia = parsePlaylist(
      '#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXT-X-MEDIA-SEQUENCE:0\n#EXTINF:2,\naudio.ts\n#EXT-X-ENDLIST\n',
      'http://station/audio.m3u8',
    ) as MediaPlaylist;
    const transport = new FakeTransport({
      files: {
        'http://station/a.ts': Buffer.from('MAIN'),
        'http://station/audio.ts': Buffer.from('AUDIO'),
      },
    });
    const engine = makeEngine(transport);
    const task = await engine.startTask({
      playlistUrl: 'http://station/i.m3u8',
      media: makeMedia('http://station/', ['a.ts']),
      extraTracks: [{ kind: 'audio', playlist: audioMedia }],
      workDir,
      outputBasePath: join(workDir, 'noffmpeg'),
    });
    expect(task.status).toBe('completed');
    expect(await readFile(task.outputPath!)).toEqual(Buffer.from('MAIN'));
    expect(task.outputPath?.endsWith('noffmpeg.ts')).toBe(true);
    expect(await readFile(join(workDir, 'noffmpeg.audio.ts'))).toEqual(Buffer.from('AUDIO'));
    expect(task.warnings.some((warning) => warning.detail?.includes('noffmpeg.audio.ts'))).toBe(true);
  });
});
