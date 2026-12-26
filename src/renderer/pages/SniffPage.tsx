import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import {
  Copy,
  Download,
  Link2,
  ListVideo,
  Play,
  Radar,
  ShieldAlert,
  Trash2,
  X,
} from 'lucide-react';
import type { AppSettings, AppSettingsPatch } from '../../shared/settings';
import type {
  ManualImportRequest,
  MediaCandidate,
} from '../../shared/types';
import { Badge, Button, Dialog, EmptyState, IconButton } from '../components';
import { useCandidates } from '../hooks';
import {
  browserSourceLabel,
  canDownloadCandidate,
  candidateBits,
  candidateStatus,
  candidateTitle,
  drmOf,
  encryptionOf,
  errorMessage,
  formatBytes,
  formatClock,
  formatDuration,
  kindLabel,
  sourceLabel,
  type Tone,
} from '../format';

interface SniffPageProps {
  settings: AppSettings | null;
  showToast: (message: string, tone?: Tone) => void;
  onOpenQueue: () => void;
  onUpdateSettings: (patch: AppSettingsPatch) => Promise<void>;
}

interface PendingCookieImport {
  text: string;
  count: number;
  skipped: number;
  domains: string[];
  userAgent?: string;
  pageUrl?: string;
}

function copyDebugInfo(candidate: MediaCandidate, showToast: (m: string, t?: Tone) => void): void {
  const info = {
    url: candidate.url,
    kind: candidate.kind,
    source: candidate.source,
    status: candidate.status,
    drm: drmOf(candidate),
    summary: candidate.summary,
    error: candidate.error,
    pageUrl: candidate.session.pageUrl,
  };
  void navigator.clipboard
    .writeText(JSON.stringify(info, null, 2))
    .then(() => showToast('已复制调试信息（不含 Cookie 与密钥）', 'good'))
    .catch(() => showToast('复制失败：剪贴板不可用', 'bad'));
}

function ManualImportDialog({
  initialUrl,
  onClose,
  onImported,
  showToast,
}: {
  initialUrl: string;
  onClose: () => void;
  onImported: (candidateId: string) => void;
  showToast: (message: string, tone?: Tone) => void;
}) {
  const [url, setUrl] = useState(initialUrl);
  const [referer, setReferer] = useState('');
  const [userAgent, setUserAgent] = useState('');
  const [cookie, setCookie] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const submit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    const trimmed = url.trim();
    if (!trimmed) {
      setError('请输入 m3u8 或 mpd 链接。');
      return;
    }
    if (!/^https?:\/\//i.test(trimmed)) {
      setError('链接需要以 http:// 或 https:// 开头。');
      return;
    }
    const request: ManualImportRequest = {
      url: trimmed,
      ...(referer.trim() ? { referer: referer.trim() } : {}),
      ...(userAgent.trim() ? { userAgent: userAgent.trim() } : {}),
      ...(cookie.trim() ? { cookie: cookie.trim() } : {}),
    };
    setBusy(true);
    setError('');
    void window.streamsniffer.sniff
      .importManual(request)
      .then((result) => {
        if (result.ok && result.candidate) {
          showToast('已导入链接并解析播放列表', 'good');
          onImported(result.candidate.id);
          onClose();
        } else {
          setError(result.error ?? '导入失败，请检查链接是否可访问。');
        }
      })
      .catch((err: unknown) => setError(`导入失败：${errorMessage(err)}`))
      .finally(() => setBusy(false));
  };

  return (
    <Dialog
      title="手动导入播放列表"
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            取消
          </Button>
          <Button
            variant="primary"
            type="submit"
            form="manual-import-form"
            disabled={busy}
            dataTestId="manual-import-submit"
          >
            {busy ? '正在解析…' : '导入并解析'}
          </Button>
        </>
      }
    >
      <form onSubmit={submit} id="manual-import-form">
        <div className="field">
          <label htmlFor="manual-url">播放列表链接（必填）</label>
          <input
            id="manual-url"
            type="text"
            inputMode="url"
            spellCheck={false}
            autoComplete="off"
            placeholder="https://example.com/master.m3u8"
            value={url}
            onChange={(event) => setUrl(event.target.value)}
            autoFocus
          />
        </div>
        <div className="field">
          <label htmlFor="manual-referer">Referer（可选）</label>
          <input
            id="manual-referer"
            type="text"
            spellCheck={false}
            autoComplete="off"
            placeholder="播放页地址，用于通过来源校验"
            value={referer}
            onChange={(event) => setReferer(event.target.value)}
          />
        </div>
        <div className="field">
          <label htmlFor="manual-ua">User-Agent（可选）</label>
          <input
            id="manual-ua"
            type="text"
            spellCheck={false}
            autoComplete="off"
            placeholder="留空则使用默认 UA"
            value={userAgent}
            onChange={(event) => setUserAgent(event.target.value)}
          />
        </div>
        <div className="field">
          <label htmlFor="manual-cookie">Cookie（可选，仅保存在本机）</label>
          <textarea
            id="manual-cookie"
            rows={2}
            spellCheck={false}
            placeholder="key=value; key2=value2"
            value={cookie}
            onChange={(event) => setCookie(event.target.value)}
          />
          <p className="field-hint">仅用于本次导入与下载的请求；不会写入日志或诊断。</p>
        </div>
        {error ? (
          <p className="field-error" role="alert">
            {error}
          </p>
        ) : null}
      </form>
    </Dialog>
  );
}

function CandidateCard({
  candidate,
  selected,
  starting,
  onSelect,
  onDownload,
  onRemove,
}: {
  candidate: MediaCandidate;
  selected: boolean;
  starting: boolean;
  onSelect: () => void;
  onDownload: () => void;
  onRemove: () => void;
}) {
  const status = candidateStatus(candidate);
  const encryption = encryptionOf(candidate);
  const bits = candidateBits(candidate);
  const master = candidate.playlist?.kind === 'master' ? candidate.playlist : null;
  return (
    <article
      className={`candidate-card${selected ? ' selected' : ''}`}
      data-testid="candidate-card"
    >
      <div className="candidate-main">
        <div className="candidate-title-row">
          <span className="candidate-name" title={candidate.url}>
            {candidateTitle(candidate)}
          </span>
          <Badge>{kindLabel(candidate.kind)}</Badge>
          <Badge tone="info">{sourceLabel(candidate.source)}</Badge>
          <Badge tone={encryption.tone}>{encryption.label}</Badge>
          <Badge tone={status.tone}>{status.label}</Badge>
        </div>
        <div className="candidate-url" title={candidate.url}>
          {candidate.url}
        </div>
        {bits.length > 0 ? <div className="candidate-meta">{bits.join(' · ')}</div> : null}
        {candidate.error ? (
          <p className="inline-error">
            {candidate.error.message}
            {candidate.error.detail ? `（${candidate.error.detail}）` : ''}
          </p>
        ) : null}
      </div>
      <div className="candidate-actions">
        {canDownloadCandidate(candidate) ? (
          <Button variant="primary" size="sm" onClick={onDownload} disabled={starting}>
            <Download size={15} aria-hidden="true" />
            下载
          </Button>
        ) : null}
        {master && master.variants.length > 0 ? (
          <Button size="sm" onClick={onSelect}>
            {master.variants.length} 个变体
          </Button>
        ) : (
          <Button size="sm" variant="ghost" onClick={onSelect}>
            详情
          </Button>
        )}
        <IconButton label="忽略该候选" onClick={onRemove} tone="danger">
          <X size={16} aria-hidden="true" />
        </IconButton>
      </div>
    </article>
  );
}

function CandidateDrawer({
  candidate,
  starting,
  onClose,
  onDownload,
  onRemove,
  showToast,
}: {
  candidate: MediaCandidate;
  starting: boolean;
  onClose: () => void;
  onDownload: (variantIndex?: number, extra?: { audioIndex?: number; subtitleIndex?: number }) => void;
  onRemove: () => void;
  showToast: (message: string, tone?: Tone) => void;
}) {
  const drm = drmOf(candidate);
  const master = candidate.playlist?.kind === 'master' ? candidate.playlist : null;
  const media = candidate.playlist?.kind === 'media' ? candidate.playlist : null;
  const encryption = encryptionOf(candidate);
  const status = candidateStatus(candidate);
  const [audioChoice, setAudioChoice] = useState('');
  const [subtitleChoice, setSubtitleChoice] = useState('');
  const extraSelection = (): { audioIndex?: number; subtitleIndex?: number } => ({
    ...(audioChoice !== '' ? { audioIndex: Number(audioChoice) } : {}),
    ...(subtitleChoice !== '' ? { subtitleIndex: Number(subtitleChoice) } : {}),
  });

  return (
    <aside className="detail-drawer" aria-label="候选详情" data-testid="candidate-drawer">
      <div className="drawer-head">
        <h2 title={candidate.url}>{candidateTitle(candidate)}</h2>
        <IconButton label="关闭详情" onClick={onClose}>
          <X size={17} aria-hidden="true" />
        </IconButton>
      </div>
      <div className="badge-row">
        <Badge>{kindLabel(candidate.kind)}</Badge>
        <Badge tone="info">{sourceLabel(candidate.source)}</Badge>
        <Badge tone={encryption.tone}>{encryption.label}</Badge>
        <Badge tone={status.tone}>{status.label}</Badge>
      </div>
      <div className="field">
        <span className="field-label">链接</span>
        <code className="code-block">{candidate.url}</code>
      </div>
      <dl className="detail-list">
        <div>
          <dt>发现时间</dt>
          <dd>{formatClock(candidate.discoveredAt)}</dd>
        </div>
        {candidate.session.pageUrl ? (
          <div>
            <dt>来源页面</dt>
            <dd className="mono wrap">{candidate.session.pageUrl}</dd>
          </div>
        ) : null}
        {candidate.summary?.segmentCount !== undefined ? (
          <div>
            <dt>分片数</dt>
            <dd>{candidate.summary.segmentCount} 段</dd>
          </div>
        ) : null}
        {candidate.summary?.durationSec ? (
          <div>
            <dt>时长</dt>
            <dd>{formatDuration(candidate.summary.durationSec)}</dd>
          </div>
        ) : null}
        {candidate.summary?.estimatedBytes !== undefined ? (
          <div>
            <dt>预计大小</dt>
            <dd>{formatBytes(candidate.summary.estimatedBytes)}</dd>
          </div>
        ) : null}
        {candidate.summary?.bandwidth ? (
          <div>
            <dt>码率</dt>
            <dd>{(candidate.summary.bandwidth / 1_000_000).toFixed(2)} Mbps</dd>
          </div>
        ) : null}
      </dl>

      {drm ? (
        <div className="warn-box" role="alert">
          <ShieldAlert size={16} aria-hidden="true" />
          <div>
            <strong>检测到 DRM（{drm.type}）</strong>
            <p>{drm.message}。本应用不会下载或解密 DRM 内容。</p>
          </div>
        </div>
      ) : null}

      {master ? (
        <div className="drawer-section">
          <h3>变体（{master.variants.length}）</h3>
          <ul className="variant-list">
            {master.variants.map((variant, index) => (
              <li className="variant-row" key={`${variant.uri}-${index}`}>
                <div className="variant-info">
                  <span className="variant-res">{variant.resolution ?? '未声明分辨率'}</span>
                  <span className="variant-meta">
                    {variant.bandwidth
                      ? `${(variant.bandwidth / 1_000_000).toFixed(2)} Mbps`
                      : '未声明码率'}
                    {variant.codecs ? ` · ${variant.codecs}` : ''}
                  </span>
                </div>
                <Button
                  size="sm"
                  variant="primary"
                  disabled={starting || candidate.status !== 'parsed'}
                  onClick={() => onDownload(index, extraSelection())}
                >
                  <Play size={14} aria-hidden="true" />
                  下载此变体
                </Button>
              </li>
            ))}
          </ul>
          {master.audioRenditions.length > 0 ? (
            <div className="drawer-section">
              <label className="field">
                <span className="field-label">音轨（合并到输出）</span>
                <select
                  value={audioChoice}
                  onChange={(event) => setAudioChoice(event.target.value)}
                  disabled={starting || candidate.status !== 'parsed'}
                  data-testid="audio-rendition-select"
                >
                  <option value="">不额外合并（保留视频自带音轨）</option>
                {master.audioRenditions.map((item, index) => (
                    <option
                      key={`${item.groupId}-${item.name}-${index}`}
                      value={String(index)}
                      disabled={!item.uri}
                    >
                      {item.name}
                      {item.language ? ` · ${item.language}` : ''}
                      {item.default ? ' · 默认' : ''}
                      {item.uri ? '' : '（无独立地址）'}
                    </option>
                ))}
                </select>
                <p className="field-hint">仅在所选清晰度的音频组中选择；直播流的独立音轨暂不支持。</p>
              </label>
            </div>
          ) : null}
          {master.subtitleRenditions.length > 0 ? (
            <div className="drawer-section">
              <label className="field">
                <span className="field-label">字幕（合并到输出）</span>
                <select
                  value={subtitleChoice}
                  onChange={(event) => setSubtitleChoice(event.target.value)}
                  disabled={starting || candidate.status !== 'parsed'}
                  data-testid="subtitle-rendition-select"
                >
                  <option value="">不合并字幕</option>
                {master.subtitleRenditions.map((item, index) => (
                    <option
                      key={`${item.groupId}-${item.name}-${index}`}
                      value={String(index)}
                      disabled={!item.uri}
                    >
                      {item.name}
                      {item.language ? ` · ${item.language}` : ''}
                      {item.default ? ' · 默认' : ''}
                      {item.uri ? '' : '（无独立地址）'}
                    </option>
                ))}
                </select>
              </label>
            </div>
          ) : null}
        </div>
      ) : null}

      {media ? (
        <div className="drawer-section">
          <h3>媒体列表</h3>
          <dl className="detail-list">
            <div>
              <dt>分片数</dt>
              <dd>{media.segments.length} 段</dd>
            </div>
            <div>
              <dt>总时长</dt>
              <dd>{formatDuration(media.totalDuration)}</dd>
            </div>
            <div>
              <dt>结束标记</dt>
              <dd>{media.endList ? '已结束（VOD）' : '未结束（直播 / 事件流）'}</dd>
            </div>
            {media.playlistType ? (
              <div>
                <dt>类型</dt>
                <dd>{media.playlistType}</dd>
              </div>
            ) : null}
          </dl>
        </div>
      ) : null}

      {candidate.error ? (
        <p className="inline-error" role="alert">
          {candidate.error.code}：{candidate.error.message}
          {candidate.error.detail ? `（${candidate.error.detail}）` : ''}
        </p>
      ) : null}

      <div className="detail-actions">
        {canDownloadCandidate(candidate) ? (
          <Button variant="primary" onClick={() => onDownload(undefined, extraSelection())} disabled={starting}>
            <Download size={15} aria-hidden="true" />
            {media?.endList === false ? '录制直播' : '下载'}
          </Button>
        ) : null}
        <Button onClick={() => copyDebugInfo(candidate, showToast)}>
          <Copy size={15} aria-hidden="true" />
          复制调试信息
        </Button>
        <Button variant="danger" onClick={onRemove}>
          <Trash2 size={15} aria-hidden="true" />
          忽略
        </Button>
      </div>
    </aside>
  );
}

export function SniffPage({
  settings,
  showToast,
  onOpenQueue,
  onUpdateSettings,
}: SniffPageProps) {
  const { candidates, loading } = useCandidates();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [startingId, setStartingId] = useState<string | null>(null);
  const [connecting, setConnecting] = useState(false);
  const [connectError, setConnectError] = useState('');
  const [targetUrl, setTargetUrl] = useState('');
  const [clipboardUrl, setClipboardUrl] = useState<string | null>(null);
  const [manualOpen, setManualOpen] = useState(false);
  const [manualInitialUrl, setManualInitialUrl] = useState('');
  const [confirmClear, setConfirmClear] = useState(false);
  const [cookieBusy, setCookieBusy] = useState(false);
  const [cookieFormat, setCookieFormat] = useState<'json' | 'netscape'>('json');
  const [pendingImport, setPendingImport] = useState<PendingCookieImport | null>(null);
  const cookieInputRef = useRef<HTMLInputElement>(null);

  const source = settings?.browserSource ?? 'embedded';
  const external = source !== 'embedded';
  const selected = candidates.find((candidate) => candidate.id === selectedId) ?? null;

  useEffect(() => {
    const unsubscribe = window.streamsniffer.sniff.onClipboardLink((url) => {
      setClipboardUrl(url);
    });
    return unsubscribe;
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && !manualOpen) setSelectedId(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [manualOpen]);

  const openSession = useCallback(() => {
    if (external && targetUrl.trim() && !/^https?:\/\//i.test(targetUrl.trim())) {
      setConnectError('页面地址需要以 http:// 或 https:// 开头。');
      return;
    }
    setConnecting(true);
    setConnectError('');
    const run = async (): Promise<void> => {
      try {
        if (!external) {
          await window.streamsniffer.sniff.openEmbeddedBrowser();
        } else {
          const result = await window.streamsniffer.sniff.launchExternalBrowser({
            browser: source,
            ...(targetUrl.trim() ? { url: targetUrl.trim() } : {}),
          });
          if (result.ok) {
            showToast(
              result.targetUrl
                ? `已连接浏览器标签页：${result.targetUrl}`
                : '已连接浏览器标签页',
              'good',
            );
          } else {
            setConnectError(result.error ?? '连接浏览器失败。');
          }
        }
      } catch (error) {
        setConnectError(`打开会话失败：${errorMessage(error)}`);
      } finally {
        setConnecting(false);
      }
    };
    void run();
  }, [external, showToast, source, targetUrl]);

  const connectExisting = useCallback(() => {
    setConnecting(true);
    setConnectError('');
    const run = async (): Promise<void> => {
      try {
        const result = await window.streamsniffer.sniff.attachCdp({
          port: settings?.cdpPort ?? 9222,
          browser: source === 'embedded' ? 'custom' : source,
        });
        if (result.ok) {
          showToast(
            result.targetUrl ? `已连接浏览器标签页：${result.targetUrl}` : '已连接浏览器标签页',
            'good',
          );
        } else {
          setConnectError(result.error ?? '连接浏览器失败。');
        }
      } catch (error) {
        setConnectError(`连接浏览器失败：${errorMessage(error)}`);
      } finally {
        setConnecting(false);
      }
    };
    void run();
  }, [settings?.cdpPort, showToast, source]);

  const startDownload = (
    candidate: MediaCandidate,
    variantIndex?: number,
    extra?: { audioIndex?: number; subtitleIndex?: number },
  ): void => {
    setStartingId(candidate.id);
    void window.streamsniffer.tasks
      .start({
        candidateId: candidate.id,
        ...(variantIndex !== undefined ? { variantIndex } : {}),
        ...(extra?.audioIndex !== undefined ? { audioIndex: extra.audioIndex } : {}),
        ...(extra?.subtitleIndex !== undefined ? { subtitleIndex: extra.subtitleIndex } : {}),
      })
      .then((result) => {
        if (result.ok) {
          showToast('已加入下载队列', 'good');
          onOpenQueue();
        } else {
          showToast(result.error ?? '无法开始下载。', 'bad');
        }
      })
      .catch((error: unknown) => showToast(`无法开始下载：${errorMessage(error)}`, 'bad'))
      .finally(() => setStartingId(null));
  };

  const removeCandidate = (candidate: MediaCandidate): void => {
    if (selectedId === candidate.id) setSelectedId(null);
    void window.streamsniffer.sniff
      .removeCandidate(candidate.id)
      .then(() => showToast('已忽略该候选', 'info'))
      .catch((error: unknown) => showToast(`无法移除候选：${errorMessage(error)}`, 'bad'));
  };

  const clearAll = (): void => {
    setConfirmClear(false);
    setSelectedId(null);
    void window.streamsniffer.sniff
      .clearCandidates()
      .then(() => showToast('候选列表已清空', 'info'))
      .catch((error: unknown) => showToast(`无法清空候选：${errorMessage(error)}`, 'bad'));
  };

  const exportCookies = (): void => {
    setCookieBusy(true);
    void window.streamsniffer.sniff
      .exportCookies(cookieFormat)
      .then((result) => {
        if (!result.ok) {
          showToast(result.error ?? '导出 Cookie 失败。', 'bad');
          return;
        }
        showToast(
          result.count
            ? `已导出 ${result.count} 条 Cookie${result.path ? ` 到 ${result.path}` : ''}`
            : '已导出 Cookie 文件（当前会话没有 Cookie）',
          result.count ? 'good' : 'info',
        );
      })
      .catch((error: unknown) => showToast(`导出 Cookie 失败：${errorMessage(error)}`, 'bad'))
      .finally(() => setCookieBusy(false));
  };

  const importCookies = (file: File): void => {
    setCookieBusy(true);
    void file
      .text()
      .then(async (text) => {
        const preview = await window.streamsniffer.sniff.previewCookies(text);
        if (!preview.ok) {
          showToast(preview.error ?? '无法解析 Cookie 文件。', 'bad');
          return;
        }
        const count = preview.count ?? 0;
        if (count === 0) {
          showToast('文件中没有可导入的 Cookie。', 'info');
          return;
        }
        setPendingImport({
          text,
          count,
          skipped: preview.skipped ?? 0,
          domains: preview.domains ?? [],
          ...(preview.userAgent ? { userAgent: preview.userAgent } : {}),
          ...(preview.pageUrl ? { pageUrl: preview.pageUrl } : {}),
        });
      })
      .catch((error: unknown) => showToast(`读取 Cookie 文件失败：${errorMessage(error)}`, 'bad'))
      .finally(() => setCookieBusy(false));
  };

  const confirmImportCookies = (): void => {
    if (!pendingImport) return;
    setCookieBusy(true);
    void window.streamsniffer.sniff
      .importCookies(pendingImport.text)
      .then((result) => {
        if (result.ok) {
          showToast(
            `已导入 ${result.imported ?? 0} 条 Cookie${result.skipped ? `，跳过 ${result.skipped} 条` : ''}`,
            'good',
          );
          setPendingImport(null);
        } else {
          showToast(result.error ?? '导入 Cookie 失败。', 'bad');
        }
      })
      .catch((error: unknown) => showToast(`导入 Cookie 失败：${errorMessage(error)}`, 'bad'))
      .finally(() => setCookieBusy(false));
  };

  return (
    <>
      <div className="page-head">
        <div>
          <h1 className="page-title">
            <Radar size={20} aria-hidden="true" />
            嗅探
          </h1>
          <p className="page-subtitle">
            当前来源：{browserSourceLabel(source)}
            {external
              ? ` · CDP 端口 ${settings?.cdpPort ?? 9222}`
              : ' · 授权会话内抓取请求'} · {candidates.length} 个候选
          </p>
        </div>
      </div>

      <div className="toolbar-row">
        <Button
          variant="primary"
          onClick={openSession}
          disabled={connecting}
          dataTestId="open-session"
        >
          <Play size={16} aria-hidden="true" />
          {connecting
            ? '正在连接…'
            : external
              ? `启动并连接 ${browserSourceLabel(source)}`
              : '打开会话浏览器'}
        </Button>
        <Button
          onClick={() => {
            setManualInitialUrl(clipboardUrl ?? '');
            setManualOpen(true);
            setClipboardUrl(null);
          }}
          dataTestId="manual-import"
        >
          <Link2 size={16} aria-hidden="true" />
          手动导入 m3u8
        </Button>
        {external && settings ? (
          <>
            <Button onClick={connectExisting} disabled={connecting} dataTestId="connect-existing">
              仅连接已启动的浏览器
            </Button>
            <Button
              variant="ghost"
              onClick={() => void onUpdateSettings({ browserSource: 'embedded' })}
            >
              改用内置浏览器
            </Button>
          </>
        ) : null}
        <Button
          variant="ghost"
          onClick={() => setConfirmClear(true)}
          disabled={candidates.length === 0}
        >
          <Trash2 size={15} aria-hidden="true" />
          清空候选
        </Button>
        <Button
          variant="ghost"
          onClick={exportCookies}
          disabled={cookieBusy}
          dataTestId="export-cookies"
          title="导出当前浏览器会话的 Cookie 到文件（权限 0600）"
        >
          导出 Cookie
        </Button>
        <select
          className="select-input cookie-format-select"
          aria-label="Cookie 导出格式"
          data-testid="cookie-format"
          value={cookieFormat}
          onChange={(event) => setCookieFormat(event.target.value === 'netscape' ? 'netscape' : 'json')}
        >
          <option value="json">JSON</option>
          <option value="netscape">Netscape</option>
        </select>
        <Button
          variant="ghost"
          onClick={() => cookieInputRef.current?.click()}
          disabled={cookieBusy}
          dataTestId="import-cookies"
          title="导入 Cookie（JSON / Playwright storageState / Netscape cookies.txt）"
        >
          导入 Cookie
        </Button>
        <input
          ref={cookieInputRef}
          type="file"
          accept=".json,.txt,application/json,text/plain"
          hidden
          onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = '';
            if (file) importCookies(file);
          }}
        />
      </div>

      {external ? (
        <div className="external-url-row">
          <input
            type="text"
            className="text-input"
            inputMode="url"
            spellCheck={false}
            autoComplete="off"
            aria-label="要播放的视频页面地址"
            placeholder="要播放的视频页面地址（可选），启动后自动打开"
            value={targetUrl}
            onChange={(event) => setTargetUrl(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') openSession();
            }}
          />
          <Button
            onClick={openSession}
            disabled={connecting || !targetUrl.trim()}
            dataTestId="open-target-url"
          >
            打开地址
          </Button>
        </div>
      ) : null}

      <p className="source-hint">
        {external
          ? `点击「启动并连接」会用调试端口 ${settings?.cdpPort ?? 9222} 和专用资料目录自动启动 ${browserSourceLabel(source)}（Chrome 136+ 必需）；若该端口已有浏览器在运行，会直接连接并按地址新开标签页。`
          : '在内置会话浏览器中登录并播放视频，候选会出现在这里。关闭浏览器窗口后，候选仍会保留。'}
      </p>

      {connectError ? (
        <div className="warn-box" role="alert">
          <ShieldAlert size={16} aria-hidden="true" />
          <div>
            <strong>连接失败</strong>
            <p>{connectError}</p>
          </div>
        </div>
      ) : null}

      {clipboardUrl ? (
        <div className="banner" role="status">
          <Link2 size={16} aria-hidden="true" />
          <span className="banner-text">剪贴板中发现播放列表链接：{clipboardUrl}</span>
          <Button
            size="sm"
            variant="primary"
            onClick={() => {
              setManualInitialUrl(clipboardUrl);
              setManualOpen(true);
              setClipboardUrl(null);
            }}
          >
            导入
          </Button>
          <IconButton label="关闭提示" onClick={() => setClipboardUrl(null)}>
            <X size={16} aria-hidden="true" />
          </IconButton>
        </div>
      ) : null}

      <div className="sniff-layout">
        <div className="candidate-column">
          {loading ? (
            <p className="loading-line">正在读取候选…</p>
          ) : candidates.length === 0 ? (
            <EmptyState
              icon={<ListVideo size={40} />}
              title="还没有发现媒体候选"
              description="在内置浏览器中登录并播放视频，或连接已开启调试端口的浏览器后，播放列表会出现在这里。"
              action={
                <Button variant="primary" onClick={openSession} disabled={connecting}>
                  打开会话浏览器
                </Button>
              }
            />
          ) : (
            candidates.map((candidate) => (
              <CandidateCard
                key={candidate.id}
                candidate={candidate}
                selected={selectedId === candidate.id}
                starting={startingId === candidate.id}
                onSelect={() => setSelectedId(candidate.id)}
                onDownload={() => startDownload(candidate)}
                onRemove={() => removeCandidate(candidate)}
              />
            ))
          )}
        </div>

        {selected ? (
          <CandidateDrawer
            key={selected.id}
            candidate={selected}
            starting={startingId === selected.id}
            onClose={() => setSelectedId(null)}
            onDownload={(variantIndex, extra) => startDownload(selected, variantIndex, extra)}
            onRemove={() => removeCandidate(selected)}
            showToast={showToast}
          />
        ) : null}
      </div>

      {manualOpen ? (
        <ManualImportDialog
          initialUrl={manualInitialUrl}
          onClose={() => setManualOpen(false)}
          onImported={(id) => setSelectedId(id)}
          showToast={showToast}
        />
      ) : null}

      {confirmClear ? (
        <Dialog
          title="清空候选列表"
          onClose={() => setConfirmClear(false)}
          footer={
            <>
              <Button variant="ghost" onClick={() => setConfirmClear(false)}>
                保留候选
              </Button>
              <Button variant="danger" onClick={clearAll} dataTestId="confirm-clear-candidates">
                清空候选
              </Button>
            </>
          }
        >
          <p>
            这会移除当前所有嗅探结果，不会影响浏览器会话或已经开始的下载任务。确定要清空吗？
          </p>
        </Dialog>
      ) : null}

      {pendingImport ? (
        <Dialog
          title="导入 Cookie 预览"
          onClose={() => setPendingImport(null)}
          footer={
            <>
              <Button variant="ghost" onClick={() => setPendingImport(null)}>
                取消
              </Button>
              <Button
                variant="primary"
                onClick={confirmImportCookies}
                disabled={cookieBusy}
                dataTestId="confirm-import-cookies"
              >
                确认导入
              </Button>
            </>
          }
        >
          <p>
            共识别 <strong>{pendingImport.count}</strong> 条 Cookie
            {pendingImport.skipped ? `，跳过 ${pendingImport.skipped} 条` : ''}。
            导入后会应用到当前浏览器会话，仅保存在本机内存中，不会写入磁盘。
          </p>
          {pendingImport.domains.length ? (
            <p className="field-hint">
              域名（{pendingImport.domains.length} 个）：{pendingImport.domains.join('、')}
            </p>
          ) : null}
          {pendingImport.userAgent ? (
            <p className="field-hint">User-Agent：{pendingImport.userAgent}</p>
          ) : null}
          {pendingImport.pageUrl ? (
            <p className="field-hint">页面地址：{pendingImport.pageUrl}</p>
          ) : null}
        </Dialog>
      ) : null}
    </>
  );
}
