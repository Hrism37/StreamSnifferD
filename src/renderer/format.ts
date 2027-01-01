import type {
  MediaCandidate,
  SessionSource,
  TaskStatus,
  KeySource,
  TaskView,
  DownloadTask,
} from '../shared/types';

export type Tone = 'neutral' | 'info' | 'good' | 'warn' | 'bad';

export function formatBytes(bytes?: number): string {
  if (bytes === undefined || !Number.isFinite(bytes) || bytes < 0) return '—';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = bytes / 1024;
  let index = 0;
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024;
    index += 1;
  }
  const digits = value >= 100 ? 0 : value >= 10 ? 1 : 2;
  return `${value.toFixed(digits)} ${units[index] ?? 'TB'}`;
}

export function formatSpeed(bytesPerSec?: number): string {
  if (bytesPerSec === undefined || !Number.isFinite(bytesPerSec) || bytesPerSec <= 0) return '0 B/s';
  return `${formatBytes(bytesPerSec)}/s`;
}

export function formatEta(seconds?: number): string {
  if (seconds === undefined || !Number.isFinite(seconds)) return '估算中';
  if (seconds <= 1) return '即将完成';
  if (seconds < 60) return `${Math.round(seconds)} 秒`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} 分 ${Math.round(seconds % 60)} 秒`;
  const hours = Math.floor(minutes / 60);
  return `${hours} 时 ${minutes % 60} 分`;
}

export function formatDuration(seconds?: number): string {
  if (seconds === undefined || !Number.isFinite(seconds) || seconds < 0) return '—';
  const total = Math.round(seconds);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  if (hours > 0) {
    return `${hours}:${String(minutes).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${minutes}:${String(secs).padStart(2, '0')}`;
}

export function formatClock(timestamp: number): string {
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleString('zh-CN', {
    hour12: false,
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === 'string') return error;
  return String(error);
}

export function sourceLabel(source: SessionSource): string {
  switch (source) {
    case 'embedded':
      return '内置浏览器';
    case 'cdp:chrome':
      return 'Chrome';
    case 'cdp:edge':
      return 'Edge';
    case 'cdp:yandex':
      return 'Yandex';
    case 'cdp:custom':
      return '自定义浏览器';
    case 'manual':
      return '手动';
    case 'clipboard':
      return '剪贴板';
    default:
      return source;
  }
}

export function browserSourceLabel(source: string): string {
  switch (source) {
    case 'embedded':
      return '内置会话浏览器';
    case 'chrome':
      return 'Chrome';
    case 'edge':
      return 'Edge';
    case 'yandex':
      return 'Yandex';
    default:
      return source;
  }
}

export function kindLabel(kind: MediaCandidate['kind']): string {
  switch (kind) {
    case 'hls':
      return 'HLS';
    case 'dash':
      return 'DASH';
    case 'fragment':
      return '分片';
    case 'key':
      return '密钥';
    case 'license':
      return '许可证';
    default:
      return kind;
  }
}

export function candidateStatus(candidate: MediaCandidate): { label: string; tone: Tone } {
  if (candidate.status === 'parsing') return { label: '解析中', tone: 'info' };
  if (candidate.status === 'parsed') return { label: '已解析', tone: 'good' };
  if (candidate.status === 'unsupported') {
    return {
      label: candidate.error?.code === 'DRM_DETECTED' ? 'DRM 不支持' : '暂不支持',
      tone: 'warn',
    };
  }
  return { label: '解析失败', tone: 'bad' };
}

export function drmOf(candidate: MediaCandidate) {
  return candidate.drm ?? candidate.playlist?.drm ?? null;
}

export function encryptionOf(candidate: MediaCandidate): { label: string; tone: Tone } {
  const drm = drmOf(candidate);
  if (drm) return { label: 'DRM 不支持', tone: 'bad' };
  if (candidate.summary?.encrypted) return { label: 'AES-128', tone: 'info' };
  return { label: '明文', tone: 'neutral' };
}

export function canDownloadCandidate(candidate: MediaCandidate): boolean {
  return (
    candidate.status === 'parsed' &&
    candidate.kind === 'hls' &&
    !drmOf(candidate) &&
    candidate.playlist !== undefined
  );
}

export function candidateTitle(candidate: MediaCandidate): string {
  try {
    const url = new URL(candidate.url);
    const last = url.pathname.split('/').filter(Boolean).pop();
    if (last) return decodeURIComponent(last);
    return url.host || candidate.url;
  } catch {
    return candidate.url;
  }
}

export function candidateBits(candidate: MediaCandidate): string[] {
  const summary = candidate.summary;
  if (!summary) return [];
  const bits: string[] = [];
  if (summary.resolution) bits.push(summary.resolution);
  if (summary.bandwidth) bits.push(`${(summary.bandwidth / 1_000_000).toFixed(2)} Mbps`);
  if (summary.segmentCount !== undefined) bits.push(`${summary.segmentCount} 段`);
  if (summary.durationSec) bits.push(formatDuration(summary.durationSec));
  if (summary.estimatedBytes !== undefined) bits.push(`预计 ${formatBytes(summary.estimatedBytes)}`);
  return bits;
}

export function taskStatusLabel(status: TaskStatus): string {
  switch (status) {
    case 'queued':
      return '排队中';
    case 'resolving-key':
      return '取密钥中';
    case 'downloading':
      return '下载中';
    case 'paused':
      return '已暂停';
    case 'merging':
      return '合并中';
    case 'remuxing':
      return '转封装中';
    case 'completed':
      return '已完成';
    case 'failed':
      return '失败';
    case 'canceled':
      return '已取消';
    default:
      return status;
  }
}

export function taskStatusTone(status: TaskStatus): Tone {
  switch (status) {
    case 'completed':
      return 'good';
    case 'failed':
      return 'bad';
    case 'canceled':
      return 'neutral';
    case 'paused':
      return 'warn';
    case 'queued':
    case 'resolving-key':
      return 'info';
    default:
      return 'info';
  }
}

export function keySourceLabel(source: KeySource): string {
  switch (source) {
    case 'observed':
      return 'Observe';
    case 'refetch':
      return 'Refetch';
    case 'bridge':
      return 'Bridge';
    case 'manual':
      return '手动';
    default:
      return source;
  }
}

export function taskFraction(view: TaskView): number {
  const total = view.task.totalUnits;
  if (!total) return 0;
  return Math.min(1, Math.max(0, view.task.completedUnits / total));
}

export function taskFailedUnits(view: TaskView): number {
  return view.task.units.filter((unit) => unit.status === 'failed').length;
}

export function taskOutputName(task: DownloadTask): string {
  if (task.outputPath) return task.outputPath.split(/[\\/]/).pop() ?? task.title;
  return task.title;
}
