import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { createDecipheriv } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { DownloadEngine } from '../../src/main/download/DownloadEngine';
import { parsePlaylist } from '../../src/main/hls/HlsParser';
import { KeyManager } from '../../src/main/keys/KeyManager';
import { NodeTransport } from '../../src/main/session/NodeTransport';
import { readResponseBuffer } from '../../src/main/session/SessionTransport';
import type { MediaPlaylist, ParsedPlaylist } from '../../src/shared/types';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const fixtures = join(repoRoot, 'tools', 'test-station', 'fixtures');

let station: ChildProcess;
let baseUrl = '';
let workDir = '';

async function startStation(): Promise<string> {
  const child = spawn(process.execPath, [join(repoRoot, 'tools', 'test-station', 'server.mjs')], {
    env: { ...process.env, PORT: '0', STATION_SLOW_MS: '40' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  station = child;
  return new Promise((resolve, reject) => {
    let out = '';
    let err = '';
    const timer = setTimeout(() => reject(new Error(`station did not start: ${err}`)), 10_000);
    child.stdout?.on('data', (chunk: Buffer) => {
      out += chunk.toString();
      const match = /listening on (http:\/\/127\.0\.0\.1:\d+)/.exec(out);
      if (match) {
        clearTimeout(timer);
        resolve(match[1]);
      }
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      err += chunk.toString();
    });
    child.on('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`station exited (${code}): ${err}`));
    });
  });
}

interface RunOptions {
  headers?: Record<string, string>;
  referer?: string;
  concurrency?: number;
  playlistUrl?: string;
}

function makeTransport(options: RunOptions = {}): NodeTransport {
  return new NodeTransport({
    userAgent: 'StreamSnifferD-test/1.0',
    headers: options.headers,
    referer: options.referer,
    // 统计/调试时可通过 headersFor 注入但会被忽略 Cookie；此处直接使用静态 headers
  });
}

async function fetchPlaylist(transport: NodeTransport, url: string): Promise<MediaPlaylist> {
  const response = await transport.request(url);
  if (response.status !== 200) throw new Error(`playlist HTTP ${response.status}`);
  const text = (await readResponseBuffer(response)).toString('utf8');
  const parsed: ParsedPlaylist = parsePlaylist(text, url);
  if (parsed.kind !== 'media') throw new Error('expected media playlist');
  return parsed;
}

async function runCase(caseName: string, options: RunOptions = {}) {
  const transport = makeTransport(options);
  const playlistUrl = options.playlistUrl ?? `${baseUrl}/hls/${caseName}/index.m3u8`;
  const media = await fetchPlaylist(transport, playlistUrl);
  const keyManager = new KeyManager({ transport });
  const engine = new DownloadEngine({
    transport,
    keyManager,
    settings: {
      ffmpegEnabled: false,
      concurrency: options.concurrency ?? 2,
      retries: 2,
      backoffBaseMs: 1,
      timeoutMs: 3000,
      idleTimeoutMs: 3000,
    },
  });
  const task = await engine.startTask({
    playlistUrl,
    media,
    workDir: join(workDir, caseName),
    outputBasePath: join(workDir, `${caseName}-out`),
    title: caseName,
  });
  return { task, media };
}

function decryptFile(data: Buffer, key: Buffer, iv: Buffer): Buffer {
  const decipher = createDecipheriv('aes-128-cbc', key, iv);
  return Buffer.concat([decipher.update(data), decipher.final()]);
}

async function stats(): Promise<{ requests: Array<{ path: string; range: string | null }>; flakyHits: number }> {
  const response = await fetch(`${baseUrl}/__stats`);
  return (await response.json()) as { requests: Array<{ path: string; range: string | null }>; flakyHits: number };
}

beforeAll(async () => {
  if (!existsSync(join(fixtures, 'plain', 'index.m3u8')) || !existsSync(join(fixtures, 'enc', 'index.m3u8'))) {
    const result = spawnSync(process.execPath, [join(repoRoot, 'tools', 'test-station', 'generate-fixtures.mjs')], { stdio: 'inherit' });
    if (result.status !== 0) throw new Error('生成测试夹具失败，请确认已安装 ffmpeg');
  }
  baseUrl = await startStation();
});

afterAll(async () => {
  station?.kill();
});

afterEach(async () => {
  await fetch(`${baseUrl}/__reset`, { method: 'POST' }).catch(() => undefined);
  if (workDir) await rm(workDir, { recursive: true, force: true });
});

describe('test-station 端到端下载（真实 HTTP + 真实解密）', () => {
  it('plain：明文分片合并结果等于 fixtures 原文', async () => {
    workDir = await mkdtemp(join(tmpdir(), 'ssd-plain-'));
    const { task, media } = await runCase('plain');
    expect(task.status).toBe('completed');
    expect(media.endList).toBe(true);
    expect(media.segments).toHaveLength(2);
    const expected = Buffer.concat([
      await readFile(join(fixtures, 'plain', 'seg000.ts')),
      await readFile(join(fixtures, 'plain', 'seg001.ts')),
    ]);
    expect(await readFile(task.outputPath!)).toEqual(expected);
  });

  it('public：AES-128 解密结果与应用层参考明文（enc == plain）一致，密钥只拉取一次', async () => {
    workDir = await mkdtemp(join(tmpdir(), 'ssd-public-'));
    await fetch(`${baseUrl}/__reset`, { method: 'POST' });
    const { task } = await runCase('public');
    expect(task.status).toBe('completed');
    const expected = Buffer.concat([
      await readFile(join(fixtures, 'plain', 'seg000.ts')),
      await readFile(join(fixtures, 'plain', 'seg001.ts')),
    ]);
    expect(await readFile(task.outputPath!)).toEqual(expected);
    const s = await stats();
    expect(s.requests.filter((r) => r.path === '/keys/public')).toHaveLength(1);
  });

  it('base64 / hex 文本密钥同样可以完成下载', async () => {
    for (const caseName of ['base64', 'hex'] as const) {
      workDir = await mkdtemp(join(tmpdir(), `ssd-${caseName}-`));
      const { task } = await runCase(caseName);
      expect(task.status, caseName).toBe('completed');
      const expected = Buffer.concat([
        await readFile(join(fixtures, 'plain', 'seg000.ts')),
        await readFile(join(fixtures, 'plain', 'seg001.ts')),
      ]);
      expect(await readFile(task.outputPath!)).toEqual(expected);
    }
  });

  it('rotation：密钥轮换两组的 4 个分片分别按各自密钥解密', async () => {
    workDir = await mkdtemp(join(tmpdir(), 'ssd-rotation-'));
    const transport = makeTransport();
    const playlistUrl = `${baseUrl}/hls/rotation/index.m3u8`;
    const media = await fetchPlaylist(transport, playlistUrl);
    expect(media.segments).toHaveLength(4);
    const key1 = await readFile(join(fixtures, 'keys', 'rotation1.key'));
    const key2 = await readFile(join(fixtures, 'keys', 'rotation2.key'));
    const iv1 = Buffer.from('0a0b0c0d0e0f1011121314151617181f', 'hex');
    const iv2 = Buffer.from('1a1b1c1d1e1f2021222324252627282f', 'hex');
    const parts: Buffer[] = [];
    for (const segment of media.segments) {
      const name = segment.uri.split('/').pop()!;
      const rotated = segment.key?.uri?.endsWith('/2') === true;
      parts.push(decryptFile(await readFile(join(fixtures, 'rotation', name)), rotated ? key2 : key1, rotated ? iv2 : iv1));
    }
    const { task } = await runCase('rotation');
    expect(task.status).toBe('completed');
    expect(await readFile(task.outputPath!)).toEqual(Buffer.concat(parts));
  });

  it('iv：显式 IV 解密结果与本地参考解密一致', async () => {
    workDir = await mkdtemp(join(tmpdir(), 'ssd-iv-'));
    const key = await readFile(join(fixtures, 'keys', 'public.key'));
    const iv = Buffer.from('0a0b0c0d0e0f1011121314151617181f', 'hex');
    const parts: Buffer[] = [];
    for (const name of ['seg000.ts', 'seg001.ts']) {
      parts.push(decryptFile(await readFile(join(fixtures, 'iv', name)), key, iv));
    }
    const { task } = await runCase('iv');
    expect(task.status).toBe('completed');
    expect(await readFile(task.outputPath!)).toEqual(Buffer.concat(parts));
  });

  it('fmp4：init.mp4 + m4s 合并为 .mp4', async () => {
    workDir = await mkdtemp(join(tmpdir(), 'ssd-fmp4-'));
    const { task } = await runCase('fmp4');
    expect(task.status).toBe('completed');
    expect(task.outputPath!.endsWith('.mp4')).toBe(true);
    const expected = Buffer.concat([
      await readFile(join(fixtures, 'fmp4', 'init.mp4')),
      await readFile(join(fixtures, 'fmp4', 'seg000.m4s')),
      await readFile(join(fixtures, 'fmp4', 'seg001.m4s')),
    ]);
    expect(await readFile(task.outputPath!)).toEqual(expected);
  });

  it('byrange：EXT-X-BYTERANGE 两个分片按区间合并为 range.ts 原文', async () => {
    workDir = await mkdtemp(join(tmpdir(), 'ssd-byrange-'));
    const { task, media } = await runCase('byrange');
    expect(task.status).toBe('completed');
    expect(media.segments).toHaveLength(2);
    const expected = await readFile(join(fixtures, 'byrange', 'range.ts'));
    expect(await readFile(task.outputPath!)).toEqual(expected);
  });

  it('master：挑选 720p 变体并完成加密下载', async () => {
    workDir = await mkdtemp(join(tmpdir(), 'ssd-master-'));
    const transport = makeTransport();
    const masterUrl = `${baseUrl}/hls/master/index.m3u8`;
    const response = await transport.request(masterUrl);
    const parsed = parsePlaylist((await readResponseBuffer(response)).toString('utf8'), masterUrl);
    expect(parsed.kind).toBe('master');
    if (parsed.kind !== 'master') return;
    expect(parsed.variants.length).toBeGreaterThanOrEqual(2);
    const variant = parsed.variants.find((v) => v.resolution === '1280x720');
    expect(variant).toBeDefined();
    const media = await fetchPlaylist(transport, variant!.uri);
    const key = await readFile(join(fixtures, 'keys', 'public.key'));
    const expectedParts: Buffer[] = [];
    for (const segment of media.segments) {
      const name = segment.uri.split('/').pop()!;
      expectedParts.push(decryptFile(await readFile(join(fixtures, 'v720', name)), key, Buffer.alloc(16)));
    }
    const { task } = await runCase('master', { playlistUrl: variant!.uri });
    expect(task.status).toBe('completed');
    expect(await readFile(task.outputPath!)).toEqual(Buffer.concat(expectedParts));
  });

  it('live：无 ENDLIST 的播放列表按最长录制时长结束后保存已下载分片', async () => {
    workDir = await mkdtemp(join(tmpdir(), 'ssd-live-'));
    const transport = makeTransport();
    const url = `${baseUrl}/hls/live/index.m3u8`;
    const media = await fetchPlaylist(transport, url);
    expect(media.endList).toBe(false);
    const engine = new DownloadEngine({ transport, keyManager: new KeyManager({ transport }) });
    const task = await engine.startTask({
      playlistUrl: url,
      media,
      workDir: join(workDir, 'live'),
      outputBasePath: join(workDir, 'live-out'),
      settings: { liveMaxDurationSec: 1, livePollIntervalMs: 50, ffmpegEnabled: false },
    });
    expect(task.status).toBe('completed');
    expect(task.warnings).toContainEqual(expect.objectContaining({ code: 'LIVE_DURATION_LIMIT' }));
    const parts = await Promise.all(
      [0, 1].map((index) => readFile(join(fixtures, 'plain', `seg${String(index).padStart(3, '0')}.ts`))),
    );
    expect(await readFile(task.outputPath!)).toEqual(Buffer.concat(parts));
  });

  it('DRM：SAMPLE-AES 播放列表带 DRM 信息，引擎拒绝（DRM_DETECTED）', async () => {
    workDir = await mkdtemp(join(tmpdir(), 'ssd-drm-'));
    const transport = makeTransport();
    const url = `${baseUrl}/drm/sample-aes.m3u8`;
    const response = await transport.request(url);
    const text = (await readResponseBuffer(response)).toString('utf8');
    const parsed = parsePlaylist(text, url);
    expect(parsed.kind).toBe('media');
    expect(parsed.drm).not.toBeNull();
    const engine = new DownloadEngine({ transport, keyManager: new KeyManager({ transport }) });
    await expect(
      engine.startTask({
        playlistUrl: url,
        media: parsed as MediaPlaylist,
        workDir: join(workDir, 'drm'),
        outputBasePath: join(workDir, 'drm-out'),
      }),
    ).rejects.toMatchObject({ code: 'DRM_DETECTED' });
  });

  it('cookie：无 Cookie 时密钥 401 → KEY_AUTH_REQUIRED；带上登录 Cookie 后成功', async () => {
    workDir = await mkdtemp(join(tmpdir(), 'ssd-cookie-'));
    await expect(runCase('cookie')).rejects.toMatchObject({ code: 'KEY_AUTH_REQUIRED' });
    const { task } = await runCase('cookie', { headers: { Cookie: 'session=ok' } });
    expect(task.status).toBe('completed');
    expect(await readFile(task.outputPath!)).toEqual(
      Buffer.concat([
        await readFile(join(fixtures, 'plain', 'seg000.ts')),
        await readFile(join(fixtures, 'plain', 'seg001.ts')),
      ]),
    );
  });

  it('referer：无 Referer 时密钥 403 → KEY_FORBIDDEN；设置页面 Referer 后成功', async () => {
    workDir = await mkdtemp(join(tmpdir(), 'ssd-referer-'));
    await expect(runCase('referer')).rejects.toMatchObject({ code: 'KEY_FORBIDDEN' });
    const { task } = await runCase('referer', { referer: `${baseUrl}/player?case=referer` });
    expect(task.status).toBe('completed');
  });

  it('flaky：seg000 首次 500、第二次 429、第三次成功，任务完成', async () => {
    workDir = await mkdtemp(join(tmpdir(), 'ssd-flaky-'));
    await fetch(`${baseUrl}/__reset`, { method: 'POST' });
    const { task } = await runCase('flaky');
    expect(task.status).toBe('completed');
    const s = await stats();
    expect(s.flakyHits).toBe(3);
    expect(task.units.find((u) => u.id === 'seg-000001')?.attempts).toBe(3);
  });

  it('bad-length：15 字节密钥被拒绝（KEY_LENGTH_INVALID）', async () => {
    workDir = await mkdtemp(join(tmpdir(), 'ssd-badlen-'));
    await expect(runCase('bad-length')).rejects.toMatchObject({ code: 'KEY_LENGTH_INVALID' });
  });

  it('slow：带延迟的分片仍可完成（并发下载）', async () => {
    workDir = await mkdtemp(join(tmpdir(), 'ssd-slow-'));
    const { task } = await runCase('slow', { concurrency: 2 });
    expect(task.status).toBe('completed');
    expect(task.units.every((u) => u.status === 'done')).toBe(true);
  }, 20_000);

  it('master：选择音轨与字幕并经 ffmpeg 合并为 MP4（ffprobe 验证三条流）', async () => {
    workDir = await mkdtemp(join(tmpdir(), 'ssd-multi-'));
    const transport = makeTransport();
    const masterUrl = `${baseUrl}/hls/master/index.m3u8`;
    const response = await transport.request(masterUrl);
    expect(response.status).toBe(200);
    const master = parsePlaylist(
      (await readResponseBuffer(response)).toString('utf8'),
      masterUrl,
    );
    if (master.kind !== 'master') throw new Error('expected a master playlist');
    const variant = master.variants[0]!;
    const audioRendition = master.audioRenditions[0]!;
    const subtitleRendition = master.subtitleRenditions[0]!;
    expect(audioRendition.uri).toBeTruthy();
    expect(subtitleRendition.uri).toBeTruthy();
    const media = await fetchPlaylist(transport, variant.uri);
    const audioMedia = await fetchPlaylist(transport, new URL(audioRendition.uri!, masterUrl).toString());
    const subtitleMedia = await fetchPlaylist(
      transport,
      new URL(subtitleRendition.uri!, masterUrl).toString(),
    );
    const engine = new DownloadEngine({
      transport,
      keyManager: new KeyManager({ transport }),
      settings: {
        concurrency: 2,
        retries: 2,
        backoffBaseMs: 1,
        timeoutMs: 3000,
        idleTimeoutMs: 3000,
        ffmpegEnabled: true,
      },
    });
    const task = await engine.startTask({
      playlistUrl: variant.uri,
      media,
      extraTracks: [
        { kind: 'audio', playlist: audioMedia },
        { kind: 'subtitle', playlist: subtitleMedia },
      ],
      workDir: join(workDir, 'master'),
      outputBasePath: join(workDir, 'master-out'),
      title: 'master',
    });
    expect(task.status).toBe('completed');
    expect(task.outputPath?.endsWith('.mp4')).toBe(true);
    const probe = spawnSync(
      'ffprobe',
      ['-v', 'error', '-show_entries', 'stream=codec_type', '-of', 'csv=p=0', task.outputPath!],
      { encoding: 'utf8' },
    );
    expect(probe.status, probe.stderr).toBe(0);
    const types = probe.stdout
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean);
    expect(types).toContain('video');
    expect(types).toContain('audio');
    expect(types).toContain('subtitle');
  }, 60_000);
});
