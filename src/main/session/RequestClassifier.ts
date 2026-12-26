export type RequestClass = 'hls-playlist' | 'dash' | 'segment' | 'key' | 'license' | 'other';

const LICENSE_PATH = /(?:^|\/)(?:licen[cs]e|widevine|playready|fairplay|drm)(?:\/|$)|(?:[._-])(?:licen[cs]e|widevine|playready|fairplay)(?:[._-]|$)|\.(?:lic|licence)$/i;
const KEY_PATH = /(?:^|\/)(?:keys?|aes-?keys?|encryption-?keys?)(?:\/|$)|\.key$/i;
const PLAYLIST_MIME = /mpegurl|m3u/i;
const DASH_MIME = /dash\+xml/i;
const SEGMENT_EXT = /\.(?:ts|m4s|m4v|m4a|mp4|aac|ac3|ec3|vtt|webvtt|cmfv|cmfa|mp3)$/i;
const SEGMENT_MIME = /(?:video\/|audio\/|application\/iso\.segment|mp2t|application\/vnd\.apple\.mpegurl)/i;

function pathOf(url: string): string {
  try {
    return new URL(url).pathname;
  } catch {
    return url;
  }
}

/**
 * 对一次网络请求分类：HLS 播放列表 / DASH 清单 / 分片 / 密钥 / DRM 许可（请求或响应域名）。
 * contentType 来自响应；只有请求阶段时可以省略。
 */
export function classifyRequest(url: string, contentType?: string | null): RequestClass {
  const path = pathOf(url).toLowerCase();
  const ct = (contentType ?? '').toLowerCase();
  if (ct.includes('text/html') || ct.includes('text/css') || ct.includes('javascript') || ct.includes('image/')) {
    return 'other';
  }
  if (PLAYLIST_MIME.test(ct) || path.endsWith('.m3u8') || path.endsWith('.m3u')) return 'hls-playlist';
  if (DASH_MIME.test(ct) || path.endsWith('.mpd')) return 'dash';
  if (LICENSE_PATH.test(path) || /widevine|playready|fairplay|licen[cs]e|\bdrm\b/.test(ct)) return 'license';
  if (KEY_PATH.test(path)) return 'key';
  if (SEGMENT_EXT.test(path) || SEGMENT_MIME.test(ct) || ct.includes('octet-stream')) return 'segment';
  return 'other';
}

export function classifyPlaylistKind(text: string): 'master' | 'media' | 'unknown' {
  if (/#EXT-X-STREAM-INF/i.test(text)) return 'master';
  if (/#EXTINF|#EXT-X-TARGETDURATION/i.test(text)) return 'media';
  return 'unknown';
}

export function isLikelyPlaylistUrl(url: string): boolean {
  const classification = classifyRequest(url);
  return classification === 'hls-playlist' || classification === 'dash';
}
