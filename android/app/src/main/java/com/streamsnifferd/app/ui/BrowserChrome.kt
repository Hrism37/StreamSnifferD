package com.streamsnifferd.app.ui

import android.webkit.WebView
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.ArrowBack
import androidx.compose.material.icons.filled.ArrowForward
import androidx.compose.material.icons.filled.MoreVert
import androidx.compose.material.icons.filled.Search
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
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
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.streamsnifferd.app.browser.BrowserLauncher

/**
 * 浏览器页顶部工具条：放在 Scaffold 的 topBar 中，由 Compose 最后绘制，
 * 不会再被 AndroidView 里的 WebView 覆盖。
 */
@Composable
fun BrowserTopBar(
    webView: WebView,
    pageUrl: String?,
    engine: BrowserSearchEngine,
    canGoBack: Boolean,
    canGoForward: Boolean,
    onGoBack: () -> Unit,
    onGoForward: () -> Unit,
    onHome: () -> Unit,
    onImport: () -> Unit,
    onClearCandidates: () -> Unit,
    onMessage: (String) -> Unit,
) {
    val context = LocalContext.current
    val focusManager = LocalFocusManager.current
    var address by rememberSaveable { mutableStateOf("") }
    var menuOpen by remember { mutableStateOf(false) }

    LaunchedEffect(pageUrl) {
        address = pageUrl.orEmpty()
    }

    fun openAddress() {
        val url = resolveBrowserInput(address, engine)
        if (url == null) {
            onMessage("请输入网址或搜索内容")
            return
        }
        address = url
        focusManager.clearFocus()
        webView.loadUrl(url)
    }

    fun externalTarget(): String? =
        pageUrl?.takeIf { it.isNotBlank() }
            ?: address.trim().takeIf {
                it.startsWith("http://", ignoreCase = true) || it.startsWith("https://", ignoreCase = true)
            }

    Surface(
        modifier = Modifier.fillMaxWidth(),
        color = MaterialTheme.colorScheme.surface,
        tonalElevation = 3.dp,
        shadowElevation = 2.dp,
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .statusBarsPadding()
                .padding(start = 4.dp, end = 4.dp, top = 4.dp, bottom = 4.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(2.dp),
        ) {
            IconButton(onClick = onGoBack, enabled = canGoBack) {
                Icon(Icons.Default.ArrowBack, contentDescription = "后退")
            }
            IconButton(onClick = onGoForward, enabled = canGoForward) {
                Icon(Icons.Default.ArrowForward, contentDescription = "前进")
            }
            OutlinedTextField(
                value = address,
                onValueChange = { address = it },
                modifier = Modifier.weight(1f),
                placeholder = {
                    Text(
                        text = "搜索或输入网址",
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                },
                singleLine = true,
                textStyle = MaterialTheme.typography.bodyMedium,
                keyboardOptions = KeyboardOptions(
                    keyboardType = KeyboardType.Uri,
                    imeAction = ImeAction.Go,
                ),
                keyboardActions = KeyboardActions(onGo = { openAddress() }),
            )
            FilledTonalButton(
                onClick = { openAddress() },
                contentPadding = PaddingValues(horizontal = 10.dp, vertical = 0.dp),
                modifier = Modifier.height(48.dp),
            ) {
                Text("前往", maxLines = 1)
            }
            Box {
                IconButton(onClick = { menuOpen = true }) {
                    Icon(Icons.Default.MoreVert, contentDescription = "浏览器菜单")
                }
                DropdownMenu(
                    expanded = menuOpen,
                    onDismissRequest = { menuOpen = false },
                ) {
                    DropdownMenuItem(
                        text = { Text("刷新") },
                        enabled = !pageUrl.isNullOrBlank(),
                        onClick = {
                            menuOpen = false
                            webView.reload()
                        },
                    )
                    DropdownMenuItem(
                        text = { Text("回到首页") },
                        onClick = {
                            menuOpen = false
                            onHome()
                        },
                    )
                    DropdownMenuItem(
                        text = { Text("手动导入播放列表") },
                        onClick = {
                            menuOpen = false
                            onImport()
                        },
                    )
                    DropdownMenuItem(
                        text = { Text("清空嗅探结果") },
                        onClick = {
                            menuOpen = false
                            onClearCandidates()
                        },
                    )
                    val target = externalTarget()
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
                                text = { Text("在 ${browser.label} 打开") },
                                enabled = target != null,
                                onClick = {
                                    menuOpen = false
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
    }
}

/**
 * 内置浏览器启动页：只在 pageUrl 为空时显示，盖在 WebView 之上（Compose 在 AndroidView 之后绘制）。
 */
@Composable
fun BrowserStartPage(
    webView: WebView,
    engine: BrowserSearchEngine,
    onEngineChange: (BrowserSearchEngine) -> Unit,
    onMessage: (String) -> Unit,
    modifier: Modifier = Modifier,
) {
    val focusManager = LocalFocusManager.current
    var query by rememberSaveable { mutableStateOf("") }

    fun submit() {
        val url = resolveBrowserInput(query, engine)
        if (url == null) {
            onMessage("请输入网址或搜索内容")
            return
        }
        focusManager.clearFocus()
        query = ""
        webView.loadUrl(url)
    }

    Surface(modifier = modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {
        Box(Modifier.fillMaxSize(), contentAlignment = Alignment.TopCenter) {
            Column(
                modifier = Modifier
                    .widthIn(max = 680.dp)
                    .fillMaxWidth()
                    .verticalScroll(rememberScrollState())
                    .padding(horizontal = 20.dp, vertical = 24.dp),
                verticalArrangement = Arrangement.spacedBy(16.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                Spacer(Modifier.height(8.dp))
                Text(
                    text = "内置浏览器",
                    style = MaterialTheme.typography.headlineMedium,
                    color = MaterialTheme.colorScheme.onBackground,
                )
                Text(
                    text = "输入网址或搜索内容，打开视频页面并开始播放后即可嗅探 m3u8。",
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    textAlign = TextAlign.Center,
                )
                OutlinedTextField(
                    value = query,
                    onValueChange = { query = it },
                    modifier = Modifier.fillMaxWidth(),
                    placeholder = { Text("搜索或输入网址") },
                    singleLine = true,
                    leadingIcon = { Icon(Icons.Default.Search, contentDescription = null) },
                    trailingIcon = {
                        IconButton(onClick = { submit() }) {
                            Icon(Icons.Default.ArrowForward, contentDescription = "打开")
                        }
                    },
                    keyboardOptions = KeyboardOptions(
                        keyboardType = KeyboardType.Uri,
                        imeAction = ImeAction.Go,
                    ),
                    keyboardActions = KeyboardActions(onGo = { submit() }),
                )
                Column(
                    modifier = Modifier.fillMaxWidth(),
                    verticalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    Text("默认搜索引擎", style = MaterialTheme.typography.labelLarge)
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        BrowserSearchEngine.entries.forEach { candidate ->
                            val selected = candidate == engine
                            val padding = PaddingValues(horizontal = 8.dp, vertical = 0.dp)
                            if (selected) {
                                FilledTonalButton(
                                    onClick = { onEngineChange(candidate) },
                                    modifier = Modifier.weight(1f).height(48.dp),
                                    contentPadding = padding,
                                ) { Text(candidate.label, maxLines = 1, overflow = TextOverflow.Ellipsis) }
                            } else {
                                OutlinedButton(
                                    onClick = { onEngineChange(candidate) },
                                    modifier = Modifier.weight(1f).height(48.dp),
                                    contentPadding = padding,
                                ) { Text(candidate.label, maxLines = 1, overflow = TextOverflow.Ellipsis) }
                            }
                        }
                    }
                }
                Text(
                    text = "常用网站",
                    style = MaterialTheme.typography.titleSmall,
                    modifier = Modifier.fillMaxWidth(),
                )
                BrowserQuickLinks.chunked(2).forEach { rowLinks ->
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        rowLinks.forEach { link ->
                            FilledTonalButton(
                                onClick = { webView.loadUrl(link.url) },
                                modifier = Modifier.weight(1f).height(48.dp),
                                contentPadding = PaddingValues(horizontal = 12.dp, vertical = 0.dp),
                            ) {
                                Text(link.label, maxLines = 1, overflow = TextOverflow.Ellipsis)
                            }
                        }
                        if (rowLinks.size == 1) {
                            Spacer(Modifier.weight(1f))
                        }
                    }
                }
                Text(
                    text = "提示：部分视频需要登录或会员才能播放。App 内外部浏览器的登录状态不共享。",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        }
    }
}
