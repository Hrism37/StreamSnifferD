import type { MediaCandidate } from '../../shared/types';

export type MediaLibraryListener = (candidates: MediaCandidate[]) => void;

/** 候选媒体库：按 id 去重、合并更新，变化时通知监听者（最新在前）。 */
export class MediaLibrary {
  private readonly items = new Map<string, MediaCandidate>();
  private readonly listeners = new Set<MediaLibraryListener>();

  list(): MediaCandidate[] {
    return [...this.items.values()].sort((a, b) => b.discoveredAt - a.discoveredAt);
  }

  get(id: string): MediaCandidate | undefined {
    return this.items.get(id);
  }

  upsert(candidate: MediaCandidate): MediaCandidate {
    const existing = this.items.get(candidate.id);
    const merged: MediaCandidate = existing ? { ...existing, ...candidate } : candidate;
    this.items.set(merged.id, merged);
    this.emit();
    return merged;
  }

  remove(id: string): boolean {
    if (!this.items.delete(id)) return false;
    this.emit();
    return true;
  }

  clear(): void {
    if (this.items.size === 0) return;
    this.items.clear();
    this.emit();
  }

  onChange(listener: MediaLibraryListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(): void {
    const snapshot = this.list();
    for (const listener of [...this.listeners]) {
      try {
        listener(snapshot);
      } catch {
        // 某个监听者出错不影响其他监听者
      }
    }
  }
}
