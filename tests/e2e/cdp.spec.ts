import { _electron as electron, chromium, expect, test } from '@playwright/test';
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expectedOutput } from './expected-output';

const repoRoot = resolve(__dirname, '../..');
const driverPath = join(__dirname, 'electron', 'embedded-driver.cjs');
const fixturesDir = join(repoRoot, 'tools', 'test-station', 'fixtures');
const stationUrl = 'http://127.0.0.1:8686';

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

async function waitForCdp(port: number, hint: () => string, isDead: () => boolean, timeoutMs = 30_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/json/version`);
      if (response.ok) return;
    } catch {
      // 还没就绪
    }
    if (isDead()) throw new Error(`Chromium 已退出，CDP 端点 ${port} 不可用：${hint()}`);
    await sleep(200);
  }
  throw new Error(`Chromium CDP 端点 ${port} 未就绪：${hint()}`);
}

function childEnv(extra: Record<string, string>): Record<string, string> {
  const base: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (typeof value === 'string') base[key] = value;
  }
  return { ...base, ...extra };
}

interface DriverResult {
  ok: boolean;
  error?: string;
  candidate?: { id: string; url: string; status: string };
  task?: { status: string; outputPath: string | null; error?: { message?: string } | null };
}

for (const scenario of ['public', 'base64', 'hex', 'rotation', 'cookie', 'referer'] as const) {
  test(`CDP S3'–S6'（${scenario}）：外部 Chromium 嗅探 → 下载 → 解密合并`, async () => {
    expect(existsSync(chromium.executablePath()), '缺少 Playwright Chromium，请先执行 pnpm exec playwright install chromium').toBe(true);
    const workDir = mkdtempSync(join(tmpdir(), `ssd-cdp-${scenario}-`));
    const userDataDir = join(workDir, 'user-data');
    mkdirSync(userDataDir, { recursive: true });
    const resultPath = join(workDir, 'result.json');
    const port = await freePort();
    let chromeStderr = '';
    const chrome: ChildProcess = spawn(
      chromium.executablePath(),
      [
        `--remote-debugging-port=${port}`,
        `--user-data-dir=${userDataDir}`,
        '--headless=new',
        '--no-sandbox',
        '--disable-setuid-sandbox',
        '--no-first-run',
        '--no-default-browser-check',
        '--disable-gpu',
        '--disable-dev-shm-usage',
        '--mute-audio',
        `${stationUrl}/`,
      ],
      { stdio: ['ignore', 'ignore', 'pipe'] },
    );
    chrome.stderr?.on('data', (chunk: Buffer) => {
      const text = chunk.toString();
      chromeStderr = (chromeStderr + text).slice(-3000);
    });
    let stderrTail = '';
    let app: Awaited<ReturnType<typeof electron.launch>> | undefined;
    try {
      await waitForCdp(port, () => chromeStderr, () => chrome.exitCode !== null);
      app = await electron.launch({
        args: [driverPath],
        cwd: repoRoot,
        env: childEnv({
          SNIFF_E2E_MODE: 'cdp',
          SNIFF_E2E_CDP_PORT: String(port),
          SNIFF_E2E_STATION: stationUrl,
          SNIFF_E2E_SCENARIO: scenario,
          SNIFF_E2E_WORKDIR: workDir,
          SNIFF_E2E_RESULT: resultPath,
          SNIFF_E2E_USER_DATA: join(workDir, 'electron-user-data'),
        }),
      });
      app.process().stdout?.on('data', (chunk: Buffer) => process.stdout.write(`[driver:cdp:${scenario}] ${chunk}`));
      app.process().stderr?.on('data', (chunk: Buffer) => {
        const text = chunk.toString();
        stderrTail = (stderrTail + text).slice(-4000);
        process.stderr.write(`[driver:cdp:${scenario}] ${text}`);
      });
      await expect
        .poll(() => existsSync(resultPath) || app!.process().exitCode !== null, { timeout: 120_000 })
        .toBe(true);
      expect(existsSync(resultPath), `驱动提前退出：${stderrTail}`).toBe(true);
      const result = JSON.parse(readFileSync(resultPath, 'utf8')) as DriverResult;
      expect(result.ok, result.error ?? JSON.stringify(result)).toBe(true);
      expect(result.task?.status).toBe('completed');
      const outputPath = result.task?.outputPath ?? '';
      expect(outputPath).not.toBe('');
      expect(existsSync(outputPath)).toBe(true);
      const actual = readFileSync(outputPath);
      const expected = expectedOutput(scenario, fixturesDir);
      expect(
        actual.equals(expected),
        `输出字节不一致：actual=${actual.length}B expected=${expected.length}B`,
      ).toBe(true);
    } finally {
      if (app) await app.close().catch(() => undefined);
      chrome.kill('SIGKILL');
      rmSync(workDir, { recursive: true, force: true });
    }
  });
}
