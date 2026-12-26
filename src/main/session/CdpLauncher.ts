import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { discoverCdpEndpoint, type CdpVersionInfo } from './CdpClient';

export interface LaunchBrowserOptions {
  executablePath: string;
  port: number;
  userDataDir: string;
  url?: string;
  extraArgs?: string[];
}

export interface LaunchBrowserResult {
  child: ChildProcess;
  args: string[];
}

/** 以专用资料目录 + 调试端口启动外部 Chromium。
 * Chrome 136+ 不允许用默认 profile 开启调试端口，因此始终传 --user-data-dir。 */
export function buildBrowserLaunchArgs(options: {
  port: number;
  userDataDir: string;
  url?: string;
  extraArgs?: string[];
}): string[] {
  const args = [
    `--remote-debugging-port=${options.port}`,
    `--user-data-dir=${options.userDataDir}`,
    '--no-first-run',
    '--no-default-browser-check',
  ];
  if (options.extraArgs) args.push(...options.extraArgs);
  if (options.url) args.push(options.url);
  return args;
}

export async function launchExternalBrowser(
  options: LaunchBrowserOptions,
): Promise<LaunchBrowserResult> {
  if (!Number.isInteger(options.port) || options.port < 1 || options.port > 65535) {
    throw new Error('CDP 端口必须是 1–65535 的整数。');
  }
  mkdirSync(options.userDataDir, { recursive: true });
  const args = buildBrowserLaunchArgs(options);
  const child = spawn(options.executablePath, args, { stdio: 'ignore', windowsHide: false });
  await new Promise<void>((resolve, reject) => {
    child.once('error', (error) => {
      reject(new Error(`无法启动浏览器：${error.message}`, { cause: error }));
    });
    child.once('spawn', () => resolve());
  });
  return { child, args };
}

export async function isCdpPortReachable(
  port: number,
  timeoutMs = 1500,
): Promise<CdpVersionInfo | null> {
  try {
    return await discoverCdpEndpoint(port, '127.0.0.1', globalThis.fetch, timeoutMs);
  } catch {
    return null;
  }
}

export interface WaitCdpOptions {
  timeoutMs?: number;
  intervalMs?: number;
  probe?: () => Promise<CdpVersionInfo | null>;
  sleep?: (ms: number) => Promise<void>;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

/** 启动浏览器后轮询调试端口直到可用。 */
export async function waitForCdpEndpoint(
  port: number,
  options: WaitCdpOptions = {},
): Promise<CdpVersionInfo> {
  const timeoutMs = options.timeoutMs ?? 20_000;
  const intervalMs = options.intervalMs ?? 300;
  const probe = options.probe ?? (() => isCdpPortReachable(port, 1500));
  const sleep = options.sleep ?? defaultSleep;
  const deadline = Date.now() + timeoutMs;
  while (true) {
    const info = await probe();
    if (info) return info;
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw new Error(`等待浏览器调试端口 ${port} 超时。`);
    await sleep(Math.min(intervalMs, remaining));
  }
}

/** 对已开启调试端口的浏览器新建标签页（/json/new 需要 PUT）。 */
export async function openTabInBrowser(
  port: number,
  url: string,
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<void> {
  const response = await fetchImpl(
    `http://127.0.0.1:${port}/json/new?${encodeURIComponent(url)}`,
    { method: 'PUT' },
  );
  if (!response.ok) {
    throw new Error(`在已运行的浏览器中打开标签页失败（HTTP ${response.status}）。`);
  }
}
