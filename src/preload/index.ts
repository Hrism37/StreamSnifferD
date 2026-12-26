import { contextBridge, ipcRenderer } from 'electron';
import type {
  AttachCdpRequest,
  AttachCdpResult,
  BrowserState,
  SniffApi,
  StreamSnifferApi,
} from '../shared/api';
import type { MediaCandidate } from '../shared/types';

const sniff: SniffApi = {
  listCandidates: () => ipcRenderer.invoke('sniff:list-candidates') as Promise<MediaCandidate[]>,
  onCandidates: (listener) => {
    const handler = (_event: unknown, candidates: MediaCandidate[]) => listener(candidates);
    ipcRenderer.on('sniff:candidates', handler);
    return () => {
      ipcRenderer.removeListener('sniff:candidates', handler);
    };
  },
  openEmbeddedBrowser: (url) =>
    ipcRenderer.invoke('sniff:open-embedded', url) as Promise<void>,
  attachCdp: (request: AttachCdpRequest) =>
    ipcRenderer.invoke('sniff:attach-cdp', request) as Promise<AttachCdpResult>,
  detachCdp: () => ipcRenderer.invoke('sniff:detach-cdp') as Promise<void>,
};

const browser = {
  navigate: (url: string) => ipcRenderer.send('browser:navigate', url),
  back: () => ipcRenderer.send('browser:back'),
  forward: () => ipcRenderer.send('browser:forward'),
  reload: () => ipcRenderer.send('browser:reload'),
  clear: () => ipcRenderer.invoke('browser:clear') as Promise<void>,
  getState: () => ipcRenderer.invoke('browser:get-state') as Promise<BrowserState>,
  onState: (listener: (state: BrowserState) => void) => {
    const handler = (_event: unknown, state: BrowserState) => listener(state);
    ipcRenderer.on('browser:state', handler);
    return () => {
      ipcRenderer.removeListener('browser:state', handler);
    };
  },
};

const api: StreamSnifferApi = {
  version: '0.1.0',
  platform: process.platform,
  ping: () => 'pong',
  sniff,
  browser,
};

contextBridge.exposeInMainWorld('streamsniffer', api);
