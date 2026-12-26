import type { MediaCandidate } from './types';

export interface BrowserState {
  url: string;
  title: string;
  canGoBack: boolean;
  canGoForward: boolean;
  loading: boolean;
}

export type CdpBrowserKind = 'chrome' | 'edge' | 'yandex' | 'custom';

export interface AttachCdpRequest {
  port: number;
  browser?: CdpBrowserKind;
}

export interface AttachCdpResult {
  ok: boolean;
  targetUrl?: string;
  error?: string;
}

export interface SniffApi {
  listCandidates(): Promise<MediaCandidate[]>;
  /** 订阅候选列表变化；返回取消订阅函数 */
  onCandidates(listener: (candidates: MediaCandidate[]) => void): () => void;
  openEmbeddedBrowser(url?: string): Promise<void>;
  attachCdp(request: AttachCdpRequest): Promise<AttachCdpResult>;
  detachCdp(): Promise<void>;
}

export interface BrowserApi {
  navigate(url: string): void;
  back(): void;
  forward(): void;
  reload(): void;
  clear(): Promise<void>;
  getState(): Promise<BrowserState>;
  onState(listener: (state: BrowserState) => void): () => void;
}

export interface StreamSnifferApi {
  readonly version: string;
  readonly platform: string;
  ping(): string;
  sniff: SniffApi;
  browser: BrowserApi;
}
