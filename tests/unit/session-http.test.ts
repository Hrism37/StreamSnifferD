import { describe, expect, it } from 'vitest';
import {
  CdpInPageTransport,
  ElectronSessionTransport,
  NotObservedError,
  ObservedBodyTransport,
  SessionHttpChain,
  buildInPageFetchExpression,
  createSessionHttp,
  observedBodyKey,
  rangeHeaderValue,
  singleChunkBody,
} from '../../src/main/session/SessionHttp';
import { HeaderScope } from '../../src/main/session/HeaderScope';
import {
  TransportError,
  readResponseBuffer,
  type HttpResponse,
  type SessionTransport,
} from '../../src/main/session/SessionTransport';

function response(status: number, body: Buffer | string, url = 'https://cdn.example.com/r', headers: Record<string, string> = {}): HttpResponse {
  return {
    status,
    headers: new Headers(headers),
    url,
    body: singleChunkBody(typeof body === 'string' ? Buffer.from(body) : body),
  };
}

class StubTransport implements SessionTransport {
  readonly kind = 'node' as const;
  calls: { url: string; options?: unknown }[] = [];
  constructor(private readonly handler: (url: string, options?: unknown) => HttpResponse | Promise<HttpResponse>) {}
  async request(url: string, options?: unknown): Promise<HttpResponse> {
    this.calls.push({ url, options });
    return this.handler(url, options);
  }
}

describe('range helpers', () => {
  it('formats range header values', () => {
    expect(rangeHeaderValue({ start: 0, end: 99 })).toBe('bytes=0-99');
    expect(rangeHeaderValue({ start: 100 })).toBe('bytes=100-');
  });

  it('normalizes observed body keys', () => {
    expect(observedBodyKey('https://a.test/x.ts')).toBe('https://a.test/x.ts');
    expect(observedBodyKey('https://a.test/x.ts', ' Bytes=0-99 ')).toBe('https://a.test/x.ts\nrange:bytes=0-99');
  });
});

describe('ObservedBodyTransport', () => {
  it('replays full bodies, slices ranges and prefers exact range entries', async () => {
    const full = Buffer.from('0123456789');
    const ranged = Buffer.from('abcdef');
    const bodies = new Map<string, Buffer>([
      ['https://cdn.test/a.ts', full],
      [observedBodyKey('https://cdn.test/a.ts', 'bytes=2-5'), ranged],
    ]);
    const transport = new ObservedBodyTransport(bodies);
    expect(await readResponseBuffer(await transport.request('https://cdn.test/a.ts'))).toEqual(full);
    expect(
      await readResponseBuffer(await transport.request('https://cdn.test/a.ts', { range: { start: 2, end: 5 } })),
    ).toEqual(ranged);
    expect(
      await readResponseBuffer(await transport.request('https://cdn.test/a.ts', { range: { start: 4 } })),
    ).toEqual(Buffer.from('456789'));
    expect(await readResponseBuffer(await transport.request('https://cdn.test/a.ts', { headers: { Range: 'bytes=0-1' } }))).toEqual(Buffer.from('01'));
  });

  it('throws NotObservedError on misses and supports case-insensitive range headers', async () => {
    const bodies = new Map<string, Buffer>([[observedBodyKey('https://cdn.test/a.ts', 'bytes=0-1'), Buffer.from('01')]]);
    const transport = new ObservedBodyTransport(bodies);
    await expect(transport.request('https://cdn.test/missing.ts')).rejects.toBeInstanceOf(NotObservedError);
    expect(
      await readResponseBuffer(await transport.request('https://cdn.test/a.ts', { headers: { range: 'bytes=0-1' } })),
    ).toEqual(Buffer.from('01'));
  });

  it('rejects bodies above maxBytes with a size TransportError', async () => {
    const transport = new ObservedBodyTransport(new Map([['https://cdn.test/a.ts', Buffer.alloc(10, 1)]]));
    await expect(transport.request('https://cdn.test/a.ts', { maxBytes: 5 })).rejects.toMatchObject({
      reason: 'size',
    });
  });

  it('rejects out-of-range slices', async () => {
    const transport = new ObservedBodyTransport(new Map([['https://cdn.test/a.ts', Buffer.from('0123')]]));
    await expect(transport.request('https://cdn.test/a.ts', { range: { start: 10 } })).rejects.toBeInstanceOf(
      TransportError,
    );
    await expect(transport.request('https://cdn.test/a.ts', { range: { start: 3, end: 1 } })).rejects.toBeInstanceOf(
      TransportError,
    );
  });
});

describe('ElectronSessionTransport', () => {
  const scope = new HeaderScope({
    session: {
      source: 'embedded',
      pageUrl: 'https://www.example.com/watch',
      userAgent: 'TestAgent/1.0',
      hostHeaders: {
        'cdn.example.com': { authorization: 'Bearer token', cookie: 'leak=1' },
      },
    },
  });

  it('passes scoped headers, merges option headers and adds Range', async () => {
    const calls: { url: string; headers: Record<string, string>; signal?: AbortSignal }[] = [];
    const transport = new ElectronSessionTransport(async (request) => {
      calls.push({ url: request.url, headers: request.headers, ...(request.signal ? { signal: request.signal } : {}) });
      return new Response('hello', { status: 200, headers: { 'content-type': 'text/plain' } });
    }, scope);

    const res = await transport.request('https://cdn.example.com/a.ts', {
      headers: { 'x-extra': '1' },
      range: { start: 0, end: 10 },
    });
    expect(calls[0]?.headers.authorization).toBe('Bearer token');
    expect(calls[0]?.headers.cookie).toBeUndefined();
    expect(calls[0]?.headers['x-extra']).toBe('1');
    expect(calls[0]?.headers.Range).toBe('bytes=0-10');
    expect(calls[0]?.headers['User-Agent']).toBe('TestAgent/1.0');
    expect(await readResponseBuffer(res)).toEqual(Buffer.from('hello'));
  });

  it('maps abort, timeout and network failures', async () => {
    const controller = new AbortController();
    const canceled = new ElectronSessionTransport(async (request) => {
      await new Promise<void>((_, reject) => {
        request.signal?.addEventListener('abort', () => reject(new Error('aborted')));
      });
      return new Response('x');
    }, scope);
    controller.abort();
    await expect(canceled.request('https://cdn.example.com/a.ts', { signal: controller.signal })).rejects.toMatchObject({
      reason: 'canceled',
    });

    const never = new ElectronSessionTransport(
      async (request) =>
        new Promise<Response>((_, reject) => {
          request.signal?.addEventListener('abort', () => reject(new Error('aborted')));
        }),
      scope,
    );
    await expect(never.request('https://cdn.example.com/a.ts', { timeoutMs: 5 })).rejects.toMatchObject({
      reason: 'timeout',
    });

    const failing = new ElectronSessionTransport(async () => {
      throw new Error('boom');
    }, scope);
    await expect(failing.request('https://cdn.example.com/a.ts')).rejects.toMatchObject({ reason: 'network' });
  });

  it('enforces maxBytes while streaming the response', async () => {
    const transport = new ElectronSessionTransport(
      async () => new Response('0123456789', { status: 200 }),
      scope,
    );
    const res = await transport.request('https://cdn.example.com/a.ts', { maxBytes: 4 });
    await expect(readResponseBuffer(res)).rejects.toMatchObject({ reason: 'size' });
  });
});

describe('CdpInPageTransport and expression builder', () => {
  it('decodes base64 responses and reports errors', async () => {
    const inPage = {
      fetch: async (url: string, headers: Record<string, string>) => ({
        status: 200,
        headers: { 'x-test': '1' },
        bodyBase64: Buffer.from(`body:${url}:${JSON.stringify(headers)}`).toString('base64'),
      }),
    };
    const transport = new CdpInPageTransport(inPage);
    const res = await transport.request('https://cdn.example.com/a.ts', { headers: { a: 'b' }, range: { start: 1, end: 2 } });
    expect(res.status).toBe(200);
    expect(res.headers.get('x-test')).toBe('1');
    expect((await readResponseBuffer(res)).toString()).toBe(
      'body:https://cdn.example.com/a.ts:{"a":"b","Range":"bytes=1-2"}',
    );
  });

  it('maps error results, thrown errors and oversized bodies', async () => {
    const failing = new CdpInPageTransport({
      fetch: async () => ({ status: 0, bodyBase64: '', error: 'blocked' }),
    });
    await expect(failing.request('https://cdn.example.com/a.ts')).rejects.toMatchObject({ reason: 'network' });

    const throwing = new CdpInPageTransport({
      fetch: async () => {
        throw new Error('语法错误');
      },
    });
    await expect(throwing.request('https://cdn.example.com/a.ts')).rejects.toMatchObject({ reason: 'network' });

    const big = new CdpInPageTransport({
      fetch: async () => ({ status: 200, bodyBase64: Buffer.alloc(20).toString('base64') }),
    }, 10);
    await expect(big.request('https://cdn.example.com/a.ts')).rejects.toMatchObject({ reason: 'size' });
  });

  it('builds a self-contained in-page fetch expression', () => {
    const expr = buildInPageFetchExpression('https://a.test/x', { A: '1' }, 123);
    expect(expr).toContain("fetch(\"https://a.test/x\"");
    expect(expr).toContain("headers: {\"A\":\"1\"}");
    expect(expr).toContain('buf.byteLength > 123');
    expect(expr).toContain("error: 'too-large'");
  });
});

describe('SessionHttpChain', () => {
  it('falls back on NotObservedError, network errors and 401/403/407', async () => {
    const first = new StubTransport(() => {
      throw new NotObservedError('x');
    });
    const second = new StubTransport(() => {
      throw new TransportError('timeout', 'timeout');
    });
    const third = new StubTransport(() => response(403, 'no'));
    const fourth = new StubTransport(() => response(200, 'ok'));
    const chain = createSessionHttp([first, second, third, fourth]);
    expect(chain.kind).toBe('node');
    const res = await chain.request('https://cdn.test/a');
    expect(res.status).toBe(200);
    expect(fourth.calls).toHaveLength(1);
  });

  it('returns the last 401/403/407 response instead of throwing', async () => {
    const chain = new SessionHttpChain([
      new StubTransport(() => response(401, 'first')),
      new StubTransport(() => response(403, 'last')),
    ]);
    expect((await chain.request('https://cdn.test/a')).status).toBe(403);
  });

  it('rethrows cancellation immediately and throws the last error', async () => {
    const canceled = new StubTransport(() => {
      throw new TransportError('canceled', 'canceled');
    });
    const second = new StubTransport(() => response(200, 'never'));
    await expect(new SessionHttpChain([canceled, second]).request('https://cdn.test/a')).rejects.toMatchObject({
      reason: 'canceled',
    });
    expect(second.calls).toHaveLength(0);

    const e1 = new StubTransport(() => {
      throw new TransportError('network', 'e1');
    });
    const e2 = new StubTransport(() => {
      throw new TransportError('size', 'e2');
    });
    await expect(new SessionHttpChain([e1, e2]).request('https://cdn.test/a')).rejects.toMatchObject({
      message: 'e2',
    });
  });

  it('returns non-auth responses without trying further transports and rejects empty chains', async () => {
    const first = new StubTransport(() => response(200, 'ok'));
    const second = new StubTransport(() => response(200, 'later'));
    expect((await new SessionHttpChain([first, second]).request('https://cdn.test/a')).status).toBe(200);
    expect(second.calls).toHaveLength(0);
    await expect(new SessionHttpChain([]).request('https://cdn.test/a')).rejects.toBeInstanceOf(TransportError);
  });

  it('aborts before starting when the signal is already aborted', async () => {
    const controller = new AbortController();
    controller.abort();
    const stub = new StubTransport(() => response(200, 'ok'));
    await expect(
      new SessionHttpChain([stub]).request('https://cdn.test/a', { signal: controller.signal }),
    ).rejects.toMatchObject({ reason: 'canceled' });
    expect(stub.calls).toHaveLength(0);
  });
});
