import { chmod, mkdir, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  BrowserWindow,
  Menu,
  Notification,
  Tray,
  app,
  clipboard,
  dialog,
  ipcMain,
  nativeImage,
  nativeTheme,
  shell,
  type OpenDialogOptions,
  type SaveDialogOptions,
} from 'electron';
import type { AttachCdpRequest, CookieFormat, LaunchExternalBrowserRequest } from '../shared/api';
import type { AppSettingsPatch } from '../shared/settings';
import type {
  ManualImportRequest,
  ManualKeyFormat,
  ManualKeyInput,
  OperationResult,
  StartDownloadRequest,
} from '../shared/types';
import { SessionManager } from './session/SessionManager';
import { parseCookieImport } from './session/CookieTransfer';
import { discoverExternalBrowsers } from './session/ExternalBrowserDiscovery';
import { SettingsStore } from './app/SettingsStore';
import { TaskService } from './tasks/TaskService';
import { Logger } from './diagnostics/Logger';
import { Diagnostics } from './diagnostics/Diagnostics';
import { checkFfmpeg } from './download/remux';

const isDev = !app.isPackaged && Boolean(process.env.VITE_DEV_SERVER_URL);
const CLIPBOARD_URL_PATTERN = /^https?:\/\/[^\s]+\.(?:m3u8|mpd)(?:\?[^\s]*)?$/i;
const MANUAL_KEY_FORMATS: ManualKeyFormat[] = ['auto', 'hex', 'base64', 'raw'];
if (process.env.SNIFF_USER_DATA_DIR) {
  app.setPath('userData', process.env.SNIFF_USER_DATA_DIR);
}
if (process.env.SNIFF_E2E_DISABLE_GPU === '1') {
  app.disableHardwareAcceleration();
}
const TRAY_ICON_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAAq0lEQVR4nO2UOQ6AMAwE0/NUJP7fQR/wZtcHAYSldLFn7BytvS2Wbd3RmgItlemLjiJNQgWnikTASCQNbp15igQqxl4+lOuCe1+BJGEleuGjWuXdy1Oo6B7VDHefsdfdvRXuKSgCo/gFvi9w2yVUJULPcPpH9KivOHsKVq2TQMUU6O4ZCUUE5UI4OgpGhNk/FGAl2JDhVxIekT5fgkdE0sBIgl0pcFWmBFoZB4rcikIgN91lAAAAAElFTkSuQmCC';

let mainWindow: BrowserWindow | null = null;
let manager: SessionManager | null = null;
let taskService: TaskService | null = null;
let settingsStore: SettingsStore | null = null;
let logger: Logger | null = null;
let diagnostics: Diagnostics | null = null;
let tray: Tray | null = null;
let clipboardTimer: NodeJS.Timeout | undefined;
let lastClipboardLink = '';
let shutdownStarted = false;

function broadcast(channel: string, payload: unknown): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (win.isDestroyed() || win.webContents.isDestroyed()) continue;
    win.webContents.send(channel, payload);
  }
}

function notify(title: string, body: string): void {
  if (!settingsStore?.get().notificationsEnabled) return;
  try {
    if (Notification.isSupported()) new Notification({ title, body }).show();
  } catch (error) {
    logger?.warn('app', `通知发送失败：${error instanceof Error ? error.message : String(error)}`);
  }
}

function applyTheme(): void {
  const settings = settingsStore?.get();
  if (settings) nativeTheme.themeSource = settings.theme;
}

function showMainWindow(): void {
  if (!mainWindow || mainWindow.isDestroyed()) {
    mainWindow = createMainWindow();
    return;
  }
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

function createMainWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 960,
    minHeight: 640,
    title: 'StreamSnifferD',
    show: false,
    backgroundColor: '#F7F9F9',
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  win.once('ready-to-show', () => win.show());
  win.on('close', (event) => {
    if (shutdownStarted) return;
    const settings = settingsStore?.get();
    if (settings?.trayEnabled && settings.closeToTray && tray) {
      event.preventDefault();
      win.hide();
    }
  });
  win.on('closed', () => {
    if (mainWindow === win) mainWindow = null;
  });
  win.webContents.setWindowOpenHandler(({ url }) => {
    void shell.openExternal(url);
    return { action: 'deny' };
  });

  if (isDev && process.env.VITE_DEV_SERVER_URL) {
    void win.loadURL(process.env.VITE_DEV_SERVER_URL);
  } else {
    void win.loadFile(path.join(__dirname, '../../dist/renderer/index.html'));
  }
  return win;
}

function buildSessionManager(): SessionManager {
  const preloadPath = path.join(__dirname, '../preload/index.js');
  const devUrl = process.env.VITE_DEV_SERVER_URL;
  const toolbarUrl =
    isDev && devUrl
      ? `${devUrl.replace(/\/+$/, '')}/?view=browser`
      : `${pathToFileURL(path.join(__dirname, '../../dist/renderer/index.html')).toString()}?view=browser`;
  return new SessionManager({
    preloadPath,
    toolbarUrl,
    profilesRoot: path.join(app.getPath('userData'), 'browser-profiles'),
  });
}

function syncTray(): void {
  const settings = settingsStore?.get();
  if (!settings) return;
  if (!settings.trayEnabled) {
    tray?.destroy();
    tray = null;
    return;
  }
  if (tray) return;
  try {
    const image = nativeImage.createFromDataURL(TRAY_ICON_DATA_URL);
    tray = new Tray(image);
    tray.setToolTip('StreamSnifferD');
    tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: '显示主窗口', click: () => showMainWindow() },
        { type: 'separator' },
        { label: '退出', click: () => app.quit() },
      ]),
    );
    tray.on('click', () => showMainWindow());
  } catch (error) {
    logger?.warn('app', `创建托盘失败：${error instanceof Error ? error.message : String(error)}`);
  }
}

function updateClipboardWatch(): void {
  const enabled = Boolean(settingsStore?.get().clipboardWatch);
  if (!enabled) {
    if (clipboardTimer) {
      clearInterval(clipboardTimer);
      clipboardTimer = undefined;
    }
    return;
  }
  if (clipboardTimer) return;
  lastClipboardLink = '';
  clipboardTimer = setInterval(() => {
    void (async () => {
      try {
        const text = (await clipboard.readText()).trim();
        if (!text || text === lastClipboardLink || !CLIPBOARD_URL_PATTERN.test(text)) return;
        lastClipboardLink = text;
        broadcast('sniff:clipboard-link', text);
        notify('检测到视频链接', '可在嗅探页导入下载。');
        logger?.info('clipboard', '剪贴板中发现播放列表链接');
      } catch {
        // 剪贴板不可读时忽略
      }
    })();
  }, 1500);
  if (typeof clipboardTimer.unref === 'function') clipboardTimer.unref();
}

function broadcastKeys(): void {
  if (manager) broadcast('keys:updated', manager.listKeys());
}

function registerIpc(
  sessionManager: SessionManager,
  tasks: TaskService,
  store: SettingsStore,
  diag: Diagnostics,
): void {
  ipcMain.handle('sniff:list-candidates', () => sessionManager.listCandidates());
  ipcMain.handle('sniff:remove-candidate', (_event, id: unknown) => {
    if (typeof id === 'string' && id) sessionManager.removeCandidate(id);
  });
  ipcMain.handle('sniff:clear-candidates', () => sessionManager.clearCandidates());
  ipcMain.handle('sniff:open-embedded', (_event, url: unknown) =>
    sessionManager.openEmbeddedBrowser(typeof url === 'string' && url.trim() ? url : undefined),
  );
  ipcMain.handle('sniff:attach-cdp', (_event, raw: unknown) => {
    const request = (typeof raw === 'object' && raw ? raw : {}) as Partial<AttachCdpRequest>;
    return sessionManager.attachCdp({
      port: typeof request.port === 'number' ? request.port : Number.NaN,
      ...(request.browser ? { browser: request.browser } : {}),
    });
  });
  ipcMain.handle('sniff:detach-cdp', () => sessionManager.detachCdp());
  ipcMain.handle('sniff:discover-browsers', () => discoverExternalBrowsers());
  ipcMain.handle('sniff:launch-external', (_event, raw: unknown) => {
    const request = (typeof raw === 'object' && raw ? raw : {}) as Partial<LaunchExternalBrowserRequest>;
    const kind =
      request.browser === 'chrome' || request.browser === 'edge' || request.browser === 'yandex'
        ? request.browser
        : null;
    if (!kind) return { ok: false, error: '不支持的浏览器。' };
    const current = store.get();
    const discovered = discoverExternalBrowsers().find((item) => item.kind === kind && item.found);
    const customPath = current.browserCustomPath.trim();
    const executablePath = discovered?.executablePath ?? (customPath || undefined);
    const url =
      typeof request.url === 'string' && /^https?:\/\//i.test(request.url.trim())
        ? request.url.trim()
        : undefined;
    return sessionManager.launchExternalBrowser({
      browser: kind,
      port: current.cdpPort,
      ...(executablePath ? { executablePath } : {}),
      ...(url ? { url } : {}),
    });
  });
  ipcMain.handle('sniff:import-manual', (_event, raw: unknown) => {
    const request = (typeof raw === 'object' && raw ? raw : {}) as Partial<ManualImportRequest>;
    return sessionManager.importManual({
      url: typeof request.url === 'string' ? request.url : '',
      ...(typeof request.referer === 'string' && request.referer.trim() ? { referer: request.referer } : {}),
      ...(typeof request.userAgent === 'string' && request.userAgent.trim() ? { userAgent: request.userAgent } : {}),
      ...(typeof request.cookie === 'string' && request.cookie.trim() ? { cookie: request.cookie } : {}),
    });
  });
  ipcMain.handle('sniff:preview-cookies', (_event, raw: unknown) => {
    if (typeof raw !== 'string') return { ok: false, error: 'Cookie 文件内容无效。' };
    try {
      const parsed = parseCookieImport(raw);
      const domains = [...new Set(parsed.cookies.map((cookie) => cookie.domain))].sort();
      return {
        ok: true,
        count: parsed.cookies.length,
        skipped: parsed.skipped,
        domains,
        ...(parsed.userAgent ? { userAgent: parsed.userAgent } : {}),
        ...(parsed.pageUrl ? { pageUrl: parsed.pageUrl } : {}),
      };
    } catch (error) {
      return {
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  });
  ipcMain.handle('sniff:export-cookies', async (_event, rawFormat: unknown) => {
    const format: CookieFormat = rawFormat === 'netscape' ? 'netscape' : 'json';
    const result = await sessionManager.exportCookies(format);
    if (!result.ok || typeof result.json !== 'string') return result;
    const stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 16);
    const extension = format === 'netscape' ? 'txt' : 'json';
    const filename = `streamsniffer-cookies-${stamp}.${extension}`;
    const e2eDir = process.env.SNIFF_E2E_COOKIE_EXPORT_DIR;
    let target: string;
    if (e2eDir) {
      await mkdir(e2eDir, { recursive: true }).catch(() => undefined);
      target = path.join(e2eDir, filename);
    } else {
      const options: SaveDialogOptions = {
        title: '导出 Cookie',
        defaultPath: path.join(app.getPath('downloads'), filename),
        filters:
          format === 'netscape'
            ? [{ name: 'Netscape Cookie 文件', extensions: ['txt'] }]
            : [{ name: 'JSON', extensions: ['json'] }],
      };
      const picked =
        mainWindow && !mainWindow.isDestroyed()
          ? await dialog.showSaveDialog(mainWindow, options)
          : await dialog.showSaveDialog(options);
      if (picked.canceled || !picked.filePath) {
        return { ok: false, error: '已取消导出 Cookie。' };
      }
      target = picked.filePath;
    }
    try {
      await writeFile(target, result.json, { encoding: 'utf8', mode: 0o600 });
      if (process.platform !== 'win32') await chmod(target, 0o600).catch(() => undefined);
      return { ok: true, count: result.count, path: target };
    } catch (error) {
      return {
        ok: false,
        error: `写入 Cookie 文件失败：${error instanceof Error ? error.message : String(error)}`,
      };
    }
  });
  ipcMain.handle('sniff:import-cookies', (_event, raw: unknown) => {
    if (typeof raw !== 'string') return { ok: false, error: 'Cookie 文件内容无效。' };
    return sessionManager.importCookies(raw);
  });

  ipcMain.on('browser:navigate', (_event, url: unknown) => {
    if (typeof url === 'string') sessionManager.browserNavigate(url);
  });
  ipcMain.on('browser:back', () => sessionManager.browserBack());
  ipcMain.on('browser:forward', () => sessionManager.browserForward());
  ipcMain.on('browser:reload', () => sessionManager.browserReload());
  ipcMain.handle('browser:clear', () => sessionManager.clearBrowser());
  ipcMain.handle('browser:get-state', () => sessionManager.getBrowserState());

  ipcMain.handle('tasks:list', () => tasks.listTasks());
  ipcMain.handle('tasks:start', (_event, raw: unknown) => {
    const request = (typeof raw === 'object' && raw ? raw : {}) as Partial<StartDownloadRequest>;
    if (typeof request.candidateId !== 'string' || !request.candidateId) {
      return { ok: false, error: '缺少候选标识。' };
    }
    const optionalIndex = (value: unknown): number | undefined =>
      typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : undefined;
    const audioIndex = optionalIndex(request.audioIndex);
    const subtitleIndex = optionalIndex(request.subtitleIndex);
    return tasks.startDownload({
      candidateId: request.candidateId,
      ...(typeof request.variantIndex === 'number' && Number.isFinite(request.variantIndex)
        ? { variantIndex: request.variantIndex }
        : {}),
      ...(audioIndex !== undefined ? { audioIndex } : {}),
      ...(subtitleIndex !== undefined ? { subtitleIndex } : {}),
      ...(typeof request.title === 'string' && request.title.trim() ? { title: request.title } : {}),
    });
  });
  const taskAction =
    (action: (taskId: string) => Promise<OperationResult>) =>
    (_event: unknown, taskId: unknown): Promise<OperationResult> | OperationResult => {
      if (typeof taskId !== 'string' || !taskId) return { ok: false, error: '无效的任务标识。' };
      return action(taskId);
    };
  ipcMain.handle('tasks:pause', taskAction((id) => tasks.pause(id)));
  ipcMain.handle('tasks:resume', taskAction((id) => tasks.resume(id)));
  ipcMain.handle('tasks:retry', taskAction((id) => tasks.retry(id)));
  ipcMain.handle('tasks:cancel', taskAction((id) => tasks.cancel(id)));
  ipcMain.handle('tasks:remove', taskAction((id) => tasks.remove(id)));
  ipcMain.handle('tasks:open-folder', taskAction(async (id) => tasks.openFolder(id)));
  ipcMain.handle('tasks:open-output', taskAction((id) => tasks.openOutput(id)));

  ipcMain.handle('keys:list', () => sessionManager.listKeys());
  ipcMain.handle('keys:set-manual', (_event, raw: unknown) => {
    const input = (typeof raw === 'object' && raw ? raw : {}) as Partial<ManualKeyInput>;
    const format = MANUAL_KEY_FORMATS.includes(input.format as ManualKeyFormat)
      ? (input.format as ManualKeyFormat)
      : 'auto';
    const result = sessionManager.setManualKey({
      uri: typeof input.uri === 'string' && input.uri.trim() ? input.uri : '*',
      key: typeof input.key === 'string' ? input.key : '',
      format,
    });
    broadcastKeys();
    return result;
  });
  ipcMain.handle('keys:clear-manual', (_event, uri: unknown) => {
    const result = sessionManager.clearManualKey(
      typeof uri === 'string' && uri.trim() ? uri : undefined,
    );
    broadcastKeys();
    return result;
  });

  ipcMain.handle('settings:get', () => store.get());
  ipcMain.handle('settings:update', async (_event, raw: unknown) => {
    const patch = (typeof raw === 'object' && raw ? raw : {}) as AppSettingsPatch;
    try {
      await store.update(patch);
      return { ok: true };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  });
  ipcMain.handle('settings:reset', async () => {
    try {
      return await store.reset();
    } catch (error) {
      logger?.warn('settings', `重置设置失败：${error instanceof Error ? error.message : String(error)}`);
      return store.get();
    }
  });
  ipcMain.handle('settings:accept-compliance', () => store.setComplianceAccepted());
  ipcMain.handle('settings:pick-directory', async () => {
    const options: OpenDialogOptions = {
      title: '选择输出目录',
      properties: ['openDirectory', 'createDirectory'],
      defaultPath: store.get().downloads.outputDir || app.getPath('downloads'),
    };
    const result =
      mainWindow && !mainWindow.isDestroyed()
        ? await dialog.showOpenDialog(mainWindow, options)
        : await dialog.showOpenDialog(options);
    return result.canceled ? null : (result.filePaths[0] ?? null);
  });
  ipcMain.handle('settings:pick-file', async () => {
    const options: OpenDialogOptions = {
      title: '选择浏览器可执行文件',
      properties: ['openFile'],
    };
    const result =
      mainWindow && !mainWindow.isDestroyed()
        ? await dialog.showOpenDialog(mainWindow, options)
        : await dialog.showOpenDialog(options);
    return result.canceled ? null : (result.filePaths[0] ?? null);
  });

  ipcMain.handle('diagnostics:summary', () => diag.summary());
  ipcMain.handle('diagnostics:logs', () => diag.getLogs());
  ipcMain.handle('diagnostics:clear-logs', () => {
    diag.clearLogs();
    return { ok: true };
  });
  ipcMain.handle('diagnostics:export-zip', () => diag.exportZip());
  ipcMain.handle('diagnostics:copy-summary', async () => {
    try {
      const summary = await diag.summary();
      await clipboard.writeText(diag.summaryText(summary));
      return { ok: true, message: '已复制诊断摘要。' };
    } catch (error) {
      return {
        ok: false,
        error: `复制失败：${error instanceof Error ? error.message : String(error)}`,
      };
    }
  });
}

async function bootstrap(): Promise<void> {
  const userData = app.getPath('userData');
  settingsStore = new SettingsStore({ filePath: path.join(userData, 'settings.json') });
  await settingsStore.init();
  const appLogger = new Logger({ onEntry: (entry) => broadcast('diagnostics:log', entry) });
  logger = appLogger;

  manager = buildSessionManager();
  manager.onCandidates((candidates) => {
    broadcast('sniff:candidates', candidates);
    broadcastKeys();
  });

  taskService = new TaskService({
    tasksRoot: path.join(userData, 'tasks'),
    defaultOutputDir: path.join(app.getPath('downloads'), 'StreamSnifferD'),
    settingsStore,
    sessionManager: manager,
    logger: appLogger,
    notify,
    openFolder: (outputPath) => shell.showItemInFolder(outputPath),
    openOutput: (outputPath) => shell.openPath(outputPath),
  });
  await taskService.init();
  taskService.onChange((views) => broadcast('tasks:updated', views));

  diagnostics = new Diagnostics({
    logger: appLogger,
    settingsStore,
    environment: {
      appVersion: app.getVersion(),
      electronVersion: process.versions.electron ?? '-',
      chromeVersion: process.versions.chrome ?? '-',
      nodeVersion: process.versions.node,
      platform: process.platform,
      arch: process.arch,
      osRelease: os.release(),
      locale: app.getLocale(),
    },
    getCandidates: () => manager?.listCandidates() ?? [],
    getTasks: () => taskService?.listTasks() ?? [],
    getKeys: () => manager?.listKeys() ?? [],
    checkFfmpeg,
    exportDir: path.join(app.getPath('downloads'), 'StreamSnifferD-Diagnostics'),
  });

  registerIpc(manager, taskService, settingsStore, diagnostics);

  settingsStore.onChanged((next) => {
    broadcast('settings:changed', next);
    applyTheme();
    syncTray();
    updateClipboardWatch();
  });

  applyTheme();
  mainWindow = createMainWindow();
  syncTray();
  updateClipboardWatch();
  appLogger.info('app', `StreamSnifferD ${app.getVersion()} 启动完成`);
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  if (process.platform === 'win32') app.setAppUserModelId('com.streamsnifferd.app');

  app.on('second-instance', () => {
    showMainWindow();
  });

  void app.whenReady().then(bootstrap).catch((error: unknown) => {
    console.error('[app] 启动失败：', error);
    app.quit();
  });

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) showMainWindow();
  });

  app.on('before-quit', (event) => {
    if (shutdownStarted) return;
    event.preventDefault();
    shutdownStarted = true;
    void (async () => {
      try {
        await taskService?.shutdown();
      } catch {
        // 忽略退出前暂停失败
      }
      if (clipboardTimer) {
        clearInterval(clipboardTimer);
        clipboardTimer = undefined;
      }
      manager?.dispose();
      manager = null;
      tray?.destroy();
      tray = null;
      app.quit();
    })();
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
}
