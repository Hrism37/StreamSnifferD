import { describe, expect, it } from 'vitest';
import {
  DEFAULT_CONCURRENCY,
  MAX_CONCURRENCY,
  MIN_CONCURRENCY,
  clampConcurrency,
  clampRetries,
  DEFAULT_RETRIES,
  MAX_RETRIES,
  MIN_RETRIES,
} from '../../src/shared/constants';
import { defaultEngineSettings } from '../../src/main/download/DownloadEngine';

describe('constants', () => {
  it('clamps concurrency to the 1..32 range and truncates fractions', () => {
    expect(MIN_CONCURRENCY).toBe(1);
    expect(MAX_CONCURRENCY).toBe(32);
    expect(clampConcurrency(0)).toBe(1);
    expect(clampConcurrency(-5)).toBe(1);
    expect(clampConcurrency(1)).toBe(1);
    expect(clampConcurrency(8)).toBe(8);
    expect(clampConcurrency(3.9)).toBe(3);
    expect(clampConcurrency(32)).toBe(32);
    expect(clampConcurrency(33)).toBe(32);
    expect(clampConcurrency(1000)).toBe(32);
    expect(clampConcurrency(Number.NaN)).toBe(DEFAULT_CONCURRENCY);
    expect(clampConcurrency(Number.POSITIVE_INFINITY)).toBe(DEFAULT_CONCURRENCY);
  });

  it('clamps retries and engine settings to their valid ranges', () => {
    expect(clampRetries(-1)).toBe(MIN_RETRIES);
    expect(clampRetries(99)).toBe(MAX_RETRIES);
    expect(clampRetries(Number.NaN)).toBe(DEFAULT_RETRIES);
    expect(defaultEngineSettings({ concurrency: 40 }).concurrency).toBe(32);
    expect(defaultEngineSettings({ concurrency: 0 }).concurrency).toBe(1);
    expect(defaultEngineSettings({ concurrency: 4.7 }).concurrency).toBe(4);
    expect(defaultEngineSettings({ concurrency: Number.NaN }).concurrency).toBe(DEFAULT_CONCURRENCY);
  });
});
