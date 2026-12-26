import { describe, expect, it } from 'vitest';
import {
  classifyPlaylistKind,
  classifyRequest,
  isLikelyPlaylistUrl,
} from '../../src/main/session/RequestClassifier';
import { MediaLibrary } from '../../src/main/session/MediaLibrary';
import type { MediaCandidate, SessionContext } from '../../src/shared/types';

describe('RequestClassifier', () => {
  it('classifies playlists by extension and mime type', () => {
    expect(classifyRequest('https://cdn.example.com/v/index.m3u8')).toBe('hls-playlist');
    expect(classifyRequest('https://cdn.example.com/v/index.m3u')).toBe('hls-playlist');
    expect(classifyRequest('https://cdn.example.com/manifest', 'application/vnd.apple.mpegurl')).toBe('hls-playlist');
    expect(classifyRequest('https://cdn.example.com/v/manifest.mpd')).toBe('dash');
    expect(classifyRequest('https://cdn.example.com/manifest', 'application/dash+xml')).toBe('dash');
  });

  it('classifies segments, keys and license endpoints', () => {
    expect(classifyRequest('https://cdn.example.com/seg/1.ts')).toBe('segment');
    expect(classifyRequest('https://cdn.example.com/seg/1.m4s')).toBe('segment');
    expect(classifyRequest('https://cdn.example.com/seg/1', 'video/mp2t')).toBe('segment');
    expect(classifyRequest('https://cdn.example.com/seg/1.bin', 'application/octet-stream')).toBe('segment');
    expect(classifyRequest('https://cdn.example.com/keys/aes-key-01.key')).toBe('key');
    expect(classifyRequest('https://cdn.example.com/key/aes.bin')).toBe('key');
    expect(classifyRequest('https://license.example.com/widevine/license')).toBe('license');
    expect(classifyRequest('https://cdn.example.com/drm/request')).toBe('license');
    expect(classifyRequest('https://cdn.example.com/anything', 'application/vnd.eme')).toBe('other');
  });

  it('treats html/css/js/images as other even with misleading extensions', () => {
    expect(classifyRequest('https://example.com/page.m3u8', 'text/html')).toBe('other');
    expect(classifyRequest('https://example.com/app.js')).toBe('other');
    expect(classifyRequest('https://example.com/poster.jpg', 'image/jpeg')).toBe('other');
  });

  it('recognizes playlist kinds and likely playlist urls', () => {
    expect(classifyPlaylistKind('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1000\nlow.m3u8')).toBe('master');
    expect(classifyPlaylistKind('#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXTINF:2,\na.ts')).toBe('media');
    expect(classifyPlaylistKind('#EXTM3U')).toBe('unknown');
    expect(isLikelyPlaylistUrl('https://x.test/a.m3u8')).toBe(true);
    expect(isLikelyPlaylistUrl('https://x.test/a.mpd')).toBe(true);
    expect(isLikelyPlaylistUrl('https://x.test/a.ts')).toBe(false);
  });
});

function session(): SessionContext {
  return { source: 'embedded', userAgent: 'UA', hostHeaders: {} };
}

function candidate(id: string, discoveredAt: number, patch: Partial<MediaCandidate> = {}): MediaCandidate {
  return {
    id,
    url: `https://cdn.example.com/${id}.m3u8`,
    kind: 'hls',
    source: 'embedded',
    discoveredAt,
    session: session(),
    status: 'parsed',
    ...patch,
  };
}

describe('MediaLibrary', () => {
  it('upserts by id, merging fields and ordering by discoveredAt descending', () => {
    const library = new MediaLibrary();
    library.upsert(candidate('a', 100, { summary: { segmentCount: 2, durationSec: 4, encrypted: false } }));
    library.upsert(candidate('b', 200, { status: 'error' }));
    const merged = library.upsert({ ...candidate('a', 100), status: 'unsupported' });
    expect(merged.summary?.segmentCount).toBe(2);
    expect(merged.status).toBe('unsupported');
    const list = library.list();
    expect(list.map((item) => item.id)).toEqual(['b', 'a']);
    expect(list[1]?.discoveredAt).toBe(100);
    expect(library.get('b')?.status).toBe('error');
    expect(library.get('missing')).toBeUndefined();
    library.upsert(candidate('a', 999));
    expect(library.list().map((item) => item.id)).toEqual(['a', 'b']);
  });

  it('notifies subscribers on upsert/remove/clear and isolates listener errors', () => {
    const library = new MediaLibrary();
    const events: string[] = [];
    library.onChange((list) => events.push(`ok:${list.length}`));
    library.onChange(() => {
      throw new Error('broken listener');
    });
    library.upsert(candidate('a', 1));
    library.upsert(candidate('a', 2));
    library.clear();
    library.clear();
    library.remove('missing');
    expect(events).toEqual(['ok:1', 'ok:1', 'ok:0']);
    expect(library.list()).toEqual([]);
  });

  it('returns a fresh list snapshot that cannot mutate internal state', () => {
    const library = new MediaLibrary();
    library.upsert(candidate('a', 1));
    const list = library.list();
    list.length = 0;
    expect(library.list()).toHaveLength(1);
  });
});
