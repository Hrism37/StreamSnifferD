package com.streamsnifferd.app.download

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.IBinder
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import com.streamsnifferd.app.MainActivity
import com.streamsnifferd.app.R
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.launch

/** 下载期间保活的前台服务：显示任务进度通知；任务全部结束后自动退出。 */
class DownloadService : Service() {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private var observer: Job? = null

    override fun onCreate() {
        super.onCreate()
        ensureChannel(this)
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        startForeground(NOTIFICATION_ID, buildNotification(DownloadCenter.tasks.value))
        if (observer?.isActive != true) {
            observer = scope.launch {
                DownloadCenter.tasks.collectLatest { tasks ->
                    val active = tasks.filter { it.isActive }
                    if (active.isEmpty()) {
                        stopForeground(STOP_FOREGROUND_REMOVE)
                        stopSelf()
                    } else {
                        val completedSum = active.sumOf { it.completedSegments }
                        val totalSum = active.sumOf { it.totalSegments }
                        val manager = getSystemService(NotificationManager::class.java)
                        manager?.notify(NOTIFICATION_ID, buildNotification(tasks))
                        if (totalSum > 0 && completedSum == totalSum) {
                            // 最后阶段：合并与导出，保持通知。
                            manager?.notify(NOTIFICATION_ID, buildNotification(tasks, forceText = "正在合并并导出文件…"))
                        }
                    }
                }
            }
        }
        return START_NOT_STICKY
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onDestroy() {
        observer?.cancel()
        scope.cancel()
        super.onDestroy()
    }

    private fun buildNotification(tasks: List<DownloadTask>, forceText: String? = null): android.app.Notification {
        val active = tasks.filter { it.isActive }
        val text = forceText ?: when {
            active.isEmpty() -> "没有进行中的下载"
            active.size == 1 -> {
                val task = active.first()
                val step = if (task.totalSegments > 0) {
                    "${task.completedSegments}/${task.totalSegments} 个分片"
                } else {
                    "准备中"
                }
                "${task.title} · $step"
            }

            else -> "${active.size} 个任务下载中 · 已完成 ${tasks.count { it.status == TaskStatus.COMPLETED }} 个"
        }
        val pendingFlags = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        val contentIntent = PendingIntent.getActivity(
            this, 0,
            Intent(this, MainActivity::class.java).apply {
                flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
            },
            pendingFlags,
        )
        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_stat_download)
            .setContentTitle("StreamSnifferD")
            .setContentText(text)
            .setContentIntent(contentIntent)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setCategory(NotificationCompat.CATEGORY_PROGRESS)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .build()
    }

    companion object {
        private const val CHANNEL_ID = "downloads"
        private const val NOTIFICATION_ID = 1001

        fun start(context: Context) {
            ContextCompat.startForegroundService(context, Intent(context, DownloadService::class.java))
        }

        fun stopIfIdle(context: Context) {
            if (!DownloadCenter.hasActiveTasks()) {
                context.stopService(Intent(context, DownloadService::class.java))
            }
        }

        private fun ensureChannel(context: Context) {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
                if (manager?.getNotificationChannel(CHANNEL_ID) == null) {
                    val channel = NotificationChannel(
                        CHANNEL_ID,
                        "下载进度",
                        NotificationManager.IMPORTANCE_LOW,
                    ).apply {
                        description = "显示 HLS 分片下载和合并进度"
                        setShowBadge(false)
                    }
                    manager?.createNotificationChannel(channel)
                }
            }
        }
    }
}
