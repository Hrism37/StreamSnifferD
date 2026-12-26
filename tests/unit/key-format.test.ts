import { createCipheriv, randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { decryptAes128Cbc } from '../../src/main/download/decrypt';
import { deriveIv, keyFingerprint, normalizeKeyResponse, parseManualKey } from '../../src/main/keys/keyFormat';
import { AppError } from '../../src/shared/errors';

const KEY = Buffer.from('0123456789abcdef');

function expectCode(fn: () => unknown, code: string): void {
  try {
    fn();
    throw new Error('expected AppError but did not throw');
  } catch (error) {
    expect(error).toBeInstanceOf(AppError);
    expect((error as AppError).code).toBe(code);
  }
}

describe('normalizeKeyResponse', () => {
  it('returns raw 16 bytes directly (priority over other formats)', () => {
    const result = normalizeKeyResponse(Buffer.from(KEY));
    expect(result.format).toBe('raw');
    expect(result.key.equals(KEY)).toBe(true);
  });

  it('parses 32-char hex with 0x prefix, colons and whitespace', () => {
    const hex = KEY.toString('hex');
    const variants = [
      hex,
      hex.toUpperCase(),
      `  0x${hex}  `,
      hex.match(/.{2}/g)!.join(':'),
      `"${hex}"`,
    ];
    for (const text of variants) {
      const result = normalizeKeyResponse(Buffer.from(text, 'utf8'));
      expect(result.format).toBe('hex');
      expect(result.key.equals(KEY)).toBe(true);
    }
  });

  it('parses standard and URL-safe base64 (with and without padding)', () => {
    const b64 = KEY.toString('base64');
    const urlSafe = b64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    for (const text of [b64, b64.replace(/=+$/, ''), urlSafe, `${urlSafe}\n`]) {
      const result = normalizeKeyResponse(Buffer.from(text, 'utf8'));
      expect(result.format).toBe('base64');
      expect(result.key.equals(KEY)).toBe(true);
    }
  });

  it('rejects wrong-length and malformed keys with precise error codes', () => {
    expectCode(() => normalizeKeyResponse(Buffer.alloc(15, 1)), 'KEY_LENGTH_INVALID');
    expectCode(() => normalizeKeyResponse(Buffer.from(randomBytes(32))), 'KEY_LENGTH_INVALID');
    expectCode(() => normalizeKeyResponse(Buffer.from(KEY.toString('hex') + '00', 'utf8')), 'KEY_LENGTH_INVALID');
    expectCode(() => normalizeKeyResponse(Buffer.from(randomBytes(15).toString('base64'), 'utf8')), 'KEY_LENGTH_INVALID');
    expectCode(() => normalizeKeyResponse(Buffer.from('hello', 'utf8')), 'KEY_FORMAT_INVALID');
    expectCode(() => normalizeKeyResponse(Buffer.from('', 'utf8'), 'text/plain'), 'KEY_FORMAT_INVALID');
    expectCode(() => normalizeKeyResponse(Buffer.from('zzzz$%^', 'utf8')), 'KEY_FORMAT_INVALID');
  });
});

describe('parseManualKey', () => {
  it('parses raw/hex/base64/auto input', () => {
    expect(parseManualKey('0123456789abcdef', 'raw').equals(KEY)).toBe(true);
    expect(parseManualKey(KEY.toString('hex'), 'hex').equals(KEY)).toBe(true);
    expect(parseManualKey(KEY.toString('base64'), 'base64').equals(KEY)).toBe(true);
    expect(parseManualKey(`0x${KEY.toString('hex')}`, 'auto').equals(KEY)).toBe(true);
  });

  it('rejects wrong lengths and invalid text', () => {
    expectCode(() => parseManualKey('short', 'raw'), 'KEY_LENGTH_INVALID');
    expectCode(() => parseManualKey('abcd', 'hex'), 'KEY_LENGTH_INVALID');
    expectCode(() => parseManualKey('xyz', 'hex'), 'KEY_FORMAT_INVALID');
    expectCode(() => parseManualKey('not base64 !!!', 'base64'), 'KEY_FORMAT_INVALID');
  });
});

describe('deriveIv', () => {
  it('uses the explicit IV when provided', () => {
    const iv = deriveIv({ method: 'AES-128', uri: 'k', ivHex: '0x000102030405060708090a0b0c0d0e0f' }, 1);
    expect(iv.toString('hex')).toBe('000102030405060708090a0b0c0d0e0f');
  });

  it('derives 128-bit big-endian media sequence when IV is absent', () => {
    expect(deriveIv({ method: 'AES-128', uri: 'k' }, 1).toString('hex')).toBe('00000000000000000000000000000001');
    expect(deriveIv({ method: 'AES-128', uri: 'k' }, 0x01020304).toString('hex')).toBe('00000000000000000000000001020304');
    expect(deriveIv(undefined, 42).toString('hex')).toBe('0000000000000000000000000000002a');
    expect(deriveIv({ method: 'AES-128' }, 2 ** 40).toString('hex')).toBe('00000000000000000000010000000000');
  });
});

describe('AES-128-CBC decrypt', () => {
  it('round-trips a Node encrypted buffer and rejects bad ciphertext length', () => {
    const iv = Buffer.alloc(16, 7);
    const cipher = createCipheriv('aes-128-cbc', KEY, iv);
    const plain = Buffer.from('hello streamsnifferd hls segment');
    const encrypted = Buffer.concat([cipher.update(plain), cipher.final()]);
    expect(decryptAes128Cbc(encrypted, KEY, iv).equals(plain)).toBe(true);
    expectCode(() => decryptAes128Cbc(Buffer.alloc(15), KEY, iv), 'SEGMENT_HTTP');
    expectCode(() => decryptAes128Cbc(encrypted, KEY.subarray(0, 15), iv), 'KEY_LENGTH_INVALID');
  });

  it('produces stable key fingerprints without leaking the key', () => {
    const fp = keyFingerprint(KEY);
    expect(fp).toBe('9f9f5111f7b27a78');
    expect(fp).not.toContain(KEY.toString('hex'));
  });
});
