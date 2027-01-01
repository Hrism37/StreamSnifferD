import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { ArrowLeft, ArrowRight, List, RotateCw, Trash2 } from 'lucide-react';
import type { BrowserState } from '../shared/api';
import type { MediaCandidate } from '../shared/types';

const INITIAL_STATE: BrowserState = {
  url: '',
  title: '',
  canGoBack: false,
  canGoForward: false,
  loading: false,
};

function displayUrl(url: string): string {
  return url === 'about:blank' ? '' : url;
}

function shortUrl(raw: string): string {
  try {
    const parsed = new URL(raw);
    return `${parsed.host}${parsed.pathname}`;
  } catch {
    return raw;
  }
}

function formatDuration(seconds: number): string {
  if (seconds < 60) return `${Math.round(seconds)} 秒`;
  const minutes = Math.floor(seconds / 60);
  const rest = Math.round(seconds % 60);
  return `${minutes} 分 ${rest} 秒`;
}

function kindLabel(kind: MediaCandidate['kind']): string {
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

function statusInfo(candidate: MediaCandidate): {
  label: string;
  tone: 'good' | 'warn' | 'bad' | 'info';
} {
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

function summaryBits(candidate: MediaCandidate): string[] {
  const summary = candidate.summary;
  if (!summary) return [];
  const bits: string[] = [];
  if (summary.resolution) bits.push(summary.resolution);
  if (summary.bandwidth) bits.push(`${(summary.bandwidth / 1_000_000).toFixed(2)} Mbps`);
  if (summary.segmentCount !== undefined) bits.push(`${summary.segmentCount} 段`);
  if (summary.durationSec) bits.push(formatDuration(summary.durationSec));
  if (summary.encrypted) bits.push('AES-128 加密');
  return bits;
}

function CandidateItem({ candidate }: { candidate: MediaCandidate }) {
  const status = statusInfo(candidate);
  const bits = summaryBits(candidate);
  return (
    <li className="candidate-item">
      <div className="candidate-head">
        <span className="candidate-kind">{kindLabel(candidate.kind)}</span>
        <span className="candidate-title" title={candidate.url}>
          {shortUrl(candidate.url)}
        </span>
        <span className={`status-chip ${status.tone}`}>{status.label}</span>
      </div>
      {bits.length > 0 ? <div className="candidate-meta">{bits.join(' · ')}</div> : null}
      {candidate.error ? (
        <div className="candidate-error" title={candidate.error.detail ?? candidate.error.message}>
          {candidate.error.message}
        </div>
      ) : null}
    </li>
  );
}

/** 内置会话浏览器的工具栏 + 右侧候选列表（P2 调试视图；P3 并入完整界面）。 */
export function BrowserToolbar() {
  const [state, setState] = useState<BrowserState>(INITIAL_STATE);
  const [address, setAddress] = useState('');
  const [candidates, setCandidates] = useState<MediaCandidate[]>([]);
  const addressFocused = useRef(false);

  useEffect(() => {
    let alive = true;
    void window.streamsniffer.browser
      .getState()
      .then((next) => {
        if (!alive) return;
        setState(next);
        if (!addressFocused.current) setAddress(displayUrl(next.url));
      })
      .catch(() => {
        // 忽略初始状态读取失败
      });
    const unsubscribeState = window.streamsniffer.browser.onState((next) => {
      setState(next);
      if (!addressFocused.current) setAddress(displayUrl(next.url));
    });
    const unsubscribeCandidates = window.streamsniffer.sniff.onCandidates((list) => {
      setCandidates(list);
    });
    void window.streamsniffer.sniff
      .listCandidates()
      .then((list) => {
        if (alive) setCandidates(list);
      })
      .catch(() => {
        // 忽略候选读取失败
      });
    return () => {
      alive = false;
      unsubscribeState();
      unsubscribeCandidates();
    };
  }, []);

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const target = address.trim();
    if (!target) return;
    window.streamsniffer.browser.navigate(target);
    (document.activeElement as HTMLElement | null)?.blur();
  };

  const onClear = () => {
    void window.streamsniffer.browser.clear();
  };

  return (
    <div className="browser-shell">
      <header className="browser-toolbar">
        <button
          type="button"
          className="icon-btn"
          title="后退"
          aria-label="后退"
          disabled={!state.canGoBack}
          onClick={() => window.streamsniffer.browser.back()}
        >
          <ArrowLeft size={18} aria-hidden="true" />
        </button>
        <button
          type="button"
          className="icon-btn"
          title="前进"
          aria-label="前进"
          disabled={!state.canGoForward}
          onClick={() => window.streamsniffer.browser.forward()}
        >
          <ArrowRight size={18} aria-hidden="true" />
        </button>
        <button
          type="button"
          className="icon-btn"
          title="重新加载"
          aria-label="重新加载"
          onClick={() => window.streamsniffer.browser.reload()}
        >
          <RotateCw size={17} aria-hidden="true" />
        </button>
        <form className="address-form" onSubmit={onSubmit}>
          <input
            className="address-input"
            type="text"
            inputMode="url"
            spellCheck={false}
            autoComplete="off"
            placeholder="输入网址，回车打开"
            aria-label="地址"
            value={address}
            onChange={(event) => setAddress(event.target.value)}
            onFocus={() => {
              addressFocused.current = true;
            }}
            onBlur={() => {
              addressFocused.current = false;
              setAddress(displayUrl(state.url));
            }}
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                setAddress(displayUrl(state.url));
                event.currentTarget.blur();
              }
            }}
          />
        </form>
        <button
          type="button"
          className="icon-btn"
          title="清除会话数据"
          aria-label="清除会话数据"
          onClick={onClear}
        >
          <Trash2 size={17} aria-hidden="true" />
        </button>
      </header>
      <div className="browser-body">
        {/* 左侧区域由 WebContentsView 覆盖 */}
        <div className="browser-placeholder" aria-hidden="true" />
        <aside className="browser-sidebar" aria-label="已发现媒体">
          <div className="sidebar-head">
            <List size={16} aria-hidden="true" />
            <span>已发现媒体</span>
            <span className="count">{candidates.length}</span>
          </div>
          {candidates.length === 0 ? (
            <p className="empty">在当前会话中未发现 m3u8 / 分片 / 密钥。打开一个播放页后这里会列出嗅探结果。</p>
          ) : (
            <ul className="candidate-list">
              {candidates.map((candidate) => (
                <CandidateItem key={candidate.id} candidate={candidate} />
              ))}
            </ul>
          )}
        </aside>
      </div>
    </div>
  );
}
