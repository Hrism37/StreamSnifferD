import type { ByteRange, KeyInfo, MediaPlaylist } from '../../shared/types';

export type UnitKind = 'init' | 'segment';

/** 分片 URI 的容器扩展名：fMP4 分片为 m4s，WebVTT 字幕分片保留 vtt，其余按 MPEG-TS 处理。 */
export function segmentFileExtension(uri: string, fmp4: boolean): string {
  if (fmp4) return 'm4s';
  let pathname = uri.toLowerCase();
  try {
    pathname = new URL(uri, 'http://local.invalid').pathname.toLowerCase();
  } catch {
    // 保留原字符串
  }
  if (pathname.endsWith('.vtt') || pathname.endsWith('.webvtt')) return 'vtt';
  return 'ts';
}

export interface DownloadUnit {
  id: string;
  kind: UnitKind;
  order: number;
  uri: string;
  byteRange?: ByteRange;
  keyInfo?: KeyInfo;
  mediaSequence: number;
  segmentIndex?: number;
  discontinuity?: boolean;
  /** 明文分片在任务 segments 目录下的文件名 */
  fileName: string;
}

/**
 * 把媒体播放列表展开为下载单元：在首次出现 EXT-X-MAP 以及 MAP 发生变化的位置
 * 插入初始化段（init），随后是各分片（segment）。合并时按 order 顺序拼接即可。
 */
export function buildDownloadUnits(media: MediaPlaylist): DownloadUnit[] {
  const units: DownloadUnit[] = [];
  let lastMapKey: string | null = null;
  let initCount = 0;
  let order = 0;

  for (const segment of media.segments) {
    const map = segment.map;
    if (map) {
      const mapKey = `${map.uri}#${map.byteRange ? `${map.byteRange.offset}:${map.byteRange.length}` : ''}`;
      if (mapKey !== lastMapKey) {
        units.push({
          id: `init-${initCount}`,
          kind: 'init',
          order: order++,
          uri: map.uri,
          ...(map.byteRange ? { byteRange: { ...map.byteRange } } : {}),
          mediaSequence: 0,
          fileName: `init-${initCount}.mp4`,
        });
        initCount += 1;
        lastMapKey = mapKey;
      }
    } else {
      lastMapKey = null;
    }

    // 按 mediaSequence 命名：直播窗口滑动、播放列表从无 ENDLIST 变为 ENDLIST
    // 时新分片的 ID 都不会与已下载分片冲突（窗口通常以 mediaSequence 递增）。
    const name = String(segment.mediaSequence + 1).padStart(6, '0');
    units.push({
      id: `seg-${name}`,
      kind: 'segment',
      order: order++,
      uri: segment.uri,
      ...(segment.byteRange ? { byteRange: { ...segment.byteRange } } : {}),
      ...(segment.key ? { keyInfo: { ...segment.key } } : {}),
      mediaSequence: segment.mediaSequence,
      segmentIndex: segment.index,
      ...(segment.discontinuity ? { discontinuity: true } : {}),
      fileName: `seg-${name}.${segmentFileExtension(segment.uri, Boolean(map))}`,
    });
  }
  return units;
}

export function isFmp4Units(units: DownloadUnit[]): boolean {
  return units.some((unit) => unit.kind === 'init');
}
