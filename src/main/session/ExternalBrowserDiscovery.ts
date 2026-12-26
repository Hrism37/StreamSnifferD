import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export type KnownBrowserKind = 'chrome' | 'edge' | 'yandex';

export interface ExternalBrowserInfo {
  kind: KnownBrowserKind;
  name: string;
  found: boolean;
  /** 已发现的浏览器可执行文件（未安装时省略） */
  executablePath?: string;
  version?: string;
  /** path: 在 PATH 中找到；install: 在常见安装路径中找到 */
  source?: 'path' | 'install';
}

export interface BrowserDiscoveryOptions {
  platform?: NodeJS.Platform;
  env?: Record<string, string | undefined>;
  exists?: (candidate: string) => boolean;
  readVersion?: (executablePath: string) => string | undefined;
}

const BROWSER_NAMES: Record<KnownBrowserKind, string> = {
  chrome: 'Google Chrome',
  edge: 'Microsoft Edge',
  yandex: 'Yandex Browser',
};

const BROWSER_KINDS: KnownBrowserKind[] = ['chrome', 'edge', 'yandex'];

function envValue(
  env: Record<string, string | undefined>,
  name: string,
  platform: NodeJS.Platform,
): string | undefined {
  const direct = env[name];
  if (direct !== undefined) return direct;
  if (platform !== 'win32') return undefined;
  const lower = name.toLowerCase();
  for (const [key, value] of Object.entries(env)) {
    if (key.toLowerCase() === lower && value !== undefined) return value;
  }
  return undefined;
}

/** 各系统常见安装路径（不含 PATH 搜索）。 */
export function browserInstallPaths(
  kind: KnownBrowserKind,
  platform: NodeJS.Platform,
  env: Record<string, string | undefined>,
): string[] {
  if (platform === 'win32') {
    const win32 = path.win32;
    const programFiles = envValue(env, 'ProgramFiles', platform) ?? 'C:\\Program Files';
    const programFilesX86 = envValue(env, 'ProgramFiles(x86)', platform) ?? 'C:\\Program Files (x86)';
    const localAppData = envValue(env, 'LOCALAPPDATA', platform) ?? '';
    if (kind === 'chrome') {
      return [
        win32.join(programFiles, 'Google', 'Chrome', 'Application', 'chrome.exe'),
        win32.join(programFilesX86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
        ...(localAppData
          ? [win32.join(localAppData, 'Google', 'Chrome', 'Application', 'chrome.exe')]
          : []),
      ];
    }
    if (kind === 'edge') {
      return [
        win32.join(programFilesX86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
        win32.join(programFiles, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      ];
    }
    return [
      ...(localAppData
        ? [win32.join(localAppData, 'Yandex', 'YandexBrowser', 'Application', 'browser.exe')]
        : []),
      win32.join(programFiles, 'Yandex', 'YandexBrowser', 'Application', 'browser.exe'),
    ];
  }
  if (platform === 'darwin') {
    if (kind === 'chrome') return ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'];
    if (kind === 'edge') return ['/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge'];
    return ['/Applications/Yandex.app/Contents/MacOS/Yandex'];
  }
  if (kind === 'chrome') {
    return [
      '/usr/bin/google-chrome',
      '/usr/bin/google-chrome-stable',
      '/usr/bin/chromium',
      '/usr/bin/chromium-browser',
      '/snap/bin/chromium',
      '/usr/lib/chromium/chromium',
    ];
  }
  if (kind === 'edge') {
    return [
      '/usr/bin/microsoft-edge',
      '/usr/bin/microsoft-edge-stable',
      '/opt/microsoft/msedge/msedge',
    ];
  }
  return [
    '/usr/bin/yandex-browser',
    '/usr/bin/yandex-browser-stable',
    '/opt/yandex/yandex-browser/yandex-browser',
  ];
}

/** PATH 中搜索的可执行文件名。 */
export function browserPathNames(
  kind: KnownBrowserKind,
  platform: NodeJS.Platform,
): string[] {
  if (platform === 'win32') {
    if (kind === 'chrome') return ['chrome.exe'];
    if (kind === 'edge') return ['msedge.exe'];
    return ['browser.exe'];
  }
  if (platform === 'darwin') return [];
  if (kind === 'chrome') {
    return ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser'];
  }
  if (kind === 'edge') return ['microsoft-edge', 'microsoft-edge-stable'];
  return ['yandex-browser', 'yandex-browser-stable'];
}

export function findInPath(
  names: string[],
  platform: NodeJS.Platform,
  pathValue: string | undefined,
  exists: (candidate: string) => boolean,
): string | undefined {
  if (!pathValue || names.length === 0) return undefined;
  const pathImpl = platform === 'win32' ? path.win32 : path.posix;
  const delimiter = platform === 'win32' ? ';' : ':';
  for (const entry of pathValue.split(delimiter)) {
    const dir = entry.trim().replace(/^"|"$/g, '');
    if (!dir) continue;
    for (const name of names) {
      const candidate = pathImpl.join(dir, name);
      if (exists(candidate)) return candidate;
    }
  }
  return undefined;
}

export function defaultReadBrowserVersion(executablePath: string): string | undefined {
  try {
    const result = spawnSync(executablePath, ['--version'], {
      encoding: 'utf8',
      timeout: 4_000,
    });
    if (result.status !== 0) return undefined;
    const text = (result.stdout || result.stderr || '').trim();
    return text ? text.split('\n')[0]?.trim() : undefined;
  } catch {
    return undefined;
  }
}

/** 发现 Chrome / Edge / Yandex 的安装路径与版本，供设置页与浏览器切换器展示。 */
export function discoverExternalBrowsers(
  options: BrowserDiscoveryOptions = {},
): ExternalBrowserInfo[] {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const exists = options.exists ?? ((candidate: string) => fs.existsSync(candidate));
  const readVersion = options.readVersion ?? defaultReadBrowserVersion;
  const pathValue = envValue(env, 'PATH', platform);
  return BROWSER_KINDS.map((kind) => {
    const install = browserInstallPaths(kind, platform, env).find((candidate) =>
      exists(candidate),
    );
    const fromPath = install
      ? undefined
      : findInPath(browserPathNames(kind, platform), platform, pathValue, exists);
    const executablePath = install ?? fromPath;
    if (!executablePath) {
      return { kind, name: BROWSER_NAMES[kind], found: false };
    }
    const version = readVersion(executablePath);
    return {
      kind,
      name: BROWSER_NAMES[kind],
      found: true,
      executablePath,
      source: install ? 'install' : 'path',
      ...(version ? { version } : {}),
    };
  });
}
