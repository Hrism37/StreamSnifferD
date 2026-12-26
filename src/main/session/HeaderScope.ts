import type { SessionContext } from '../../shared/types';

/** 从浏览器导出的 Cookie（CDP Network.getAllCookies 或手动导入的统一形态）。 */
export interface CookieRecord {
  name: string;
  value: string;
  domain: string;
  path?: string;
  secure?: boolean;
  httpOnly?: boolean;
  expires?: number;
}

export interface HeaderScopeOptions {
  session: SessionContext;
  /** Cookie 快照；不提供时不发送 Cookie 头（Electron 会话由浏览器自己管理 Cookie）。 */
  cookies?: CookieRecord[];
  now?: () => number;
}

const NEVER_REPLAY = new Set([
  'cookie',
  'host',
  'content-length',
  'connection',
  'accept-encoding',
  'transfer-encoding',
  'upgrade',
  'user-agent',
]);

function normalizeHost(host: string): string {
  return host.trim().toLowerCase().replace(/\.$/, '');
}

/** 请求主机是否在某个已观察主机的范围内（同一主机或其子域）。 */
function hostInScope(requestHost: string, scopeHost: string): boolean {
  const request = normalizeHost(requestHost);
  const scope = normalizeHost(scopeHost);
  if (!request || !scope) return false;
  return request === scope || request.endsWith(`.${scope}`);
}

function domainMatches(host: string, domain: string): boolean {
  const target = normalizeHost(domain).replace(/^\./, '');
  return target.length > 0 && (host === target || host.endsWith(`.${target}`));
}

function pathMatches(requestPath: string, cookiePath: string | undefined): boolean {
  const path = cookiePath && cookiePath.startsWith('/') ? cookiePath : '/';
  if (requestPath === path) return true;
  if (path.endsWith('/')) return requestPath.startsWith(path);
  return requestPath.startsWith(`${path}/`);
}

/** 计算发往 url 的 Cookie 头（按域/路径/secure/过期匹配）。 */
export function cookieHeaderFor(cookies: CookieRecord[], url: string, now = Date.now()): string | undefined {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return undefined;
  }
  const host = normalizeHost(parsed.hostname);
  const requestPath = parsed.pathname || '/';
  const isHttps = parsed.protocol === 'https:';
  const parts: string[] = [];
  for (const cookie of cookies) {
    if (!cookie.name) continue;
    if (!domainMatches(host, cookie.domain)) continue;
    if (!pathMatches(requestPath, cookie.path)) continue;
    if (cookie.secure && !isHttps) continue;
    if (cookie.expires !== undefined && cookie.expires > 0 && cookie.expires * 1000 <= now) continue;
    parts.push(`${cookie.name}=${cookie.value}`);
  }
  return parts.length > 0 ? parts.join('; ') : undefined;
}

/**
 * 会话头作用域：
 * - 浏览器 UA 始终使用会话 UA；
 * - 自定义头（Authorization、Origin、X-* 等）只回放给会话中实际观察到该头的主机及其子域；
 * - Referer 使用会话捕获到的值（若没有捕获值则回退页面地址）；
 * - Cookie 只按域/路径匹配，不随自定义头一起回放。
 */
export class HeaderScope {
  private readonly session: SessionContext;
  private readonly cookies: CookieRecord[];
  private readonly now: () => number;

  constructor(options: HeaderScopeOptions) {
    this.session = options.session;
    this.cookies = options.cookies ?? [];
    this.now = options.now ?? (() => Date.now());
  }

  hosts(): string[] {
    return Object.keys(this.session.hostHeaders).map(normalizeHost);
  }

  headersFor(url: string): Record<string, string> {
    const out: Record<string, string> = {};
    if (this.session.userAgent) out['User-Agent'] = this.session.userAgent;

    let host: string;
    try {
      host = normalizeHost(new URL(url).hostname);
    } catch {
      if (this.session.pageUrl) out['Referer'] = this.session.pageUrl;
      return out;
    }

    let bestHost: string | undefined;
    let bestHeaders: Record<string, string> | undefined;
    for (const [scopeHost, headers] of Object.entries(this.session.hostHeaders)) {
      if (!hostInScope(host, scopeHost)) continue;
      if (bestHost === undefined || normalizeHost(scopeHost).length > normalizeHost(bestHost).length) {
        bestHost = scopeHost;
        bestHeaders = headers;
      }
    }

    let hasReferer = false;
    if (bestHeaders) {
      for (const [name, value] of Object.entries(bestHeaders)) {
        const lower = name.toLowerCase();
        if (NEVER_REPLAY.has(lower)) continue;
        if (lower === 'referer') hasReferer = true;
        out[name] = value;
      }
    }
    if (!hasReferer && this.session.pageUrl) out['Referer'] = this.session.pageUrl;

    if (bestHeaders && !Object.keys(out).some((name) => name.toLowerCase() === 'origin') && this.session.pageUrl) {
      try {
        const pageUrl = new URL(this.session.pageUrl);
        if (normalizeHost(pageUrl.hostname) === host) out['Origin'] = pageUrl.origin;
      } catch {
        // 页面地址非法时忽略 Origin
      }
    }
    return out;
  }

  cookieFor(url: string): string | undefined {
    if (this.cookies.length === 0) return undefined;
    return cookieHeaderFor(this.cookies, url, this.now());
  }

  headersWithCookie(url: string): Record<string, string> {
    const headers = this.headersFor(url);
    const cookie = this.cookieFor(url);
    if (cookie) headers['Cookie'] = cookie;
    return headers;
  }

  /** 取出对应主机观察到的自定义头（不含 Cookie/UA/Host 等通用头）。 */
  hostHeadersFor(url: string): Record<string, string> {
    try {
      const host = normalizeHost(new URL(url).hostname);
      const headers = this.session.hostHeaders[host] ?? {};
      const out: Record<string, string> = {};
      for (const [name, value] of Object.entries(headers)) {
        if (name.toLowerCase() !== 'cookie') out[name] = value;
      }
      return out;
    } catch {
      return {};
    }
  }
}
