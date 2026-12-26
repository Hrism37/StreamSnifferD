#!/usr/bin/env node
// StreamSnifferD 本地测试站（仅绑定 127.0.0.1；完全离线，使用生成的 fixtures）。
import express from 'express';
import { createRequire } from 'node:module';
import { existsSync, readFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const HLS_JS_PATH = require.resolve('hls.js/dist/hls.min.js');

export function createStationApp({ fixturesDir = join(here, 'fixtures'), slowMs = Number(process.env.STATION_SLOW_MS ?? 80) } = {}) {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json());
  app.use(express.urlencoded({ extended: false }));

  // 反射 Origin 的 CORS（带凭据），用于桥接/播放页测试
  app.use((req, res, next) => {
    const origin = req.headers.origin;
    if (origin) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Credentials', 'true');
      res.setHeader('Access-Control-Allow-Headers', 'Range, Content-Type');
      res.setHeader('Access-Control-Expose-Headers', 'Content-Range, Content-Length, ETag');
      if (req.method === 'OPTIONS') {
        res.status(204).end();
        return;
      }
    }
    next();
  });

  const stats = [];
  let flakyHits = 0;
  app.use((req, res, next) => {
    if (req.path.startsWith('/hls/') || req.path.startsWith('/keys/')) {
      stats.push({ path: req.path, range: req.headers.range ?? null, at: Date.now() });
    }
    next();
  });

  const keyFile = (name) => readFileSync(join(fixturesDir, 'keys', name));
  const sendKey = (res, name) => {
    res.type('application/octet-stream').send(keyFile(name));
  };
  const hasCookie = (req) => /(?:^|;\s*)session=ok(?:;|$)/.test(req.headers.cookie ?? '');
  const hasReferer = (req) => {
    try {
      return new URL(req.headers.referer ?? '').pathname.startsWith('/player');
    } catch {
      return false;
    }
  };

  app.get('/health', (req, res) => res.json({ ok: true }));

  app.post('/login', (req, res) => {
    const { username, password } = req.body ?? {};
    if (username === 'demo' && password === 'demo') {
      res.setHeader('Set-Cookie', 'session=ok; Path=/; HttpOnly; SameSite=Lax');
      res.json({ ok: true });
    } else {
      res.status(401).json({ ok: false, error: 'invalid credentials' });
    }
  });
  app.post('/logout', (req, res) => {
    res.setHeader('Set-Cookie', 'session=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax');
    res.json({ ok: true });
  });

  // ---- 密钥路由 ----
  app.get('/keys/public', (req, res) => sendKey(res, 'public.key'));
  app.get('/keys/base64', (req, res) => res.type('text/plain').send(keyFile('public.key').toString('base64') + '\n'));
  app.get('/keys/hex', (req, res) => res.type('text/plain').send(keyFile('public.key').toString('hex') + '\n'));
  app.get('/keys/cookie', (req, res) => {
    if (!hasCookie(req)) {
      res.status(401).json({ ok: false, error: 'login required' });
      return;
    }
    sendKey(res, 'public.key');
  });
  app.get('/keys/referer', (req, res) => {
    if (!hasReferer(req)) {
      res.status(403).json({ ok: false, error: 'referer required' });
      return;
    }
    sendKey(res, 'public.key');
  });
  app.get('/keys/rotation/1', (req, res) => sendKey(res, 'rotation1.key'));
  app.get('/keys/rotation/2', (req, res) => sendKey(res, 'rotation2.key'));
  app.get('/keys/bad-length', (req, res) => res.type('application/octet-stream').send(keyFile('public.key').subarray(0, 15)));
  app.get('/keys/drm-info', (req, res) => res.status(403).json({ ok: false, error: 'license unavailable (test fixture)' }));

  // ---- HLS 路由 ----
  // enc 系列 case 复用 fixtures/enc 的播放列表与分片，仅替换密钥 URI
  const encBased = {
    public: '/keys/public',
    base64: '/keys/base64',
    hex: '/keys/hex',
    cookie: '/keys/cookie',
    referer: '/keys/referer',
    'bad-length': '/keys/bad-length',
    slow: '/keys/public',
    flaky: '/keys/public',
  };
  const staticDirs = {
    plain: 'plain',
    rotation: 'rotation',
    iv: 'iv',
    fmp4: 'fmp4',
    byrange: 'byrange',
    master: 'master',
    live: 'live',
    v480: 'v480',
    v720: 'v720',
    audio: 'audio',
    subs: 'subs',
  };
  // 需要鉴权的分片 case
  const segmentAuth = {
    cookie: (req) => hasCookie(req),
    referer: (req) => hasReferer(req),
  };

  const m3u8Type = 'application/vnd.apple.mpegurl';

  app.get('/hls/:case/index.m3u8', (req, res) => {
    const caseName = String(req.params.case);
    if (Object.hasOwn(encBased, caseName)) {
      const text = readFileSync(join(fixturesDir, 'enc', 'index.m3u8'), 'utf8').replaceAll('/keys/public', encBased[caseName]);
      res.type(m3u8Type).send(text);
      return;
    }
    const dir = staticDirs[caseName];
    if (!dir) {
      res.status(404).json({ ok: false, error: 'unknown case' });
      return;
    }
    const file = join(fixturesDir, dir, 'index.m3u8');
    if (!existsSync(file)) {
      res.status(404).json({ ok: false, error: 'fixture missing; run generate-fixtures' });
      return;
    }
    res.type(m3u8Type).sendFile(file);
  });

  app.get('/hls/:case/:file', (req, res) => {
    const caseName = String(req.params.case);
    const file = String(req.params.file);
    if (basename(file) !== file) {
      res.status(400).end();
      return;
    }
    const auth = segmentAuth[caseName];
    if (auth && !auth(req)) {
      res.status(403).json({ ok: false, error: 'forbidden' });
      return;
    }
    if (caseName === 'flaky' && file === 'seg000.ts') {
      flakyHits += 1;
      if (flakyHits === 1) {
        res.status(500).end('simulated failure');
        return;
      }
      if (flakyHits === 2) {
        res.status(429).end('simulated rate limit');
        return;
      }
    }
    const dir = Object.hasOwn(encBased, caseName) ? 'enc' : staticDirs[caseName];
    if (!dir) {
      res.status(404).json({ ok: false, error: 'unknown case' });
      return;
    }
    const path = join(fixturesDir, dir, file);
    if (!existsSync(path)) {
      res.status(404).end();
      return;
    }
    const respond = () => res.sendFile(path);
    if (caseName === 'slow' && slowMs > 0) {
      setTimeout(respond, slowMs);
    } else {
      respond();
    }
  });

  app.get('/master/master.m3u8', (req, res) => {
    const file = join(fixturesDir, 'master', 'index.m3u8');
    if (!existsSync(file)) {
      res.status(404).end();
      return;
    }
    res.type(m3u8Type).sendFile(file);
  });

  app.get('/drm/sample-aes.m3u8', (req, res) => {
    res.type(m3u8Type).sendFile(join(fixturesDir, 'drm', 'sample-aes.m3u8'));
  });
  app.get('/drm/mpd', (req, res) => {
    res.type('application/dash+xml').sendFile(join(fixturesDir, 'drm', 'mpd'));
  });

  // ---- 页面与脚本 ----
  app.get('/hls.js', (req, res) => res.sendFile(HLS_JS_PATH));
  app.get('/', (req, res) => res.sendFile(join(here, 'public', 'index.html')));
  app.get('/index.html', (req, res) => res.sendFile(join(here, 'public', 'index.html')));
  app.get('/player', (req, res) => res.sendFile(join(here, 'public', 'player.html')));
  app.get('/player.html', (req, res) => res.sendFile(join(here, 'public', 'player.html')));
  app.get('/login.html', (req, res) => res.sendFile(join(here, 'public', 'login.html')));

  // ---- 测试辅助 ----
  app.get('/__stats', (req, res) => {
    res.json({ ok: true, hits: stats.length, requests: stats, flakyHits });
  });
  app.post('/__reset', (req, res) => {
    stats.length = 0;
    flakyHits = 0;
    res.json({ ok: true });
  });

  app.use((req, res) => res.status(404).json({ ok: false, error: 'not found' }));

  return app;
}

export function startStation({ port = 8686, host = '127.0.0.1', ...options } = {}) {
  return new Promise((resolve, reject) => {
    const app = createStationApp(options);
    const server = app.listen(port, host, () => {
      const address = server.address();
      const actualPort = typeof address === 'object' && address ? address.port : port;
      resolve({ server, app, url: `http://${host}:${actualPort}` });
    });
    server.on('error', reject);
  });
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  const port = Number(process.env.PORT ?? 8686);
  startStation({ port })
    .then(({ url }) => {
      console.log(`test station listening on ${url}`);
    })
    .catch((error) => {
      console.error(error);
      process.exit(1);
    });
}
