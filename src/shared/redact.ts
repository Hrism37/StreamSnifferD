const HEADER_PATTERN =
  /\b(cookie|set-cookie|authorization|proxy-authorization|x-api-key|x-auth-[a-z0-9-]+)\s*[:=]\s*[^\r\n]+/gi;
const QUERY_PATTERN = /([?&](?:token|key|sig|signature|auth|password|expires|api[_-]?key)=)[^&\s"']+/gi;
const HEX_SECRET_PATTERN = /\b[a-f0-9]{32,}\b/gi;

/** 日志与诊断文本的轻量脱敏：遮蔽 Cookie/Authorization 头值、敏感查询参数与长十六进制串。 */
export function redactSecrets(text: string): string {
  if (!text) return text;
  return text
    .replace(HEADER_PATTERN, '$1: [redacted]')
    .replace(QUERY_PATTERN, '$1[redacted]')
    .replace(HEX_SECRET_PATTERN, '[redacted]');
}
