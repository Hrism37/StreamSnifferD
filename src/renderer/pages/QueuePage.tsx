import { useMemo, useState } from 'react';
import {
  ExternalLink,
  FolderOpen,
  ListVideo,
  Pause,
  Play,
  RefreshCw,
  Trash2,
  X,
} from 'lucide-react';
import type { OperationResult, TaskStatus, TaskView } from '../../shared/types';
import { Badge, Button, EmptyState, ProgressBar } from '../components';
import {
  errorMessage,
  formatBytes,
  formatEta,
  formatSpeed,
  taskFailedUnits,
  taskFraction,
  taskStatusLabel,
  taskStatusTone,
  type Tone,
} from '../format';

type Filter = 'all' | 'active' | 'paused' | 'failed';

const ACTIVE: TaskStatus[] = ['queued', 'resolving-key', 'downloading', 'merging', 'remuxing'];

function isQueueStatus(status: TaskStatus): boolean {
  return status !== 'completed' && status !== 'canceled';
}

function matchesFilter(status: TaskStatus, filter: Filter): boolean {
  switch (filter) {
    case 'active':
      return ACTIVE.includes(status);
    case 'paused':
      return status === 'paused';
    case 'failed':
      return status === 'failed';
    default:
      return true;
  }
}

function TaskCard({
  view,
  run,
}: {
  view: TaskView;
  run: (op: () => Promise<OperationResult>) => void;
}) {
  const task = view.task;
  const failed = taskFailedUnits(view);
  const fraction = taskFraction(view);
  const percent = Math.round(fraction * 100);
  const isPausedOrFailed = task.status === 'paused' || task.status === 'failed';

  return (
    <article className="task-card" data-testid="task-card">
      <div className="task-head">
        <div className="task-title" title={task.outputPath ?? task.title}>
          {task.title}
        </div>
        <Badge tone={taskStatusTone(task.status)}>{taskStatusLabel(task.status)}</Badge>
      </div>
      <ProgressBar value={fraction} label={`${task.title} 下载进度`} />
      <div className="task-meta">
        <span>
          {task.completedUnits}/{task.totalUnits} 片 · {percent}%
          {failed > 0 ? ` · ${failed} 片失败` : ''}
        </span>
        <span>
          已下载 {formatBytes(task.bytesDownloaded)}
          {task.totalBytes !== undefined ? ` / ${formatBytes(task.totalBytes)}` : ''}
        </span>
        <span>速度 {formatSpeed(view.speedBytesPerSec)}</span>
        <span>ETA {formatEta(view.etaSec)}</span>
      </div>
      {task.error ? (
        <div className="task-error" role="alert">
          <p>
            <strong>{task.error.code}</strong>：{task.error.message}
          </p>
          {task.error.detail ? <p className="detail">{task.error.detail}</p> : null}
          <p className="hint">
            可尝试重试；若提示密钥错误，请在密钥页手动输入或重新播放页面获取新密钥。
          </p>
        </div>
      ) : null}
      {task.warnings.length > 0 ? (
        <div className="task-warning">
          {task.warnings.map((warning, index) => (
            <p key={index}>
              {warning.message}
              {warning.detail ? `（${warning.detail}）` : ''}
            </p>
          ))}
        </div>
      ) : null}
      <div className="task-actions">
        {view.canPause ? (
          <Button
            size="sm"
            onClick={() => run(() => window.streamsniffer.tasks.pause(task.id))}
          >
            <Pause size={14} aria-hidden="true" />
            暂停
          </Button>
        ) : null}
        {view.canResume ? (
          <Button
            size="sm"
            variant="primary"
            onClick={() => run(() => window.streamsniffer.tasks.resume(task.id))}
          >
            <Play size={14} aria-hidden="true" />
            继续
          </Button>
        ) : null}
        {view.canRetry ? (
          <Button
            size="sm"
            onClick={() => run(() => window.streamsniffer.tasks.retry(task.id))}
            title="重试失败的分片"
          >
            <RefreshCw size={14} aria-hidden="true" />
            重试失败分片
          </Button>
        ) : null}
        {view.canCancel ? (
          <Button
            size="sm"
            variant="ghost"
            onClick={() => run(() => window.streamsniffer.tasks.cancel(task.id))}
          >
            <X size={14} aria-hidden="true" />
            取消
          </Button>
        ) : null}
        {task.outputPath ? (
          <>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => run(() => window.streamsniffer.tasks.openFolder(task.id))}
            >
              <FolderOpen size={14} aria-hidden="true" />
              打开文件夹
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => run(() => window.streamsniffer.tasks.openOutput(task.id))}
            >
              <ExternalLink size={14} aria-hidden="true" />
              打开视频
            </Button>
          </>
        ) : null}
        {isPausedOrFailed && !view.canResume && !view.canRetry ? (
          <Button
            size="sm"
            variant="danger"
            onClick={() => run(() => window.streamsniffer.tasks.remove(task.id))}
          >
            <Trash2 size={14} aria-hidden="true" />
            移除
          </Button>
        ) : null}
      </div>
    </article>
  );
}

export function QueuePage({
  tasks,
  loading,
  showToast,
}: {
  tasks: TaskView[];
  loading: boolean;
  showToast: (message: string, tone?: Tone) => void;
}) {
  const [filter, setFilter] = useState<Filter>('all');

  const queue = useMemo(() => tasks.filter((view) => isQueueStatus(view.task.status)), [tasks]);
  const visible = useMemo(
    () => queue.filter((view) => matchesFilter(view.task.status, filter)),
    [filter, queue],
  );

  const counts = useMemo(
    () => ({
      all: queue.length,
      active: queue.filter((view) => matchesFilter(view.task.status, 'active')).length,
      paused: queue.filter((view) => view.task.status === 'paused').length,
      failed: queue.filter((view) => view.task.status === 'failed').length,
    }),
    [queue],
  );

  const run = (op: () => Promise<OperationResult>): void => {
    void op()
      .then((result) => {
        if (!result.ok) showToast(result.error ?? '操作失败。', 'bad');
      })
      .catch((error: unknown) => showToast(`操作失败：${errorMessage(error)}`, 'bad'));
  };

  const batch = (kind: 'pause' | 'resume'): void => {
    const targets = queue.filter((view) => (kind === 'pause' ? view.canPause : view.canResume));
    if (targets.length === 0) return;
    void Promise.all(
      targets.map((view) =>
        kind === 'pause'
          ? window.streamsniffer.tasks.pause(view.task.id)
          : window.streamsniffer.tasks.resume(view.task.id),
      ),
    )
      .then((results) => {
        const failed = results.find((result) => !result.ok);
        if (failed) showToast(failed.error ?? '部分任务操作失败。', 'bad');
      })
      .catch((error: unknown) => showToast(`批量操作失败：${errorMessage(error)}`, 'bad'));
  };

  return (
    <>
      <div className="page-head">
        <div>
          <h1 className="page-title">
            <ListVideo size={20} aria-hidden="true" />
            下载队列
          </h1>
          <p className="page-subtitle">
            {queue.length > 0 ? `${queue.length} 个任务未完成` : '当前没有进行中的任务'}
          </p>
        </div>
        <div className="toolbar-row">
          <Button
            size="sm"
            onClick={() => batch('pause')}
            disabled={!queue.some((view) => view.canPause)}
          >
            全部暂停
          </Button>
          <Button
            size="sm"
            onClick={() => batch('resume')}
            disabled={!queue.some((view) => view.canResume)}
          >
            全部继续
          </Button>
        </div>
      </div>

      <div className="segmented" role="tablist" aria-label="任务筛选">
        {(
          [
            ['all', '全部'],
            ['active', '下载中'],
            ['paused', '已暂停'],
            ['failed', '失败'],
          ] as const
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            role="tab"
            aria-selected={filter === key}
            aria-pressed={filter === key}
            onClick={() => setFilter(key)}
          >
            {label} {counts[key]}
          </button>
        ))}
      </div>

      {loading ? (
        <p className="loading-line">正在读取任务…</p>
      ) : visible.length === 0 ? (
        <EmptyState
          icon={<ListVideo size={40} />}
          title={queue.length === 0 ? '队列是空的' : '这个筛选下没有任务'}
          description={
            queue.length === 0
              ? '在嗅探页选择一个已解析的候选并点击下载，任务会出现在这里。'
              : '切换到其他筛选查看未完成的任务。'
          }
        />
      ) : (
        <div className="task-list">
          {visible.map((view) => (
            <TaskCard key={view.task.id} view={view} run={run} />
          ))}
        </div>
      )}
    </>
  );
}
