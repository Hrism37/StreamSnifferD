import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { app, BrowserWindow, ipcMain, shell } from 'electron';
import type { AttachCdpRequest } from '../shared/api';
import { SessionManager } from './session/SessionManager';

const isDev = !app.isPackaged && Boolean(process.env.VITE_DEV_SERVER_URL);
let mainWindow: BrowserWindow | null = null;
let manager: SessionManager | null = null;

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
  return new SessionManager({ preloadPath, toolbarUrl });
}

function registerIpc(sessionManager: SessionManager): void {
  ipcMain.handle('sniff:list-candidates', () => sessionManager.listCandidates());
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

  ipcMain.on('browser:navigate', (_event, url: unknown) => {
    if (typeof url === 'string') sessionManager.browserNavigate(url);
  });
  ipcMain.on('browser:back', () => sessionManager.browserBack());
  ipcMain.on('browser:forward', () => sessionManager.browserForward());
  ipcMain.on('browser:reload', () => sessionManager.browserReload());
  ipcMain.handle('browser:clear', () => sessionManager.clearBrowser());
  ipcMain.handle('browser:get-state', () => sessionManager.getBrowserState());
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  });

  void app.whenReady().then(() => {
    const sessionManager = buildSessionManager();
    manager = sessionManager;
    sessionManager.onCandidates((candidates) => {
      for (const win of BrowserWindow.getAllWindows()) {
        if (!win.isDestroyed()) win.webContents.send('sniff:candidates', candidates);
      }
    });
    registerIpc(sessionManager);

    mainWindow = createMainWindow();
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        mainWindow = createMainWindow();
      }
    });
  });

  app.on('before-quit', () => {
    manager?.dispose();
    manager = null;
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
}
