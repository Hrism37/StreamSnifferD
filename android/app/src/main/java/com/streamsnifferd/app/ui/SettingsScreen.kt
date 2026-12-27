package com.streamsnifferd.app.ui

import android.webkit.CookieManager
import android.webkit.WebStorage
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Slider
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.streamsnifferd.app.BuildConfig
import com.streamsnifferd.app.download.DownloadCenter
import com.streamsnifferd.app.sniff.SnifferCenter

@Composable
fun SettingsScreen(onMessage: (String) -> Unit) {
    var concurrency by remember { mutableFloatStateOf(DownloadCenter.concurrency.toFloat()) }
    var committedConcurrency by remember { mutableIntStateOf(DownloadCenter.concurrency) }
    Column(
        modifier = Modifier
            .fillMaxSize()
            .padding(16.dp)
            .verticalScroll(rememberScrollState()),
        verticalArrangement = Arrangement.spacedBy(16.dp),
    ) {
        Section(title = "下载") {
            Column(Modifier.padding(16.dp)) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                ) {
                    Text("并发分片数", style = MaterialTheme.typography.titleSmall)
                    Text(
                        "$committedConcurrency",
                        style = MaterialTheme.typography.titleSmall,
                        color = MaterialTheme.colorScheme.primary,
                    )
                }
                Spacer(Modifier.height(8.dp))
                Slider(
                    value = concurrency,
                    onValueChange = { concurrency = it },
                    valueRange = 1f..8f,
                    steps = 6,
                    onValueChangeFinished = {
                        val value = concurrency.toInt().coerceIn(1, 8)
                        committedConcurrency = value
                        DownloadCenter.concurrency = value
                    },
                )
                Text(
                    "1–8，默认 6。同时下载的分片越多越快，也越容易触发站点限流；对新开始或继续的任务生效。",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        }

        Section(title = "嗅探与隐私") {
            Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(
                    "嗅探结果只在本次运行中保留；登录 Cookie 保存在应用内置浏览器中，可随时清除。",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                OutlinedButton(
                    onClick = {
                        SnifferCenter.clear()
                        onMessage("已清除嗅探结果。")
                    },
                    modifier = Modifier.fillMaxWidth(),
                ) { Text("清除嗅探结果") }
                OutlinedButton(
                    onClick = {
                        try {
                            CookieManager.getInstance().removeAllCookies(null)
                            CookieManager.getInstance().flush()
                            WebStorage.getInstance().deleteAllData()
                        } catch (e: Exception) {
                            onMessage("清除网页登录数据失败：${e.message ?: "未知错误"}")
                            return@OutlinedButton
                        }
                        onMessage("已清除网页登录数据。")
                    },
                    modifier = Modifier.fillMaxWidth(),
                ) { Text("清除网页登录数据（Cookie）") }
            }
        }

        Section(title = "历史记录") {
            Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(
                    "已保存的视频文件不会删除；这里只清理下载任务列表和未完成的任务分片。",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                OutlinedButton(
                    onClick = {
                        DownloadCenter.clearHistory()
                        onMessage("已清除历史记录。")
                    },
                    modifier = Modifier.fillMaxWidth(),
                ) { Text("清除下载历史") }
            }
        }

        Section(title = "关于") {
            Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(
                    "StreamSnifferD ${BuildConfig.VERSION_NAME}",
                    style = MaterialTheme.typography.titleSmall,
                )
                Text(
                    "仅下载你有权保存的内容；不绕过 DRM。\n" +
                        "暂不支持：DASH（MPD）、fMP4（EXT-X-MAP）、直播流、音轨/字幕独立轨。\n" +
                        "MIT License",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        }
    }
}

@Composable
private fun Section(title: String, content: @Composable () -> Unit) {
    Column {
        Text(title, style = MaterialTheme.typography.titleMedium, color = MaterialTheme.colorScheme.primary)
        Spacer(Modifier.height(8.dp))
        Surface(
            modifier = Modifier.fillMaxWidth(),
            shape = MaterialTheme.shapes.medium,
            color = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.45f),
        ) { content() }
    }
}
