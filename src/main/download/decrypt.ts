import { createDecipheriv } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { makeError } from '../../shared/errors';

export function assertKeyAndIv(key: Buffer, iv: Buffer): void {
  if (key.length !== 16) {
    throw makeError('KEY_LENGTH_INVALID', `AES-128 密钥必须为 16 字节，实际 ${key.length} 字节`);
  }
  if (iv.length !== 16) {
    throw makeError('PLAYLIST_UNSUPPORTED', `AES-128 IV 必须为 16 字节，实际 ${iv.length} 字节`);
  }
}

/** 以 AES-128-CBC（PKCS#7 填充）解密分片内存数据。 */
export function decryptAes128Cbc(encrypted: Buffer, key: Buffer, iv: Buffer): Buffer {
  assertKeyAndIv(key, iv);
  if (encrypted.length === 0 || encrypted.length % 16 !== 0) {
    throw makeError('SEGMENT_HTTP', '加密分片长度不是 16 的倍数，分片可能不完整，需要重新下载', {
      detail: `ciphertext bytes=${encrypted.length}`,
      retryable: true,
    });
  }
  try {
    const decipher = createDecipheriv('aes-128-cbc', key, iv);
    return Buffer.concat([decipher.update(encrypted), decipher.final()]);
  } catch (cause) {
    throw makeError('SEGMENT_HTTP', '分片解密失败（密钥、IV 不匹配或分片损坏）', { retryable: false }, cause);
  }
}

/** 以流式方式把加密分片文件解密写入明文分片文件。 */
export async function decryptFile(srcPath: string, destPath: string, key: Buffer, iv: Buffer): Promise<void> {
  assertKeyAndIv(key, iv);
  const decipher = createDecipheriv('aes-128-cbc', key, iv);
  try {
    await pipeline(createReadStream(srcPath), decipher, createWriteStream(destPath));
  } catch (cause) {
    throw makeError('SEGMENT_HTTP', '分片解密失败（密钥、IV 不匹配或分片损坏）', { retryable: false }, cause);
  }
}
