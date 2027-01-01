import { _electron as electron, expect, test } from '@playwright/test';
import { existsSync, mkdtempSync, readFileSync, rmSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expectedOutput } from './expected-output';

const repoRoot = resolve(__dirname, '../..');
const driverPath = join(__dirname, 'electron', 'embedded-driver.cjs');
const fixturesDir = join(repoRoot, 'tools', 'test-station', 'fixtures');
const stationUrl = 'http://127.0.0.1:8686';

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

for (const scenario of [
  'public',
  'cookie',
  'rotation',
  'iv',
  'referer',
  'base64',
  'hex',
] as const) {
  test(`内置浏览器 S1'（${scenario}）：嗅探 → 下载 → 解密合并`, async () => {
    const workDir = mkdtempSync(join(tmpdir(), `ssd-e2e-${scenario}-`));
    const userDataDir = join(workDir, 'user-data');
    mkdirSync(userDataDir, { recursive: true });
    const resultPath = join(workDir, 'result.json');
    let stderrTail = '';
    const app = await electron.launch({
      args: [driverPath],
      cwd: repoRoot,
      env: childEnv({
        SNIFF_E2E_STATION: stationUrl,
        SNIFF_E2E_SCENARIO: scenario,
        SNIFF_E2E_WORKDIR: workDir,
        SNIFF_E2E_RESULT: resultPath,
        SNIFF_E2E_USER_DATA: userDataDir,
      }),
    });
    app.process().stdout?.on('data', (chunk: Buffer) => process.stdout.write(`[driver:${scenario}] ${chunk}`));
    app.process().stderr?.on('data', (chunk: Buffer) => {
      const text = chunk.toString();
      stderrTail = (stderrTail + text).slice(-4000);
      process.stderr.write(`[driver:${scenario}] ${text}`);
    });
    try {
      await expect
        .poll(() => existsSync(resultPath) || app.process().exitCode !== null, { timeout: 120_000 })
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
      // app.close() 在某些失败路径下可能等不到窗口退出，超时后强制结束驱动进程
      const closed = app.close().catch(() => undefined);
      await Promise.race([
        closed,
        new Promise<void>((resolve) => {
          setTimeout(() => {
            try {
              app.process().kill('SIGKILL');
            } catch {
              // 已退出
            }
            resolve();
          }, 5_000);
        }),
      ]);
      rmSync(workDir, { recursive: true, force: true });
    }
  });
}
