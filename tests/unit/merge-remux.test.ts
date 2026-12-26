import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { mergeFiles } from '../../src/main/download/merge';
import { checkFfmpeg, remuxArgs, remuxToMp4 } from '../../src/main/download/remux';
import type { AppError } from '../../src/shared/errors';

const dirs: string[] = [];
async function makeDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'ssd-merge-'));
  dirs.push(dir);
  return dir;
}
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

describe('mergeFiles', () => {
  it('concatenates parts in the given order', async () => {
    const dir = await makeDir();
    const a = join(dir, 'a.bin');
    const b = join(dir, 'b.bin');
    const out = join(dir, 'out.bin');
    await writeFile(a, Buffer.from([1, 2, 3]));
    await writeFile(b, Buffer.from([4, 5]));
    const result = await mergeFiles([a, b], out);
    expect(result.bytes).toBe(5);
    expect([...(await readFile(out))]).toEqual([1, 2, 3, 4, 5]);
  });

  it('rejects an empty part list', async () => {
    const dir = await makeDir();
    await expect(mergeFiles([], join(dir, 'out.bin'))).rejects.toMatchObject({ code: 'INTERNAL' });
  });
});

describe('remuxToMp4', () => {
  it('uses the real ffmpeg when available and falls back when missing', async () => {
    const dir = await makeDir();
    const hasFfmpeg = await checkFfmpeg();
    expect(typeof hasFfmpeg).toBe('boolean');
    await expect(
      remuxToMp4(join(dir, 'missing.ts'), join(dir, 'out.mp4'), { ffmpegPath: '/nonexistent/ffmpeg-xyz' }),
    ).rejects.toMatchObject({ code: 'FFMPEG_MISSING' });
  });

  it('invokes a custom ffmpeg executable, reports failures and times out', async () => {
    const dir = await makeDir();
    const input = join(dir, 'in.ts');
    await writeFile(input, 'data');
    const ok = join(dir, 'ffmpeg-ok.sh');
    await writeFile(
      ok,
      `#!/bin/sh\nprintf '%s\\n' "$@" > "${dir}/args.txt"\nfor last; do :; done\ncp "${input}" "$last"\nexit 0\n`,
    );
    await chmod(ok, 0o755);
    const out = join(dir, 'out.mp4');
    const result = await remuxToMp4(input, out, { ffmpegPath: ok });
    expect(result.bytes).toBe(4);
    const args = (await readFile(join(dir, 'args.txt'), 'utf8')).trim().split('\n');
    expect(args).toContain('-c');
    expect(args).toContain('copy');
    expect(args[args.length - 1]).toBe(out);

    const bad = join(dir, 'ffmpeg-bad.sh');
    await writeFile(bad, '#!/bin/sh\necho "boom" >&2\nexit 1\n');
    await chmod(bad, 0o755);
    try {
      await remuxToMp4(input, out, { ffmpegPath: bad });
      throw new Error('expected failure');
    } catch (error) {
      expect((error as AppError).code).toBe('FFMPEG_FAILED');
      expect((error as AppError).detail).toContain('boom');
    }

    const slow = join(dir, 'ffmpeg-slow.sh');
    await writeFile(slow, '#!/bin/sh\nsleep 5\n');
    await chmod(slow, 0o755);
    await expect(remuxToMp4(input, out, { ffmpegPath: slow, timeoutMs: 100 })).rejects.toMatchObject({
      code: 'FFMPEG_FAILED',
    });
  });
});

describe('remuxArgs with extra tracks', () => {
  it('keeps the copy-only argument list when no extras are given', () => {
    expect(remuxArgs('in.ts', 'out.mp4')).toEqual([
      '-y',
      '-hide_banner',
      '-loglevel',
      'error',
      '-i',
      'in.ts',
      '-c',
      'copy',
      '-movflags',
      '+faststart',
      'out.mp4',
    ]);
  });

  it('maps a selected audio track and WebVTT subtitle into the MP4', () => {
    const args = remuxArgs('in.ts', 'out.mp4', [
      { kind: 'audio', path: 'audio.ts', format: 'ts' },
      { kind: 'subtitle', path: 'subtitle.vtt', format: 'webvtt' },
    ]);
    expect(args).toEqual([
      '-y',
      '-hide_banner',
      '-loglevel',
      'error',
      '-i',
      'in.ts',
      '-i',
      'audio.ts',
      '-f',
      'webvtt',
      '-i',
      'subtitle.vtt',
      '-map',
      '0:v:0',
      '-map',
      '1:a:0',
      '-map',
      '2:s:0',
      '-c:v',
      'copy',
      '-c:a',
      'copy',
      '-c:s',
      'mov_text',
      '-movflags',
      '+faststart',
      'out.mp4',
    ]);
  });
});
