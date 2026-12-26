import { useState, type ChangeEvent, type FormEvent } from 'react';
import { Copy, KeyRound, Plus, Trash2 } from 'lucide-react';
import type {
  ManualKeyFormat,
  ManualKeyInput,
} from '../../shared/types';
import { Badge, Button, Dialog, EmptyState, IconButton } from '../components';
import { useKeys } from '../hooks';
import { errorMessage, keySourceLabel, type Tone } from '../format';

const FORMATS: { value: ManualKeyFormat; label: string }[] = [
  { value: 'auto', label: '自动' },
  { value: 'hex', label: 'Hex' },
  { value: 'base64', label: 'Base64' },
  { value: 'raw', label: '原始文本' },
];

function cleanKeyText(text: string): string {
  let value = text.trim();
  if (
    (value.startsWith('"') && value.endsWith('"')) ||
    (value.startsWith("'") && value.endsWith("'"))
  ) {
    value = value.slice(1, -1).trim();
  }
  return value;
}

function hexByteCount(text: string): number | null {
  const clean = cleanKeyText(text).replace(/\s+/g, '').replace(/^0x/i, '');
  if (!clean || !/^[0-9a-fA-F]+$/.test(clean) || clean.length % 2 !== 0) return null;
  return clean.length / 2;
}

function base64ByteCount(text: string): number | null {
  const clean = cleanKeyText(text).replace(/\s+/g, '');
  if (!clean) return null;
  try {
    return atob(clean).length;
  } catch {
    return null;
  }
}

/** 与主进程 parseManualKey(auto) 对齐：先按 16 字节原始文本，再 Hex，再 Base64。 */
function keyByteCount(key: string, format: ManualKeyFormat): number | null {
  const text = cleanKeyText(key);
  if (!text) return null;
  if (format === 'raw') {
    const length = new TextEncoder().encode(text).length;
    return length > 0 ? length : null;
  }
  if (format === 'hex') return hexByteCount(text);
  if (format === 'base64') return base64ByteCount(text);
  const rawLength = new TextEncoder().encode(text).length;
  if (rawLength === 16) return 16;
  const hex = hexByteCount(text);
  if (hex !== null) return hex;
  return base64ByteCount(text);
}

function formatLabel(format: ManualKeyFormat): string {
  return FORMATS.find((item) => item.value === format)?.label ?? format;
}

function ManualKeyDialog({
  initialUri,
  onClose,
  showToast,
}: {
  initialUri: string;
  onClose: () => void;
  showToast: (message: string, tone?: Tone) => void;
}) {
  const [uri, setUri] = useState(initialUri);
  const [key, setKey] = useState('');
  const [format, setFormat] = useState<ManualKeyFormat>('auto');
  const [fileError, setFileError] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const bytes = keyByteCount(key, format);
  const valid = bytes === 16;

  const onFileChange = (event: ChangeEvent<HTMLInputElement>): void => {
    const file = event.target.files?.[0];
    if (!file) return;
    setFileError('');
    void file
      .arrayBuffer()
      .then((buffer) => {
        if (buffer.byteLength !== 16) {
          setFileError(`文件为 ${buffer.byteLength} 字节，需要 16 字节。`);
          return;
        }
        const bytesArray = new Uint8Array(buffer);
        const hex = Array.from(bytesArray)
          .map((value) => value.toString(16).padStart(2, '0'))
          .join('');
        setKey(hex);
        setFormat('hex');
      })
      .catch((err: unknown) => setFileError(`读取文件失败：${errorMessage(err)}`))
      .finally(() => {
        event.target.value = '';
      });
  };

  const submit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    if (!valid) {
      setError(`密钥必须是 16 字节；当前 ${bytes === null ? '无法解析' : `${bytes} 字节`}。`);
      return;
    }
    const input: ManualKeyInput = {
      uri: uri.trim() || '*',
      key: cleanKeyText(key),
      format,
    };
    setBusy(true);
    setError('');
    void window.streamsniffer.keys
      .setManual(input)
      .then((result) => {
        if (result.ok) {
          showToast(
            result.fingerprint ? `已保存手动密钥（${result.fingerprint}）` : '已保存手动密钥',
            'good',
          );
          onClose();
        } else {
          setError(result.error ?? '保存密钥失败。');
        }
      })
      .catch((err: unknown) => setError(`保存密钥失败：${errorMessage(err)}`))
      .finally(() => setBusy(false));
  };

  return (
    <Dialog
      title="手动输入密钥"
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            取消
          </Button>
          <Button
            variant="primary"
            type="submit"
            form="manual-key-form"
            disabled={busy || !valid}
            dataTestId="key-save"
          >
            {busy ? '正在保存…' : '保存密钥'}
          </Button>
        </>
      }
    >
      <form onSubmit={submit} id="manual-key-form">
        <div className="field">
          <label htmlFor="key-uri">绑定到的密钥 URI（留空或 * 表示全部）</label>
          <input
            id="key-uri"
            type="text"
            spellCheck={false}
            autoComplete="off"
            placeholder="https://example.com/key 或 *"
            value={uri}
            onChange={(event) => setUri(event.target.value)}
          />
        </div>
        <div className="field">
          <label htmlFor="key-value">密钥内容</label>
          <textarea
            id="key-value"
            rows={3}
            spellCheck={false}
            autoComplete="off"
            placeholder="粘贴 Hex / Base64 文本，或按所选格式输入"
            value={key}
            onChange={(event) => setKey(event.target.value)}
            autoFocus
          />
        </div>
        <div className="field">
          <span className="field-label">格式</span>
          <div className="segmented" role="group" aria-label="密钥格式">
            {FORMATS.map((item) => (
              <button
                key={item.value}
                type="button"
                aria-pressed={format === item.value}
                onClick={() => setFormat(item.value)}
              >
                {item.label}
              </button>
            ))}
          </div>
          <p className="field-hint">
            自动识别顺序：16 字节原始文本 → Hex（32 个十六进制字符）→ Base64。
          </p>
        </div>
        <div className="field">
          <label htmlFor="key-file">或选择 16 字节密钥文件</label>
          <input
            id="key-file"
            type="file"
            accept=".key,.bin,.txt,application/octet-stream"
            onChange={onFileChange}
          />
          {fileError ? <p className="field-error">{fileError}</p> : null}
        </div>
        <p className={valid ? 'field-ok' : 'field-error'} aria-live="polite">
          当前 {bytes === null ? '无法解析' : `${bytes} 字节`}，需要 16 字节
          {valid ? `（${formatLabel(format)}）` : ''}
        </p>
        {error ? (
          <p className="field-error" role="alert">
            {error}
          </p>
        ) : null}
        <p className="field-hint">该密钥只在本机使用，不会上传，也不会出现在日志与诊断中。</p>
      </form>
    </Dialog>
  );
}

export function KeysPage({ showToast }: { showToast: (message: string, tone?: Tone) => void }) {
  const { keys, loading } = useKeys();
  const [dialogOpen, setDialogOpen] = useState(false);
  const [dialogUri, setDialogUri] = useState('*');
  const [confirmClearAll, setConfirmClearAll] = useState(false);

  const openDialog = (uri: string): void => {
    setDialogUri(uri);
    setDialogOpen(true);
  };

  const consumeResult = (op: () => Promise<{ ok: boolean; error?: string }>): void => {
    void op()
      .then((result) => {
        if (!result.ok) showToast(result.error ?? '操作失败。', 'bad');
      })
      .catch((error: unknown) => showToast(`操作失败：${errorMessage(error)}`, 'bad'));
  };

  const copyFingerprint = (fingerprint: string): void => {
    void navigator.clipboard
      .writeText(fingerprint)
      .then(() => showToast('已复制密钥指纹', 'good'))
      .catch(() => showToast('复制失败：剪贴板不可用', 'bad'));
  };

  const manualCount = keys.filter((key) => key.source === 'manual').length;

  return (
    <>
      <div className="page-head">
        <div>
          <h1 className="page-title">
            <KeyRound size={20} aria-hidden="true" />
            密钥
          </h1>
          <p className="page-subtitle">
            {keys.length > 0 ? `${keys.length} 个密钥 URI · ${manualCount} 个手动密钥` : '本机密钥记录'}
          </p>
        </div>
        <div className="toolbar-row">
          <Button variant="primary" onClick={() => openDialog('*')} dataTestId="add-manual-key">
            <Plus size={16} aria-hidden="true" />
            添加手动密钥
          </Button>
          <Button
            variant="ghost"
            onClick={() => setConfirmClearAll(true)}
            disabled={manualCount === 0}
          >
            <Trash2 size={15} aria-hidden="true" />
            清除全部手动密钥
          </Button>
        </div>
      </div>

      <div className="banner">
        <KeyRound size={16} aria-hidden="true" />
        <span className="banner-text">
          密钥只用于读取你有权访问的加密流；不会上传，也不会出现在日志与诊断中。
        </span>
      </div>

      {loading ? (
        <p className="loading-line">正在读取密钥记录…</p>
      ) : keys.length === 0 ? (
        <EmptyState
          icon={<KeyRound size={40} />}
          title="还没有密钥记录"
          description="下载 AES-128 加密视频并观察到密钥请求后，密钥状态会显示在这里；也可以手动添加 16 字节密钥。"
          action={
            <Button variant="primary" onClick={() => openDialog('*')}>
              添加手动密钥
            </Button>
          }
        />
      ) : (
        <div className="table-wrap">
          <table className="keys-table">
            <thead>
              <tr>
                <th>密钥 URI</th>
                <th>来源</th>
                <th>状态</th>
                <th>指纹</th>
                <th>使用分片</th>
                <th>算法</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {keys.map((key) => {
                const status = key.available
                  ? { label: '已取', tone: 'good' as Tone }
                  : key.error
                    ? { label: '失败', tone: 'bad' as Tone }
                    : { label: '未取', tone: 'warn' as Tone };
                return (
                  <tr key={key.uri} data-testid="key-row">
                    <td>
                      <code className="uri-cell" title={key.uri}>
                        {key.uri === '*' ? '全部（*）' : key.uri}
                      </code>
                    </td>
                    <td>{keySourceLabel(key.source)}</td>
                    <td>
                      <Badge tone={status.tone}>{status.label}</Badge>
                      {key.error ? (
                        <div className="inline-error cell-error">{key.error}</div>
                      ) : null}
                    </td>
                    <td className="mono">{key.fingerprint ?? '—'}</td>
                    <td>{key.usedSegments}</td>
                    <td>AES-128</td>
                    <td>
                      <div className="row-actions">
                        {key.fingerprint ? (
                          <IconButton
                            label="复制指纹"
                            onClick={() => copyFingerprint(key.fingerprint ?? '')}
                          >
                            <Copy size={15} aria-hidden="true" />
                          </IconButton>
                        ) : null}
                        <Button size="sm" variant="ghost" onClick={() => openDialog(key.uri)}>
                          {key.source === 'manual' ? '替换' : '手动输入'}
                        </Button>
                        {key.source === 'manual' ? (
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() =>
                              consumeResult(() => window.streamsniffer.keys.clearManual(key.uri))
                            }
                          >
                            清除
                          </Button>
                        ) : null}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {dialogOpen ? (
        <ManualKeyDialog
          initialUri={dialogUri}
          onClose={() => setDialogOpen(false)}
          showToast={showToast}
        />
      ) : null}

      {confirmClearAll ? (
        <Dialog
          title="清除全部手动密钥"
          onClose={() => setConfirmClearAll(false)}
          footer={
            <>
              <Button variant="ghost" onClick={() => setConfirmClearAll(false)}>
                取消
              </Button>
              <Button
                variant="danger"
                onClick={() => {
                  setConfirmClearAll(false);
                  consumeResult(() => window.streamsniffer.keys.clearManual());
                }}
              >
                清除全部
              </Button>
            </>
          }
        >
          <p>这会移除所有手动输入的密钥；自动观察到的密钥记录不受影响。</p>
        </Dialog>
      ) : null}
    </>
  );
}
