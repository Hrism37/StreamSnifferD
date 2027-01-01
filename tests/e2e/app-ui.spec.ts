import { _electron as electron, expect, test, type Page } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expectedOutput } from './expected-output';

const repoRoot = resolve(__dirname, '../..');
const fixturesDir = join(repoRoot, 'tools', 'test-station', 'fixtures');
const stationUrl = 'http://127.0.0.1:8686';

function childEnv(extra: Record<string, string>): Record<string, string> {
  const base: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (typeof value === 'string') base[key] = value;
  }
  return { ...base, ...extra };
}

interface TaskSummary {
  status: string;
  outputPath?: string | null;
}

test('应用 UI 全流程：合规确认 → 内置浏览器嗅探 → 下载 → 各页面 → 手动导入/密钥', async () => {
  const workDir = mkdtempSync(join(tmpdir(), 'ssd-e2e-appui-'));
  const userDataDir = join(workDir, 'user-data');
  const outputDir = join(workDir, 'out');
  const cookieExportDir = join(workDir, 'cookie-export');
  mkdirSync(userDataDir, { recursive: true });
  mkdirSync(outputDir, { recursive: true });

  let stderrTail = '';
  const app = await electron.launch({
    args: [repoRoot],
    cwd: repoRoot,
    env: childEnv({
      SNIFF_USER_DATA_DIR: userDataDir,
      SNIFF_E2E_DISABLE_GPU: '1',
      SNIFF_E2E_COOKIE_EXPORT_DIR: cookieExportDir,
    }),
  });
  app.process().stderr?.on('data', (chunk: Buffer) => {
    const text = chunk.toString();
    stderrTail = (stderrTail + text).slice(-4000);
    process.stderr.write(`[app-ui] ${text}`);
  });

  try {
    const page = await app.firstWindow();
    await page.waitForLoadState('domcontentloaded');

    // 首次启动的合规确认
    await expect(page.locator('[data-testid="accept-compliance"]')).toBeVisible({
      timeout: 30_000,
    });
    await page.locator('[data-testid="accept-compliance"]').click();
    await expect(page.locator('[data-testid="accept-compliance"]')).toBeHidden();
    await expect(page.getByRole('heading', { name: '嗅探' })).toBeVisible();

    // 测试用输出目录（避免写入真实下载目录）
    const updateResult = await page.evaluate(async (dir) => {
      const api = (
        window as unknown as {
          streamsniffer: {
            settings: {
              update(patch: unknown): Promise<{ ok: boolean; error?: string }>;
            };
          };
        }
      ).streamsniffer;
      return await api.settings.update({ downloads: { outputDir: dir, ffmpegEnabled: false } });
    }, outputDir);
    expect(updateResult.ok, updateResult.error ?? '').toBe(true);

    // 打开内置会话浏览器并访问测试站 public 播放页
    const browserWindowPromise = app.waitForEvent('window');
    await page.locator('[data-testid="open-session"]').click();
    const browserWindow = await browserWindowPromise;
    await browserWindow.waitForLoadState('domcontentloaded');
    const address = browserWindow.locator('input[aria-label="地址"]');
    await address.waitFor({ state: 'visible', timeout: 30_000 });
    await address.fill(`${stationUrl}/player?case=public`);
    await address.press('Enter');

    // 等待 hls.js 拉取播放列表并被嗅探为候选
    const playlistCard = page
      .locator('[data-testid="candidate-card"]')
      .filter({ hasText: '/hls/public/index.m3u8' })
      .first();
    await expect(playlistCard).toBeVisible({ timeout: 60_000 });
    await expect(playlistCard.getByRole('button', { name: '下载' })).toBeVisible();
    await playlistCard.getByRole('button', { name: '下载' }).click();

    // 自动跳到队列页并完成下载
    await expect(page.getByRole('heading', { name: '下载队列' })).toBeVisible();
    await expect
      .poll(
        async () =>
          await page.evaluate(async () => {
            const api = (
              window as unknown as {
                streamsniffer: {
                  tasks: {
                    list(): Promise<Array<{ task: { status: string } }>>;
                  };
                };
              }
            ).streamsniffer;
            const tasks = await api.tasks.list();
            return tasks[0]?.task.status ?? 'none';
          }),
        { timeout: 120_000, message: `任务未完成，stderr: ${stderrTail}` },
      )
      .toBe('completed');
    const task = await page.evaluate(async () => {
      const api = (
        window as unknown as {
          streamsniffer: {
            tasks: {
              list(): Promise<
                Array<{
                  task: { status: string; outputPath?: string | null };
                }>
              >;
            };
          };
        }
      ).streamsniffer;
      const tasks = await api.tasks.list();
      return tasks[0]?.task ?? null;
    });
    const outputPath = (task as TaskSummary | null)?.outputPath ?? '';
    expect(outputPath, '下载任务缺少输出文件').not.toBe('');
    expect(existsSync(outputPath)).toBe(true);
    // 解密合并结果应与明文参考逐字节一致
    {
      const actual = readFileSync(outputPath);
      const expected = expectedOutput('public', fixturesDir);
      expect(
        actual.equals(expected),
        `输出字节不一致：actual=${actual.length}B expected=${expected.length}B`,
      ).toBe(true);
    }
    const probe = spawnSync(
      'ffprobe',
      [
        '-v',
        'error',
        '-show_entries',
        'format=format_name,duration:stream=codec_name,codec_type',
        '-of',
        'json',
        outputPath,
      ],
      { encoding: 'utf8' },
    );
    expect(probe.status, `ffprobe 失败：${probe.stderr}`).toBe(0);
    expect(probe.stdout).toContain('"codec_type": "video"');

    // 历史页显示完成的任务
    await page.locator('[data-testid="nav-history"]').click();
    await expect(page.getByRole('heading', { name: '历史' })).toBeVisible();
    await expect(page.locator('[data-testid="history-card"]').first()).toBeVisible();

    // 密钥页显示自动观察到的密钥
    await page.locator('[data-testid="nav-keys"]').click();
    await expect(page.getByRole('heading', { name: '密钥' })).toBeVisible();
    await expect(page.locator('[data-testid="key-row"]').first()).toBeVisible();

    // 手动输入一个 32 个十六进制字符（16 字节）的密钥
    await page.locator('[data-testid="add-manual-key"]').click();
    await page.locator('#key-uri').fill('*');
    await page.locator('#key-value').fill('00112233445566778899aabbccddeeff');
    await expect(page.locator('p.field-ok', { hasText: '当前 16 字节' })).toBeVisible();
    await page.locator('[data-testid="key-save"]').click();
    await expect(page.getByText('已保存手动密钥', { exact: false }).last()).toBeVisible({
      timeout: 15_000,
    });

    // 诊断页：环境摘要与日志
    await page.locator('[data-testid="nav-diagnostics"]').click();
    await expect(page.getByRole('heading', { name: '诊断' })).toBeVisible();
    await expect(page.locator('[data-testid="diag-summary"]')).toBeVisible();
    await expect(page.locator('[data-testid="log-row"]').first()).toBeVisible({
      timeout: 15_000,
    });

    // 设置页：切换深色主题（浅色/深色 token 生效）
    await page.locator('[data-testid="nav-settings"]').click();
    await expect(page.getByRole('heading', { name: '设置' })).toBeVisible();
    await page.getByRole('button', { name: '深色', exact: true }).click();
    await expect
      .poll(async () => await page.evaluate(() => document.documentElement.dataset.theme))
      .toBe('dark');

    // 手动导入 m3u8
    await page.locator('[data-testid="nav-sniff"]').click();
    await page.locator('[data-testid="manual-import"]').click();
    await page.locator('#manual-url').fill(`${stationUrl}/hls/public/index.m3u8`);
    await page.locator('[data-testid="manual-import-submit"]').click();
    await expect(page.getByText('已导入链接并解析播放列表', { exact: false }).last()).toBeVisible({
      timeout: 20_000,
    });

    // Cookie 导出（JSON / Netscape 到主进程，权限 0600）/ 预览后导入
    await page.locator('[data-testid="export-cookies"]').click();
    await expect(page.getByText('已导出', { exact: false })).toBeVisible({ timeout: 15_000 });
    const jsonFiles = readdirSync(cookieExportDir).filter((name) => name.endsWith('.json'));
    expect(jsonFiles).toHaveLength(1);
    const jsonPath = join(cookieExportDir, jsonFiles[0] ?? '');
    expect(JSON.parse(readFileSync(jsonPath, 'utf8')).cookies).toEqual([]);
    if (process.platform !== 'win32') expect(statSync(jsonPath).mode & 0o777).toBe(0o600);

    await page.locator('[data-testid="cookie-format"]').selectOption('netscape');
    await page.locator('[data-testid="export-cookies"]').click();
    await expect
      .poll(() => readdirSync(cookieExportDir).filter((name) => name.endsWith('.txt')).length)
      .toBe(1);
    const txtName = readdirSync(cookieExportDir).find((name) => name.endsWith('.txt')) ?? '';
    expect(readFileSync(join(cookieExportDir, txtName), 'utf8')).toContain(
      '# Netscape HTTP Cookie File',
    );

    await page.locator('input[type="file"][accept*="json"]').setInputFiles({
      name: 'cookies.json',
      mimeType: 'application/json',
      buffer: Buffer.from(
        JSON.stringify({
          cookies: [{ name: 'imported', value: '1', domain: '127.0.0.1', path: '/' }],
        }),
      ),
    });
    await expect(page.getByText('导入 Cookie 预览')).toBeVisible({ timeout: 15_000 });
    await page.locator('[data-testid="confirm-import-cookies"]').click();
    await expect(page.getByText('已导入 1 条 Cookie', { exact: false }).last()).toBeVisible({
      timeout: 15_000,
    });

    await page.locator('input[type="file"][accept*="json"]').setInputFiles({
      name: 'cookies.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from(
        '# Netscape HTTP Cookie File\n127.0.0.1\tFALSE\t/\tFALSE\t0\timported\tnetscape=1\n',
      ),
    });
    await expect(page.getByText('导入 Cookie 预览')).toBeVisible({ timeout: 15_000 });
    await page.locator('[data-testid="confirm-import-cookies"]').click();
    await expect(page.getByText('已导入 1 条 Cookie', { exact: false }).last()).toBeVisible({
      timeout: 15_000,
    });
  } finally {
    await app.close().catch(() => undefined);
    rmSync(workDir, { recursive: true, force: true });
  }
});

test('手动导入：坏密钥被拒绝 → 密钥鉴权失败 → 手动密钥后下载完成', async () => {
  const workDir = mkdtempSync(join(tmpdir(), 'ssd-e2e-appui-manual-'));
  const userDataDir = join(workDir, 'user-data');
  const outputDir = join(workDir, 'out');
  mkdirSync(userDataDir, { recursive: true });
  mkdirSync(outputDir, { recursive: true });
  const keyHex = readFileSync(join(fixturesDir, 'keys', 'public.key')).toString('hex');
  let stderrTail = '';
  const app = await electron.launch({
    args: [repoRoot],
    cwd: repoRoot,
    env: childEnv({
      SNIFF_USER_DATA_DIR: userDataDir,
      SNIFF_E2E_DISABLE_GPU: '1',
    }),
  });
  app.process().stderr?.on('data', (chunk: Buffer) => {
    const text = chunk.toString();
    stderrTail = (stderrTail + text).slice(-4000);
    process.stderr.write(`[app-ui-manual] ${text}`);
  });

  async function listTasks(page: Page): Promise<
    Array<{ task: { playlistUrl: string; status: string; error?: { code?: string } | null; outputPath?: string | null; createdAt: number } }>
  > {
    return await page.evaluate(async () => {
      const api = (
        window as unknown as {
          streamsniffer: {
            tasks: { list(): Promise<Array<{ task: Record<string, unknown> }>> };
          };
        }
      ).streamsniffer;
      return (await api.tasks.list()) as Array<{
        task: { playlistUrl: string; status: string; error?: { code?: string } | null; outputPath?: string | null; createdAt: number };
      }>;
    });
  }

  async function waitTask(
    page: Page,
    urlSuffix: string,
    expected: string,
  ): Promise<{ status: string; error?: { code?: string } | null; outputPath?: string | null }> {
    let last: Awaited<ReturnType<typeof listTasks>> = [];
    await expect
      .poll(
        async () => {
          last = await listTasks(page);
          return last.find((entry) => entry.task.playlistUrl.endsWith(urlSuffix) && entry.task.status === expected) !== undefined;
        },
        { timeout: 60_000, message: `任务未到 ${expected}，stderr: ${stderrTail}` },
      )
      .toBe(true);
    return last.find((entry) => entry.task.playlistUrl.endsWith(urlSuffix) && entry.task.status === expected)!.task;
  }

  try {
    const page = await app.firstWindow();
    await page.waitForLoadState('domcontentloaded');
    await expect(page.locator('[data-testid="accept-compliance"]')).toBeVisible({ timeout: 30_000 });
    await page.locator('[data-testid="accept-compliance"]').click();
    await expect(page.getByRole('heading', { name: '嗅探' })).toBeVisible();

    const updateResult = await page.evaluate(async (dir) => {
      const api = (
        window as unknown as {
          streamsniffer: {
            settings: { update(patch: unknown): Promise<{ ok: boolean; error?: string }> };
          };
        }
      ).streamsniffer;
      return await api.settings.update({ downloads: { outputDir: dir, ffmpegEnabled: false } });
    }, outputDir);
    expect(updateResult.ok, updateResult.error ?? '').toBe(true);

    // S7：bad-length 密钥 15 字节 → KEY_LENGTH_INVALID
    await page.locator('[data-testid="manual-import"]').click();
    await page.locator('#manual-url').fill(`${stationUrl}/hls/bad-length/index.m3u8`);
    await page.locator('[data-testid="manual-import-submit"]').click();
    await expect(page.getByText('已导入链接并解析播放列表', { exact: false }).last()).toBeVisible({ timeout: 20_000 });
    const badCard = page
      .locator('[data-testid="candidate-card"]')
      .filter({ hasText: '/hls/bad-length/index.m3u8' })
      .first();
    await expect(badCard).toBeVisible({ timeout: 15_000 });
    await badCard.getByRole('button', { name: '下载' }).click();
    const badTask = await waitTask(page, '/hls/bad-length/index.m3u8', 'failed');
    expect(badTask.error?.code).toBe('KEY_LENGTH_INVALID');

    // S9：手动导入 cookie 场景（不登录、无 Cookie）→ KEY_AUTH_REQUIRED
    await page.locator('[data-testid="nav-sniff"]').click();
    await page.locator('[data-testid="manual-import"]').click();
    await page.locator('#manual-url').fill(`${stationUrl}/hls/cookie/index.m3u8`);
    await page.locator('[data-testid="manual-import-submit"]').click();
    await expect(page.getByText('已导入链接并解析播放列表', { exact: false }).last()).toBeVisible({ timeout: 15_000 });
    const cookieCard = page
      .locator('[data-testid="candidate-card"]')
      .filter({ hasText: '/hls/cookie/index.m3u8' })
      .first();
    await expect(cookieCard).toBeVisible({ timeout: 15_000 });
    await cookieCard.getByRole('button', { name: '下载' }).click();
    const authTask = await waitTask(page, '/hls/cookie/index.m3u8', 'failed');
    expect(authTask.error?.code).toBe('KEY_AUTH_REQUIRED');

    // 手动填入正确的 AES-128 密钥（通配 `*`）后重新下载 → 完成且明文一致
    await page.locator('[data-testid="nav-keys"]').click();
    await page.locator('[data-testid="add-manual-key"]').click();
    await page.locator('#key-uri').fill('*');
    await page.locator('#key-value').fill(keyHex);
    await expect(page.locator('p.field-ok', { hasText: '当前 16 字节' })).toBeVisible();
    await page.locator('[data-testid="key-save"]').click();
    await expect(page.getByText('已保存手动密钥', { exact: false }).last()).toBeVisible({ timeout: 15_000 });

    await page.locator('[data-testid="nav-sniff"]').click();
    // 分片同样受 Cookie 保护：重新手动导入并带上测试站登录 Cookie，再次下载
    await page.locator('[data-testid="manual-import"]').click();
    await page.locator('#manual-url').fill(`${stationUrl}/hls/cookie/index.m3u8`);
    await page.locator('#manual-cookie').fill('session=ok');
    await page.locator('[data-testid="manual-import-submit"]').click();
    await expect(page.getByText('已导入链接并解析播放列表', { exact: false }).last()).toBeVisible({ timeout: 15_000 });
    const retryCard = page
      .locator('[data-testid="candidate-card"]')
      .filter({ hasText: '/hls/cookie/index.m3u8' })
      .first();
    await expect(retryCard).toBeVisible({ timeout: 15_000 });
    await retryCard.getByRole('button', { name: '下载' }).click();
    await expect
      .poll(
        async () => {
          const tasks = await listTasks(page);
          const cookieTasks = tasks
            .filter((entry) => entry.task.playlistUrl.endsWith('/hls/cookie/index.m3u8'))
            .sort((a, b) => b.task.createdAt - a.task.createdAt);
          return cookieTasks[0]?.task.status ?? 'none';
        },
        { timeout: 60_000, message: `手动密钥下载未完成，stderr: ${stderrTail}` },
      )
      .toBe('completed');
    const tasks = await listTasks(page);
    const completed = tasks
      .filter((entry) => entry.task.playlistUrl.endsWith('/hls/cookie/index.m3u8') && entry.task.status === 'completed')
      .sort((a, b) => b.task.createdAt - a.task.createdAt)[0];
    const outputPath = completed?.task.outputPath ?? '';
    expect(outputPath).not.toBe('');
    {
      const actual = readFileSync(outputPath);
      const expected = expectedOutput('cookie', fixturesDir);
      expect(
        actual.equals(expected),
        `输出字节不一致：actual=${actual.length}B expected=${expected.length}B`,
      ).toBe(true);
    }
  } finally {
    await app.close().catch(() => undefined);
    rmSync(workDir, { recursive: true, force: true });
  }
});
