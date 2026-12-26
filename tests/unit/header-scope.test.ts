import { describe, expect, it } from 'vitest';
import {
  HeaderScope,
  cookieHeaderFor,
  type CookieRecord,
} from '../../src/main/session/HeaderScope';
import { headersForSessionUrl } from '../../src/main/session/NodeTransport';
import type { SessionContext } from '../../src/shared/types';

const SESSION: SessionContext = {
  source: 'embedded',
  pageUrl: 'https://www.example.com/watch/demo',
  userAgent: 'TestAgent/1.0',
  hostHeaders: {
    'cdn.example.com': {
      authorization: 'Bearer cdn-token',
      'x-client-data': 'abc',
      cookie: 'should-not-leak=1',
      referer: 'https://cdn.example.com/player',
    },
    'example.com': {
      'x-root': 'root',
    },
  },
};

const NOW = 1_800_000_000_000;

function cookie(partial: Partial<CookieRecord> & Pick<CookieRecord, 'name' | 'value' | 'domain'>): CookieRecord {
  return partial;
}

describe('cookieHeaderFor', () => {
  it('matches exact domains, subdomains and dot-prefixed domains', () => {
    const cookies = [
      cookie({ name: 'a', value: '1', domain: 'example.com' }),
      cookie({ name: 'b', value: '2', domain: '.example.com', path: '/' }),
      cookie({ name: 'c', value: '3', domain: 'other.com' }),
    ];
    expect(cookieHeaderFor(cookies, 'https://example.com/x', NOW)).toBe('a=1; b=2');
    expect(cookieHeaderFor(cookies, 'https://cdn.example.com/deep/x', NOW)).toBe('a=1; b=2');
    expect(cookieHeaderFor(cookies, 'https://notexample.com/x', NOW)).toBeUndefined();
  });

  it('honors path prefix, secure flag and expiry', () => {
    const cookies = [
      cookie({ name: 'root', value: 'r', domain: 'example.com', path: '/' }),
      cookie({ name: 'deep', value: 'd', domain: 'example.com', path: '/media' }),
      cookie({ name: 'secure', value: 's', domain: 'example.com', secure: true }),
      cookie({ name: 'expired', value: 'e', domain: 'example.com', expires: NOW / 1000 - 10 }),
      cookie({ name: 'alive', value: 'v', domain: 'example.com', expires: NOW / 1000 + 10 }),
    ];
    expect(cookieHeaderFor(cookies, 'https://example.com/media/a.ts', NOW)).toBe('root=r; deep=d; secure=s; alive=v');
    expect(cookieHeaderFor(cookies, 'https://example.com/mediab/a.ts', NOW)).toBe('root=r; secure=s; alive=v');
    expect(cookieHeaderFor(cookies, 'http://example.com/media/a.ts', NOW)).toBe('root=r; deep=d; alive=v');
  });

  it('returns undefined for invalid URLs', () => {
    expect(cookieHeaderFor([cookie({ name: 'a', value: '1', domain: 'example.com' })], 'not a url', NOW)).toBeUndefined();
  });
});

describe('HeaderScope', () => {
  it('replays observed headers only to the same host or its subdomains', () => {
    const scope = new HeaderScope({ session: SESSION });
    const same = scope.headersFor('https://cdn.example.com/video/seg.ts');
    expect(same['User-Agent']).toBe('TestAgent/1.0');
    expect(same.authorization).toBe('Bearer cdn-token');
    expect(same['x-client-data']).toBe('abc');
    expect(same.referer).toBe('https://cdn.example.com/player');
    expect(same.cookie).toBeUndefined();

    const sub = scope.headersFor('https://sub.cdn.example.com/video/seg.ts');
    expect(sub['x-client-data']).toBe('abc');

    const foreign = scope.headersFor('https://cdn.example.org/video/seg.ts');
    expect(foreign.authorization).toBeUndefined();
    expect(foreign['x-client-data']).toBeUndefined();
    expect(foreign['Referer']).toBe('https://www.example.com/watch/demo');
    expect(foreign['User-Agent']).toBe('TestAgent/1.0');
  });

  it('prefers the longest matching header scope host', () => {
    const scope = new HeaderScope({ session: SESSION });
    const headers = scope.headersFor('https://cdn.example.com/a.ts');
    expect(headers['x-root']).toBeUndefined();
    const root = scope.headersFor('https://example.com/a.ts');
    expect(root['x-root']).toBe('root');
    expect(root['Referer']).toBe('https://www.example.com/watch/demo');
  });

  it('never leaks cookies through observed headers and splits cookies per URL', () => {
    const scope = new HeaderScope({
      session: SESSION,
      cookies: [cookie({ name: 'sid', value: 'secret', domain: 'example.com', path: '/' })],
      now: () => NOW,
    });
    const plain = scope.headersFor('https://cdn.example.com/a.ts');
    expect(plain.cookie).toBeUndefined();
    expect(scope.cookieFor('https://cdn.example.com/a.ts')).toBe('sid=secret');
    expect(scope.cookieFor('https://other.com/a.ts')).toBeUndefined();
    const withCookie = scope.headersWithCookie('https://cdn.example.com/a.ts');
    expect(withCookie.Cookie).toBe('sid=secret');
    expect(withCookie.authorization).toBe('Bearer cdn-token');
  });

  it('adds Origin from the page URL only when the request shares the page host', () => {
    const session: SessionContext = {
      source: 'embedded',
      pageUrl: 'https://www.example.com/watch',
      userAgent: 'TestAgent/1.0',
      hostHeaders: { 'www.example.com': { 'x-observed': '1' } },
    };
    const scope = new HeaderScope({ session });
    expect(scope.headersFor('https://www.example.com/video.m3u8').Origin).toBe('https://www.example.com');
    expect(scope.headersFor('https://cdn.example.com/video.m3u8').Origin).toBeUndefined();
  });

  it('lists header scopes and returns scoped host headers without Cookie', () => {
    const scope = new HeaderScope({ session: SESSION });
    expect(scope.hosts().sort()).toEqual(['cdn.example.com', 'example.com']);
    const hostHeaders = scope.hostHeadersFor('https://cdn.example.com/a.ts');
    expect(hostHeaders.authorization).toBe('Bearer cdn-token');
    expect(hostHeaders.cookie).toBeUndefined();
    expect(scope.hostHeadersFor('https://unknown.example.net/a.ts')).toEqual({});
  });

  it('headersForSessionUrl matches HeaderScope output', () => {
    expect(headersForSessionUrl(SESSION, 'https://cdn.example.com/a.ts')).toEqual(
      new HeaderScope({ session: SESSION }).headersFor('https://cdn.example.com/a.ts'),
    );
  });
});
