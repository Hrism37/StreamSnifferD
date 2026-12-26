import { describe, expect, it } from 'vitest';
import {
  DEFAULT_CONCURRENCY,
  MAX_CONCURRENCY,
  MIN_CONCURRENCY,
  clampConcurrency,
  clampRetries,
} from '../../src/shared/constants';
import { AppError, isAppError, makeError } from '../../src/shared/errors';

describe('constants', () => {
  it('clamps concurrency into 1..32', () => {
    expect(clampConcurrency(0)).toBe(MIN_CONCURRENCY);
    expect(clampConcurrency(100)).toBe(MAX_CONCURRENCY);
    expect(clampConcurrency(7.9)).toBe(7);
    expect(clampConcurrency(Number.NaN)).toBe(DEFAULT_CONCURRENCY);
  });

  it('clamps retries into 0..20', () => {
    expect(clampRetries(-1)).toBe(0);
    expect(clampRetries(99)).toBe(20);
    expect(clampRetries(Number.POSITIVE_INFINITY)).toBe(5);
  });
});

describe('errors', () => {
  it('builds typed AppError with code and message', () => {
    const err = makeError('KEY_LENGTH_INVALID', '密钥长度必须是 16 字节', {
      httpStatus: 200,
      retryable: false,
    });
    expect(err).toBeInstanceOf(AppError);
    expect(isAppError(err)).toBe(true);
    expect(err.code).toBe('KEY_LENGTH_INVALID');
    expect(err.message).toBe('密钥长度必须是 16 字节');
    expect(err.httpStatus).toBe(200);
    expect(err.retryable).toBe(false);
  });
});
