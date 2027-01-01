export type ErrorCode =
  | 'KEY_DRM_UNSUPPORTED'
  | 'DRM_DETECTED'
  | 'KEY_AUTH_REQUIRED'
  | 'KEY_FORBIDDEN'
  | 'KEY_CORS_BLOCKED'
  | 'KEY_FORMAT_INVALID'
  | 'KEY_LENGTH_INVALID'
  | 'KEY_FETCH_FAILED'
  | 'KEY_TIMEOUT'
  | 'PLAYLIST_UNSUPPORTED'
  | 'PLAYLIST_FETCH_FAILED'
  | 'SEGMENT_HTTP'
  | 'SEGMENT_TIMEOUT'
  | 'SEGMENT_RANGE_UNSUPPORTED'
  | 'FFMPEG_MISSING'
  | 'FFMPEG_FAILED'
  | 'LIVE_PLAYLIST_CHANGED'
  | 'LIVE_DURATION_LIMIT'
  | 'TASK_CANCELED'
  | 'INTERNAL';

export interface AppErrorShape {
  code: ErrorCode;
  message: string;
  detail?: string;
  httpStatus?: number;
  retryable?: boolean;
}

/** 以固定错误码包装错误；message 为面向用户的中文可诊断信息。 */
export class AppError extends Error implements AppErrorShape {
  readonly code: ErrorCode;
  readonly detail?: string;
  readonly httpStatus?: number;
  readonly retryable?: boolean;

  constructor(shape: AppErrorShape, options?: { cause?: unknown }) {
    super(shape.message, options?.cause === undefined ? undefined : { cause: options.cause });
    this.name = 'AppError';
    this.code = shape.code;
    this.detail = shape.detail;
    this.httpStatus = shape.httpStatus;
    this.retryable = shape.retryable;
  }
}

export function makeError(
  code: ErrorCode,
  message: string,
  extra?: Omit<AppErrorShape, 'code' | 'message'>,
  cause?: unknown,
): AppError {
  return new AppError({ code, message, ...extra }, { cause });
}

export function isAppError(value: unknown): value is AppError {
  return value instanceof AppError;
}
