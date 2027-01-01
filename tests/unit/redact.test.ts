import { describe, expect, it } from 'vitest';
import { redactSecrets } from '../../src/shared/redact';

describe('redactSecrets', () => {
  it('masks cookie and authorization header values', () => {
    expect(redactSecrets('Cookie: session=abc123; other=1')).toBe('Cookie: [redacted]');
    expect(redactSecrets('Set-Cookie: sid=x; HttpOnly')).toBe('Set-Cookie: [redacted]');
    expect(redactSecrets('Authorization: Bearer secret-token')).toBe('Authorization: [redacted]');
    expect(redactSecrets('x-auth-token: abc')).toBe('x-auth-token: [redacted]');
  });

  it('masks sensitive query parameters and long hex strings', () => {
    expect(redactSecrets('GET https://x/video.m3u8?token=abc&sig=def&a=1')).toBe(
      'GET https://x/video.m3u8?token=[redacted]&sig=[redacted]&a=1',
    );
    expect(redactSecrets('key 0123456789abcdef0123456789abcdef loaded')).toBe(
      'key [redacted] loaded',
    );
    expect(redactSecrets('plain message with session=but-no-header')).toBe(
      'plain message with session=but-no-header',
    );
  });

  it('leaves normal messages unchanged', () => {
    expect(redactSecrets('已开始下载 live.m3u8')).toBe('已开始下载 live.m3u8');
    expect(redactSecrets('')).toBe('');
  });
});
