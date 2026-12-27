package com.streamsnifferd.app.ui

import android.webkit.WebView
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.ArrowBack
import androidx.compose.material.icons.filled.ArrowForward
import androidx.compose.material.icons.filled.PlayArrow
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import com.streamsnifferd.app.sniff.CandidateStatus
import com.streamsnifferd.app.sniff.MediaCandidate
import com.streamsnifferd.app.sniff.SnifferCenter

/** 嗅探页：地址栏 + 内置浏览器 + 嗅探结果面板（会一直驻留在组合中，切换标签页时保持登录和播放状态）。 */
@Composable
fun SniffScreen(
    webView: WebView,
    candidates: List<MediaCandidate>,
    pageUrl: String?,
    enabled: Boolean,
    canGoBack: Boolean,
    canGoForward: Boolean,
    onGoBack: () -> Unit,
    onGoForward: () -> Unit,
    onDownload: (MediaCandidate) -> Unit,
    onMessage: (String) -> Unit,
) {
    var address by remember { mutableStateOf(pageUrl.orEmpty()) }
    LaunchedEffect(pageUrl) {
        if (!pageUrl.isNullOrBlank()) address = pageUrl
    }

    fun openAddress() {
        val trimmed = address.trim()
        if (trimmed.isEmpty()) {
            onMessage("请输入网址")
            return
        }
        val url = if (trimmed.startsWith("http://") || trimmed.startsWith("https://")) {
            trimmed
        } else {
            "https://$trimmed"
        }
        address = url
        webView.loadUrl(url)
    }

    Column(Modifier.fillMaxSize()) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 12.dp, vertical = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            IconButton(onClick = onGoBack, enabled = enabled && canGoBack) {
                Icon(Icons.Default.ArrowBack, contentDescription = "后退")
            }
            IconButton(onClick = onGoForward, enabled = enabled && canGoForward) {
                Icon(Icons.Default.ArrowForward, contentDescription = "前进")
            }
            OutlinedTextField(
                value = address,
                onValueChange = { address = it },
                modifier = Modifier.weight(1f),
                placeholder = { Text("输入视频网页网址") },
                singleLine = true,
                enabled = enabled,
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri, imeAction = ImeAction.Go),
                keyboardActions = KeyboardActions(onGo = { openAddress() }),
            )
            IconButton(onClick = { webView.reload() }, enabled = enabled) {
                Icon(Icons.Default.Refresh, contentDescription = "刷新网页")
            }
            IconButton(onClick = { openAddress() }, enabled = enabled) {
                Icon(Icons.Default.PlayArrow, contentDescription = "打开网址")
            }
        }

        Box(Modifier.fillMaxWidth().weight(1f)) {
            AndroidView(factory = { webView }, modifier = Modifier.fillMaxSize())
            if (pageUrl.isNullOrBlank()) {
                Surface(Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.surface) {
                    Column(
                        modifier = Modifier.fillMaxSize().padding(24.dp),
                        verticalArrangement = Arrangement.Center,
                        horizontalAlignment = Alignment.CenterHorizontally,
                    ) {
                        Text("在自带浏览器里打开视频页面", style = MaterialTheme.typography.titleMedium)
                        Spacer(Modifier.height(8.dp))
                        Text(
                            "登录并开始播放后，m3u8 播放列表会出现在下方；点“下载”即可保存。",
                            style = MaterialTheme.typography.bodyMedium,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                }
            }
        }

        if (candidates.isNotEmpty()) {
            SniffedPanel(
                candidates = candidates,
                onDownload = onDownload,
                modifier = Modifier.fillMaxWidth().heightIn(max = 280.dp),
            )
        }
    }
}

@Composable
private fun SniffedPanel(
    candidates: List<MediaCandidate>,
    onDownload: (MediaCandidate) -> Unit,
    modifier: Modifier = Modifier,
) {
    Surface(color = MaterialTheme.colorScheme.surface, modifier = modifier) {
        Column {
            Row(
                modifier = Modifier.fillMaxWidth().padding(start = 16.dp, end = 8.dp, top = 4.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    "嗅探结果（${candidates.size}）",
                    style = MaterialTheme.typography.titleSmall,
                    modifier = Modifier.weight(1f),
                )
                TextButton(onClick = { SnifferCenter.clear() }) { Text("清空") }
            }
            LazyColumn(
                modifier = Modifier.fillMaxWidth(),
                contentPadding = androidx.compose.foundation.layout.PaddingValues(bottom = 8.dp),
            ) {
                items(candidates, key = { it.id }) { candidate ->
                    CandidateCard(candidate = candidate, onDownload = onDownload)
                }
            }
        }
    }
}

@Composable
private fun CandidateCard(candidate: MediaCandidate, onDownload: (MediaCandidate) -> Unit) {
    val colors = MaterialTheme.colorScheme
    val (statusLabel, statusContainer, statusContent) = when (candidate.status) {
        CandidateStatus.PARSING -> Triple("解析中", colors.secondaryContainer, colors.onSecondaryContainer)
        CandidateStatus.READY -> Triple("可下载", colors.primaryContainer, colors.onPrimaryContainer)
        CandidateStatus.MASTER -> Triple("主列表", colors.primaryContainer, colors.onPrimaryContainer)
        CandidateStatus.UNSUPPORTED -> Triple("不支持", colors.errorContainer, colors.onErrorContainer)
        CandidateStatus.ERROR -> Triple("解析失败", colors.errorContainer, colors.onErrorContainer)
    }
    val media = candidate.media
    Surface(
        shape = MaterialTheme.shapes.medium,
        color = colors.surfaceVariant.copy(alpha = 0.45f),
        modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 4.dp),
    ) {
        Column(Modifier.padding(start = 12.dp, end = 4.dp, top = 10.dp, bottom = 4.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Column(Modifier.weight(1f)) {
                    Text(
                        candidate.title,
                        style = MaterialTheme.typography.titleSmall,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                    Text(
                        candidate.url,
                        style = MaterialTheme.typography.bodySmall,
                        color = colors.onSurfaceVariant,
                        maxLines = 2,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
                StatusPill(statusLabel, statusContainer, statusContent)
                Spacer(Modifier.width(4.dp))
            }
            candidate.message?.let { message ->
                Spacer(Modifier.height(4.dp))
                Text(
                    message,
                    style = MaterialTheme.typography.bodySmall,
                    color = if (candidate.status == CandidateStatus.UNSUPPORTED || candidate.status == CandidateStatus.ERROR) {
                        colors.error
                    } else {
                        colors.onSurfaceVariant
                    },
                    modifier = Modifier.padding(end = 8.dp),
                )
            }
            if (media != null && candidate.status == CandidateStatus.READY) {
                Spacer(Modifier.height(4.dp))
                Text(
                    "${media.segments.size} 个分片 · ${formatDuration(media.totalDuration)}",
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
                TextButton(onClick = { SnifferCenter.refresh(candidate.url) }) { Text("刷新") }
                TextButton(onClick = { SnifferCenter.remove(candidate.url) }) { Text("移除") }
                FilledTonalButton(
                    onClick = { onDownload(candidate) },
                    enabled = candidate.isDownloadable,
                    modifier = Modifier.padding(end = 8.dp),
                ) { Text("下载") }
            }
        }
    }
}
