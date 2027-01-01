package com.streamsnifferd.app.ui

import android.content.Context
import android.content.Intent
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.rememberScrollState
import androidx.compose.material3.HorizontalDivider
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
fun DownloadsScreen(
    tasks: List<DownloadTask>,
    onMessage: (String) -> Unit,
    onOpenBrowser: () -> Unit,
) {
    Surface(modifier = Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {
        BoxWithConstraints(Modifier.fillMaxSize()) {
            val horizontalPadding = if (maxWidth >= 600.dp) 24.dp else 16.dp
            if (tasks.isEmpty()) {
                Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                    EmptyState(
                        title = "还没有下载任务",
                        message = "到浏览器打开视频页面，检测到 m3u8 播放列表后点“下载”；也可以在浏览器页手动导入或从剪贴板导入链接。",
                        actionLabel = "去浏览器找视频",
                        onAction = onOpenBrowser,
                        modifier = Modifier.widthIn(max = 420.dp),
                    )
                }
            } else {
                Box(Modifier.fillMaxSize(), contentAlignment = Alignment.TopCenter) {
                    LazyColumn(
                        modifier = Modifier.widthIn(max = 720.dp).fillMaxSize(),
                        contentPadding = androidx.compose.foundation.layout.PaddingValues(
                            start = horizontalPadding,
                            end = horizontalPadding,
                            top = 8.dp,
                            bottom = 24.dp,
                        ),
                    ) {
                        itemsIndexed(tasks, key = { _, task -> task.id }) { index, task ->
                            TaskRow(task = task, onMessage = onMessage)
                            if (index < tasks.lastIndex) {
                                HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun TaskRow(task: DownloadTask, onMessage: (String) -> Unit) {
    val colors = MaterialTheme.colorScheme
    val context = LocalContext.current
    val statusLabel = when (task.status) {
        TaskStatus.QUEUED -> if (task.isLive) "等待录制" else "排队中"
        TaskStatus.RUNNING -> if (task.isLive) "录制中" else "下载中"
        TaskStatus.PAUSED -> "已暂停"
        TaskStatus.COMPLETED -> "已完成"
        TaskStatus.FAILED -> "失败"
        TaskStatus.CANCELED -> "已取消"
    }
    val (statusContainer, statusContent) = when (task.status) {
        TaskStatus.QUEUED -> colors.secondaryContainer to colors.onSecondaryContainer
        TaskStatus.RUNNING -> colors.primaryContainer to colors.onPrimaryContainer
        TaskStatus.PAUSED -> colors.surfaceVariant to colors.onSurfaceVariant
        TaskStatus.COMPLETED -> colors.secondaryContainer to colors.onSecondaryContainer
        TaskStatus.FAILED -> colors.errorContainer to colors.onErrorContainer
        TaskStatus.CANCELED -> colors.surfaceVariant to colors.onSurfaceVariant
    }
    val formatLabel = if (task.format == "fmp4") "fMP4" else "TS"
    val kindLabel = if (task.isLive) "直播" else "点播"
    val meta = buildString {
        append(kindLabel)
        append(" · ")
        append(formatLabel)
        if (task.totalDuration > 0) append(" · 时长 ${formatDuration(task.totalDuration)}")
    }
    val stats = buildList {
        if (task.totalSegments > 0) add("${task.completedSegments}/${task.totalSegments} 个分片")
        if (task.bytesDownloaded > 0) add(formatBytes(task.bytesDownloaded))
        if (task.status == TaskStatus.RUNNING && task.speedBytesPerSec > 0) {
            add(formatSpeed(task.speedBytesPerSec))
        }
        if (task.status == TaskStatus.RUNNING) {
            task.etaSeconds?.let { add("剩余 ${formatDuration(it.toDouble())}") }
        }
    }.joinToString(" · ")

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .padding(vertical = 12.dp),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f)) {
                Text(
                    task.title,
                    style = MaterialTheme.typography.titleSmall,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
                Spacer(Modifier.height(2.dp))
                Text(
                    meta,
                    style = MaterialTheme.typography.bodySmall,
                    color = colors.onSurfaceVariant,
                )
            }
            StatusPill(statusLabel, statusContainer, statusContent)
        }
        Spacer(Modifier.height(8.dp))
        if (task.status == TaskStatus.RUNNING && task.totalSegments == 0) {
            LinearProgressIndicator(modifier = Modifier.fillMaxWidth())
        } else {
            LinearProgressIndicator(
                progress = { task.progress.coerceIn(0f, 1f) },
                modifier = Modifier.fillMaxWidth(),
            )
        }
        if (stats.isNotEmpty()) {
            Spacer(Modifier.height(6.dp))
            Text(
                stats,
                style = MaterialTheme.typography.bodySmall,
                color = colors.onSurfaceVariant,
            )
        }
        task.error?.let { error ->
            Spacer(Modifier.height(4.dp))
            Text(
                "失败原因：$error",
                style = MaterialTheme.typography.bodySmall,
                color = colors.error,
            )
        }
        task.message?.takeIf { task.status != TaskStatus.FAILED && it.isNotBlank() }?.let { message ->
            Spacer(Modifier.height(4.dp))
            Text(
                message,
                style = MaterialTheme.typography.bodySmall,
                color = colors.onSurfaceVariant,
            )
        }
        task.outputPath?.takeIf { task.status == TaskStatus.COMPLETED }?.let { path ->
            Spacer(Modifier.height(4.dp))
            Text(
                "已保存：$path",
                style = MaterialTheme.typography.bodySmall,
                color = colors.onSurfaceVariant,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
            )
        }
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .horizontalScroll(rememberScrollState()),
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
                    task.subtitlePath?.let { path ->
                        TextButton(onClick = { shareOrWarn(context, path, "字幕", onMessage) }) { Text("字幕") }
                    }
                    task.audioPath?.let { path ->
                        TextButton(onClick = { shareOrWarn(context, path, "音轨", onMessage) }) { Text("音轨") }
                    }
                    task.outputPath?.let { path ->
                        TextButton(onClick = { shareOrWarn(context, path, "视频", onMessage) }) { Text("分享") }
                    }
                }
            }
        }
    }
}

private fun shareOrWarn(context: Context, path: String, label: String, onMessage: (String) -> Unit) {
    val shared = shareFile(context, path)
    if (!shared) onMessage("${label}文件不存在或无法分享。")
}

private fun shareFile(context: Context, path: String): Boolean {
    val file = File(path)
    if (!file.exists()) return false
    return try {
        val uri = FileProvider.getUriForFile(context, "${context.packageName}.files", file)
        val intent = Intent(Intent.ACTION_SEND).apply {
            type = mimeFor(file.name)
            putExtra(Intent.EXTRA_STREAM, uri)
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
        context.startActivity(Intent.createChooser(intent, "分享文件"))
        true
    } catch (e: Exception) {
        false
    }
}

private fun mimeFor(fileName: String): String = when {
    fileName.endsWith(".mp4", ignoreCase = true) || fileName.endsWith(".m4s", ignoreCase = true) -> "video/mp4"
    fileName.endsWith(".vtt", ignoreCase = true) -> "text/vtt"
    fileName.endsWith(".ts", ignoreCase = true) -> "video/mp2t"
    else -> "*/*"
}
