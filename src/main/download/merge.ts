import { once } from 'node:events';
import { createReadStream, createWriteStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { makeError } from '../../shared/errors';

/**
 * 按顺序把明文分片/初始化段合并为一个连续文件（流式复制，不整体读入内存）。
 * paths 的顺序即最终媒体顺序；位于分片之前的初始化段（fMP4）由调用方排在前一位。
 */
export async function mergeFiles(paths: string[], outputPath: string): Promise<{ bytes: number }> {
  if (paths.length === 0) {
    throw makeError('INTERNAL', '合并失败：没有可合并的分片');
  }
  const out = createWriteStream(outputPath, { flags: 'w' });
  try {
    for (const path of paths) {
      const input = createReadStream(path);
      for await (const chunk of input) {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
        if (!out.write(buf)) await once(out, 'drain');
      }
    }
    out.end();
    await once(out, 'finish');
  } catch (cause) {
    out.destroy();
    throw makeError('INTERNAL', '合并分片失败（已保留临时分片文件）', { detail: outputPath }, cause);
  }
  const info = await stat(outputPath);
  return { bytes: info.size };
}
