package com.streamsnifferd.app.ui

import android.content.Intent
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.core.content.FileProvider
import com.streamsnifferd.app.download.DownloadCenter
import com.streamsnifferd.app.download.DownloadTask
import com.streamsnifferd.app.download.TaskStatus
import java.io.File

@Composable
fun DownloadsScreen(tasks: List<DownloadTask>, onMessage: (String) -> Unit) {
    Surface(modifier = Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {
        if (tasks.isEmpty()) {
            Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                Column(horizontalAlignment = Alignment.CenterHorizontally, modifier = Modifier.padding(24.dp)) {
                    Text("还没有下载任务", style = MaterialTheme.typography.titleMedium)
                    Spacer(Modifier.height(8.dp))
                    Text(
                        "到“嗅探”页打开视频网页，检测到播放列表后点“下载”。",
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            }
        } else {
            LazyColumn(
                modifier = Modifier.fillMaxSize(),
                contentPadding = androidx.compose.foundation.layout.PaddingValues(
                    start = 16.dp, end = 16.dp, top = 12.dp, bottom = 12.dp,
                ),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                items(tasks, key = { it.id }) { task ->
                    TaskCard(task = task, onMessage = onMessage)
                }
            }
        }
    }
}

@Composable
private fun TaskCard(task: DownloadTask, onMessage: (String) -> Unit) {
    val colors = MaterialTheme.colorScheme
    val context = LocalContext.current
    val (statusLabel, statusContainer, statusContent) = when (task.status) {
        TaskStatus.QUEUED -> Triple("排队中", colors.secondaryContainer, colors.onSecondaryContainer)
        TaskStatus.RUNNING -> Triple("下载中", colors.primaryContainer, colors.onPrimaryContainer)
        TaskStatus.PAUSED -> Triple("已暂停", colors.secondaryContainer, colors.onSecondaryContainer)
        TaskStatus.COMPLETED -> Triple("已完成", colors.tertiaryContainer, colors.onTertiaryContainer)
        TaskStatus.FAILED -> Triple("失败", colors.errorContainer, colors.onErrorContainer)
        TaskStatus.CANCELED -> Triple("已取消", colors.errorContainer, colors.onErrorContainer)
    }
    Surface(
        shape = MaterialTheme.shapes.medium,
        color = colors.surfaceVariant.copy(alpha = 0.45f),
        modifier = Modifier.fillMaxWidth(),
    ) {
        Column(Modifier.padding(start = 16.dp, end = 8.dp, top = 12.dp, bottom = 4.dp)) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Text(
                    task.title,
                    style = MaterialTheme.typography.titleSmall,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f),
                )
                StatusPill(statusLabel, statusContainer, statusContent)
                Spacer(Modifier.width(4.dp))
            }
            Spacer(Modifier.height(8.dp))
            LinearProgressIndicator(
                progress = { task.progress.coerceIn(0f, 1f) },
                modifier = Modifier.fillMaxWidth().padding(end = 8.dp),
            )
            Spacer(Modifier.height(6.dp))
            val info = buildString {
                if (task.totalSegments > 0) {
                    append("${task.completedSegments}/${task.totalSegments} 个分片")
                }
                if (task.bytesDownloaded > 0) {
                    if (isNotEmpty()) append(" · ")
                    append(formatBytes(task.bytesDownloaded))
                }
            }
            if (info.isNotEmpty()) {
                Text(
                    info,
                    style = MaterialTheme.typography.bodySmall,
                    color = colors.onSurfaceVariant,
                    modifier = Modifier.padding(end = 8.dp),
                )
            }
            task.error?.let { error ->
                Spacer(Modifier.height(4.dp))
                Text(
                    error,
                    style = MaterialTheme.typography.bodySmall,
                    color = colors.error,
                    modifier = Modifier.padding(end = 8.dp),
                )
            }
            task.message?.takeIf { task.status != TaskStatus.FAILED }?.let { message ->
                Spacer(Modifier.height(4.dp))
                Text(
                    message,
                    style = MaterialTheme.typography.bodySmall,
                    color = colors.onSurfaceVariant,
                    modifier = Modifier.padding(end = 8.dp),
                )
            }
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.End,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                when (task.status) {
                    TaskStatus.RUNNING, TaskStatus.QUEUED -> {
                        TextButton(onClick = { DownloadCenter.cancel(task.id) }) { Text("取消") }
                        if (task.status == TaskStatus.RUNNING) {
                            TextButton(onClick = { DownloadCenter.pause(task.id) }) { Text("暂停") }
                        }
                    }

                    TaskStatus.PAUSED, TaskStatus.FAILED, TaskStatus.CANCELED -> {
                        TextButton(onClick = { DownloadCenter.removeTask(task.id) }) { Text("移除") }
                        TextButton(onClick = { DownloadCenter.resume(task.id) }) {
                            Text(if (task.status == TaskStatus.PAUSED) "继续" else "重试")
                        }
                    }

                    TaskStatus.COMPLETED -> {
                        TextButton(onClick = { DownloadCenter.removeTask(task.id) }) { Text("移除") }
                        task.outputPath?.let { path ->
                            TextButton(onClick = {
                                val shared = shareFile(context, path)
                                if (!shared) onMessage("文件不存在或无法分享。")
                            }) { Text("分享") }
                        }
                    }
                }
            }
        }
    }
}

private fun shareFile(context: android.content.Context, path: String): Boolean {
    val file = File(path)
    if (!file.exists()) return false
    return try {
        val uri = FileProvider.getUriForFile(context, "${context.packageName}.files", file)
        val intent = Intent(Intent.ACTION_SEND).apply {
            type = "video/mp2t"
            putExtra(Intent.EXTRA_STREAM, uri)
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
        context.startActivity(Intent.createChooser(intent, "分享视频"))
        true
    } catch (e: Exception) {
        false
    }
}
