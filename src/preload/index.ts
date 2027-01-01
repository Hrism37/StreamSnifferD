import { contextBridge, ipcRenderer } from 'electron';
import type {
  AttachCdpRequest,
  AttachCdpResult,
  BrowserDiscoveryInfo,
  BrowserState,
  CookieExportResult,
  CookieFormat,
  CookieImportResult,
  CookiePreviewResult,
  DiagnosticsApi,
  DiagnosticsSummary,
  KeysApi,
  LaunchExternalBrowserRequest,
  SettingsApi,
  SniffApi,
  StreamSnifferApi,
  TasksApi,
} from '../shared/api';
import type { AppSettings, AppSettingsPatch } from '../shared/settings';
import type {
  KeySummary,
  LogEntry,
  ManualImportRequest,
  ManualImportResult,
  ManualKeyInput,
  ManualKeyResult,
  MediaCandidate,
  OperationResult,
  StartDownloadRequest,
  StartDownloadResult,
  TaskView,
} from '../shared/types';

function subscribe<T>(channel: string, listener: (payload: T) => void): () => void {
  const handler = (_event: unknown, payload: T): void => listener(payload);
  ipcRenderer.on(channel, handler);
  return () => {
    ipcRenderer.removeListener(channel, handler);
  };
}

const sniff: SniffApi = {
  listCandidates: () => ipcRenderer.invoke('sniff:list-candidates') as Promise<MediaCandidate[]>,
  removeCandidate: (id: string) => ipcRenderer.invoke('sniff:remove-candidate', id) as Promise<void>,
  clearCandidates: () => ipcRenderer.invoke('sniff:clear-candidates') as Promise<void>,
  onCandidates: (listener) => subscribe<MediaCandidate[]>('sniff:candidates', listener),
  openEmbeddedBrowser: (url) =>
    ipcRenderer.invoke('sniff:open-embedded', url) as Promise<void>,
  attachCdp: (request: AttachCdpRequest) =>
    ipcRenderer.invoke('sniff:attach-cdp', request) as Promise<AttachCdpResult>,
  detachCdp: () => ipcRenderer.invoke('sniff:detach-cdp') as Promise<void>,
  discoverBrowsers: () =>
    ipcRenderer.invoke('sniff:discover-browsers') as Promise<BrowserDiscoveryInfo[]>,
  launchExternalBrowser: (request: LaunchExternalBrowserRequest) =>
    ipcRenderer.invoke('sniff:launch-external', request) as Promise<AttachCdpResult>,
  importManual: (request: ManualImportRequest) =>
    ipcRenderer.invoke('sniff:import-manual', request) as Promise<ManualImportResult>,
  exportCookies: (format?: CookieFormat) =>
    ipcRenderer.invoke('sniff:export-cookies', format ?? 'json') as Promise<CookieExportResult>,
  previewCookies: (text: string) =>
    ipcRenderer.invoke('sniff:preview-cookies', text) as Promise<CookiePreviewResult>,
  importCookies: (json: string) =>
    ipcRenderer.invoke('sniff:import-cookies', json) as Promise<CookieImportResult>,
  onClipboardLink: (listener) => subscribe<string>('sniff:clipboard-link', listener),
};

const browser = {
  navigate: (url: string) => ipcRenderer.send('browser:navigate', url),
  back: () => ipcRenderer.send('browser:back'),
  forward: () => ipcRenderer.send('browser:forward'),
  reload: () => ipcRenderer.send('browser:reload'),
  clear: () => ipcRenderer.invoke('browser:clear') as Promise<void>,
  getState: () => ipcRenderer.invoke('browser:get-state') as Promise<BrowserState>,
  onState: (listener: (state: BrowserState) => void) => subscribe<BrowserState>('browser:state', listener),
};

const tasks: TasksApi = {
  list: () => ipcRenderer.invoke('tasks:list') as Promise<TaskView[]>,
  onTasks: (listener) => subscribe<TaskView[]>('tasks:updated', listener),
  start: (request: StartDownloadRequest) =>
    ipcRenderer.invoke('tasks:start', request) as Promise<StartDownloadResult>,
  pause: (taskId) => ipcRenderer.invoke('tasks:pause', taskId) as Promise<OperationResult>,
  resume: (taskId) => ipcRenderer.invoke('tasks:resume', taskId) as Promise<OperationResult>,
  retry: (taskId) => ipcRenderer.invoke('tasks:retry', taskId) as Promise<OperationResult>,
  cancel: (taskId) => ipcRenderer.invoke('tasks:cancel', taskId) as Promise<OperationResult>,
  remove: (taskId) => ipcRenderer.invoke('tasks:remove', taskId) as Promise<OperationResult>,
  openFolder: (taskId) => ipcRenderer.invoke('tasks:open-folder', taskId) as Promise<OperationResult>,
  openOutput: (taskId) => ipcRenderer.invoke('tasks:open-output', taskId) as Promise<OperationResult>,
};

const keys: KeysApi = {
  list: () => ipcRenderer.invoke('keys:list') as Promise<KeySummary[]>,
  onKeys: (listener) => subscribe<KeySummary[]>('keys:updated', listener),
  setManual: (input: ManualKeyInput) =>
    ipcRenderer.invoke('keys:set-manual', input) as Promise<ManualKeyResult>,
  clearManual: (uri) => ipcRenderer.invoke('keys:clear-manual', uri) as Promise<OperationResult>,
};

const settings: SettingsApi = {
  get: () => ipcRenderer.invoke('settings:get') as Promise<AppSettings>,
  onChanged: (listener) => subscribe<AppSettings>('settings:changed', listener),
  update: (patch: AppSettingsPatch) =>
    ipcRenderer.invoke('settings:update', patch) as Promise<OperationResult>,
  reset: () => ipcRenderer.invoke('settings:reset') as Promise<AppSettings>,
  acceptCompliance: () => ipcRenderer.invoke('settings:accept-compliance') as Promise<AppSettings>,
  pickDirectory: () => ipcRenderer.invoke('settings:pick-directory') as Promise<string | null>,
  pickFile: () => ipcRenderer.invoke('settings:pick-file') as Promise<string | null>,
};

const diagnostics: DiagnosticsApi = {
  getSummary: () => ipcRenderer.invoke('diagnostics:summary') as Promise<DiagnosticsSummary>,
  getLogs: () => ipcRenderer.invoke('diagnostics:logs') as Promise<LogEntry[]>,
  onLog: (listener) => subscribe<LogEntry>('diagnostics:log', listener),
  clearLogs: () => ipcRenderer.invoke('diagnostics:clear-logs') as Promise<void>,
  exportZip: () => ipcRenderer.invoke('diagnostics:export-zip') as Promise<OperationResult>,
  copySummary: () => ipcRenderer.invoke('diagnostics:copy-summary') as Promise<OperationResult>,
};

const api: StreamSnifferApi = {
  version: '0.1.0',
  platform: process.platform,
  ping: () => 'pong',
  sniff,
  browser,
  tasks,
  keys,
  settings,
  diagnostics,
};

contextBridge.exposeInMainWorld('streamsniffer', api);
