import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { KeyManager } from '../../src/main/keys/KeyManager';
import { NodeTransport } from '../../src/main/session/NodeTransport';
import type { Segment } from '../../src/shared/types';
import type { AppError } from '../../src/shared/errors';

const KEY = Buffer.from('0123456789abcdef');
const OTHER_KEY = Buffer.from('fedcba9876543210');

beforeAll(async () => {
  // nothing; server created per test suite below
});

describe('KeyManager', () => {
  let server: Server;
  let base: string;
  let hits = 0;

  beforeAll(async () => {
    server = createServer((req: IncomingMessage, res: ServerResponse) => {
      hits += 1;
      const url = new URL(req.url ?? '/', 'http://localhost');
      const path = url.pathname;
      if (path === '/key.bin') {
        res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
        res.end(KEY);
      } else if (path === '/key.hex') {
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        res.end(KEY.toString('hex'));
      } else if (path === '/key.b64') {
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        res.end(KEY.toString('base64'));
      } else if (path === '/key-401') {
        res.writeHead(401, { 'Content-Type': 'text/plain' });
        res.end('unauthorized');
      } else if (path === '/key-403') {
        res.writeHead(403, { 'Content-Type': 'text/plain' });
        res.end('forbidden');
      } else if (path === '/key-404') {
        res.writeHead(404, { 'Content-Type': 'text/plain' });
        res.end('not found');
      } else if (path === '/key-15') {
        res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
        res.end(Buffer.alloc(15, 7));
      } else if (path === '/key-garbage') {
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        res.end('hello');
      } else if (path === '/key-slow') {
        // 故意不响应，触发超时
        setTimeout(() => {
          if (!res.destroyed) res.end('late');
        }, 2000).unref();
      } else if (path === '/key-big') {
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        res.end(Buffer.alloc(16 * 1024, 1));
      } else {
        res.writeHead(404);
        res.end();
      }
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (address === null || typeof address === 'string') throw new Error('no port');
    base = `http://127.0.0.1:${address.port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  function makeManager(extra: ConstructorParameters<typeof KeyManager>[0] = {}): KeyManager {
    return new KeyManager({ transport: new NodeTransport(), timeoutMs: 300, ...extra });
  }

  async function expectCode(promise: Promise<unknown>, code: string): Promise<AppError> {
    try {
      await promise;
      throw new Error(`expected ${code} but resolved`);
    } catch (error) {
      expect((error as AppError).code).toBe(code);
      return error as AppError;
    }
  }

  it('uses observed key bodies first without network', async () => {
    const manager = makeManager({ observedBodies: { [`${base}/key.bin`]: Buffer.from(KEY) } });
    const resolved = await manager.resolve({ method: 'AES-128', uri: `${base}/key.bin` });
    expect(resolved.source).toBe('observed');
    expect(resolved.key.equals(KEY)).toBe(true);
    expect(resolved.fingerprint).toMatch(/^[0-9a-f]{16}$/);
  });

  it('refetches raw 16-byte, hex and base64 keys', async () => {
    for (const path of ['/key.bin', '/key.hex', '/key.b64']) {
      const manager = makeManager();
      const resolved = await manager.resolve({ method: 'AES-128', uri: `${base}${path}` });
      expect(resolved.source).toBe('refetch');
      expect(resolved.key.equals(KEY)).toBe(true);
    }
  });

  it('maps HTTP failures to precise error codes', async () => {
    await expectCode(makeManager().resolve({ method: 'AES-128', uri: `${base}/key-401` }), 'KEY_AUTH_REQUIRED');
    await expectCode(makeManager().resolve({ method: 'AES-128', uri: `${base}/key-403` }), 'KEY_FORBIDDEN');
    await expectCode(makeManager().resolve({ method: 'AES-128', uri: `${base}/key-404` }), 'KEY_FETCH_FAILED');
    await expectCode(makeManager().resolve({ method: 'AES-128', uri: `${base}/key-slow` }), 'KEY_TIMEOUT');
  });

  it('rejects wrong-length, malformed and oversized key bodies', async () => {
    await expectCode(makeManager().resolve({ method: 'AES-128', uri: `${base}/key-15` }), 'KEY_LENGTH_INVALID');
    await expectCode(makeManager().resolve({ method: 'AES-128', uri: `${base}/key-garbage` }), 'KEY_FORMAT_INVALID');
    await expectCode(makeManager().resolve({ method: 'AES-128', uri: `${base}/key-big` }), 'KEY_FETCH_FAILED');
  });

  it('falls back to bridge then manual keys, and caches successful resolution', async () => {
    const before = hits;
    const bridgeManager = makeManager({
      bridge: async () => Buffer.from(OTHER_KEY.toString('base64'), 'utf8'),
    });
    const bridged = await bridgeManager.resolve({ method: 'AES-128', uri: `${base}/key-403` });
    expect(bridged.source).toBe('bridge');
    expect(bridged.key.equals(OTHER_KEY)).toBe(true);
    await bridgeManager.resolve({ method: 'AES-128', uri: `${base}/key-403` });
    expect(hits - before).toBe(1);

    const manualManager = makeManager({ manualKeys: { '*': OTHER_KEY } });
    const manual = await manualManager.resolve({ method: 'AES-128', uri: `${base}/key-403` });
    expect(manual.source).toBe('manual');
    expect(manual.key.equals(OTHER_KEY)).toBe(true);
  });

  it('reports CORS when bridge fails and no other source works', async () => {
    const manager = makeManager({
      bridge: async () => {
        throw new Error('blocked by CORS');
      },
      allowRefetch: false,
    });
    const error = await expectCode(manager.resolve({ method: 'AES-128', uri: `${base}/key.bin` }), 'KEY_CORS_BLOCKED');
    expect(error.message).toContain('密钥');
  });

  it('refuses DRM-declared segments', async () => {
    const manager = makeManager();
    const segment = {
      index: 0,
      mediaSequence: 0,
      uri: 'https://cdn.example.com/a.ts',
      duration: 2,
      key: { method: 'AES-128', uri: `${base}/key.bin`, declaredDrm: true },
    } satisfies Segment;
    await expectCode(manager.resolveForSegment(segment), 'DRM_DETECTED');
  });

  it('describes key usage without leaking key bytes', async () => {
    const manager = makeManager();
    const uri = `${base}/key.bin`;
    await manager.resolve({ method: 'AES-128', uri });
    const segments: Segment[] = [
      { index: 0, mediaSequence: 0, uri: 'a.ts', duration: 1, key: { method: 'AES-128', uri } },
      { index: 1, mediaSequence: 1, uri: 'b.ts', duration: 1, key: { method: 'AES-128', uri } },
    ];
    const records = manager.describe(segments);
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({ uri, status: 'resolved', source: 'refetch', usedSegments: 2 });
    expect(JSON.stringify(records)).not.toContain(KEY.toString('hex'));
  });
});
