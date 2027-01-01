import { useMemo } from 'react';
import { ExternalLink, FolderOpen, History, Trash2 } from 'lucide-react';
import type { OperationResult, TaskView } from '../../shared/types';
import { Badge, Button, EmptyState } from '../components';
import {
  errorMessage,
  formatBytes,
  formatClock,
  taskStatusLabel,
  taskStatusTone,
  type Tone,
} from '../format';

export function HistoryPage({
  tasks,
  loading,
  showToast,
}: {
  tasks: TaskView[];
  loading: boolean;
  showToast: (message: string, tone?: Tone) => void;
}) {
  const finished = useMemo(
    () =>
      tasks
        .filter((view) => view.task.status === 'completed' || view.task.status === 'canceled')
        .sort((a, b) => b.task.updatedAt - a.task.updatedAt),
    [tasks],
  );

  const run = (op: () => Promise<OperationResult>): void => {
    void op()
      .then((result) => {
        if (!result.ok) showToast(result.error ?? '操作失败。', 'bad');
      })
      .catch((error: unknown) => showToast(`操作失败：${errorMessage(error)}`, 'bad'));
  };

  return (
    <>
      <div className="page-head">
        <div>
          <h1 className="page-title">
            <History size={20} aria-hidden="true" />
            历史
          </h1>
          <p className="page-subtitle">已完成与已取消的任务 · {finished.length} 条</p>
        </div>
      </div>

      {loading ? (
        <p className="loading-line">正在读取历史…</p>
      ) : finished.length === 0 ? (
        <EmptyState
          icon={<History size={40} />}
          title="还没有历史记录"
          description="完成的下载会保留在这里，方便再次打开输出文件或所在文件夹。"
        />
      ) : (
        <div className="task-list">
          {finished.map((view) => {
            const task = view.task;
            const outputName =
              task.outputPath?.split(/[\\/]/).pop() ?? task.title;
            return (
              <article className="task-card history-card" key={task.id} data-testid="history-card">
                <div className="task-head">
                  <div className="task-title" title={task.outputPath ?? task.title}>
                    {outputName}
                  </div>
                  <Badge tone={taskStatusTone(task.status)}>
                    {taskStatusLabel(task.status)}
                  </Badge>
                </div>
                <div className="task-meta">
                  <span>{formatClock(task.updatedAt)}</span>
                  <span>{task.totalUnits} 片</span>
                  <span>已下载 {formatBytes(task.bytesDownloaded)}</span>
                  {task.outputPath ? <span className="mono wrap">{task.outputPath}</span> : null}
                </div>
                <div className="task-actions">
                  {task.outputPath ? (
                    <>
                      <Button
                        size="sm"
                        variant="primary"
                        onClick={() => run(() => window.streamsniffer.tasks.openOutput(task.id))}
                      >
                        <ExternalLink size={14} aria-hidden="true" />
                        打开视频
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => run(() => window.streamsniffer.tasks.openFolder(task.id))}
                      >
                        <FolderOpen size={14} aria-hidden="true" />
                        打开文件夹
                      </Button>
                    </>
                  ) : null}
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => run(() => window.streamsniffer.tasks.remove(task.id))}
                  >
                    <Trash2 size={14} aria-hidden="true" />
                    移除记录
                  </Button>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </>
  );
}
