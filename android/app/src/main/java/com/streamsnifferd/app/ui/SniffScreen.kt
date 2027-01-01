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
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import com.streamsnifferd.app.sniff.CandidateStatus
import com.streamsnifferd.app.sniff.MediaCandidate
import com.streamsnifferd.app.sniff.SnifferCenter

/**
 * 浏览器页：WebView + 嗅探结果面板。
 * 地址栏/导航位于 Scaffold 的 topBar（见 BrowserTopBar），避免被底层 WebView 覆盖；
 * 页面始终驻留在组合中，切换标签不会丢登录和播放状态。
 */
@Composable
fun SniffScreen(
    webView: WebView,
    candidates: List<MediaCandidate>,
    pageUrl: String?,
    searchEngine: BrowserSearchEngine,
    onSearchEngineChange: (BrowserSearchEngine) -> Unit,
    onDownload: (MediaCandidate) -> Unit,
    onMessage: (String) -> Unit,
) {
    var panelExpanded by rememberSaveable { mutableStateOf(true) }

    Column(Modifier.fillMaxSize()) {
        Box(Modifier.fillMaxWidth().weight(1f)) {
            AndroidView(factory = { webView }, modifier = Modifier.fillMaxSize())
            if (pageUrl.isNullOrBlank()) {
                BrowserStartPage(
                    webView = webView,
                    engine = searchEngine,
                    onEngineChange = onSearchEngineChange,
                    onMessage = onMessage,
                    modifier = Modifier.fillMaxSize(),
                )
            }
        }

        if (candidates.isNotEmpty()) {
            SniffedPanel(
                candidates = candidates,
                expanded = panelExpanded,
                onToggle = { panelExpanded = !panelExpanded },
                onDownload = onDownload,
                modifier = Modifier
                    .fillMaxWidth()
                    .heightIn(max = if (panelExpanded) 320.dp else 56.dp),
            )
        }
    }
}

@Composable
private fun SniffedPanel(
    candidates: List<MediaCandidate>,
    expanded: Boolean,
    onToggle: () -> Unit,
    onDownload: (MediaCandidate) -> Unit,
    modifier: Modifier = Modifier,
) {
    Surface(
        color = MaterialTheme.colorScheme.surface,
        tonalElevation = 2.dp,
        modifier = modifier,
    ) {
        Column {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(start = 16.dp, end = 4.dp, top = 4.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    "发现 ${candidates.size} 个媒体",
                    style = MaterialTheme.typography.titleSmall,
                    modifier = Modifier.weight(1f),
                )
                TextButton(onClick = onToggle) { Text(if (expanded) "收起" else "展开") }
                TextButton(onClick = { SnifferCenter.clear() }) { Text("清空") }
            }
            if (expanded) {
                LazyColumn(
                    modifier = Modifier.fillMaxWidth(),
                    contentPadding = androidx.compose.foundation.layout.PaddingValues(bottom = 8.dp),
                ) {
                    items(candidates, key = { it.url }) { candidate ->
                        CandidateCard(candidate = candidate, onDownload = onDownload)
                    }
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
    val info = buildString {
        if (media != null) {
            append(if (media.endList) "点播" else "直播")
            append(" · ")
            append(if (media.hasMap) "fMP4" else "TS")
            append(" · ")
            append("${media.segments.size} 个分片")
            append(" · ")
            append(formatDuration(media.totalDuration))
            append(if (media.segments.any { it.key != null }) " · AES-128" else " · 未加密")
        } else if (candidate.variants.isNotEmpty()) {
            append("${candidate.variants.size} 个清晰度")
            if (candidate.audioRenditions.isNotEmpty()) append(" · 音轨 ${candidate.audioRenditions.size}")
            if (candidate.subtitleRenditions.isNotEmpty()) append(" · 字幕 ${candidate.subtitleRenditions.size}")
        }
    }
    Surface(
        shape = MaterialTheme.shapes.medium,
        color = colors.surfaceVariant.copy(alpha = 0.45f),
        modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 4.dp),
    ) {
        Column(Modifier.padding(start = 12.dp, end = 4.dp, top = 10.dp, bottom = 4.dp)) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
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
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
                StatusPill(statusLabel, statusContainer, statusContent)
                Spacer(Modifier.width(4.dp))
            }
            if (info.isNotEmpty()) {
                Spacer(Modifier.height(4.dp))
                Text(
                    info,
                    style = MaterialTheme.typography.bodySmall,
                    color = colors.onSurfaceVariant,
                    modifier = Modifier.padding(end = 8.dp),
                )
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
