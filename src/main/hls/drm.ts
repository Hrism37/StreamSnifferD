import type { DrmInfo } from '../../shared/types';

const WIDEVINE_URN = 'edef8ba9-79d6-4ace-a3c8-27dcd51d21ed';
const PLAYREADY_PREFIX = 'com.microsoft.playready';
const FAIRPLAY_PREFIX = 'com.apple.streamingkeydelivery';

const MESSAGES: Record<DrmInfo['type'], string> = {
  widevine: '该视频使用 Widevine DRM 保护，本工具不支持下载（不提供绕过）。',
  fairplay: '该视频使用 FairPlay DRM 保护，本工具不支持下载（不提供绕过）。',
  playready: '该视频使用 PlayReady DRM 保护，本工具不支持下载（不提供绕过）。',
  'sample-aes': '该视频使用 SAMPLE-AES 加密，本工具仅支持基础 AES-128，不支持下载。',
  'session-key': '该播放列表声明了 EXT-X-SESSION-KEY（DRM 会话密钥），本工具不支持下载。',
  other: '该视频使用了受 DRM 保护或非基础 AES-128 的加密方式，本工具不支持下载。',
};

function drmMessage(type: DrmInfo['type']): string {
  return MESSAGES[type];
}

function keyFormatToDrm(keyFormat: string): DrmInfo['type'] {
  const lower = keyFormat.toLowerCase();
  if (lower.includes(WIDEVINE_URN) || lower.includes('widevine')) return 'widevine';
  if (lower.startsWith(FAIRPLAY_PREFIX) || lower.includes('fairplay')) return 'fairplay';
  if (lower.startsWith(PLAYREADY_PREFIX) || lower.includes('playready')) return 'playready';
  return 'other';
}

/**
 * 根据 EXT-X-KEY 属性判断是否属于不支持的 DRM / 非基础 AES-128。
 * 仅 METHOD=AES-128（或省略 METHOD 时按 AES-128）且 KEYFORMAT 缺省/identity 时返回 null。
 */
export function detectDrmFromKeyAttributes(attrs: Record<string, string>): DrmInfo | null {
  const method = (attrs.METHOD ?? 'AES-128').toUpperCase();
  const keyFormat = (attrs.KEYFORMAT ?? 'identity').trim();

  if (method === 'NONE') return null;

  if (method !== 'AES-128') {
    const type: DrmInfo['type'] = method.startsWith('SAMPLE-AES') ? 'sample-aes' : 'other';
    return { type, method, keyFormat, message: drmMessage(type) };
  }

  if (keyFormat && keyFormat.toLowerCase() !== 'identity') {
    const type = keyFormatToDrm(keyFormat);
    return { type, method, keyFormat, message: drmMessage(type) };
  }
  return null;
}

/** EXT-X-SESSION-KEY（主播放列表级）一律保守视为 DRM。 */
export function detectDrmFromSessionKey(attrs: Record<string, string>): DrmInfo {
  const method = attrs.METHOD ?? '';
  const keyFormat = attrs.KEYFORMAT ?? '';
  const type = keyFormat ? keyFormatToDrm(keyFormat) : 'session-key';
  const finalType: DrmInfo['type'] = type === 'other' && !keyFormat ? 'session-key' : type;
  return {
    type: finalType,
    method,
    keyFormat,
    message: finalType === 'session-key' ? drmMessage('session-key') : drmMessage(finalType),
  };
}
