import type { StreamSnifferApi } from '../shared/api';

declare global {
  interface Window {
    streamsniffer?: StreamSnifferApi;
  }
}

export {};
