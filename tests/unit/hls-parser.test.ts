import { describe, expect, it } from 'vitest';
import { parseAttributeList } from '../../src/main/hls/attributes';
import { parsePlaylist } from '../../src/main/hls/HlsParser';
import { AppError } from '../../src/shared/errors';
import type { MasterPlaylist, MediaPlaylist } from '../../src/shared/types';

const BASE = 'https://cdn.example.com/video/index.m3u8';

describe('parseAttributeList', () => {
  it('handles quoted commas and equals signs', () => {
    const attrs = parseAttributeList('BANDWIDTH=1280000,CODECS="avc1.4d401f,mp4a.40.2",RESOLUTION=1280x720');
    expect(attrs.BANDWIDTH).toBe('1280000');
    expect(attrs.CODECS).toBe('avc1.4d401f,mp4a.40.2');
    expect(attrs.RESOLUTION).toBe('1280x720');
  });
});

describe('parsePlaylist media', () => {
  const playlist = `#EXTM3U
#EXT-X-VERSION:3
#EXT-X-TARGETDURATION:2
#EXT-X-MEDIA-SEQUENCE:5
#EXT-X-PLAYLIST-TYPE:VOD
#EXT-X-KEY:METHOD=AES-128,URI="keys/key1.bin",IV=0x000102030405060708090a0b0c0d0e0f
#EXTINF:2.0,
seg1.ts
#EXT-X-BYTERANGE:1000@0
#EXT-X-KEY:METHOD=AES-128,URI="keys/key2.bin"
#EXTINF:2.0,
seg2.ts
#EXT-X-DISCONTINUITY
#EXT-X-KEY:METHOD=NONE
#EXTINF:1.5,
https://other.example.com/seg3.ts
#EXT-X-ENDLIST`;

  it('parses segments, media sequence, key rotation, explicit IV and byte-range', () => {
    const parsed = parsePlaylist(playlist, BASE) as MediaPlaylist;
    expect(parsed.kind).toBe('media');
    expect(parsed.targetDuration).toBe(2);
    expect(parsed.mediaSequence).toBe(5);
    expect(parsed.playlistType).toBe('VOD');
    expect(parsed.endList).toBe(true);
    expect(parsed.drm).toBeNull();
    expect(parsed.segments).toHaveLength(3);
    expect(parsed.totalDuration).toBe(5.5);

    const s1 = parsed.segments[0]!;
    expect(s1.uri).toBe('https://cdn.example.com/video/seg1.ts');
    expect(s1.mediaSequence).toBe(5);
    expect(s1.key?.uri).toBe('https://cdn.example.com/video/keys/key1.bin');
    expect(s1.key?.ivHex).toBe('000102030405060708090a0b0c0d0e0f');
    expect(s1.byteRange).toBeUndefined();

    const s2 = parsed.segments[1]!;
    expect(s2.key?.uri).toBe('https://cdn.example.com/video/keys/key2.bin');
    expect(s2.key?.ivHex).toBeUndefined();
    expect(s2.byteRange).toEqual({ offset: 0, length: 1000 });
    expect(s2.discontinuity).toBeUndefined();

    const s3 = parsed.segments[2]!;
    expect(s3.key).toBeUndefined();
    expect(s3.discontinuity).toBe(true);
    expect(s3.uri).toBe('https://other.example.com/seg3.ts');
  });

  it('computes implicit byte-range offsets for the same uri', () => {
    const text = `#EXTM3U
#EXT-X-TARGETDURATION:2
#EXTINF:2,
#EXT-X-BYTERANGE:100@0
seg.ts
#EXTINF:2,
#EXT-X-BYTERANGE:200
seg.ts
#EXT-X-ENDLIST`;
    const parsed = parsePlaylist(text, BASE) as MediaPlaylist;
    expect(parsed.segments[0]!.byteRange).toEqual({ length: 100, offset: 0 });
    expect(parsed.segments[1]!.byteRange).toEqual({ length: 200, offset: 100 });
  });

  it('inherits EXT-X-MAP for subsequent segments and detects ext-x-map byte range', () => {
    const text = `#EXTM3U
#EXT-X-TARGETDURATION:2
#EXT-X-MAP:URI="init.mp4",BYTERANGE="720@0"
#EXTINF:2,
a.m4s
#EXTINF:2,
b.m4s
#EXT-X-ENDLIST`;
    const parsed = parsePlaylist(text, BASE) as MediaPlaylist;
    expect(parsed.segments[0]!.map).toEqual({
      uri: 'https://cdn.example.com/video/init.mp4',
      byteRange: { length: 720, offset: 0 },
    });
    expect(parsed.segments[1]!.map?.uri).toBe('https://cdn.example.com/video/init.mp4');
  });

  it('treats a playlist without ENDLIST as live', () => {
    const text = `#EXTM3U
#EXT-X-TARGETDURATION:2
#EXTINF:2,
a.ts`;
    const parsed = parsePlaylist(text, BASE) as MediaPlaylist;
    expect(parsed.endList).toBe(false);
  });

  it('throws DRM info for SAMPLE-AES and non-identity KEYFORMAT', () => {
    const sampleAes = `#EXTM3U
#EXT-X-TARGETDURATION:2
#EXT-X-KEY:METHOD=SAMPLE-AES,URI="skd://key"
#EXTINF:2,
a.ts
#EXT-X-ENDLIST`;
    const parsed = parsePlaylist(sampleAes, BASE) as MediaPlaylist;
    expect(parsed.drm?.type).toBe('sample-aes');
    expect(parsed.segments[0]!.key).toBeUndefined();

    const widevine = `#EXTM3U
#EXT-X-TARGETDURATION:2
#EXT-X-KEY:METHOD=AES-128,URI="key",KEYFORMAT="urn:uuid:edef8ba9-79d6-4ace-a3c8-27dcd51d21ed"
#EXTINF:2,
a.ts
#EXT-X-ENDLIST`;
    expect((parsePlaylist(widevine, BASE) as MediaPlaylist).drm?.type).toBe('widevine');
  });

  it('marks EXT-X-SESSION-KEY as DRM and rejects EXT-X-PART (LL-HLS)', () => {
    const sessionKey = `#EXTM3U
#EXT-X-TARGETDURATION:2
#EXT-X-SESSION-KEY:METHOD=AES-128,URI="key"
#EXTINF:2,
a.ts
#EXT-X-ENDLIST`;
    expect((parsePlaylist(sessionKey, BASE) as MediaPlaylist).drm?.type).toBe('session-key');

    const llHls = `#EXTM3U
#EXT-X-TARGETDURATION:2
#EXT-X-PART-INF:PART-TARGET=1.0
#EXTINF:2,
a.ts`;
    expect(() => parsePlaylist(llHls, BASE)).toThrowError(AppError);
    try {
      parsePlaylist(llHls, BASE);
    } catch (error) {
      expect((error as AppError).code).toBe('PLAYLIST_UNSUPPORTED');
    }
  });
});

describe('parsePlaylist master', () => {
  const master = `#EXTM3U
#EXT-X-STREAM-INF:BANDWIDTH=3000000,RESOLUTION=1280x720,CODECS="avc1.4d401f,mp4a.40.2",AUDIO="aud",SUBTITLES="subs"
v720/index.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=1200000,RESOLUTION=640x360
v360/index.m3u8
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="English",LANGUAGE="en",DEFAULT=YES,URI="audio/en.m3u8"
#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="subs",NAME="English",LANGUAGE="en",URI="subs/en.m3u8"`;

  it('parses variants, renditions and relative uris', () => {
    const parsed = parsePlaylist(master, BASE) as MasterPlaylist;
    expect(parsed.kind).toBe('master');
    expect(parsed.variants).toHaveLength(2);
    expect(parsed.variants[0]).toMatchObject({
      uri: 'https://cdn.example.com/video/v720/index.m3u8',
      bandwidth: 3_000_000,
      resolution: '1280x720',
      codecs: 'avc1.4d401f,mp4a.40.2',
      audio: 'aud',
      subtitles: 'subs',
    });
    expect(parsed.audioRenditions).toHaveLength(1);
    expect(parsed.audioRenditions[0]).toMatchObject({
      type: 'AUDIO',
      groupId: 'aud',
      name: 'English',
      language: 'en',
      default: true,
      uri: 'https://cdn.example.com/video/audio/en.m3u8',
    });
    expect(parsed.subtitleRenditions).toHaveLength(1);
    expect(parsed.drm).toBeNull();
  });

  it('detects master-level SESSION-KEY DRM', () => {
    const text = `${master}\n#EXT-X-SESSION-KEY:METHOD=AES-128,URI="key",KEYFORMAT="urn:uuid:edef8ba9-79d6-4ace-a3c8-27dcd51d21ed"`;
    const parsed = parsePlaylist(text, BASE) as MasterPlaylist;
    expect(parsed.drm?.type).toBe('widevine');
  });
});
