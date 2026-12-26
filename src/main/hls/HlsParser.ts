import { makeError } from '../../shared/errors';
import type {
  DrmInfo,
  KeyInfo,
  MasterPlaylist,
  MediaPlaylist,
  ParsedPlaylist,
  Rendition,
  Segment,
  Variant,
} from '../../shared/types';
import { parseAttributeList } from './attributes';
import { detectDrmFromKeyAttributes, detectDrmFromSessionKey } from './drm';

/** LL-HLS、低延迟或增量更新标签：MVP 明确不支持。 */
const UNSUPPORTED_TAGS = [
  '#EXT-X-PART:',
  '#EXT-X-PART-INF:',
  '#EXT-X-PRELOAD-HINT:',
  '#EXT-X-RENDITION-REPORT:',
  '#EXT-X-SKIP:',
  '#EXT-X-SERVER-CONTROL:',
];

function resolveUri(uri: string, baseUrl: string): string {
  try {
    return new URL(uri, baseUrl).toString();
  } catch {
    throw makeError('PLAYLIST_UNSUPPORTED', `无法解析播放列表中的 URI：${uri}`);
  }
}

function tagPayload(line: string): string {
  const idx = line.indexOf(':');
  return idx === -1 ? '' : line.slice(idx + 1);
}

function parseByteRange(value: string): { length: number; offset?: number } {
  const match = /^(\d+)(?:@(\d+))?$/.exec(value.trim());
  if (!match) {
    throw makeError('PLAYLIST_UNSUPPORTED', `EXT-X-BYTERANGE 格式无效：${value}`);
  }
  const length = Number(match[1]);
  const offset = match[2] === undefined ? undefined : Number(match[2]);
  if (!Number.isFinite(length) || length <= 0 || (offset !== undefined && (!Number.isFinite(offset) || offset < 0))) {
    throw makeError('PLAYLIST_UNSUPPORTED', `EXT-X-BYTERANGE 数值无效：${value}`);
  }
  return offset === undefined ? { length } : { length, offset };
}

function parseMapTag(payload: string, baseUrl: string): { uri: string; byteRange?: { length: number; offset: number } } {
  const attrs = parseAttributeList(payload);
  const uri = attrs.URI;
  if (!uri) throw makeError('PLAYLIST_UNSUPPORTED', 'EXT-X-MAP 缺少 URI');
  const result: { uri: string; byteRange?: { length: number; offset: number } } = {
    uri: resolveUri(uri, baseUrl),
  };
  const byteRangeAttr = attrs.BYTERANGE;
  if (byteRangeAttr) {
    const parsed = parseByteRange(byteRangeAttr);
    result.byteRange = { length: parsed.length, offset: parsed.offset ?? 0 };
  }
  return result;
}

function parseKeyTag(payload: string, baseUrl: string): { key?: KeyInfo; drm: DrmInfo | null } {
  const attrs = parseAttributeList(payload);
  const drm = detectDrmFromKeyAttributes(attrs);
  if (drm) return { drm };

  const method = (attrs.METHOD ?? 'AES-128').toUpperCase();
  if (method === 'NONE') return { drm: null };

  const uri = attrs.URI;
  if (!uri) {
    throw makeError('PLAYLIST_UNSUPPORTED', 'EXT-X-KEY METHOD=AES-128 但缺少 URI');
  }

  const key: KeyInfo = {
    method: 'AES-128',
    uri: resolveUri(uri, baseUrl),
    keyFormat: (attrs.KEYFORMAT ?? 'identity').trim() || 'identity',
  };

  if (attrs.IV !== undefined) {
    const iv = attrs.IV.replace(/^0[xX]/, '');
    if (!/^[0-9a-fA-F]{1,32}$/.test(iv)) {
      throw makeError('PLAYLIST_UNSUPPORTED', `EXT-X-KEY 的 IV 无效：${attrs.IV}`);
    }
    key.ivHex = iv.padStart(32, '0').toLowerCase();
  }
  return { key, drm: null };
}

function parseMaster(lines: string[], baseUrl: string): MasterPlaylist {
  const variants: Variant[] = [];
  const audioRenditions: Rendition[] = [];
  const subtitleRenditions: Rendition[] = [];
  let drm: DrmInfo | null = null;
  let pendingVariant: Record<string, string> | null = null;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    if (line.startsWith('#EXT-X-STREAM-INF:')) {
      pendingVariant = parseAttributeList(tagPayload(line));
      continue;
    }
    if (line.startsWith('#EXT-X-SESSION-KEY:')) {
      if (!drm) drm = detectDrmFromSessionKey(parseAttributeList(tagPayload(line)));
      continue;
    }
    if (line.startsWith('#EXT-X-MEDIA:')) {
      const attrs = parseAttributeList(tagPayload(line));
      const type = (attrs.TYPE ?? '').toUpperCase();
      if (type !== 'AUDIO' && type !== 'SUBTITLES') continue;
      if (!attrs['GROUP-ID'] || !attrs.NAME) continue;
      const rendition: Rendition = {
        type,
        groupId: attrs['GROUP-ID'],
        name: attrs.NAME,
        uri: attrs.URI ? resolveUri(attrs.URI, baseUrl) : undefined,
        language: attrs.LANGUAGE,
        default: attrs.DEFAULT === 'YES',
      };
      if (type === 'AUDIO') audioRenditions.push(rendition);
      else subtitleRenditions.push(rendition);
      continue;
    }
    if (line.startsWith('#')) continue;

    if (pendingVariant) {
      const bandwidthRaw = pendingVariant.BANDWIDTH;
      const bandwidth = bandwidthRaw !== undefined && /^\d+$/.test(bandwidthRaw) ? Number(bandwidthRaw) : undefined;
      const variant: Variant = {
        uri: resolveUri(line, baseUrl),
        bandwidth,
        resolution: pendingVariant.RESOLUTION,
        codecs: pendingVariant.CODECS,
        audio: pendingVariant.AUDIO,
        subtitles: pendingVariant.SUBTITLES,
      };
      variants.push(variant);
      pendingVariant = null;
    }
  }

  return {
    kind: 'master',
    variants,
    audioRenditions,
    subtitleRenditions,
    drm,
  };
}

function parseMedia(lines: string[], baseUrl: string): MediaPlaylist {
  let targetDuration = 0;
  let mediaSequence = 0;
  let endList = false;
  let playlistType: MediaPlaylist['playlistType'];
  let currentKey: KeyInfo | undefined;
  let pendingDuration: number | null = null;
  let pendingByteRange: { length: number; offset?: number } | null = null;
  let pendingMap: Segment['map'];
  let pendingDiscontinuity = false;
  let drm: DrmInfo | null = null;
  const segments: Segment[] = [];
  const rangeEndByUri = new Map<string, number>();

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    if (UNSUPPORTED_TAGS.some((tag) => line.startsWith(tag))) {
      const tagName = line.split(':')[0] ?? line;
      throw makeError('PLAYLIST_UNSUPPORTED', `播放列表包含暂不支持的标签：${tagName}`);
    }

    if (line.startsWith('#EXT-X-TARGETDURATION:')) {
      const value = Number(tagPayload(line));
      if (Number.isFinite(value) && value > 0) targetDuration = value;
      continue;
    }
    if (line.startsWith('#EXT-X-MEDIA-SEQUENCE:')) {
      const value = Number(tagPayload(line));
      if (Number.isFinite(value) && value >= 0) mediaSequence = Math.trunc(value);
      continue;
    }
    if (line.startsWith('#EXT-X-PLAYLIST-TYPE:')) {
      const value = tagPayload(line).trim().toUpperCase();
      if (value === 'VOD' || value === 'EVENT') playlistType = value;
      continue;
    }
    if (line.startsWith('#EXT-X-ENDLIST')) {
      endList = true;
      continue;
    }
    if (line.startsWith('#EXT-X-KEY:')) {
      const parsed = parseKeyTag(tagPayload(line), baseUrl);
      if (parsed.drm) {
        if (!drm) drm = parsed.drm;
        currentKey = undefined;
      } else {
        currentKey = parsed.key;
      }
      continue;
    }
    if (line.startsWith('#EXT-X-SESSION-KEY:')) {
      if (!drm) drm = detectDrmFromSessionKey(parseAttributeList(tagPayload(line)));
      continue;
    }
    if (line.startsWith('#EXT-X-BYTERANGE:')) {
      pendingByteRange = parseByteRange(tagPayload(line));
      continue;
    }
    if (line.startsWith('#EXT-X-MAP:')) {
      pendingMap = parseMapTag(tagPayload(line), baseUrl);
      continue;
    }
    if (line.startsWith('#EXT-X-DISCONTINUITY')) {
      if (!line.startsWith('#EXT-X-DISCONTINUITY-SEQUENCE')) pendingDiscontinuity = true;
      continue;
    }
    if (line.startsWith('#EXTINF:')) {
      const payload = tagPayload(line);
      const comma = payload.indexOf(',');
      const value = Number(comma === -1 ? payload.trim() : payload.slice(0, comma).trim());
      if (!Number.isFinite(value) || value < 0) {
        throw makeError('PLAYLIST_UNSUPPORTED', `EXTINF 时长无效：${payload}`);
      }
      pendingDuration = value;
      continue;
    }
    if (line.startsWith('#')) continue;

    const uri = resolveUri(line, baseUrl);
    const index = segments.length;
    let byteRange: Segment['byteRange'];
    if (pendingByteRange) {
      let offset = pendingByteRange.offset;
      if (offset === undefined) offset = rangeEndByUri.get(uri) ?? 0;
      byteRange = { length: pendingByteRange.length, offset };
      rangeEndByUri.set(uri, offset + pendingByteRange.length);
    }

    const segment: Segment = {
      index,
      mediaSequence: mediaSequence + index,
      uri,
      duration: pendingDuration ?? 0,
      ...(byteRange ? { byteRange } : {}),
      ...(currentKey ? { key: { ...currentKey } } : {}),
      ...(pendingDiscontinuity ? { discontinuity: true } : {}),
      ...(pendingMap ? { map: { ...pendingMap, ...(pendingMap.byteRange ? { byteRange: { ...pendingMap.byteRange } } : {}) } } : {}),
    };
    segments.push(segment);
    pendingDuration = null;
    pendingByteRange = null;
    pendingDiscontinuity = false;
  }

  const totalDuration = segments.reduce((sum, segment) => sum + segment.duration, 0);
  return {
    kind: 'media',
    targetDuration,
    mediaSequence,
    endList,
    playlistType,
    segments,
    totalDuration,
    drm,
  };
}

/** 解析 HLS 播放列表（Master 或 Media）。不支持的标签抛出 PLAYLIST_UNSUPPORTED。 */
export function parsePlaylist(text: string, baseUrl: string): ParsedPlaylist {
  if (!text.trim()) {
    throw makeError('PLAYLIST_UNSUPPORTED', '播放列表为空');
  }
  const lines = text.split(/\r?\n/).map((line) => line.trim());
  if (!lines.includes('#EXTM3U')) {
    throw makeError('PLAYLIST_UNSUPPORTED', '不是有效的 HLS 播放列表（缺少 #EXTM3U）');
  }
  const isMaster = lines.some((line) => line.startsWith('#EXT-X-STREAM-INF:'));
  return isMaster ? parseMaster(lines, baseUrl) : parseMedia(lines, baseUrl);
}
