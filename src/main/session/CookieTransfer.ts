import type { CookieExportFile, CookieFormat } from '../../shared/api';
import type { CookieRecord, SessionContext } from '../../shared/types';

/** Electron CookiesSetDetails 的最小结构（避免在纯逻辑模块里依赖 electron 类型）。 */
export interface ElectronCookieSet {
  url: string;
  name: string;
  value: string;
  domain: string;
  path: string;
  secure: boolean;
  httpOnly: boolean;
  expirationDate?: number;
}

/** CDP Network.setCookie 参数（仅保留需要的字段）。 */
export interface CdpCookieParam {
  [key: string]: unknown;
  name: string;
  value: string;
  url: string;
  domain: string;
  path: string;
  secure: boolean;
  httpOnly: boolean;
  expires?: number;
}

export interface ParsedCookieImport {
  cookies: CookieRecord[];
  skipped: number;
  userAgent?: string;
  pageUrl?: string;
  hostHeaders?: Record<string, Record<string, string>>;
}

function cookieKey(cookie: CookieRecord): string {
  return `${cookie.name}|${cookie.domain.trim().toLowerCase().replace(/^\./, '')}|${cookie.path ?? '/'}`;
}

function normalizePath(value: unknown): string {
  return typeof value === 'string' && value.startsWith('/') ? value : '/';
}

function normalizeExpires(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return undefined;
  return Math.floor(value);
}

function normalizeCookie(raw: unknown): CookieRecord | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined;
  const item = raw as Record<string, unknown>;
  if (typeof item.name !== 'string' || !item.name.trim()) return undefined;
  if (typeof item.value !== 'string') return undefined;
  let domain = typeof item.domain === 'string' ? item.domain.trim() : '';
  if (!domain && typeof item.url === 'string') {
    try {
      domain = new URL(item.url).hostname;
    } catch {
      domain = '';
    }
  }
  if (!domain) return undefined;
  const secure = item.secure === true;
  const httpOnly = item.httpOnly === true;
  const expires = normalizeExpires(item.expires ?? item.expirationDate);
  const path = normalizePath(item.path);
  return {
    name: item.name,
    value: item.value,
    domain,
    path,
    ...(secure ? { secure } : {}),
    ...(httpOnly ? { httpOnly } : {}),
    ...(expires !== undefined ? { expires } : {}),
  };
}

function normalizeHostHeaders(raw: unknown): Record<string, Record<string, string>> | undefined {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return undefined;
  const result: Record<string, Record<string, string>> = {};
  for (const [host, headers] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof headers !== 'object' || headers === null || Array.isArray(headers)) continue;
    const cleaned: Record<string, string> = {};
    for (const [name, value] of Object.entries(headers as Record<string, unknown>)) {
      if (typeof value === 'string') cleaned[name] = value;
    }
    if (Object.keys(cleaned).length > 0) result[host] = cleaned;
  }
  return Object.keys(result).length > 0 ? result : undefined;
}

/**
 * 解析导入的 Cookie 文本：支持本应用导出格式、纯 Cookie 数组、Playwright storageState。
 * 只取 cookies（storageState 的 origins/localStorage 会被忽略）。
 */
export function parseCookieImport(text: string): ParsedCookieImport {
  if (typeof text !== 'string' || !text.trim()) throw new Error('Cookie 文件为空。');
  const trimmed = text.trim();
  const looksNetscape =
    !/^[[{]/.test(trimmed) &&
    (trimmed.startsWith('#') || trimmed.split(/\r?\n/).some((line) => (line.match(/\t/g)?.length ?? 0) >= 6));
  if (looksNetscape) return parseNetscapeImport(text);
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error('Cookie 文件不是有效的 JSON。');
  }
  let entries: unknown[] = [];
  let meta: Record<string, unknown> = {};
  if (Array.isArray(data)) {
    entries = data;
  } else if (typeof data === 'object' && data !== null) {
    meta = data as Record<string, unknown>;
    if (Array.isArray(meta.cookies)) entries = meta.cookies;
  }
  if (entries.length === 0) throw new Error('文件中没有可识别的 Cookie（需要 name/value/domain）。');

  const map = new Map<string, CookieRecord>();
  let skipped = 0;
  for (const raw of entries) {
    const cookie = normalizeCookie(raw);
    if (!cookie) {
      skipped += 1;
      continue;
    }
    map.set(cookieKey(cookie), cookie);
  }
  if (map.size === 0) throw new Error('文件中没有可识别的 Cookie（需要 name/value/domain）。');

  const userAgent =
    typeof meta.userAgent === 'string' && meta.userAgent.trim() ? meta.userAgent.trim() : undefined;
  const pageUrl =
    typeof meta.pageUrl === 'string' && /^https?:\/\//i.test(meta.pageUrl.trim())
      ? meta.pageUrl.trim()
      : undefined;
  const hostHeaders = normalizeHostHeaders(meta.hostHeaders);
  return {
    cookies: [...map.values()],
    skipped,
    ...(userAgent ? { userAgent } : {}),
    ...(pageUrl ? { pageUrl } : {}),
    ...(hostHeaders ? { hostHeaders } : {}),
  };
}

function parseNetscapeImport(text: string): ParsedCookieImport {
  const map = new Map<string, CookieRecord>();
  let skipped = 0;
  for (const rawLine of text.split(/\r?\n/)) {
    let line = rawLine.trim();
    if (!line) continue;
    let httpOnly = false;
    if (line.startsWith('#HttpOnly_')) {
      httpOnly = true;
      line = line.slice('#HttpOnly_'.length);
    } else if (line.startsWith('#')) {
      continue;
    }
    const parts = line.split('\t');
    if (parts.length < 7) {
      skipped += 1;
      continue;
    }
    const [domain, , path, secure, expires, name] = parts;
    const value = parts.slice(6).join('\t');
    const cookie = normalizeCookie({
      name,
      value,
      domain,
      path,
      secure: secure?.trim().toUpperCase() === 'TRUE',
      httpOnly,
      expires: Number(expires),
    });
    if (!cookie) {
      skipped += 1;
      continue;
    }
    map.set(cookieKey(cookie), cookie);
  }
  if (map.size === 0) throw new Error('文件中没有可识别的 Cookie（需要 name/value/domain）。');
  return { cookies: [...map.values()], skipped };
}

/** 合并 Cookie 列表：同 name/domain/path 以后者为准（忽略 domain 前导点差异）。 */
export function mergeCookies(
  base: readonly CookieRecord[],
  extra: readonly CookieRecord[],
): CookieRecord[] {
  const map = new Map<string, CookieRecord>();
  for (const cookie of [...base, ...extra]) map.set(cookieKey(cookie), cookie);
  return [...map.values()];
}

/** 合并观察头表：同主机同名头以后者为准。 */
export function mergeHostHeaders(
  base: Record<string, Record<string, string>>,
  extra: Record<string, Record<string, string>>,
): Record<string, Record<string, string>> {
  const result: Record<string, Record<string, string>> = {};
  for (const [host, headers] of Object.entries(base)) {
    result[host.toLowerCase()] = { ...headers };
  }
  for (const [host, headers] of Object.entries(extra)) {
    const key = host.toLowerCase();
    result[key] = { ...(result[key] ?? {}), ...headers };
  }
  return result;
}

function cookieHostAndScheme(cookie: CookieRecord): { host: string; scheme: string; path: string } {
  const host = cookie.domain.trim().replace(/^\./, '');
  const scheme = cookie.secure ? 'https' : 'http';
  const path = cookie.path && cookie.path.startsWith('/') ? cookie.path : '/';
  return { host, scheme, path };
}

export function toElectronCookie(cookie: CookieRecord): ElectronCookieSet {
  const { host, scheme, path } = cookieHostAndScheme(cookie);
  return {
    url: `${scheme}://${host}${path}`,
    name: cookie.name,
    value: cookie.value,
    domain: cookie.domain,
    path,
    secure: cookie.secure === true,
    httpOnly: cookie.httpOnly === true,
    ...(cookie.expires !== undefined ? { expirationDate: cookie.expires } : {}),
  };
}

export function toCdpCookieParam(cookie: CookieRecord): CdpCookieParam {
  const { host, scheme, path } = cookieHostAndScheme(cookie);
  return {
    name: cookie.name,
    value: cookie.value,
    url: `${scheme}://${host}${path}`,
    domain: cookie.domain,
    path,
    secure: cookie.secure === true,
    httpOnly: cookie.httpOnly === true,
    ...(cookie.expires !== undefined ? { expires: cookie.expires } : {}),
  };
}

export function serializeCookies(input: {
  cookies: readonly CookieRecord[];
  session?: SessionContext;
  now?: number;
  format?: CookieFormat;
}): string {
  if (input.format === 'netscape') return serializeNetscapeCookies(input.cookies);
  const { session } = input;
  const file: CookieExportFile = {
    version: 1,
    kind: 'streamsniffer-cookies',
    exportedAt: new Date(input.now ?? Date.now()).toISOString(),
    ...(session?.browserName ? { browserName: session.browserName } : {}),
    ...(session?.userAgent ? { userAgent: session.userAgent } : {}),
    ...(session?.pageUrl ? { pageUrl: session.pageUrl } : {}),
    ...(session && Object.keys(session.hostHeaders).length > 0
      ? { hostHeaders: session.hostHeaders }
      : {}),
    cookies: mergeCookies([], input.cookies).map((cookie) => ({
      name: cookie.name,
      value: cookie.value,
      domain: cookie.domain,
      ...(cookie.path ? { path: cookie.path } : {}),
      ...(cookie.secure ? { secure: true } : {}),
      ...(cookie.httpOnly ? { httpOnly: true } : {}),
      ...(cookie.expires !== undefined ? { expires: cookie.expires } : {}),
    })),
  };
  return JSON.stringify(file, null, 2);
}

/** 导出 Netscape cookies.txt：domain、includeSubdomains、path、secure、expires、name、value。 */
export function serializeNetscapeCookies(cookies: readonly CookieRecord[]): string {
  const lines = ['# Netscape HTTP Cookie File'];
  for (const cookie of mergeCookies([], cookies)) {
    const domain = cookie.domain;
    const includeSubdomains = domain.startsWith('.') ? 'TRUE' : 'FALSE';
    const path = cookie.path && cookie.path.startsWith('/') ? cookie.path : '/';
    const secure = cookie.secure ? 'TRUE' : 'FALSE';
    const expires = cookie.expires !== undefined ? String(cookie.expires) : '0';
    const domainField = cookie.httpOnly ? `#HttpOnly_${domain}` : domain;
    lines.push(
      [domainField, includeSubdomains, path, secure, expires, cookie.name, cookie.value].join('\t'),
    );
  }
  return lines.join('\n') + '\n';
}
