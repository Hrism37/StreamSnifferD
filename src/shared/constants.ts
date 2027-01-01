export const APP_NAME = 'StreamSnifferD';
export const APP_VERSION = '0.1.0';

export const MIN_CONCURRENCY = 1;
export const MAX_CONCURRENCY = 32;
export const DEFAULT_CONCURRENCY = 8;

export const MIN_RETRIES = 0;
export const MAX_RETRIES = 20;
export const DEFAULT_RETRIES = 5;

export const DEFAULT_CONNECT_TIMEOUT_MS = 20_000;
export const DEFAULT_IDLE_TIMEOUT_MS = 30_000;
export const DEFAULT_LIVE_MAX_SECONDS = 600;

export const DEFAULT_CDP_PORT = 9222;
export const EMBEDDED_PARTITION = 'persist:streamsniffer-embedded';

/** 把并发数夹到合法范围（整数）。 */
export function clampConcurrency(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_CONCURRENCY;
  return Math.min(MAX_CONCURRENCY, Math.max(MIN_CONCURRENCY, Math.trunc(value)));
}

/** 把重试次数夹到合法范围（整数）。 */
export function clampRetries(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_RETRIES;
  return Math.min(MAX_RETRIES, Math.max(MIN_RETRIES, Math.trunc(value)));
}
