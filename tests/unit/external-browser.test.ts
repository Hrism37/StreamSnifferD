import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  browserInstallPaths,
  browserPathNames,
  discoverExternalBrowsers,
  findInPath,
} from '../../src/main/session/ExternalBrowserDiscovery';
import {
  buildBrowserLaunchArgs,
  launchExternalBrowser,
  openTabInBrowser,
  waitForCdpEndpoint,
} from '../../src/main/session/CdpLauncher';

describe('ExternalBrowserDiscovery', () => {
  it('finds Chrome on Windows via LOCALAPPDATA when Program Files has no install', () => {
    const env = {
      'programfiles': 'D:\\PF',
      'PROGRAMFILES(X86)': 'D:\\PF86',
      'localappdata': 'D:\\LAD',
      PATH: 'D:\\Tools',
    };
    const chromePath = 'D:\\LAD\\Google\\Chrome\\Application\\chrome.exe';
    const edgePath = 'D:\\PF86\\Microsoft\\Edge\\Application\\msedge.exe';
    const found = new Set([chromePath, edgePath]);
    const list = discoverExternalBrowsers({
      platform: 'win32',
      env,
      exists: (candidate) => found.has(candidate),
      readVersion: (candidate) => (candidate === chromePath ? 'Chrome 140.0' : 'Edge 140.0'),
    });
    const chrome = list.find((item) => item.kind === 'chrome');
    expect(chrome).toMatchObject({
      found: true,
      executablePath: chromePath,
      source: 'install',
      version: 'Chrome 140.0',
    });
    const edge = list.find((item) => item.kind === 'edge');
    expect(edge).toMatchObject({ found: true, executablePath: edgePath, source: 'install' });
    const yandex = list.find((item) => item.kind === 'yandex');
    expect(yandex?.found).toBe(false);
  });

  it('searches PATH names on Linux when install paths are absent', () => {
    const list = discoverExternalBrowsers({
      platform: 'linux',
      env: { PATH: '/opt/empty:/usr/local/bin' },
      exists: (candidate) => candidate === '/usr/local/bin/google-chrome-stable',
      readVersion: () => 'Google Chrome 141.0',
    });
    const chrome = list.find((item) => item.kind === 'chrome');
    expect(chrome).toEqual({
      kind: 'chrome',
      name: 'Google Chrome',
      found: true,
      executablePath: '/usr/local/bin/google-chrome-stable',
      source: 'path',
      version: 'Google Chrome 141.0',
    });
  });

  it('finds Yandex in /Applications on macOS', () => {
    const list = discoverExternalBrowsers({
      platform: 'darwin',
      env: {},
      exists: (candidate) => candidate === '/Applications/Yandex.app/Contents/MacOS/Yandex',
      readVersion: () => undefined,
    });
    const yandex = list.find((item) => item.kind === 'yandex');
    expect(yandex).toEqual({
      kind: 'yandex',
      name: 'Yandex Browser',
      found: true,
      executablePath: '/Applications/Yandex.app/Contents/MacOS/Yandex',
      source: 'install',
    });
  });

  it('falls back to default Windows Program Files when env is missing', () => {
    const paths = browserInstallPaths('chrome', 'win32', {});
    expect(paths[0]).toBe('C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe');
    expect(paths[1]).toBe('C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe');
  });

  it('handles quoted PATH entries and platform-specific delimiters', () => {
    expect(
      findInPath(
        ['chrome.exe'],
        'win32',
        'C:\\empty;"C:\\Tools\\Browsers"',
        (candidate) => candidate === 'C:\\Tools\\Browsers\\chrome.exe',
      ),
    ).toBe('C:\\Tools\\Browsers\\chrome.exe');
    expect(
      findInPath(
        ['google-chrome'],
        'linux',
        '/a:/b',
        (candidate) => candidate === '/b/google-chrome',
      ),
    ).toBe('/b/google-chrome');
    expect(browserPathNames('edge', 'win32')).toEqual(['msedge.exe']);
    expect(browserPathNames('yandex', 'darwin')).toEqual([]);
  });
});

describe('CdpLauncher', () => {
  it('builds launch args with a dedicated profile directory', () => {
    const args = buildBrowserLaunchArgs({
      port: 9333,
      userDataDir: '/tmp/profile',
      url: 'https://example.com/video',
      extraArgs: ['--mute-audio'],
    });
    expect(args).toEqual([
      '--remote-debugging-port=9333',
      '--user-data-dir=/tmp/profile',
      '--no-first-run',
      '--no-default-browser-check',
      '--mute-audio',
      'https://example.com/video',
    ]);
  });

  it('rejects an invalid port before spawning', async () => {
    await expect(
      launchExternalBrowser({
        executablePath: '/nonexistent/browser',
        port: 0,
        userDataDir: '/tmp/unused',
      }),
    ).rejects.toThrow('CDP 端口必须是 1–65535 的整数。');
  });

  it('creates the profile directory and spawns the executable', async () => {
    const root = mkdtempSync(join(tmpdir(), 'ssd-launch-'));
    try {
      const userDataDir = join(root, 'profile');
      const result = await launchExternalBrowser({
        executablePath: process.execPath,
        port: 9222,
        userDataDir,
      });
      expect(result.args).toContain('--user-data-dir=' + userDataDir);
      expect(result.args).toContain('--remote-debugging-port=9222');
      expect(result.child.pid).toBeTypeOf('number');
      // 进程很快退出；这里只验证启动参数与专用资料目录已创建。
      result.child.kill();
      expect(existsSync(userDataDir)).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('polls until the CDP endpoint answers and rejects on timeout', async () => {
    let attempts = 0;
    const sleeps: number[] = [];
    const info = {
      webSocketDebuggerUrl: 'ws://127.0.0.1:9222/devtools/browser/x',
      browser: 'Chrome/140',
    };
    const got = await waitForCdpEndpoint(9222, {
      timeoutMs: 5000,
      intervalMs: 300,
      probe: () => {
        attempts += 1;
        return Promise.resolve(attempts >= 3 ? info : null);
      },
      sleep: (ms) => {
        sleeps.push(ms);
        return Promise.resolve();
      },
    });
    expect(got).toEqual(info);
    expect(attempts).toBe(3);
    expect(sleeps).toEqual([300, 300]);

    await expect(
      waitForCdpEndpoint(9222, {
        timeoutMs: 0,
        probe: () => Promise.resolve(null),
      }),
    ).rejects.toThrow('等待浏览器调试端口 9222 超时。');
  });

  it('opens a new tab with PUT and reports HTTP failures', async () => {
    const calls: Array<{ url: string; method: string | undefined }> = [];
    const fakeFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ url: String(input), method: init?.method });
      return new Response('{}', { status: 200 });
    }) as typeof fetch;
    await openTabInBrowser(9333, 'http://127.0.0.1:8686/player?case=public', fakeFetch);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.method).toBe('PUT');
    expect(calls[0]?.url).toBe(
      'http://127.0.0.1:9333/json/new?http%3A%2F%2F127.0.0.1%3A8686%2Fplayer%3Fcase%3Dpublic',
    );

    const failingFetch = (async () => new Response('nope', { status: 405 })) as typeof fetch;
    await expect(openTabInBrowser(9333, 'https://example.com', failingFetch)).rejects.toThrow(
      'HTTP 405',
    );
  });

});
