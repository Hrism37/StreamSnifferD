import { createHash } from 'node:crypto';
import { makeError } from '../../shared/errors';
import type { KeyInfo } from '../../shared/types';

export type KeyFormat = 'raw' | 'hex' | 'base64';

/** 判断一段文本是否只包含可打印 ASCII / 常见空白。 */
function isTextLike(body: Buffer): boolean {
  for (const byte of body) {
    if (byte === 0x09 || byte === 0x0a || byte === 0x0d) continue;
    if (byte < 0x20 || byte > 0x7e) return false;
  }
  return true;
}

function stripHexDecorations(text: string): string {
  return text.trim().replace(/^0[xX]/, '').replace(/[\s:]/g, '');
}

function isHexString(text: string): boolean {
  return /^[0-9a-fA-F]+$/.test(text);
}

function tryBase64(text: string): Buffer | null {
  const cleaned = text.trim();
  if (!cleaned) return null;
  if (!/^[A-Za-z0-9+/=_-]+$/.test(cleaned)) return null;
  const normalized = cleaned.replace(/-/g, '+').replace(/_/g, '/').replace(/=+$/, '');
  // 长度模 4 为 1 不可能是任何 base64 编码
  if (normalized.length % 4 === 1) return null;
  const padded = normalized.padEnd(Math.ceil(normalized.length / 4) * 4, '=');
  try {
    const decoded = Buffer.from(padded, 'base64');
    if (decoded.length === 0) return null;
    // Node 的 base64 解码宽松，重新编码比对以保证合法性
    const reencoded = decoded.toString('base64').replace(/=+$/, '');
    if (reencoded !== normalized) return null;
    return decoded;
  } catch {
    return null;
  }
}

function invalidFormat(detail: string): never {
  throw makeError('KEY_FORMAT_INVALID', '密钥格式无法识别（支持 16 字节原始密钥、32 位十六进制或 Base64）；请改用「手动密钥」粘贴正确内容。', {
    detail,
  });
}

function invalidLength(actualBytes: number, detail?: string): never {
  throw makeError('KEY_LENGTH_INVALID', `密钥长度不正确：AES-128 需要 16 字节，实际得到 ${actualBytes} 字节。`, {
    detail,
  });
}

/**
 * 自动识别密钥响应体格式（优先级：原始 16 字节 → 十六进制 32 字符 → Base64）。
 * 响应体可以是带引号、空白、0x/冒号分隔的十六进制，或标准/URL-safe Base64。
 */
export function normalizeKeyResponse(body: Buffer, contentType?: string): { key: Buffer; format: KeyFormat } {
  if (body.length === 0) {
    invalidFormat(`响应体为空${contentType ? `（Content-Type: ${contentType}）` : ''}`);
  }

  if (body.length === 16) {
    return { key: Buffer.from(body), format: 'raw' };
  }

  if (!isTextLike(body)) {
    invalidLength(body.length, `二进制响应体长度 ${body.length} 字节`);
  }

  let text = body.toString('utf8').trim();
  // 兼容被引号包裹的文本
  if ((text.startsWith('"') && text.endsWith('"')) || (text.startsWith("'") && text.endsWith("'"))) {
    text = text.slice(1, -1).trim();
  }
  if (!text) invalidFormat('响应体为纯空白');

  const hexText = stripHexDecorations(text);
  if (isHexString(hexText)) {
    if (hexText.length % 2 !== 0) {
      invalidFormat('十六进制文本长度为奇数');
    }
    const decoded = Buffer.from(hexText, 'hex');
    if (decoded.length !== 16) {
      invalidLength(decoded.length, `十六进制文本 ${hexText.length} 个字符`);
    }
    return { key: decoded, format: 'hex' };
  }

  const base64 = tryBase64(text);
  if (base64) {
    if (base64.length !== 16) {
      invalidLength(base64.length, `Base64 文本长度 ${text.length}`);
    }
    return { key: base64, format: 'base64' };
  }

  return invalidFormat(`无法识别的密钥文本（${text.length} 个字符，Content-Type: ${contentType ?? '未知'}）`);
}

/** 解析用户手动输入的密钥（文本格式），raw 接受 16 字节 UTF-8/ASCII 文本。 */
export function parseManualKey(input: string, format: KeyFormat | 'auto'): Buffer {
  if (format === 'auto') {
    const result = normalizeKeyResponse(Buffer.from(input, 'utf8'));
    return result.key;
  }
  if (format === 'raw') {
    const buf = Buffer.from(input, 'utf8');
    if (buf.length !== 16) invalidLength(buf.length, '原始密钥文本');
    return buf;
  }
  if (format === 'hex') {
    const text = stripHexDecorations(input);
    if (!text || !isHexString(text) || text.length % 2 !== 0) {
      invalidFormat('手动输入的十六进制密钥无效');
    }
    const buf = Buffer.from(text, 'hex');
    if (buf.length !== 16) invalidLength(buf.length, '手动输入十六进制');
    return buf;
  }
  const buf = tryBase64(input);
  if (!buf) {
    invalidFormat('手动输入的 Base64 密钥无效');
  }
  if (buf.length !== 16) invalidLength(buf.length, '手动输入 Base64');
  return buf;
}

/**
 * 计算 AES-128-CBC 的 IV：
 * - 播放列表显式给出 IV 时直接使用（32 位十六进制，可带 0x 前缀）；
 * - 否则为 128 位大端序的媒体序号（mediaSequence）。
 */
export function deriveIv(keyInfo: KeyInfo | undefined, mediaSequence: number): Buffer {
  if (!Number.isInteger(mediaSequence) || mediaSequence < 0) {
    throw makeError('PLAYLIST_UNSUPPORTED', `媒体序号无效：${mediaSequence}`);
  }
  if (keyInfo?.ivHex) {
    const hex = keyInfo.ivHex.replace(/^0[xX]/, '');
    if (!/^[0-9a-fA-F]{1,32}$/.test(hex)) {
      throw makeError('PLAYLIST_UNSUPPORTED', 'EXT-X-KEY 中的 IV 不是合法的 128 位十六进制数');
    }
    return Buffer.from(hex.padStart(32, '0'), 'hex');
  }
  const iv = Buffer.alloc(16);
  iv.writeBigUInt64BE(BigInt(mediaSequence), 8);
  return iv;
}

/** 密钥指纹：SHA-256 前 8 字节（16 个十六进制字符），用于界面展示与日志脱敏。 */
export function keyFingerprint(key: Buffer): string {
  return createHash('sha256').update(key).digest('hex').slice(0, 16);
}
