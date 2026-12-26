import { describe, expect, it } from 'vitest';
import {
  mergeCookies,
  mergeHostHeaders,
  parseCookieImport,
  serializeCookies,
  serializeNetscapeCookies,
  toCdpCookieParam,
  toElectronCookie,
} from '../../src/main/session/CookieTransfer';
import type { CookieRecord, SessionContext } from '../../src/shared/types';

const session: SessionContext = {
  source: 'cdp:chrome',
  browserName: 'chrome',
  pageUrl: 'https://player.example.com/watch/1',
  userAgent: 'TestBrowser/1.0',
  hostHeaders: {
    'player.example.com': { Referer: 'https://player.example.com/watch/1' },
  },
};

describe('CookieTransfer', () => {
  it('serializes and re-parses the app export format with session metadata', () => {
    const cookies: CookieRecord[] = [
      {
        name: 'session',
        value: 'abc=123',
        domain: '.example.com',
        path: '/',
        secure: true,
        httpOnly: true,
        expires: 1900000000,
      },
      { name: 'plain', value: 'v', domain: 'example.com' },
    ];
    const json = serializeCookies({ cookies, session, now: Date.UTC(2026, 11, 26) });
    const file = JSON.parse(json) as Record<string, unknown>;
    expect(file.version).toBe(1);
    expect(file.kind).toBe('streamsniffer-cookies');
    expect(file.exportedAt).toBe('2026-12-26T00:00:00.000Z');
    expect(file.browserName).toBe('chrome');
    expect(file.userAgent).toBe('TestBrowser/1.0');
    expect(file.pageUrl).toBe('https://player.example.com/watch/1');
    const parsed = parseCookieImport(json);
    expect(parsed.skipped).toBe(0);
    expect(parsed.cookies).toHaveLength(2);
    expect(parsed.cookies[0]).toEqual({
      name: 'session',
      value: 'abc=123',
      domain: '.example.com',
      path: '/',
      secure: true,
      httpOnly: true,
      expires: 1900000000,
    });
    expect(parsed.userAgent).toBe('TestBrowser/1.0');
    expect(parsed.pageUrl).toBe('https://player.example.com/watch/1');
    expect(parsed.hostHeaders).toEqual(session.hostHeaders);
  });

  it('accepts a plain cookie array and Playwright storageState', () => {
    const plain = parseCookieImport(
      JSON.stringify([
        { name: 'a', value: '1', domain: 'cdn.example.com', path: '/hls', secure: true },
        { name: 'b', value: '2', url: 'https://cdn.example.com/x', expires: -1 },
      ]),
    );
    expect(plain.cookies).toEqual([
      { name: 'a', value: '1', domain: 'cdn.example.com', path: '/hls', secure: true },
      { name: 'b', value: '2', domain: 'cdn.example.com', path: '/' },
    ]);

    const storageState = parseCookieImport(
      JSON.stringify({
        cookies: [
          {
            name: 'auth',
            value: 'ok',
            domain: '.example.com',
            path: '/',
            expires: 1.9e9,
            httpOnly: true,
          },
        ],
        origins: [{ origin: 'https://example.com', localStorage: [{ name: 'k', value: 'v' }] }],
      }),
    );
    expect(storageState.cookies).toEqual([
      {
        name: 'auth',
        value: 'ok',
        domain: '.example.com',
        path: '/',
        httpOnly: true,
        expires: 1900000000,
      },
    ]);
  });

  it('deduplicates cookies by name/domain/path with later entries winning', () => {
    const merged = mergeCookies(
      [{ name: 'sid', value: 'old', domain: '.example.com', path: '/' }],
      [
        { name: 'sid', value: 'new', domain: 'example.com', path: '/' },
        { name: 'other', value: 'x', domain: 'example.com', path: '/a' },
      ],
    );
    expect(merged).toEqual([
      { name: 'sid', value: 'new', domain: 'example.com', path: '/' },
      { name: 'other', value: 'x', domain: 'example.com', path: '/a' },
    ]);
  });

  it('counts skipped invalid entries and rejects unusable files', () => {
    const parsed = parseCookieImport(
      JSON.stringify({
        cookies: [
          { name: 'ok', value: '1', domain: 'example.com' },
          { name: '', value: '1', domain: 'example.com' },
          { name: 'nodomain', value: '1' },
          { name: 'nonstring', value: 5, domain: 'example.com' },
        ],
      }),
    );
    expect(parsed.cookies).toHaveLength(1);
    expect(parsed.skipped).toBe(3);

    expect(() => parseCookieImport('')).toThrow('Cookie 文件为空。');
    expect(() => parseCookieImport('not-json')).toThrow('Cookie 文件不是有效的 JSON。');
    expect(() => parseCookieImport('{"cookies":[]}')).toThrow('没有可识别的 Cookie');
    expect(() => parseCookieImport('[{"name":"x"}]')).toThrow('没有可识别的 Cookie');
  });

  it('ignores non-http pageUrl and merges observed host headers', () => {
    const parsed = parseCookieImport(
      JSON.stringify({
        pageUrl: 'javascript:alert(1)',
        cookies: [{ name: 'a', value: '1', domain: 'example.com' }],
      }),
    );
    expect(parsed.pageUrl).toBeUndefined();

    const merged = mergeHostHeaders(
      { 'Player.Example.com': { Referer: 'https://a/' }, 'cdn.example.com': { A: '1', B: '2' } },
      { 'player.example.com': { Referer: 'https://b/', B: '3' }, 'cdn.example.com': { B: '9' } },
    );
    expect(merged).toEqual({
      'player.example.com': { Referer: 'https://b/', B: '3' },
      'cdn.example.com': { A: '1', B: '9' },
    });
  });

  it('maps cookies to Electron and CDP set-cookie shapes', () => {
    const cookie: CookieRecord = {
      name: 'sid',
      value: 'v',
      domain: '.example.com',
      path: '/hls',
      secure: true,
      httpOnly: true,
      expires: 1900000000,
    };
    expect(toElectronCookie(cookie)).toEqual({
      url: 'https://example.com/hls',
      name: 'sid',
      value: 'v',
      domain: '.example.com',
      path: '/hls',
      secure: true,
      httpOnly: true,
      expirationDate: 1900000000,
    });
    expect(toCdpCookieParam(cookie)).toEqual({
      name: 'sid',
      value: 'v',
      url: 'https://example.com/hls',
      domain: '.example.com',
      path: '/hls',
      secure: true,
      httpOnly: true,
      expires: 1900000000,
    });
    const sessionCookie = toElectronCookie({ name: 's', value: '', domain: 'example.com' });
    expect(sessionCookie.url).toBe('http://example.com/');
    expect(sessionCookie.path).toBe('/');
    expect(sessionCookie.expirationDate).toBeUndefined();
  });

  it('serializes and parses Netscape cookies.txt including HttpOnly and session cookies', () => {
    const text = serializeNetscapeCookies([
      {
        name: 'sid',
        value: 'abc=123',
        domain: '.example.com',
        path: '/',
        secure: true,
        httpOnly: true,
        expires: 1900000000,
      },
      { name: 'tmp', value: '1', domain: 'cdn.example.com', path: '/hls', secure: false },
    ]);
    expect(text.split('\n')[0]).toBe('# Netscape HTTP Cookie File');
    expect(text).toContain('#HttpOnly_.example.com\tTRUE\t/\tTRUE\t1900000000\tsid\tabc=123');
    expect(text).toContain('cdn.example.com\tFALSE\t/hls\tFALSE\t0\ttmp\t1');

    const parsed = parseCookieImport(text);
    expect(parsed.skipped).toBe(0);
    expect(parsed.cookies).toHaveLength(2);
    expect(parsed.cookies[0]).toMatchObject({
      name: 'sid',
      value: 'abc=123',
      domain: '.example.com',
      secure: true,
      httpOnly: true,
      expires: 1900000000,
    });
    expect(parsed.cookies[1]).toEqual({
      name: 'tmp',
      value: '1',
      domain: 'cdn.example.com',
      path: '/hls',
    });
  });

  it('exports Netscape format through serializeCookies and rejects empty input', () => {
    const text = serializeCookies({
      cookies: [{ name: 'a', value: 'b', domain: 'example.com' }],
      format: 'netscape',
    });
    expect(text).toContain('example.com\tFALSE\t/\tFALSE\t0\ta\tb');
    expect(() => parseCookieImport('   ')).toThrow('Cookie 文件为空');
    expect(() => parseCookieImport('# Netscape HTTP Cookie File\n')).toThrow('没有可识别的 Cookie');
    const parsed = parseCookieImport(
      '# Netscape HTTP Cookie File\n# comment\nbad-line\nexample.com\tFALSE\t/\tFALSE\t0\tn\tv\n',
    );
    expect(parsed.cookies).toHaveLength(1);
    expect(parsed.skipped).toBe(1);
  });
});
