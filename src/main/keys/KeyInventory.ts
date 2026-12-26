import type { KeySummary, MediaCandidate } from '../../shared/types';
import { keyFingerprint, normalizeKeyResponse } from './keyFormat';

export interface KeyInventoryInput {
  candidates: MediaCandidate[];
  observedBodies: Map<string, Buffer>;
  manualKeys: Map<string, Buffer>;
}

/**
 * 汇总界面「密钥」页所需的信息：每个密钥 URI 的来源、可用性、指纹与使用分片数。
 * 只展示指纹（SHA-256 前 8 字节），不返回密钥明文。
 */
export function buildKeyInventory(input: KeyInventoryInput): KeySummary[] {
  const usage = new Map<string, number>();
  let totalKeyedSegments = 0;

  for (const candidate of input.candidates) {
    const playlist = candidate.playlist;
    if (!playlist || playlist.kind !== 'media') continue;
    for (const segment of playlist.segments) {
      if (!segment.key || segment.key.method !== 'AES-128') continue;
      totalKeyedSegments += 1;
      const uri = segment.key.uri;
      if (uri) usage.set(uri, (usage.get(uri) ?? 0) + 1);
    }
  }

  const rows: KeySummary[] = [];
  const wildcard = input.manualKeys.get('*');

  for (const [uri, count] of usage) {
    const manual = input.manualKeys.get(uri);
    if (manual) {
      rows.push({
        uri,
        source: 'manual',
        available: true,
        fingerprint: keyFingerprint(manual),
        usedSegments: count,
      });
      continue;
    }
    if (wildcard) {
      rows.push({
        uri,
        source: 'manual',
        available: true,
        fingerprint: keyFingerprint(wildcard),
        usedSegments: count,
        fallback: true,
      });
      continue;
    }
    const observedBody = input.observedBodies.get(uri);
    if (observedBody) {
      try {
        const normalized = normalizeKeyResponse(observedBody);
        rows.push({
          uri,
          source: 'observed',
          available: true,
          fingerprint: keyFingerprint(normalized.key),
          usedSegments: count,
        });
        continue;
      } catch (error) {
        rows.push({
          uri,
          source: 'refetch',
          available: false,
          usedSegments: count,
          error: error instanceof Error ? error.message : '已观察到的密钥响应格式无效',
        });
        continue;
      }
    }
    rows.push({
      uri,
      source: 'refetch',
      available: false,
      usedSegments: count,
    });
  }

  for (const [uri, key] of input.manualKeys) {
    if (uri === '*') {
      rows.push({
        uri,
        source: 'manual',
        available: true,
        fingerprint: keyFingerprint(key),
        usedSegments: totalKeyedSegments,
      });
      continue;
    }
    if (usage.has(uri)) continue;
    rows.push({
      uri,
      source: 'manual',
      available: true,
      fingerprint: keyFingerprint(key),
      usedSegments: 0,
    });
  }

  return rows.sort((a, b) => {
    if (a.available !== b.available) return a.available ? -1 : 1;
    return a.uri.localeCompare(b.uri);
  });
}
