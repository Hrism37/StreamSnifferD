import { createDecipheriv } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export function decryptFile(data: Buffer, key: Buffer, iv: Buffer): Buffer {
  const decipher = createDecipheriv('aes-128-cbc', key, iv);
  return Buffer.concat([decipher.update(data), decipher.final()]);
}

/** 按场景返回测试站分片解密合并后的参考明文。 */
export function expectedOutput(scenario: string, fixturesDir: string): Buffer {
  const readFixture = (rel: string): Buffer => readFileSync(join(fixturesDir, rel));
  if (
    scenario === 'public' ||
    scenario === 'cookie' ||
    scenario === 'base64' ||
    scenario === 'hex' ||
    scenario === 'referer'
  ) {
    return Buffer.concat([readFixture('plain/seg000.ts'), readFixture('plain/seg001.ts')]);
  }
  if (scenario === 'iv') {
    // iv 夹具用 320x180 独立源编码（与 plain 的 640x360 源不同），参考明文需由 iv 分片自行解密得到。
    const key = readFixture('keys/public.key');
    const iv = Buffer.from('0a0b0c0d0e0f1011121314151617181f', 'hex');
    return Buffer.concat([
      decryptFile(readFixture('iv/seg000.ts'), key, iv),
      decryptFile(readFixture('iv/seg001.ts'), key, iv),
    ]);
  }
  if (scenario === 'rotation') {
    const key1 = readFixture('keys/rotation1.key');
    const key2 = readFixture('keys/rotation2.key');
    const iv1 = Buffer.from('0a0b0c0d0e0f1011121314151617181f', 'hex');
    const iv2 = Buffer.from('1a1b1c1d1e1f2021222324252627282f', 'hex');
    const parts: Buffer[] = [];
    for (const name of ['rot000.ts', 'rot001.ts', 'rot002.ts', 'rot003.ts']) {
      const rotated = name >= 'rot002.ts';
      parts.push(decryptFile(readFixture(`rotation/${name}`), rotated ? key2 : key1, rotated ? iv2 : iv1));
    }
    return Buffer.concat(parts);
  }
  throw new Error(`未知场景：${scenario}`);
}
