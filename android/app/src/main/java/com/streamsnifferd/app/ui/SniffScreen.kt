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
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.ArrowBack
import androidx.compose.material.icons.filled.ArrowForward
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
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
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import com.streamsnifferd.app.browser.BrowserLauncher
import com.streamsnifferd.app.sniff.CandidateStatus
import com.streamsnifferd.app.sniff.MediaCandidate
import com.streamsnifferd.app.sniff.SnifferCenter

/** 浏览器页：地址栏 + 内置 WebView + 嗅探结果面板（一直驻留在组合中，切换标签不丢登录和播放状态）。 */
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
    val context = LocalContext.current
    var address by remember { mutableStateOf(pageUrl.orEmpty()) }
    var externalMenuOpen by remember { mutableStateOf(false) }
    var panelExpanded by rememberSaveable { mutableStateOf(true) }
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
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 12.dp, vertical = 8.dp),
            verticalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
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
                FilledTonalButton(onClick = { openAddress() }, enabled = enabled) {
                    Text("打开")
                }
            }
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                IconButton(onClick = onGoBack, enabled = enabled && canGoBack) {
                    Icon(Icons.Default.ArrowBack, contentDescription = "后退")
                }
                IconButton(onClick = onGoForward, enabled = enabled && canGoForward) {
                    Icon(Icons.Default.ArrowForward, contentDescription = "前进")
                }
                IconButton(onClick = { webView.reload() }, enabled = enabled) {
                    Icon(Icons.Default.Refresh, contentDescription = "刷新网页")
                }
                Spacer(Modifier.weight(1f))
                Box {
                    TextButton(onClick = { externalMenuOpen = true }, enabled = enabled) {
                        Text("外部浏览器")
                    }
                    DropdownMenu(
                        expanded = externalMenuOpen,
                        onDismissRequest = { externalMenuOpen = false },
                    ) {
                        val browsers = BrowserLauncher.installedBrowsers(context)
                        if (browsers.isEmpty()) {
                            DropdownMenuItem(
                                text = { Text("未安装 Chrome / Edge / Yandex") },
                                onClick = {},
                                enabled = false,
                            )
                        } else {
                            browsers.forEach { browser ->
                                DropdownMenuItem(
                                    text = { Text(browser.label) },
                                    onClick = {
                                        externalMenuOpen = false
                                        val target = pageUrl?.takeIf { it.isNotBlank() }
                                            ?: address.trim().takeIf {
                                                it.startsWith("http://") || it.startsWith("https://")
                                            }
                                        if (target == null) {
                                            onMessage("请先打开一个网页")
                                        } else if (BrowserLauncher.open(context, browser, target)) {
                                            onMessage("已在 ${browser.label} 打开")
                                        } else {
                                            onMessage("无法打开 ${browser.label}")
                                        }
                                    },
                                )
                            }
                        }
                    }
                }
            }
            Text(
                "外部浏览器不会共享 App 内登录会话；可复制播放列表链接后用剪贴板导入或“手动导入”。",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }

        Box(Modifier.fillMaxWidth().weight(1f)) {
            AndroidView(factory = { webView }, modifier = Modifier.fillMaxSize())
            if (pageUrl.isNullOrBlank()) {
                Surface(Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.surface) {
                    Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                        EmptyState(
                            title = "在浏览器里打开视频页面",
                            message = "登录并开始播放后，m3u8 播放列表会出现在下方；点“下载”即可保存。也可以手动导入链接，或复制播放列表链接后回到 App 自动识别。",
                            modifier = Modifier.widthIn(max = 420.dp),
                        )
                    }
                }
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
