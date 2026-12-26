import { describe, expect, it } from 'vitest';
import {
  CdpClient,
  attachCdpPage,
  discoverCdpEndpoint,
  type CdpEvent,
  type CdpWebSocketLike,
} from '../../src/main/session/CdpClient';

interface SentMessage {
  id: number;
  method: string;
  params: Record<string, unknown>;
  sessionId?: string;
}

class FakeSocket implements CdpWebSocketLike {
  readonly listeners = new Map<string, Array<(event: { data?: unknown }) => void>>();
  readonly sent: SentMessage[] = [];
  closed = false;

  addEventListener(type: string, listener: (event: { data?: unknown }) => void): void {
    const list = this.listeners.get(type) ?? [];
    list.push(listener);
    this.listeners.set(type, list);
  }

  send(data: string): void {
    this.sent.push(JSON.parse(data) as SentMessage);
  }

  close(): void {
    this.closed = true;
    this.emit('close', {});
  }

  emit(type: string, event: { data?: unknown } = {}): void {
    for (const listener of this.listeners.get(type) ?? []) listener(event);
  }

  respond(index: number, payload: Record<string, unknown>): void {
    const request = this.sent[index];
    if (!request) throw new Error(`没有第 ${index} 条已发送消息`);
    this.emit('message', { data: JSON.stringify({ id: request.id, ...payload }) });
  }

  respondByMethod(payload: Record<string, unknown>): void {
    const request = this.sent[this.sent.length - 1];
    if (!request) throw new Error('没有已发送消息');
    this.emit('message', { data: JSON.stringify({ id: request.id, ...payload }) });
  }

  pushEvent(event: CdpEvent): void {
    this.emit('message', { data: JSON.stringify(event) });
  }
}

function createClient(options: { autoReply?: (socket: FakeSocket, message: SentMessage) => void } = {}) {
  let socket: FakeSocket | undefined;
  const clientPromise = CdpClient.connect('ws://127.0.0.1:9222/devtools/page/1', {
    timeoutMs: 200,
    createSocket: (url) => {
      expect(url).toBe('ws://127.0.0.1:9222/devtools/page/1');
      socket = new FakeSocket();
      queueMicrotask(() => socket?.emit('open'));
      if (options.autoReply) {
        const originalSend = socket.send.bind(socket);
        socket.send = (data: string) => {
          originalSend(data);
          const last = socket?.sent[socket.sent.length - 1];
          if (last) options.autoReply?.(socket as FakeSocket, last);
        };
      }
      return socket as FakeSocket;
    },
  });
  return { clientPromise, getSocket: () => socket as FakeSocket };
}

const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

describe('CdpClient', () => {
  it('connects, sends commands with ids, resolves responses and dispatches events', async () => {
    const { clientPromise, getSocket } = createClient();
    const client = await clientPromise;
    expect(client.connected).toBe(true);
    const socket = getSocket();
    const events: CdpEvent[] = [];
    const unsubscribe = client.onEvent((event) => events.push(event));
    const first = client.send('Runtime.evaluate', { expression: '1+1' });
    const second = client.send('Page.getNavigationHistory', {}, 'session-1');
    expect(socket.sent[0]).toMatchObject({ id: 1, method: 'Runtime.evaluate', params: { expression: '1+1' } });
    expect(socket.sent[1]).toMatchObject({ id: 2, method: 'Page.getNavigationHistory', sessionId: 'session-1' });
    socket.respond(0, { result: { value: 2 } });
    expect(await first).toEqual({ value: 2 });
    socket.respond(1, { result: { currentIndex: 0 } });
    expect(await second).toEqual({ currentIndex: 0 });
    socket.pushEvent({ method: 'Network.loadingFinished', params: { requestId: '1' }, sessionId: 'session-1' });
    socket.pushEvent({ method: 'Network.dataReceived' });
    expect(events).toHaveLength(2);
    expect(events[0]).toEqual({ method: 'Network.loadingFinished', params: { requestId: '1' }, sessionId: 'session-1' });
    expect(events[1]).toEqual({ method: 'Network.dataReceived', params: {} });
    unsubscribe();
    socket.pushEvent({ method: 'Ignored' });
    expect(events).toHaveLength(2);
  });

  it('rejects CDP errors with the method name and maps timeouts', async () => {
    const { clientPromise, getSocket } = createClient();
    const client = await clientPromise;
    const failing = client.send('Network.getResponseBody', { requestId: '1' });
    getSocket().respondByMethod({ error: { message: 'No resource' } });
    await expect(failing).rejects.toThrow('CDP Network.getResponseBody 失败：No resource');

    const slow = client.send('Runtime.evaluate', {}, undefined, 5);
    await expect(slow).rejects.toMatchObject({ reason: 'timeout' });
  });

  it('fails when the connection closes, notifies disconnect listeners once and rejects further sends', async () => {
    const { clientPromise, getSocket } = createClient();
    const client = await clientPromise;
    let disconnects = 0;
    client.onDisconnect(() => {
      disconnects += 1;
      throw new Error('listener errors are isolated');
    });
    const pending = client.send('Runtime.evaluate');
    getSocket().close();
    await expect(pending).rejects.toMatchObject({ reason: 'network', message: 'CDP 连接已断开' });
    expect(client.connected).toBe(false);
    expect(disconnects).toBe(1);
    await expect(client.send('Runtime.evaluate')).rejects.toMatchObject({ reason: 'network', message: 'CDP 连接不可用' });
  });

  it('rejects connect on socket error and on timeout', async () => {
    const failing = CdpClient.connect('ws://x', {
      timeoutMs: 50,
      createSocket: () => {
        const socket = new FakeSocket();
        queueMicrotask(() => socket.emit('error'));
        return socket;
      },
    });
    await expect(failing).rejects.toMatchObject({ reason: 'network' });

    const timingOut = CdpClient.connect('ws://x', {
      timeoutMs: 10,
      createSocket: () => new FakeSocket(),
    });
    await expect(timingOut).rejects.toMatchObject({ reason: 'timeout' });
  });

  it('attaches to the first http(s) page target and enables domains with sessionId', async () => {
    const methods: string[] = [];
    const { clientPromise, getSocket } = createClient({
      autoReply: (socket, message) => {
        if (message.method === 'Target.getTargets') {
          queueMicrotask(() =>
            socket.respondByMethod({
              result: {
                targetInfos: [
                  { targetId: 't-blank', type: 'page', url: 'about:blank' },
                  { targetId: 'worker', type: 'other', url: 'https://x.test' },
                  { targetId: 't-page', type: 'page', url: 'https://www.example.com/watch' },
                ],
              },
            }),
          );
        } else if (message.method === 'Target.attachToTarget') {
          queueMicrotask(() => socket.respondByMethod({ result: { sessionId: 'S1' } }));
        } else {
          queueMicrotask(() => socket.respondByMethod({ result: {} }));
        }
        methods.push(message.method);
      },
    });
    const client = await clientPromise;
    const page = await client.attachToPage();
    expect(page).toEqual({ sessionId: 'S1', targetId: 't-page', url: 'https://www.example.com/watch' });
    expect(methods).toEqual(['Target.getTargets', 'Target.attachToTarget', 'Network.enable', 'Page.enable', 'Runtime.enable']);
    const socket = getSocket();
    expect(socket.sent[1]).toMatchObject({ method: 'Target.attachToTarget', params: { targetId: 't-page', flatten: true } });
    expect(socket.sent[2]).toMatchObject({ method: 'Network.enable', sessionId: 'S1' });
    expect(socket.sent[4]).toMatchObject({ method: 'Runtime.enable', sessionId: 'S1' });
  });

  it('errors when no page target or sessionId is available', async () => {
    const noTarget = createClient({
      autoReply: (socket) => queueMicrotask(() => socket.respondByMethod({ result: { targetInfos: [] } })),
    });
    await expect((await noTarget.clientPromise).attachToPage()).rejects.toThrow('未找到可附加的页面目标');

    const noSession = createClient({
      autoReply: (socket, message) => {
        if (message.method === 'Target.getTargets') {
          queueMicrotask(() =>
            socket.respondByMethod({ result: { targetInfos: [{ targetId: 't', type: 'page', url: 'https://a.test' }] } }),
          );
        } else if (message.method === 'Target.attachToTarget') {
          queueMicrotask(() => socket.respondByMethod({ result: {} }));
        }
      },
    });
    await expect((await noSession.clientPromise).attachToPage()).rejects.toThrow('未返回 sessionId');
  });

  it('fetches response bodies and cookies', async () => {
    const { clientPromise, getSocket } = createClient();
    const client = await clientPromise;
    const socket = getSocket();
    const bodyPromise = client.getResponseBody('req-1', 'S1');
    expect(socket.sent[0]).toMatchObject({ method: 'Network.getResponseBody', params: { requestId: 'req-1' }, sessionId: 'S1' });
    socket.respondByMethod({ result: { body: 'aGVsbG8=', base64Encoded: true } });
    expect(await bodyPromise).toEqual({ body: 'aGVsbG8=', base64Encoded: true });

    const missing = client.getResponseBody('req-2');
    socket.respondByMethod({ result: {} });
    await expect(missing).rejects.toThrow('CDP 未返回响应体');

    const cookiesPromise = client.getAllCookies('S1');
    expect(socket.sent[2]).toMatchObject({ method: 'Network.getAllCookies', sessionId: 'S1' });
    socket.respondByMethod({
      result: {
        cookies: [
          { name: 'sid', value: 'v', domain: '.example.com', path: '/', secure: true, httpOnly: true, expires: 123 },
          { name: 'bad', value: 1, domain: 'x' },
          { value: 'oops' },
        ],
      },
    });
    expect(await cookiesPromise).toEqual([
      { name: 'sid', value: 'v', domain: '.example.com', path: '/', secure: true, httpOnly: true, expires: 123 },
    ]);
  });

  it('evaluates expressions and throws on script exceptions', async () => {
    const { clientPromise, getSocket } = createClient();
    const client = await clientPromise;
    const socket = getSocket();
    const ok = client.evaluate('1+1', 'S1');
    expect(socket.sent[0]).toMatchObject({
      method: 'Runtime.evaluate',
      params: { expression: '1+1', awaitPromise: true, returnByValue: true },
      sessionId: 'S1',
    });
    socket.respondByMethod({ result: { result: { value: 2 } } });
    expect(await ok).toBe(2);

    const failing = client.evaluate('boom()', 'S1');
    socket.respondByMethod({
      result: { exceptionDetails: { exception: { description: 'ReferenceError: boom is not defined' } } },
    });
    await expect(failing).rejects.toThrow('页面脚本执行失败：ReferenceError: boom is not defined');

    const textOnly = client.evaluate('x', 'S1');
    socket.respondByMethod({ result: { exceptionDetails: { text: 'Uncaught' } } });
    await expect(textOnly).rejects.toThrow('页面脚本执行失败：Uncaught');
  });

  it('creates in-page fetch wrappers that evaluate expressions and validate results', async () => {
    const { clientPromise, getSocket } = createClient();
    const client = await clientPromise;
    const socket = getSocket();
    const inPage = client.createInPageFetch('S1', 512);

    const ok = inPage.fetch('https://cdn.test/a', { Referer: 'https://x.test/' });
    const firstCall = socket.sent[0];
    expect(firstCall?.method).toBe('Runtime.evaluate');
    expect(String(firstCall?.params.expression)).toContain('https://cdn.test/a');
    expect(String(firstCall?.params.expression)).toContain('buf.byteLength > 512');
    socket.respondByMethod({ result: { result: { value: { status: 200, headers: { a: 'b' }, bodyBase64: 'AQI=' } } } });
    expect(await ok).toEqual({ status: 200, headers: { a: 'b' }, bodyBase64: 'AQI=' });

    const errored = inPage.fetch('https://cdn.test/b', {});
    socket.respondByMethod({ result: { result: { value: { error: 'too-large' } } } });
    await expect(errored).rejects.toThrow('too-large');

    const malformed = inPage.fetch('https://cdn.test/c', {});
    socket.respondByMethod({ result: { result: { value: { status: 200 } } } });
    await expect(malformed).rejects.toThrow('页面内请求结果格式错误');

    const invalid = inPage.fetch('https://cdn.test/d', {});
    socket.respondByMethod({ result: { result: { value: 'nope' } } });
    await expect(invalid).rejects.toThrow('页面内请求未返回有效结果');
  });

  it('closes the socket and rejects pending calls', async () => {
    const { clientPromise, getSocket } = createClient();
    const client = await clientPromise;
    const pending = client.send('Runtime.evaluate');
    client.close();
    expect(getSocket().closed).toBe(true);
    await expect(pending).rejects.toMatchObject({ reason: 'network' });
    expect(client.connected).toBe(false);
  });
});

describe('discoverCdpEndpoint', () => {
  it('rejects invalid ports and non-loopback hosts before fetching', async () => {
    const fetchImpl = (async () => {
      throw new Error('should not be called');
    }) as unknown as typeof fetch;
    await expect(discoverCdpEndpoint(0, undefined, fetchImpl)).rejects.toThrow('CDP 端口非法');
    await expect(discoverCdpEndpoint(70000, undefined, fetchImpl)).rejects.toThrow('CDP 端口非法');
    await expect(discoverCdpEndpoint(9222, '192.168.1.2', fetchImpl)).rejects.toThrow('仅支持连接本机回环地址');
  });

  it('parses the version endpoint and rejects invalid responses', async () => {
    const okFetch = (async (input: RequestInfo | URL) => {
      expect(String(input)).toBe('http://127.0.0.1:9222/json/version');
      return new Response(
        JSON.stringify({ Browser: 'Chrome/131', 'Protocol-Version': '1.3', webSocketDebuggerUrl: 'ws://127.0.0.1:9222/devtools/browser/x' }),
        { status: 200 },
      );
    }) as unknown as typeof fetch;
    expect(await discoverCdpEndpoint(9222, undefined, okFetch)).toEqual({
      browser: 'Chrome/131',
      protocolVersion: '1.3',
      webSocketDebuggerUrl: 'ws://127.0.0.1:9222/devtools/browser/x',
    });

    const httpFail = (async () => new Response('no', { status: 404 })) as unknown as typeof fetch;
    await expect(discoverCdpEndpoint(9222, undefined, httpFail)).rejects.toThrow('返回 HTTP 404');

    const badJson = (async () => new Response('not-json', { status: 200 })) as unknown as typeof fetch;
    await expect(discoverCdpEndpoint(9222, undefined, badJson)).rejects.toThrow('不是有效 JSON');

    const noWs = (async () => new Response(JSON.stringify({}), { status: 200 })) as unknown as typeof fetch;
    await expect(discoverCdpEndpoint(9222, undefined, noWs)).rejects.toThrow('未提供 webSocketDebuggerUrl');

    const network = (async () => {
      throw new Error('ECONNREFUSED');
    }) as unknown as typeof fetch;
    await expect(discoverCdpEndpoint(9222, undefined, network)).rejects.toThrow('无法连接 CDP 调试端口 9222');
  });

  it('attachCdpPage connects, attaches and closes on attach failure', async () => {
    const fetchImpl = (async () =>
      new Response(JSON.stringify({ webSocketDebuggerUrl: 'ws://127.0.0.1:9222/devtools/browser/x' }), { status: 200 })) as unknown as typeof fetch;
    let created: FakeSocket | undefined;
    const page = await attachCdpPage(9222, '127.0.0.1', {
      timeoutMs: 50,
      fetchImpl,
      createSocket: () => {
        const socket = new FakeSocket();
        created = socket;
        queueMicrotask(() => socket.emit('open'));
        const original = socket.send.bind(socket);
        socket.send = (data: string) => {
          original(data);
          const message = socket.sent[socket.sent.length - 1];
          if (!message) return;
          if (message.method === 'Target.getTargets') {
            queueMicrotask(() => socket.respondByMethod({ result: { targetInfos: [{ targetId: 't', type: 'page', url: 'https://a.test/' }] } }));
          } else if (message.method === 'Target.attachToTarget') {
            queueMicrotask(() => socket.respondByMethod({ result: { sessionId: 'S' } }));
          } else {
            queueMicrotask(() => socket.respondByMethod({ result: {} }));
          }
        };
        return socket;
      },
    });
    expect(page).toMatchObject({ sessionId: 'S', targetId: 't', url: 'https://a.test/', wsUrl: 'ws://127.0.0.1:9222/devtools/browser/x' });
    expect(page.client.connected).toBe(true);
    expect(created).toBeDefined();
    page.client.close();

    const failing = attachCdpPage(9222, '127.0.0.1', {
      timeoutMs: 50,
      fetchImpl,
      createSocket: () => {
        const socket = new FakeSocket();
        queueMicrotask(() => socket.emit('open'));
        const original = socket.send.bind(socket);
        socket.send = (data: string) => {
          original(data);
          const message = socket.sent[socket.sent.length - 1];
          if (message?.method === 'Target.getTargets') {
            queueMicrotask(() => socket.respondByMethod({ result: { targetInfos: [] } }));
          }
        };
        return socket;
      },
    });
    await expect(failing).rejects.toThrow('未找到可附加的页面目标');
    await tick();
  });
});
