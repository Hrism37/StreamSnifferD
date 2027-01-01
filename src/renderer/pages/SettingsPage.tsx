import { useEffect, useState, type KeyboardEvent } from 'react';
import {
  FolderOpen,
  MonitorSmartphone,
  RefreshCw,
  RotateCcw,
  Settings2,
  ShieldCheck,
} from 'lucide-react';
import type { BrowserDiscoveryInfo } from '../../shared/api';
import type { AppSettingsPatch } from '../../shared/settings';
import type {
  AppSettings,
  BrowserSourcePreference,
  ThemePreference,
} from '../../shared/settings';
import { Badge, Button, Dialog, Switch } from '../components';
import { errorMessage, formatClock, type Tone } from '../format';

interface NumberSettingProps {
  id: string;
  label: string;
  hint?: string;
  value: number;
  min: number;
  max: number;
  unit?: string;
  slider?: boolean;
  onCommit: (value: number) => void;
}

function NumberSetting({
  id,
  label,
  hint,
  value,
  min,
  max,
  unit,
  slider = false,
  onCommit,
}: NumberSettingProps) {
  const [text, setText] = useState(String(value));

  useEffect(() => {
    setText(String(value));
  }, [value]);

  const parsed = Number(text);
  const valid = text.trim() !== '' && Number.isInteger(parsed) && parsed >= min && parsed <= max;

  const commit = (): void => {
    if (!valid || parsed === value) return;
    onCommit(parsed);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.key === 'Enter') commit();
  };

  return (
    <div className="setting-row">
      <div className="setting-label-block">
        <label htmlFor={id} className="setting-label">
          {label}
        </label>
        {hint ? <p className="field-hint">{hint}</p> : null}
      </div>
      <div className="setting-control">
        {slider && valid ? (
          <input
            type="range"
            className="range-input"
            aria-label={`${label}（滑块）`}
            min={min}
            max={max}
            step={1}
            value={parsed}
            onChange={(event) => onCommit(Number(event.target.value))}
          />
        ) : null}
        <div className="number-input">
          <input
            id={id}
            type="number"
            inputMode="numeric"
            min={min}
            max={max}
            step={1}
            value={text}
            onChange={(event) => setText(event.target.value)}
            onBlur={commit}
            onKeyDown={onKeyDown}
          />
          {unit ? <span className="unit">{unit}</span> : null}
        </div>
        {!valid ? (
          <p className="field-error" role="alert">
            请输入 {min}–{max} 的整数
          </p>
        ) : null}
      </div>
    </div>
  );
}

interface TextSettingProps {
  id: string;
  label: string;
  hint?: string;
  value: string;
  placeholder?: string;
  onCommit: (value: string) => void;
}

function TextSetting({ id, label, hint, value, placeholder, onCommit }: TextSettingProps) {
  const [text, setText] = useState(value);

  useEffect(() => {
    setText(value);
  }, [value]);

  const commit = (): void => {
    const next = text.trim();
    if (next === value) return;
    onCommit(next);
  };

  return (
    <div className="setting-row">
      <div className="setting-label-block">
        <label htmlFor={id} className="setting-label">
          {label}
        </label>
        {hint ? <p className="field-hint">{hint}</p> : null}
      </div>
      <div className="setting-control">
        <input
          id={id}
          type="text"
          className="text-input"
          spellCheck={false}
          autoComplete="off"
          placeholder={placeholder}
          value={text}
          onChange={(event) => setText(event.target.value)}
          onBlur={commit}
          onKeyDown={(event) => {
            if (event.key === 'Enter') commit();
          }}
        />
      </div>
    </div>
  );
}

function SwitchSetting({
  label,
  hint,
  checked,
  disabled = false,
  onChange,
}: {
  label: string;
  hint?: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (next: boolean) => void;
}) {
  return (
    <div className="setting-row">
      <div className="setting-label-block">
        <span className="setting-label">{label}</span>
        {hint ? <p className="field-hint">{hint}</p> : null}
      </div>
      <div className="setting-control">
        <Switch checked={checked} onChange={onChange} label={label} disabled={disabled} />
      </div>
    </div>
  );
}

const THEMES: { value: ThemePreference; label: string }[] = [
  { value: 'system', label: '跟随系统' },
  { value: 'light', label: '浅色' },
  { value: 'dark', label: '深色' },
];

const BROWSERS: { value: BrowserSourcePreference; label: string }[] = [
  { value: 'embedded', label: '内置会话浏览器' },
  { value: 'chrome', label: 'Chrome' },
  { value: 'edge', label: 'Edge' },
  { value: 'yandex', label: 'Yandex' },
];

export function SettingsPage({
  settings,
  showToast,
  onUpdateSettings,
  onReset,
}: {
  settings: AppSettings | null;
  showToast: (message: string, tone?: Tone) => void;
  onUpdateSettings: (patch: AppSettingsPatch) => Promise<void>;
  onReset: () => Promise<void>;
}) {
  const [confirmClearSession, setConfirmClearSession] = useState(false);
  const [confirmReset, setConfirmReset] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [browsers, setBrowsers] = useState<BrowserDiscoveryInfo[] | null>(null);

  const loadBrowsers = (): void => {
    setBrowsers(null);
    void window.streamsniffer.sniff
      .discoverBrowsers()
      .then((list) => setBrowsers(list))
      .catch((error: unknown) => {
        setBrowsers([]);
        showToast(`检测浏览器失败：${errorMessage(error)}`, 'bad');
      });
  };

  useEffect(() => {
    loadBrowsers();
  }, []);

  if (!settings) {
    return (
      <>
        <div className="page-head">
          <div>
            <h1 className="page-title">
              <Settings2 size={20} aria-hidden="true" />
              设置
            </h1>
          </div>
        </div>
        <p className="loading-line">正在读取设置…</p>
      </>
    );
  }

  const downloads = settings.downloads;

  const update = (patch: AppSettingsPatch, okMessage?: string): void => {
    void onUpdateSettings(patch).then(() => {
      if (okMessage) showToast(okMessage, 'good');
    });
  };

  const openEmbedded = (): void => {
    void window.streamsniffer.sniff
      .openEmbeddedBrowser()
      .then(() => showToast('已打开会话浏览器', 'info'))
      .catch((error: unknown) => showToast(`打开会话浏览器失败：${errorMessage(error)}`, 'bad'));
  };

  const clearSession = (): void => {
    setConfirmClearSession(false);
    void window.streamsniffer.browser
      .clear()
      .then(() => showToast('已清除内置会话 Cookie 与存储', 'good'))
      .catch((error: unknown) => showToast(`清除内置会话失败：${errorMessage(error)}`, 'bad'));
  };

  const pickDirectory = (): void => {
    void window.streamsniffer.settings
      .pickDirectory()
      .then((dir) => {
        if (dir) update({ downloads: { outputDir: dir } }, '已更新输出目录');
        return undefined;
      })
      .catch((error: unknown) => showToast(`选择输出目录失败：${errorMessage(error)}`, 'bad'));
  };

  const pickBrowserFile = (): void => {
    void window.streamsniffer.settings
      .pickFile()
      .then((file) => {
        if (file) update({ browserCustomPath: file }, '已更新浏览器路径');
        return undefined;
      })
      .catch((error: unknown) => showToast(`选择浏览器文件失败：${errorMessage(error)}`, 'bad'));
  };

  const resetDefaults = (): void => {
    setConfirmReset(false);
    setResetting(true);
    void onReset()
      .then(() => showToast('已恢复默认设置', 'good'))
      .catch((error: unknown) => showToast(`重置设置失败：${errorMessage(error)}`, 'bad'))
      .finally(() => setResetting(false));
  };

  return (
    <>
      <div className="page-head">
        <div>
          <h1 className="page-title">
            <Settings2 size={20} aria-hidden="true" />
            设置
          </h1>
          <p className="page-subtitle">所有改动即时保存到本机配置文件</p>
        </div>
      </div>

      <section className="panel" aria-label="下载设置">
        <h2 className="panel-title">下载</h2>
        <NumberSetting
          id="downloads-concurrency"
          label="并发分片数"
          hint="1–32，默认 8；超过站点承受能力可能导致限速或失败"
          value={downloads.concurrency}
          min={1}
          max={32}
          slider
          onCommit={(value) => update({ downloads: { concurrency: value } })}
        />
        <NumberSetting
          id="downloads-retries"
          label="失败重试次数"
          hint="0–20，默认 5"
          value={downloads.retries}
          min={0}
          max={20}
          onCommit={(value) => update({ downloads: { retries: value } })}
        />
        <NumberSetting
          id="downloads-timeout"
          label="单次请求超时"
          hint="1–120 秒，默认 20 秒"
          value={Math.round(downloads.timeoutMs / 1000)}
          min={1}
          max={120}
          unit="秒"
          onCommit={(value) => update({ downloads: { timeoutMs: value * 1000 } })}
        />
        <NumberSetting
          id="downloads-live-max"
          label="直播最长录制时长"
          hint="10–86400 秒，默认 1800 秒；超过后自动停止录制"
          value={downloads.liveMaxDurationSec}
          min={10}
          max={86400}
          unit="秒"
          onCommit={(value) => update({ downloads: { liveMaxDurationSec: value } })}
        />
        <div className="setting-row">
          <div className="setting-label-block">
            <label htmlFor="downloads-output-dir" className="setting-label">
              输出目录
            </label>
            <p className="field-hint">留空时使用系统下载目录下的 StreamSnifferD 文件夹</p>
          </div>
          <div className="setting-control output-dir-control">
            <input
              id="downloads-output-dir"
              type="text"
              className="text-input"
              spellCheck={false}
              placeholder="留空使用默认目录"
              defaultValue={downloads.outputDir}
              key={downloads.outputDir}
              onBlur={(event) => {
                const next = event.target.value.trim();
                if (next !== downloads.outputDir) update({ downloads: { outputDir: next } });
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter') event.currentTarget.blur();
              }}
            />
            <Button onClick={pickDirectory} dataTestId="pick-output-dir">
              <FolderOpen size={15} aria-hidden="true" />
              选择文件夹
            </Button>
          </div>
        </div>
        <SwitchSetting
          label="完成后打开文件夹"
          hint="任务合并完成后在系统文件管理器中显示输出文件"
          checked={downloads.openFolderOnComplete}
          onChange={(next) => update({ downloads: { openFolderOnComplete: next } })}
        />
        <SwitchSetting
          label="使用 ffmpeg 转封装"
          hint="关闭后仅合并分片，不做 MP4 转封装（需要输出 MPEG-TS）"
          checked={downloads.ffmpegEnabled}
          onChange={(next) => update({ downloads: { ffmpegEnabled: next } })}
        />
        <TextSetting
          id="downloads-ffmpeg-path"
          label="ffmpeg 路径"
          hint="默认使用 PATH 中的 ffmpeg"
          value={downloads.ffmpegPath}
          placeholder="ffmpeg"
          onCommit={(value) => {
            if (!value) {
              showToast('ffmpeg 路径不能为空', 'bad');
              return;
            }
            update({ downloads: { ffmpegPath: value } });
          }}
        />
      </section>

      <section className="panel" aria-label="浏览器设置">
        <h2 className="panel-title">浏览器</h2>
        <div className="setting-row">
          <div className="setting-label-block">
            <label htmlFor="browser-source" className="setting-label">
              默认浏览器来源
            </label>
            <p className="field-hint">内置浏览器为默认主路径，只读授权会话内的请求</p>
          </div>
          <div className="setting-control">
            <select
              id="browser-source"
              className="select-input"
              value={settings.browserSource}
              onChange={(event) =>
                update({ browserSource: event.target.value as BrowserSourcePreference })
              }
            >
              {BROWSERS.map((item) => (
                <option key={item.value} value={item.value}>
                  {item.label}
                </option>
              ))}
            </select>
          </div>
        </div>
        <NumberSetting
          id="cdp-port"
          label="外部浏览器调试端口"
          hint="默认 9222；点击嗅探页的启动按钮会自动以该端口启动浏览器"
          value={settings.cdpPort}
          min={1}
          max={65535}
          onCommit={(value) => update({ cdpPort: value })}
        />
        <div className="setting-row">
          <div className="setting-label-block">
            <span className="setting-label">已发现的浏览器</span>
            <p className="field-hint">Chrome 136+ 调试端口要求专用资料目录，启动时会自动创建</p>
          </div>
          <div className="setting-control browser-discovery-control">
            <ul className="browser-discovery-list" data-testid="browser-discovery">
              {browsers === null ? (
                <li className="muted-line">正在检查…</li>
              ) : (
                browsers.map((item) => (
                  <li key={item.kind} className="browser-discovery-item">
                    <span className="browser-discovery-name">{item.name}</span>
                    {item.found ? (
                      <Badge tone="good">{item.version ?? '已找到'}</Badge>
                    ) : (
                      <Badge>未安装</Badge>
                    )}
                  </li>
                ))
              )}
            </ul>
            <Button size="sm" variant="ghost" onClick={loadBrowsers}>
              <RefreshCw size={14} aria-hidden="true" />
              重新检查
            </Button>
          </div>
        </div>
        <div className="setting-row">
          <div className="setting-label-block">
            <label htmlFor="browser-custom-path" className="setting-label">
              自定义浏览器路径
            </label>
            <p className="field-hint">未能自动发现时手动指定 chrome / msedge / browser 可执行文件；自动发现可用时优先使用自动结果</p>
          </div>
          <div className="setting-control output-dir-control">
            <input
              id="browser-custom-path"
              type="text"
              className="text-input"
              spellCheck={false}
              placeholder="留空自动查找"
              defaultValue={settings.browserCustomPath}
              key={settings.browserCustomPath}
              onBlur={(event) => {
                const next = event.target.value.trim();
                if (next !== settings.browserCustomPath) {
                  update({ browserCustomPath: next });
                }
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter') event.currentTarget.blur();
              }}
            />
            <Button onClick={pickBrowserFile} dataTestId="pick-browser-file">
              <FolderOpen size={15} aria-hidden="true" />
              选择文件
            </Button>
          </div>
        </div>
        <div className="setting-row">
          <div className="setting-label-block">
            <span className="setting-label">内置会话</span>
            <p className="field-hint">清除后需要重新登录；不会删除已发现的候选与下载任务</p>
          </div>
          <div className="setting-control row-actions">
            <Button variant="primary" onClick={openEmbedded} dataTestId="open-embedded-from-settings">
              <MonitorSmartphone size={15} aria-hidden="true" />
              打开会话浏览器
            </Button>
            <Button variant="ghost" onClick={() => setConfirmClearSession(true)}>
              清除内置会话
            </Button>
          </div>
        </div>
      </section>

      <section className="panel" aria-label="Cookie 设置">
        <h2 className="panel-title">Cookie</h2>
        <p className="muted-line">
          Cookie 导入与导出将在 P4 阶段提供；当前只使用内置会话或手动导入时填写的 Cookie。
        </p>
      </section>

      <section className="panel" aria-label="外观设置">
        <h2 className="panel-title">外观</h2>
        <div className="setting-row">
          <div className="setting-label-block">
            <span className="setting-label">主题</span>
            <p className="field-hint">跟随系统或指定浅色 / 深色</p>
          </div>
          <div className="setting-control">
            <div className="segmented" role="group" aria-label="主题">
              {THEMES.map((item) => (
                <button
                  key={item.value}
                  type="button"
                  aria-pressed={settings.theme === item.value}
                  onClick={() => update({ theme: item.value })}
                >
                  {item.label}
                </button>
              ))}
            </div>
          </div>
        </div>
        <SwitchSetting
          label="紧凑密度"
          hint="缩小列表与卡片间距，适合小窗口"
          checked={settings.compact}
          onChange={(next) => update({ compact: next })}
        />
      </section>

      <section className="panel" aria-label="通知与托盘设置">
        <h2 className="panel-title">通知与托盘</h2>
        <SwitchSetting
          label="启用托盘图标"
          hint="关闭后不创建系统托盘图标"
          checked={settings.trayEnabled}
          onChange={(next) => update({ trayEnabled: next })}
        />
        <SwitchSetting
          label="关闭主窗口时最小化到托盘"
          hint="需要启用托盘图标"
          checked={settings.closeToTray}
          disabled={!settings.trayEnabled}
          onChange={(next) => update({ closeToTray: next })}
        />
        <SwitchSetting
          label="任务完成时发送通知"
          checked={settings.notificationsEnabled}
          onChange={(next) => update({ notificationsEnabled: next })}
        />
        <SwitchSetting
          label="监听剪贴板中的播放列表链接"
          hint="仅在检测到 http(s) 的 m3u8 / mpd 链接时提示，不会上传内容"
          checked={settings.clipboardWatch}
          onChange={(next) => update({ clipboardWatch: next })}
        />
      </section>

      <section className="panel" aria-label="合规与关于">
        <h2 className="panel-title">
          <ShieldCheck size={16} aria-hidden="true" /> 合规与关于
        </h2>
        <div className="compliance-box">
          <p>
            StreamSnifferD 只用于你已获得授权或有权访问的媒体内容。仅支持 HLS 明文流与 AES-128
            加密流；不提供 DRM 绕过、付费墙绕过、密钥破解或任何未授权访问能力。遇到 DRM
            或许可证服务器时会停止并说明原因。
          </p>
        </div>
        <dl className="summary-grid">
          <div>
            <dt>应用版本</dt>
            <dd>
              {window.streamsniffer.version} · {window.streamsniffer.platform}
            </dd>
          </div>
          <div>
            <dt>合规确认</dt>
            <dd>
              {settings.complianceAcceptedAt ? (
                <Badge tone="good">
                  已于 {formatClock(Date.parse(settings.complianceAcceptedAt))} 确认
                </Badge>
              ) : (
                <Badge tone="warn">尚未确认</Badge>
              )}
            </dd>
          </div>
          <div>
            <dt>开源许可</dt>
            <dd>尚未选定，待确认后补充 LICENSE / NOTICE</dd>
          </div>
        </dl>
        <div className="toolbar-row">
          <Button
            variant="ghost"
            onClick={() => setConfirmReset(true)}
            disabled={resetting}
            dataTestId="reset-settings"
          >
            <RotateCcw size={15} aria-hidden="true" />
            {resetting ? '重置中…' : '重置为默认设置'}
          </Button>
        </div>
        <p className="field-hint">
          重置只恢复默认设置，不会删除下载任务、已发现的候选、密钥记录或内置会话数据。
        </p>
      </section>

      {confirmClearSession ? (
        <Dialog
          title="清除内置会话"
          onClose={() => setConfirmClearSession(false)}
          footer={
            <>
              <Button variant="ghost" onClick={() => setConfirmClearSession(false)}>
                取消
              </Button>
              <Button variant="danger" onClick={clearSession}>
                清除会话
              </Button>
            </>
          }
        >
          <p>
            这会清除内置浏览器分区中的 Cookie、缓存与存储，可能需要重新登录视频网站。已发现的候选与下载任务不受影响。
          </p>
        </Dialog>
      ) : null}

      {confirmReset ? (
        <Dialog
          title="重置为默认设置"
          onClose={() => setConfirmReset(false)}
          footer={
            <>
              <Button variant="ghost" onClick={() => setConfirmReset(false)}>
                取消
              </Button>
              <Button variant="danger" onClick={resetDefaults} dataTestId="confirm-reset-settings">
                重置设置
              </Button>
            </>
          }
        >
          <p>
            并发、超时、主题、通知等设置将恢复默认值；下载任务、候选、密钥记录与内置会话不受影响。
          </p>
        </Dialog>
      ) : null}
    </>
  );
}
