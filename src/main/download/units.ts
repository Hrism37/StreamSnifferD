import type { ByteRange, KeyInfo, MediaPlaylist } from '../../shared/types';

export type UnitKind = 'init' | 'segment';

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

    const name = String(segment.index + 1).padStart(6, '0');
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
      fileName: `seg-${name}.${map ? 'm4s' : 'ts'}`,
    });
  }
  return units;
}

export function isFmp4Units(units: DownloadUnit[]): boolean {
  return units.some((unit) => unit.kind === 'init');
}
