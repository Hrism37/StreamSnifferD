import { contextBridge } from 'electron';
import type { StreamSnifferApi } from '../shared/api';

const api: StreamSnifferApi = {
  version: '0.1.0',
  platform: process.platform,
  ping: () => 'pong',
};

contextBridge.exposeInMainWorld('streamsniffer', api);
