import { spawn } from 'node:child_process';
import { stat } from 'node:fs/promises';
import { makeError } from '../../shared/errors';

export interface RemuxOptions {
  ffmpegPath?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface RemuxResult {
  outputPath: string;
  bytes: number;
  durationMs: number;
  args: string[];
}

const DEFAULT_TIMEOUT_MS = 10 * 60 * 1000;
const MAX_STDERR = 8192;

export function remuxArgs(inputPath: string, outputPath: string): string[] {
  return [
    '-y',
    '-hide_banner',
    '-loglevel',
    'error',
    '-i',
    inputPath,
    '-c',
    'copy',
    '-movflags',
    '+faststart',
    outputPath,
  ];
}

/** 探测 ffmpeg 是否可执行（用于决定是否进行 remux）。 */
export function checkFfmpeg(ffmpegPath = 'ffmpeg', timeoutMs = 5_000): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value: boolean): void => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    let child;
    try {
      child = spawn(ffmpegPath, ['-version'], { stdio: 'ignore' });
    } catch {
      finish(false);
      return;
    }
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      finish(false);
    }, timeoutMs);
    child.on('error', () => {
      clearTimeout(timer);
      finish(false);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      finish(code === 0);
    });
  });
}

/**
 * 使用 ffmpeg `-c copy` 把合并后的 TS/fMP4 转封装为 MP4（+faststart）。
 * 成功返回输出路径；缺失 ffmpeg 抛 FFMPEG_MISSING（保留输入文件）；其他失败抛 FFMPEG_FAILED。
 */
export function remuxToMp4(inputPath: string, outputPath: string, options: RemuxOptions = {}): Promise<RemuxResult> {
  const ffmpegPath = options.ffmpegPath ?? 'ffmpeg';
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const args = remuxArgs(inputPath, outputPath);
  const startedAt = Date.now();

  return new Promise((resolve, reject) => {
    let settled = false;
    let stderr = '';
    const fail = (error: Error): void => {
      if (settled) return;
      settled = true;
      reject(error);
    };
    let child;
    try {
      child = spawn(ffmpegPath, args, { stdio: ['ignore', 'ignore', 'pipe'] });
    } catch (cause) {
      fail(makeError('FFMPEG_FAILED', '转封装失败（已保留合并文件）', { detail: String(cause) }, cause));
      return;
    }
    child.stderr?.on('data', (chunk: Buffer) => {
      if (stderr.length < MAX_STDERR) stderr += chunk.toString('utf8').slice(0, MAX_STDERR - stderr.length);
    });
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      fail(makeError('FFMPEG_FAILED', '转封装超时（已保留合并文件）', { detail: `timeout ${timeoutMs}ms` }));
    }, timeoutMs);
    const onAbort = (): void => {
      child.kill('SIGKILL');
      fail(makeError('TASK_CANCELED', '已取消', { retryable: false }));
    };
    if (options.signal) {
      if (options.signal.aborted) {
        clearTimeout(timer);
        onAbort();
        return;
      }
      options.signal.addEventListener('abort', onAbort, { once: true });
    }
    const cleanup = (): void => {
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', onAbort);
    };
    child.on('error', (error: NodeJS.ErrnoException) => {
      cleanup();
      if (error.code === 'ENOENT') {
        fail(makeError('FFMPEG_MISSING', '未找到 ffmpeg，已保留合并后的 TS 文件。可安装 ffmpeg 或在设置中指定路径。', {
          detail: ffmpegPath,
        }, error));
      } else {
        fail(makeError('FFMPEG_FAILED', '转封装失败（已保留合并文件）', { detail: error.message }, error));
      }
    });
    child.on('close', (code) => {
      cleanup();
      if (settled) return;
      if (code !== 0) {
        fail(makeError('FFMPEG_FAILED', '转封装失败（已保留合并文件）', {
          detail: stderr.trim() || `exit code ${String(code)}`,
        }));
        return;
      }
      settled = true;
      void stat(outputPath)
        .then((info) => resolve({ outputPath, bytes: info.size, durationMs: Date.now() - startedAt, args }))
        .catch((error: unknown) => {
          reject(makeError('FFMPEG_FAILED', '转封装失败（已保留合并文件）', {
            detail: `输出文件不存在：${outputPath}`,
          }, error));
        });
    });
  });
}
