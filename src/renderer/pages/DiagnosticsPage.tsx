import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  Copy,
  Download,
  RefreshCw,
  Search,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import type { DiagnosticsSummary } from '../../shared/api';
import type { LogEntry, LogLevel } from '../../shared/types';
import { Badge, Button, Dialog, EmptyState } from '../components';
import { errorMessage, formatClock, type Tone } from '../format';

const LEVELS: { value: LogLevel | 'all'; label: string }[] = [
  { value: 'all', label: '全部' },
  { value: 'error', label: '错误' },
  { value: 'warn', label: '警告' },
  { value: 'info', label: '信息' },
  { value: 'debug', label: '调试' },
];

function levelMeta(level: LogLevel): { label: string; tone: Tone } {
  switch (level) {
    case 'error':
      return { label: '错误', tone: 'bad' };
    case 'warn':
      return { label: '警告', tone: 'warn' };
    case 'debug':
      return { label: '调试', tone: 'neutral' };
    default:
      return { label: '信息', tone: 'info' };
  }
}

export function DiagnosticsPage({
  showToast,
}: {
  showToast: (message: string, tone?: Tone) => void;
}) {
  const [summary, setSummary] = useState<DiagnosticsSummary | null>(null);
  const [logs, setLogs] = useState<LogEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [search, setSearch] = useState('');
  const [level, setLevel] = useState<LogLevel | 'all'>('all');
  const [copying, setCopying] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);

  const load = useCallback(async (): Promise<void> => {
    setLoading(true);
    setLoadError('');
    try {
      const [nextSummary, nextLogs] = await Promise.all([
        window.streamsniffer.diagnostics.getSummary(),
        window.streamsniffer.diagnostics.getLogs(),
      ]);
      setSummary(nextSummary);
      setLogs(nextLogs);
    } catch (error) {
      setLoadError(errorMessage(error));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const unsubscribe = window.streamsniffer.diagnostics.onLog((entry) => {
      setLogs((previous) => [...previous, entry].slice(-1000));
    });
    void load();
    return unsubscribe;
  }, [load]);

  const filteredLogs = useMemo(() => {
    const keyword = search.trim().toLowerCase();
    return logs.filter((entry) => {
      if (level !== 'all' && entry.level !== level) return false;
      if (!keyword) return true;
      return (
        entry.message.toLowerCase().includes(keyword) ||
        entry.module.toLowerCase().includes(keyword) ||
        entry.time.toLowerCase().includes(keyword)
      );
    });
  }, [level, logs, search]);

  const copySummary = (): void => {
    setCopying(true);
    void window.streamsniffer.diagnostics
      .copySummary()
      .then((result) => {
        if (result.ok) showToast(result.message ?? '已复制诊断摘要。', 'good');
        else showToast(result.error ?? '复制诊断摘要失败。', 'bad');
      })
      .catch((error: unknown) => showToast(`复制诊断摘要失败：${errorMessage(error)}`, 'bad'))
      .finally(() => setCopying(false));
  };

  const exportZip = (): void => {
    setExporting(true);
    void window.streamsniffer.diagnostics
      .exportZip()
      .then((result) => {
        if (result.ok) {
          showToast(
            result.path ? `诊断包已生成：${result.path}` : (result.message ?? '诊断包已生成。'),
            'good',
          );
        } else {
          showToast(result.error ?? '导出诊断包失败。', 'bad');
        }
      })
      .catch((error: unknown) => showToast(`导出诊断包失败：${errorMessage(error)}`, 'bad'))
      .finally(() => setExporting(false));
  };

  const clearLogs = (): void => {
    setConfirmClear(false);
    void window.streamsniffer.diagnostics
      .clearLogs()
      .then(() => {
        setLogs([]);
        showToast('日志已清空', 'info');
        return load();
      })
      .catch((error: unknown) => showToast(`清空日志失败：${errorMessage(error)}`, 'bad'));
  };

  return (
    <>
      <div className="page-head">
        <div>
          <h1 className="page-title">
            <Activity size={20} aria-hidden="true" />
            诊断
          </h1>
          <p className="page-subtitle">
            {summary ? `最近采集 ${formatClock(Date.parse(summary.generatedAt))}` : '本机运行状态与日志'}
          </p>
        </div>
        <div className="toolbar-row">
          <Button onClick={() => void load()} disabled={loading} dataTestId="diag-refresh">
            <RefreshCw size={15} aria-hidden="true" />
            {loading ? '刷新中…' : '刷新'}
          </Button>
          <Button onClick={copySummary} disabled={copying} dataTestId="diag-copy">
            <Copy size={15} aria-hidden="true" />
            复制调试信息
          </Button>
          <Button
            variant="primary"
            onClick={exportZip}
            disabled={exporting}
            dataTestId="diag-export"
          >
            <Download size={15} aria-hidden="true" />
            {exporting ? '导出中…' : '导出诊断包 ZIP'}
          </Button>
        </div>
      </div>

      <div className="banner">
        <ShieldCheck size={16} aria-hidden="true" />
        <span className="banner-text">诊断内容不含 Cookie 与密钥值；导出前仍会脱敏 URL。</span>
      </div>

      {loadError ? (
        <div className="warn-box" role="alert">
          <div>
            <strong>读取诊断信息失败</strong>
            <p>{loadError}</p>
          </div>
          <Button size="sm" onClick={() => void load()}>
            重试
          </Button>
        </div>
      ) : null}

      <section className="panel" aria-label="环境摘要" data-testid="diag-summary">
        <h2 className="panel-title">环境摘要</h2>
        {summary ? (
          <>
            <dl className="summary-grid">
              <div>
                <dt>应用版本</dt>
                <dd>{summary.appVersion}</dd>
              </div>
              <div>
                <dt>平台</dt>
                <dd>
                  {summary.platform} · {summary.arch}
                </dd>
              </div>
              <div>
                <dt>Electron</dt>
                <dd className="mono">{summary.electronVersion}</dd>
              </div>
              <div>
                <dt>Chromium</dt>
                <dd className="mono">{summary.chromeVersion}</dd>
              </div>
              <div>
                <dt>Node</dt>
                <dd className="mono">{summary.nodeVersion}</dd>
              </div>
              <div>
                <dt>系统</dt>
                <dd>{summary.osRelease || '—'}</dd>
              </div>
              <div>
                <dt>语言</dt>
                <dd>{summary.locale || '—'}</dd>
              </div>
              <div>
                <dt>ffmpeg</dt>
                <dd>
                  <Badge tone={summary.ffmpegAvailable ? 'good' : 'bad'}>
                    {summary.ffmpegAvailable ? '可用' : '不可用'}
                  </Badge>{' '}
                  <span className="mono wrap">{summary.ffmpegPath || '—'}</span>
                </dd>
              </div>
              <div>
                <dt>候选</dt>
                <dd className="numeric">{summary.candidates}</dd>
              </div>
              <div>
                <dt>任务</dt>
                <dd className="numeric">{summary.tasks}</dd>
              </div>
              <div>
                <dt>密钥记录</dt>
                <dd className="numeric">{summary.keys}</dd>
              </div>
              <div>
                <dt>警告 / 错误日志</dt>
                <dd>
                  <Badge tone={summary.recentProblems > 0 ? 'warn' : 'good'}>
                    {summary.recentProblems}
                  </Badge>
                </dd>
              </div>
            </dl>
            <p className="field-hint">采集时间：{formatClock(Date.parse(summary.generatedAt))}</p>
          </>
        ) : loading ? (
          <p className="loading-line">正在读取环境摘要…</p>
        ) : (
          <p className="muted-line">暂无环境摘要。</p>
        )}
      </section>

      <section className="panel" aria-label="运行日志">
        <div className="panel-head">
          <h2 className="panel-title">运行日志</h2>
          <span className="panel-count">
            显示 {filteredLogs.length} / {logs.length} 条
          </span>
        </div>

        <div className="log-controls">
          <div className="search-box">
            <Search size={15} aria-hidden="true" />
            <input
              type="search"
              aria-label="搜索日志"
              placeholder="按模块、消息或时间搜索"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              data-testid="log-search"
            />
          </div>
          <div className="segmented" role="group" aria-label="日志级别筛选">
            {LEVELS.map((item) => (
              <button
                key={item.value}
                type="button"
                aria-pressed={level === item.value}
                onClick={() => setLevel(item.value)}
              >
                {item.label}
              </button>
            ))}
          </div>
          <Button
            variant="ghost"
            onClick={() => setConfirmClear(true)}
            disabled={logs.length === 0}
          >
            <Trash2 size={15} aria-hidden="true" />
            清空日志
          </Button>
        </div>

        {loading && logs.length === 0 ? (
          <p className="loading-line">正在读取日志…</p>
        ) : logs.length === 0 ? (
          <EmptyState
            icon={<Activity size={36} />}
            title="暂无日志"
            description="应用运行时的状态与错误会记录在这里，内容不含 Cookie 与密钥值。"
          />
        ) : filteredLogs.length === 0 ? (
          <p className="muted-line">没有符合筛选条件的日志。</p>
        ) : (
          <ul className="log-list" data-testid="log-list">
            {filteredLogs.map((entry, index) => {
              const meta = levelMeta(entry.level);
              return (
                <li
                  key={`${entry.time}-${index}`}
                  className={`log-row log-${entry.level}`}
                  data-testid="log-row"
                >
                  <span className="log-time mono">{entry.time}</span>
                  <Badge tone={meta.tone}>{meta.label}</Badge>
                  <span className="log-module mono">{entry.module}</span>
                  <span className="log-message">{entry.message}</span>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {confirmClear ? (
        <Dialog
          title="清空日志"
          onClose={() => setConfirmClear(false)}
          footer={
            <>
              <Button variant="ghost" onClick={() => setConfirmClear(false)}>
                保留日志
              </Button>
              <Button variant="danger" onClick={clearLogs} dataTestId="confirm-clear-logs">
                清空日志
              </Button>
            </>
          }
        >
          <p>这会移除当前会话中记录的运行日志，不会影响下载任务、候选与设置。</p>
        </Dialog>
      ) : null}
    </>
  );
}
