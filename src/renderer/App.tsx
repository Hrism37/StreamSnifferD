import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import {
  Activity,
  Download,
  History as HistoryIcon,
  KeyRound,
  Radar,
  Settings2,
  ShieldCheck,
} from 'lucide-react';
import type {
  AppSettings,
  AppSettingsPatch,
  BrowserSourcePreference,
} from '../shared/settings';
import type { TaskView } from '../shared/types';
import { BrowserToolbar } from './BrowserToolbar';
import { Toasts, Dialog, Button, type ToastItem } from './components';
import { useAppSettings, useCandidates, useTasks } from './hooks';
import { browserSourceLabel, errorMessage, formatSpeed, type Tone } from './format';
import type { PageKey } from './nav';
import { DiagnosticsPage } from './pages/DiagnosticsPage';
import { HistoryPage } from './pages/HistoryPage';
import { KeysPage } from './pages/KeysPage';
import { QueuePage } from './pages/QueuePage';
import { SettingsPage } from './pages/SettingsPage';
import { SniffPage } from './pages/SniffPage';

const ACTIVE_STATUSES = new Set([
  'queued',
  'resolving-key',
  'downloading',
  'merging',
  'remuxing',
]);

const BROWSER_SOURCES: { value: BrowserSourcePreference; label: string }[] = [
  { value: 'embedded', label: '内置' },
  { value: 'chrome', label: 'Chrome' },
  { value: 'edge', label: 'Edge' },
  { value: 'yandex', label: 'Yandex' },
];

interface NavItem {
  key: PageKey;
  label: string;
  icon: ReactNode;
}

const NAV_ITEMS: NavItem[] = [
  { key: 'sniff', label: '嗅探', icon: <Radar size={18} aria-hidden="true" /> },
  { key: 'queue', label: '下载队列', icon: <Download size={18} aria-hidden="true" /> },
  { key: 'history', label: '历史', icon: <HistoryIcon size={18} aria-hidden="true" /> },
  { key: 'keys', label: '密钥', icon: <KeyRound size={18} aria-hidden="true" /> },
  { key: 'diagnostics', label: '诊断', icon: <Activity size={18} aria-hidden="true" /> },
  { key: 'settings', label: '设置', icon: <Settings2 size={18} aria-hidden="true" /> },
];

function isBrowserView(): boolean {
  try {
    return new URLSearchParams(window.location.search).get('view') === 'browser';
  } catch {
    return false;
  }
}

function resolveTheme(theme: AppSettings['theme'] | undefined): 'light' | 'dark' {
  if (theme === 'light' || theme === 'dark') return theme;
  try {
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  } catch {
    return 'light';
  }
}

function MainShell() {
  const [page, setPage] = useState<PageKey>('sniff');
  const { settings, setSettings } = useAppSettings();
  const { tasks, loading: tasksLoading } = useTasks();
  const { candidates } = useCandidates();
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const toastIdRef = useRef(0);

  const showToast = useCallback((message: string, tone: Tone = 'neutral') => {
    const id = ++toastIdRef.current;
    setToasts((previous) => [...previous, { id, message, tone }].slice(-4));
    window.setTimeout(() => {
      setToasts((previous) => previous.filter((item) => item.id !== id));
    }, 4000);
  }, []);

  const updateSettings = useCallback(
    async (patch: AppSettingsPatch): Promise<void> => {
      try {
        const result = await window.streamsniffer.settings.update(patch);
        if (!result.ok) showToast(result.error ?? '保存设置失败。', 'bad');
      } catch (error) {
        showToast(`保存设置失败：${errorMessage(error)}`, 'bad');
      }
    },
    [showToast],
  );

  const resetSettings = useCallback(async (): Promise<void> => {
    const next = await window.streamsniffer.settings.reset();
    setSettings(next);
  }, [setSettings]);

  const acceptCompliance = useCallback((): void => {
    void window.streamsniffer.settings
      .acceptCompliance()
      .then((next) => {
        setSettings(next);
        showToast('已确认使用范围，开始使用 StreamSnifferD', 'good');
      })
      .catch((error: unknown) => showToast(`保存确认失败：${errorMessage(error)}`, 'bad'));
  }, [setSettings, showToast]);

  // 主题：支持跟随系统并监听系统切换
  useEffect(() => {
    const apply = (): void => {
      const resolved = resolveTheme(settings?.theme);
      document.documentElement.dataset.theme = resolved;
      document.documentElement.style.colorScheme = resolved;
    };
    apply();
    if (settings?.theme !== 'system') return undefined;
    let media: MediaQueryList | null = null;
    try {
      media = window.matchMedia('(prefers-color-scheme: dark)');
      media.addEventListener('change', apply);
    } catch {
      media = null;
    }
    return () => {
      media?.removeEventListener('change', apply);
    };
  }, [settings?.theme]);

  useEffect(() => {
    document.documentElement.dataset.compact = settings?.compact ? 'true' : 'false';
  }, [settings?.compact]);

  const activeTasks = tasks.filter((view) => ACTIVE_STATUSES.has(view.task.status));
  const totalSpeed = tasks.reduce((sum, view) => sum + (view.speedBytesPerSec ?? 0), 0);
  const recentFailure = latestFailure(tasks);
  const concurrency = settings?.downloads.concurrency ?? 8;

  const renderPage = (): ReactNode => {
    switch (page) {
      case 'sniff':
        return (
          <SniffPage
            settings={settings}
            showToast={showToast}
            onOpenQueue={() => setPage('queue')}
            onUpdateSettings={updateSettings}
          />
        );
      case 'queue':
        return <QueuePage tasks={tasks} loading={tasksLoading} showToast={showToast} />;
      case 'history':
        return <HistoryPage tasks={tasks} loading={tasksLoading} showToast={showToast} />;
      case 'keys':
        return <KeysPage showToast={showToast} />;
      case 'diagnostics':
        return <DiagnosticsPage showToast={showToast} />;
      case 'settings':
        return (
          <SettingsPage
            settings={settings}
            showToast={showToast}
            onUpdateSettings={updateSettings}
            onReset={resetSettings}
          />
        );
      default:
        return null;
    }
  };

  return (
    <div className="app-shell">
      <a className="skip-link" href="#main-content">
        跳到主要内容
      </a>
      <header className="app-topbar">
        <div className="brand">
          <Radar size={20} aria-hidden="true" />
          <span>StreamSnifferD</span>
        </div>
        <div className="topbar-right">
          <label className="source-picker">
            <span className="source-picker-label">来源</span>
            <select
              aria-label="浏览器来源"
              value={settings?.browserSource ?? 'embedded'}
              onChange={(event) =>
                void updateSettings({
                  browserSource: event.target.value as BrowserSourcePreference,
                })
              }
            >
              {BROWSER_SOURCES.map((item) => (
                <option key={item.value} value={item.value}>
                  {item.label}
                </option>
              ))}
            </select>
          </label>
          <span className="version-chip">v{window.streamsniffer.version}</span>
        </div>
      </header>

      <nav className="app-sidebar" aria-label="主导航">
        {NAV_ITEMS.map((item) => {
          const active = page === item.key;
          const badge = item.key === 'queue' && activeTasks.length > 0 ? activeTasks.length : 0;
          return (
            <button
              key={item.key}
              type="button"
              className={`nav-item${active ? ' active' : ''}`}
              aria-current={active ? 'page' : undefined}
              aria-label={item.label}
              title={item.label}
              onClick={() => setPage(item.key)}
              data-testid={`nav-${item.key}`}
            >
              <span className="nav-icon">{item.icon}</span>
              <span className="nav-label">{item.label}</span>
              {badge > 0 ? <span className="nav-badge">{badge}</span> : null}
            </button>
          );
        })}
      </nav>

      <main className="app-main" id="main-content" tabIndex={-1}>
        {renderPage()}
      </main>

      <footer className="statusbar" aria-label="状态摘要">
        <span className="status-item">
          <span className="status-dot" aria-hidden="true" />
          {browserSourceLabel(settings?.browserSource ?? 'embedded')}
        </span>
        <span className="status-item">
          活动任务 <strong className="numeric">{activeTasks.length}</strong>
        </span>
        <span className="status-item">
          速度 <strong className="numeric">{formatSpeed(totalSpeed)}</strong>
        </span>
        <span className="status-item">
          并发 <strong className="numeric">{concurrency}</strong>
        </span>
        <span className="status-item">
          候选 <strong className="numeric">{candidates.length}</strong>
        </span>
        {recentFailure ? (
          <span className="status-item status-error" title={recentFailure}>
            最近错误：{recentFailure}
          </span>
        ) : null}
      </footer>

      <Toasts items={toasts} />

      {settings && !settings.complianceAcceptedAt ? (
        <Dialog
          title="使用前请确认"
          onClose={() => undefined}
          dismissible={false}
          footer={
            <Button
              variant="primary"
              onClick={acceptCompliance}
              dataTestId="accept-compliance"
            >
              我已了解
            </Button>
          }
        >
          <div className="compliance-copy">
            <p>
              <ShieldCheck size={16} aria-hidden="true" />
              StreamSnifferD 用于嗅探与下载你已获得授权或有权访问的媒体内容。
            </p>
            <ul>
              <li>仅支持 HLS 明文流与 AES-128 加密流。</li>
              <li>不提供 DRM 绕过、付费墙绕过、密钥破解或任何未授权访问能力。</li>
              <li>遇到 DRM 或许可证服务器时会停止并说明原因。</li>
              <li>Cookie 与密钥只保存在本机，不会上传，也不会出现在日志与诊断中。</li>
            </ul>
          </div>
        </Dialog>
      ) : null}
    </div>
  );
}

function latestFailure(tasks: TaskView[]): string | null {
  let candidate: TaskView | null = null;
  for (const view of tasks) {
    if (view.task.status !== 'failed') continue;
    if (
      !candidate ||
      (view.task.updatedAt ?? 0) > (candidate.task.updatedAt ?? 0)
    ) {
      candidate = view;
    }
  }
  const error = candidate?.task.error;
  if (!error) return null;
  return error.message.length > 48 ? `${error.message.slice(0, 48)}…` : error.message;
}

export function App() {
  return isBrowserView() ? <BrowserToolbar /> : <MainShell />;
}
