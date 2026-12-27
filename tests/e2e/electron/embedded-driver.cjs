'use strict';

// P2 E2E 驱动：在真实 Electron 主进程中启动 SessionManager，用内置浏览器
// 打开测试站播放器，等待候选解析后用会话传输下载并解密合并，把结果写到
// SNIFF_E2E_RESULT，供 Playwright 用例断言。

const { app } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const repoRoot = path.resolve(__dirname, '../../..');
const station = process.env.SNIFF_E2E_STATION || 'http://127.0.0.1:8686';
const scenario = process.env.SNIFF_E2E_SCENARIO || 'public';
const mode = process.env.SNIFF_E2E_MODE || 'embedded';
const cdpPort = Number(process.env.SNIFF_E2E_CDP_PORT || '0');
const workDir = process.env.SNIFF_E2E_WORKDIR || '';
const resultPath = process.env.SNIFF_E2E_RESULT || '';
const userDataDir = process.env.SNIFF_E2E_USER_DATA || '';

if (userDataDir) {
  fs.mkdirSync(userDataDir, { recursive: true });
  app.setPath('userData', userDataDir);
}
app.disableHardwareAcceleration();

function writeResult(payload) {
  if (!resultPath) return;
  fs.writeFileSync(resultPath, JSON.stringify(payload, null, 2));
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForCandidate(manager, playlistSuffix, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  let lastCandidates = [];
  while (Date.now() < deadline) {
    const candidates = manager.listCandidates();
    lastCandidates = candidates.map((c) => ({ id: c.id, url: c.url, status: c.status }));
    const hit = candidates.find((c) => c.url.endsWith(playlistSuffix));
    if (hit && hit.status === 'parsed') return hit;
    if (hit && (hit.status === 'unsupported' || hit.status === 'error')) {
      throw new Error(
        `候选状态异常：${hit.status}${hit.error ? ` ${hit.error.message}` : ''}（${hit.url}）`,
      );
    }
    await sleep(250);
  }
  throw new Error(`等待候选超时（${playlistSuffix}）；当前候选：${JSON.stringify(lastCandidates)}`);
}

async function loginInEmbedded(manager) {
  const view = manager.browser && manager.browser.view;
  if (!view || view.webContents.isDestroyed()) throw new Error('内置浏览器视图不可用');
  const result = await view.webContents.executeJavaScript(`(async () => {
    const form = document.getElementById('loginForm');
    if (!form) return 'no-form';
    for (const input of form.querySelectorAll('input')) {
      if (input.name === 'username') input.value = 'demo';
      if (input.name === 'password') input.value = 'demo';
    }
    form.requestSubmit();
    const statusEl = document.getElementById('status');
    for (let i = 0; i < 100; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      const text = statusEl ? statusEl.textContent || '' : '';
      if (text.includes('登录成功') || text.includes('失败')) return text;
    }
    return statusEl ? statusEl.textContent || '' : '';
  })()`);
  if (typeof result !== 'string' || !result.includes('登录成功')) {
    throw new Error(`内置浏览器登录失败：${String(result)}`);
  }
}

async function run() {
  if (!workDir || !resultPath) throw new Error('缺少 SNIFF_E2E_WORKDIR / SNIFF_E2E_RESULT 环境变量');
  const managerModulePath = path.join(repoRoot, 'dist-node', 'main', 'session', 'SessionManager.js');
  const { SessionManager } = require(managerModulePath);
  const toolbarUrl = `${pathToFileURL(path.join(repoRoot, 'dist', 'renderer', 'index.html')).href}?view=browser`;
  const manager = new SessionManager({
    preloadPath: path.join(repoRoot, 'dist-node', 'preload', 'index.js'),
    toolbarUrl,
  });
  global.__sniffE2E = { manager, scenario };

  if (mode === 'cdp') {
    console.log(`[driver] 附加外部浏览器 CDP 端口 ${cdpPort}（场景 ${scenario}）`);
    const attach = await manager.attachCdp({ port: cdpPort, browser: 'chrome' });
    if (!attach.ok) throw new Error(`attachCdp 失败：${attach.error}`);
    console.log('[driver] CDP 已附加，开始导航到测试站');
    const active = manager.cdp;
    if (!active) throw new Error('CDP 会话未建立');
    const { client, sessionId } = active;
    if (scenario === 'cookie') {
      await client.send('Page.navigate', { url: `${station}/login.html` }, sessionId);
      const deadline = Date.now() + 15_000;
      let formReady = false;
      while (Date.now() < deadline) {
        try {
          formReady = (await client.evaluate("Boolean(document.getElementById('loginForm'))", sessionId)) === true;
        } catch {
          formReady = false;
        }
        if (formReady) break;
        await sleep(150);
      }
      if (!formReady) throw new Error('CDP 登录页未加载完成');
      const status = await client.evaluate(
        `(async () => {
          const r = await fetch('/login', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            credentials: 'include',
            body: JSON.stringify({ username: 'demo', password: 'demo' }),
          });
          return r.status;
        })()`,
        sessionId,
      );
      if (Number(status) !== 200) throw new Error(`CDP 登录失败：HTTP ${String(status)}`);
    }
    await client.send('Page.navigate', { url: `${station}/player?case=${scenario}` }, sessionId);
  } else {
    console.log(`[driver] 启动内置浏览器（场景 ${scenario}）`);
    if (scenario === 'cookie') {
      await manager.openEmbeddedBrowser(`${station}/login.html`);
      console.log('[driver] 内置浏览器登录页已打开');
      await loginInEmbedded(manager);
      console.log('[driver] 内置浏览器登录成功');
    }
    console.log(`[driver] 打开播放器 ${station}/player?case=${scenario}`);
    await manager.openEmbeddedBrowser(`${station}/player?case=${scenario}`);
    console.log('[driver] 播放器页面已加载，等待候选解析');
  }
  const candidate = await waitForCandidate(manager, `/hls/${scenario}/index.m3u8`, 60_000);
  console.log(`[driver] 候选已解析：${candidate.id} ${candidate.url}`);
  const prepared = await manager.prepareDownload(candidate.id);
  console.log(
    `[driver] 下载准备完成：${prepared.playlistUrl}（key=${prepared.media.key ? prepared.media.key.uri : 'none'}，分片 ${prepared.media.segments.length}）`,
  );
  let lastTask;
  const engine = await manager.createEngineForDownload(
    prepared.candidate,
    {
      ffmpegEnabled: false,
      concurrency: 2,
      retries: 3,
      backoffBaseMs: 20,
      timeoutMs: 8000,
      idleTimeoutMs: 8000,
    },
    (task) => {
      lastTask = task;
      if (task.completedUnits !== undefined) {
        console.log(
          `[driver] 进度 ${task.status} ${task.completedUnits}/${task.totalUnits} bytes=${task.bytesDownloaded}${task.error ? ` error=${task.error.code}` : ''}`,
        );
      }
    },
  );
  let watchdogTimer;
  const watchdog = new Promise((_, reject) => {
    watchdogTimer = setTimeout(async () => {
      console.error('[driver] 看门狗：下载 90s 未完成，输出诊断信息');
      const observed = Object.keys(manager.observedBodies || {}).map((k) => {
        const value = manager.observedBodies.get(k);
        return [k, value ? value.length : 0];
      });
      console.error(
        `[driver] lastTask=${JSON.stringify(
          lastTask
            ? {
                status: lastTask.status,
                completedUnits: lastTask.completedUnits,
                totalUnits: lastTask.totalUnits,
                bytesDownloaded: lastTask.bytesDownloaded,
                error: lastTask.error || null,
              }
            : null,
        )}`,
      );
      console.error(`[driver] observedBodies=${JSON.stringify(observed)}`);
      try {
        const stats = await fetch(`${station}/__stats`).then((r) => r.text());
        console.error(`[driver] station stats=${stats.slice(0, 1000)}`);
      } catch (e) {
        console.error(`[driver] station stats 失败：${String(e)}`);
      }
      writeResult({
        ok: false,
        mode,
        scenario,
        error: '下载看门狗超时（90s）',
        lastTask: lastTask
          ? {
              status: lastTask.status,
              completedUnits: lastTask.completedUnits,
              totalUnits: lastTask.totalUnits,
              bytesDownloaded: lastTask.bytesDownloaded,
              error: lastTask.error || null,
            }
          : null,
        observedBodies: observed,
      });
      reject(new Error('下载看门狗超时（90s）'));
    }, 90_000);
  });
  let task;
  try {
    task = await Promise.race([
      engine.startTask({
        playlistUrl: prepared.playlistUrl,
        media: prepared.media,
        workDir: path.join(workDir, scenario),
        outputBasePath: path.join(workDir, `${scenario}-out`),
        title: prepared.title,
        ...(prepared.pageUrl ? { pageUrl: prepared.pageUrl } : {}),
        ...(prepared.extraTracks ? { extraTracks: prepared.extraTracks } : {}),
        settings: {
          ffmpegEnabled: false,
          concurrency: 2,
          retries: 3,
          backoffBaseMs: 20,
          timeoutMs: 8000,
          idleTimeoutMs: 8000,
        },
      }),
      watchdog,
    ]);
  } finally {
    clearTimeout(watchdogTimer);
  }
  writeResult({
    ok: task.status === 'completed',
    mode,
    scenario,
    candidate: {
      id: candidate.id,
      url: candidate.url,
      status: candidate.status,
      summary: candidate.summary || null,
      error: candidate.error || null,
    },
    task: {
      status: task.status,
      outputPath: task.outputPath || null,
      bytesDownloaded: task.bytesDownloaded,
      error: task.error || null,
    },
  });
}

app.whenReady().then(run).catch((error) => {
  console.error('[driver] 失败：', error);
  writeResult({
    ok: false,
    scenario,
    error: error instanceof Error ? error.message : String(error),
    stack: error instanceof Error ? error.stack : undefined,
  });
});
