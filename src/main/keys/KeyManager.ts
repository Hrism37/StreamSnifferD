import { isAppError, makeError, type AppError } from '../../shared/errors';
import type { KeyInfo, KeyRecord, KeySource, Segment } from '../../shared/types';
import {
  TransportError,
  contentTypeOf,
  readResponseBuffer,
  type SessionTransport,
} from '../session/SessionTransport';
import { keyFingerprint, normalizeKeyResponse } from './keyFormat';

export interface KeyManagerOptions {
  /** 用于主动补拉密钥的传输层（Node 或 Electron 会话）。 */
  transport?: SessionTransport;
  /** 嗅探阶段已观察到的密钥响应体：url → body。 */
  observedBodies?: Record<string, Buffer> | Map<string, Buffer>;
  /** 嵌入页/扩展内页面内 fetch 桥（CORS 失败时的兜底，不读 Cookie）。 */
  bridge?: (keyInfo: Required<Pick<KeyInfo, 'uri'>> & KeyInfo) => Promise<Buffer | null | undefined>;
  /** 用户手动提供的密钥：url 或 '*'。 */
  manualKeys?: Record<string, Buffer>;
  timeoutMs?: number;
  maxKeyBytes?: number;
  allowRefetch?: boolean;
}

export interface ResolvedKey {
  key: Buffer;
  source: KeySource;
  fingerprint: string;
  uri: string;
}

const DEFAULT_TIMEOUT_MS = 20_000;
const DEFAULT_MAX_KEY_BYTES = 8192;

const ERROR_PRIORITY: Record<string, number> = {
  KEY_AUTH_REQUIRED: 1,
  KEY_FORBIDDEN: 2,
  KEY_CORS_BLOCKED: 3,
  KEY_TIMEOUT: 4,
  KEY_LENGTH_INVALID: 5,
  KEY_FORMAT_INVALID: 6,
  KEY_FETCH_FAILED: 7,
};

function toBridgeError(error: unknown): AppError {
  if (isAppError(error)) return error;
  if (error instanceof TransportError) return toAppError(error);
  const detail = error instanceof Error ? error.message : String(error);
  if (/timeout|timed out/i.test(detail)) {
    return makeError('KEY_TIMEOUT', '页面内获取密钥超时，请改用「手动密钥」。', { retryable: false, detail }, error);
  }
  return makeError('KEY_CORS_BLOCKED', '页面内获取密钥失败（可能被跨域限制阻止），请在内置浏览器中播放后重试，或在「密钥」页手动填写。', {
    retryable: false,
    detail,
  }, error);
}

function pickPrimaryError(errors: AppError[]): AppError | undefined {
  if (errors.length === 0) return undefined;
  return [...errors].sort((a, b) => (ERROR_PRIORITY[a.code] ?? 99) - (ERROR_PRIORITY[b.code] ?? 99))[0];
}

function toAppError(error: unknown): AppError {
  if (error instanceof TransportError) {
    if (error.reason === 'timeout') {
      return makeError('KEY_TIMEOUT', '获取密钥超时，请检查网络或稍后重试。', { retryable: true, detail: error.message }, error);
    }
    if (error.reason === 'canceled') {
      return makeError('TASK_CANCELED', '已取消', { retryable: false });
    }
    return makeError('KEY_FETCH_FAILED', `密钥请求失败：${error.message}`, { retryable: true, detail: error.message }, error);
  }
  if (isAppError(error)) return error;
  return makeError('KEY_FETCH_FAILED', '获取密钥失败，请稍后重试或手动填写密钥。', { retryable: true, detail: String(error) }, error);
}

/**
 * 密钥获取器。对同一密钥 URI 的请求做缓存，获取顺序：
 * 观察到的响应 → 主动补拉（Observe→Refetch）→ 页面内桥 → 手动密钥。
 * 不读取/导出 Cookie，不绕过 DRM。
 */
export class KeyManager {
  private readonly cache = new Map<string, ResolvedKey>();
  private readonly failures = new Map<string, AppError>();
  private readonly observed: Map<string, Buffer>;
  private readonly manual: Map<string, Buffer>;
  private readonly transport?: SessionTransport;
  private readonly bridge?: KeyManagerOptions['bridge'];
  private readonly timeoutMs: number;
  private readonly maxKeyBytes: number;
  private readonly allowRefetch: boolean;

  constructor(options: KeyManagerOptions = {}) {
    this.transport = options.transport;
    this.bridge = options.bridge;
    this.observed = options.observedBodies instanceof Map ? new Map(options.observedBodies) : new Map(Object.entries(options.observedBodies ?? {}));
    this.manual = new Map(Object.entries(options.manualKeys ?? {}));
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.maxKeyBytes = options.maxKeyBytes ?? DEFAULT_MAX_KEY_BYTES;
    this.allowRefetch = options.allowRefetch ?? true;
  }

  setObservedBody(uri: string, body: Buffer): void {
    this.observed.set(uri, Buffer.from(body));
    this.cache.delete(uri);
    this.failures.delete(uri);
  }

  setManualKey(uri: string, key: Buffer): void {
    this.manual.set(uri, Buffer.from(key));
    this.cache.delete(uri);
    this.failures.delete(uri);
  }

  clear(): void {
    this.cache.clear();
    this.failures.clear();
  }

  get(uri: string): ResolvedKey | undefined {
    return this.cache.get(uri);
  }

  /** 解析分片密钥；无密钥返回 null，DRM 抛 DRM_DETECTED。 */
  async resolveForSegment(segment: Segment): Promise<ResolvedKey | null> {
    const keyInfo = segment.key;
    if (!keyInfo) return null;
    if (keyInfo.declaredDrm || keyInfo.method !== 'AES-128') {
      throw makeError('DRM_DETECTED', '该视频使用 DRM 保护或非基础 AES-128 加密，本工具不支持下载。', { retryable: false });
    }
    return this.resolve(keyInfo);
  }

  async resolve(keyInfo: KeyInfo): Promise<ResolvedKey> {
    if (keyInfo.declaredDrm || keyInfo.method !== 'AES-128') {
      throw makeError('DRM_DETECTED', '该视频使用 DRM 保护或非基础 AES-128 加密，本工具不支持下载。', { retryable: false });
    }
    const uri = keyInfo.uri;
    if (!uri) {
      throw makeError('KEY_FORMAT_INVALID', '播放列表未给出密钥 URI，无法获取密钥。', { retryable: false });
    }
    const cached = this.cache.get(uri);
    if (cached) return cached;
    if (this.failures.has(uri)) {
      throw this.failures.get(uri);
    }

    const errors: AppError[] = [];

    // 1) 观察到的响应
    const observedBody = this.observed.get(uri);
    if (observedBody) {
      try {
        const normalized = normalizeKeyResponse(observedBody);
        return this.store(uri, normalized.key, 'observed');
      } catch (error) {
        errors.push(toAppError(error));
      }
    }

    // 2) 主动补拉
    if (this.allowRefetch && this.transport) {
      try {
        const fetched = await this.refetch(uri);
        const normalized = normalizeKeyResponse(fetched.body, fetched.contentType);
        return this.store(uri, normalized.key, 'refetch');
      } catch (error) {
        errors.push(toAppError(error));
      }
    }

    // 3) 页面内桥
    if (this.bridge) {
      try {
        const bridged = await this.bridge({ ...keyInfo, uri });
        if (bridged && bridged.length > 0) {
          const normalized = normalizeKeyResponse(bridged);
          return this.store(uri, normalized.key, 'bridge');
        }
      } catch (error) {
        const appError = toBridgeError(error);
        if (appError.code !== 'TASK_CANCELED') errors.push(appError);
        if (appError.code === 'TASK_CANCELED') throw appError;
      }
    }

    // 4) 手动密钥
    const manualKey = this.manual.get(uri) ?? this.manual.get('*');
    if (manualKey) {
      if (manualKey.length !== 16) {
        const error = makeError('KEY_LENGTH_INVALID', `手动密钥长度必须为 16 字节，实际 ${manualKey.length} 字节。`, { retryable: false });
        errors.push(error);
        this.failures.set(uri, error);
        throw error;
      }
      return this.store(uri, manualKey, 'manual');
    }

    const primary = pickPrimaryError(errors);
    const failure = primary ?? makeError(
      'KEY_FETCH_FAILED',
      '未能获取密钥：嗅探阶段未观察到该密钥响应，请播放视频后重试，或在「密钥」页手动填写后重新下载。',
      { retryable: false, detail: uri },
    );
    this.failures.set(uri, failure);
    throw failure;
  }

  private async refetch(uri: string): Promise<{ body: Buffer; contentType?: string }> {
    if (!this.transport) {
      throw makeError('KEY_FETCH_FAILED', '当前没有可用的传输通道', { retryable: false });
    }
    let response;
    try {
      response = await this.transport.request(uri, {
        timeoutMs: this.timeoutMs,
        maxBytes: this.maxKeyBytes,
        headers: { Accept: '*/*' },
      });
    } catch (error) {
      throw toAppError(error);
    }
    if (response.status === 401) {
      throw makeError('KEY_AUTH_REQUIRED', '密钥需要登录授权（HTTP 401）。请在内置浏览器或已登录的浏览器中播放该视频后再试。', {
        retryable: false,
        httpStatus: 401,
        detail: uri,
      });
    }
    if (response.status === 403) {
      throw makeError('KEY_FORBIDDEN', '密钥被服务器拒绝（HTTP 403）。请检查会话是否失效，或改用浏览器桥/手动密钥。', {
        retryable: false,
        httpStatus: 403,
        detail: uri,
      });
    }
    if (response.status < 200 || response.status >= 300) {
      throw makeError('KEY_FETCH_FAILED', `密钥请求失败（HTTP ${response.status}）。`, {
        retryable: response.status >= 500 || response.status === 429,
        httpStatus: response.status,
        detail: uri,
      });
    }
    try {
      const body = await readResponseBuffer(response, this.maxKeyBytes);
      return { body, contentType: contentTypeOf(response) };
    } catch (error) {
      if (error instanceof TransportError) throw toAppError(error);
      throw error;
    }
  }

  private store(uri: string, key: Buffer, source: KeySource): ResolvedKey {
    if (key.length !== 16) {
      throw makeError('KEY_LENGTH_INVALID', `密钥长度必须为 16 字节，实际 ${key.length} 字节。`, { retryable: false });
    }
    const resolved: ResolvedKey = {
      key: Buffer.from(key),
      source,
      fingerprint: keyFingerprint(key),
      uri,
    };
    this.cache.set(uri, resolved);
    this.failures.delete(uri);
    return resolved;
  }

  /** 返回与分片关联的密钥记录（用于 UI 密钥页展示；不含密钥内容）。 */
  describe(segments: Segment[]): KeyRecord[] {
    const records = new Map<string, KeyRecord>();
    for (const segment of segments) {
      const uri = segment.key?.uri;
      if (!uri) continue;
      const existing = records.get(uri);
      if (existing) {
        existing.usedSegments += 1;
        continue;
      }
      const resolved = this.cache.get(uri);
      const failure = this.failures.get(uri);
      records.set(uri, {
        uri,
        source: resolved?.source ?? 'refetch',
        status: resolved ? 'resolved' : failure ? 'failed' : 'needed',
        ...(resolved ? { fingerprint: resolved.fingerprint } : {}),
        usedSegments: 1,
        ...(failure ? { errorCode: failure.code } : {}),
      });
    }
    return [...records.values()];
  }
}
