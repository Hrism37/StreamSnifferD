package com.streamsnifferd.app.ui

import android.Manifest
import android.app.Activity
import android.content.Context
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.Color
import android.os.Build
import android.view.View
import android.view.ViewGroup
import android.webkit.CookieManager
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebChromeClient
import android.webkit.WebChromeClient.CustomViewCallback
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.List
import androidx.compose.material.icons.filled.Search
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.NavigationRail
import androidx.compose.material3.NavigationRailItem
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.core.content.ContextCompat
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.streamsnifferd.app.browser.ClipboardMonitor
import com.streamsnifferd.app.download.DownloadCenter
import com.streamsnifferd.app.download.DownloadOptions
import com.streamsnifferd.app.hls.HlsRendition
import com.streamsnifferd.app.hls.HlsVariant
import com.streamsnifferd.app.net.CookieStore
import com.streamsnifferd.app.sniff.MediaCandidate
import com.streamsnifferd.app.sniff.SnifferCenter
import kotlinx.coroutines.launch
import java.util.Locale

private enum class MainTab(val label: String) {
    DOWNLOADS("下载"),
    BROWSER("浏览器"),
    SETTINGS("设置"),
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun StreamSnifferAppRoot() {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val candidates by SnifferCenter.candidates.collectAsStateWithLifecycle()
    val pageUrl by SnifferCenter.pageUrl.collectAsStateWithLifecycle()
    val tasks by DownloadCenter.tasks.collectAsStateWithLifecycle()
    val clipboardUrl by ClipboardMonitor.url.collectAsStateWithLifecycle()
    val snackbarHostState = remember { SnackbarHostState() }
    var tab by rememberSaveable { mutableStateOf(MainTab.DOWNLOADS) }
    var searchEngine by remember { mutableStateOf(BrowserSearchEngine.BING) }
    var showImportDialog by remember { mutableStateOf(false) }
    var variantCandidate by remember { mutableStateOf<MediaCandidate?>(null) }
    var showClearHistoryConfirm by remember { mutableStateOf(false) }

    val notificationLauncher = rememberLauncherForActivityResult(
        ActivityResultContracts.RequestPermission(),
    ) { }

    fun showMessage(message: String) {
        scope.launch {
            snackbarHostState.currentSnackbarData?.dismiss()
            snackbarHostState.showSnackbar(message)
        }
    }

    LaunchedEffect(clipboardUrl) {
        val url = clipboardUrl ?: return@LaunchedEffect
        SnifferCenter.manualImport(
            url = url,
            referer = null,
            cookie = CookieStore.cookieHeaderFor(url),
            userAgent = null,
            manualKeyText = null,
        )
        showMessage("已从剪贴板导入播放列表，正在解析。")
        ClipboardMonitor.clear()
    }

    fun requestNotificationPermission() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) !=
            PackageManager.PERMISSION_GRANTED
        ) {
            notificationLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
        }
    }

    fun enqueueDownload(
        candidate: MediaCandidate,
        variant: HlsVariant? = null,
        audio: HlsRendition? = null,
        subtitle: HlsRendition? = null,
    ) {
        requestNotificationPermission()
        val variantLabel = variant?.let { variantLabel(it) }
        val options = DownloadOptions(
            variantLabel = variantLabel,
            audioUri = audio?.uri,
            audioLabel = audio?.let { renditionLabel(it) },
            subtitleUri = subtitle?.uri,
            subtitleLabel = subtitle?.let { renditionLabel(it) },
        )
        DownloadCenter.startDownload(
            candidate = candidate,
            variantUri = variant?.uri,
            variantLabel = variantLabel,
            options = options,
        )
        showMessage("已加入下载队列，可在“下载”页查看进度。")
    }

    var canGoBack by remember { mutableStateOf(false) }
    var canGoForward by remember { mutableStateOf(false) }
    val fullscreenController = remember { FullscreenController(context as? Activity) }
    val webView = remember {
        createSnifferWebView(
            context = context,
            onNavigationState = { back, forward ->
                canGoBack = back
                canGoForward = forward
            },
            onShowFullscreen = { view, callback -> fullscreenController.show(view, callback) },
            onHideFullscreen = { fullscreenController.hide() },
            onMessage = ::showMessage,
        )
    }

    LaunchedEffect(tab, pageUrl) {
        webView.visibility = if (tab == MainTab.BROWSER && !pageUrl.isNullOrBlank()) {
            View.VISIBLE
        } else {
            View.INVISIBLE
        }
    }

    BackHandler {
        when {
            tab == MainTab.BROWSER && fullscreenController.isFullscreen -> fullscreenController.hide()
            tab == MainTab.BROWSER && webView.canGoBack() -> webView.goBack()
            tab != MainTab.DOWNLOADS -> tab = MainTab.DOWNLOADS
            else -> (context as? Activity)?.finish()
        }
    }

    val title = when (tab) {
        MainTab.DOWNLOADS -> "下载"
        MainTab.BROWSER -> "浏览器"
        MainTab.SETTINGS -> "设置"
    }

    BoxWithConstraints(Modifier.fillMaxSize()) {
        val expanded = maxWidth >= 600.dp
        Scaffold(
            modifier = Modifier.fillMaxSize(),
            topBar = {
                if (tab == MainTab.BROWSER) {
                    BrowserTopBar(
                        webView = webView,
                        pageUrl = pageUrl,
                        engine = searchEngine,
                        canGoBack = canGoBack,
                        canGoForward = canGoForward,
                        onGoBack = { webView.goBack() },
                        onGoForward = { webView.goForward() },
                        onHome = {
                            webView.stopLoading()
                            webView.loadUrl("about:blank")
                            SnifferCenter.clearPage()
                        },
                        onEngineChange = { searchEngine = it },
                        onImport = { showImportDialog = true },
                        onClearCandidates = {
                            SnifferCenter.clear()
                            showMessage("已清空嗅探结果。")
                        },
                        onMessage = ::showMessage,
                    )
                } else {
                    TopAppBar(
                        title = { Text(title) },
                        actions = {
                            if (tab == MainTab.DOWNLOADS) {
                                TextButton(onClick = { showClearHistoryConfirm = true }) {
                                    Text("清除历史")
                                }
                            }
                        },
                    )
                }
            },
            bottomBar = {
                if (!expanded) {
                    NavigationBar {
                        MainTab.entries.forEach { item ->
                            NavigationBarItem(
                                selected = tab == item,
                                onClick = { tab = item },
                                icon = { Icon(tabIcon(item), contentDescription = null) },
                                label = { Text(item.label) },
                            )
                        }
                    }
                }
            },
            snackbarHost = { SnackbarHost(snackbarHostState) },
        ) { innerPadding ->
            Row(Modifier.fillMaxSize().padding(innerPadding)) {
                if (expanded) {
                    NavigationRail {
                        MainTab.entries.forEach { item ->
                            NavigationRailItem(
                                selected = tab == item,
                                onClick = { tab = item },
                                icon = { Icon(tabIcon(item), contentDescription = null) },
                                label = { Text(item.label) },
                            )
                        }
                    }
                }
                Box(Modifier.weight(1f).fillMaxSize()) {
                    // 浏览器页始终保留在组合中，切到其他标签页时内置 WebView 不会丢登录/播放状态。
                    Box(
                        modifier = Modifier
                            .fillMaxSize()
                            .then(
                                if (tab == MainTab.BROWSER) {
                                    Modifier
                                } else {
                                    Modifier
                                        .clearAndSetSemantics { }
                                        .pointerInput(tab) {
                                            awaitPointerEventScope {
                                                while (true) {
                                                    awaitPointerEvent().changes.forEach { it.consume() }
                                                }
                                            }
                                        }
                                },
                            ),
                    ) {
                        SniffScreen(
                            webView = webView,
                            candidates = candidates,
                            pageUrl = pageUrl,
                            onDownload = { candidate ->
                                if (candidate.variants.isEmpty() &&
                                    candidate.audioRenditions.isEmpty() &&
                                    candidate.subtitleRenditions.isEmpty()
                                ) {
                                    enqueueDownload(candidate)
                                } else {
                                    variantCandidate = candidate
                                }
                            },
                        )
                    }
                    if (tab != MainTab.BROWSER) {
                        Surface(Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {
                            when (tab) {
                                MainTab.DOWNLOADS -> DownloadsScreen(
                                    tasks = tasks,
                                    onMessage = ::showMessage,
                                    onOpenBrowser = { tab = MainTab.BROWSER },
                                )

                                MainTab.SETTINGS -> SettingsScreen(onMessage = ::showMessage)
                                MainTab.BROWSER -> Unit
                            }
                        }
                    }
                }
            }
        }
    }

    if (showImportDialog) {
        ManualImportDialog(
            onDismiss = { showImportDialog = false },
            onSubmit = { url, referer, cookie, userAgent, key ->
                SnifferCenter.manualImport(url, referer, cookie, userAgent, key)
                showImportDialog = false
                showMessage("已开始解析导入的链接。")
            },
        )
    }

    if (showClearHistoryConfirm) {
        AlertDialog(
            onDismissRequest = { showClearHistoryConfirm = false },
            title = { Text("清除下载历史") },
            text = { Text("将移除已结束的任务记录并清理未完成任务的分片；已保存的视频文件不会删除。") },
            confirmButton = {
                TextButton(onClick = {
                    DownloadCenter.clearHistory()
                    showClearHistoryConfirm = false
                    showMessage("已清除下载历史记录。")
                }) { Text("清除") }
            },
            dismissButton = {
                TextButton(onClick = { showClearHistoryConfirm = false }) { Text("取消") }
            },
        )
    }

    variantCandidate?.let { candidate ->
        DownloadOptionsDialog(
            candidate = candidate,
            onDismiss = { variantCandidate = null },
            onSubmit = { variant, audio, subtitle ->
                variantCandidate = null
                enqueueDownload(candidate, variant, audio, subtitle)
            },
        )
    }
}

private fun tabIcon(tab: MainTab) = when (tab) {
    MainTab.DOWNLOADS -> Icons.Default.List
    MainTab.BROWSER -> Icons.Default.Search
    MainTab.SETTINGS -> Icons.Default.Settings
}

private fun variantLabel(variant: HlsVariant): String {
    val resolution = variant.resolution ?: "未知清晰度"
    val bandwidth = variant.bandwidth?.let { value ->
        if (value >= 1_000_000) {
            String.format(Locale.US, "%.1f Mbps", value / 1_000_000.0)
        } else {
            String.format(Locale.US, "%.0f kbps", value / 1000.0)
        }
    }
    return if (bandwidth != null) "$resolution · $bandwidth" else resolution
}

private fun renditionLabel(rendition: HlsRendition): String {
    val base = if (!rendition.language.isNullOrBlank() && rendition.language != rendition.name) {
        "${rendition.name} (${rendition.language})"
    } else {
        rendition.name
    }
    return if (rendition.isDefault) "$base · 默认" else base
}

private fun createSnifferWebView(
    context: Context,
    onNavigationState: (Boolean, Boolean) -> Unit,
    onShowFullscreen: (View, CustomViewCallback?) -> Unit,
    onHideFullscreen: () -> Unit,
    onMessage: (String) -> Unit,
): WebView =
    WebView(context).apply {
        visibility = View.INVISIBLE
        settings.javaScriptEnabled = true
        settings.domStorageEnabled = true
        settings.databaseEnabled = true
        settings.loadWithOverviewMode = true
        settings.useWideViewPort = true
        settings.setSupportZoom(true)
        settings.builtInZoomControls = true
        settings.displayZoomControls = false
        settings.mediaPlaybackRequiresUserGesture = false
        settings.mixedContentMode = WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE
        CookieManager.getInstance().setAcceptCookie(true)
        CookieManager.getInstance().setAcceptThirdPartyCookies(this, true)
        webViewClient = object : WebViewClient() {
            override fun shouldInterceptRequest(view: WebView?, request: WebResourceRequest?): WebResourceResponse? {
                request ?: return null
                val url = request.url?.toString() ?: return null
                if (!SnifferCenter.isInterestingRequest(url)) return null
                val headers: Map<String, String> = request.requestHeaders ?: emptyMap()
                SnifferCenter.onWebRequest(
                    url = url,
                    method = request.method ?: "GET",
                    requestHeaders = headers,
                    pageUrl = SnifferCenter.pageUrl.value,
                    userAgent = settings.userAgentString,
                )
                return null
            }

            override fun onRenderProcessGone(view: WebView?, detail: RenderProcessGoneDetail?): Boolean {
                // WebView 渲染进程崩溃时默认会结束 App；这里清理并重建界面，回到新标签页。
                (view?.parent as? ViewGroup)?.removeView(view)
                view?.destroy()
                SnifferCenter.clearPage()
                (context as? Activity)?.recreate()
                return true
            }

            override fun onPageStarted(view: WebView?, url: String?, favicon: Bitmap?) {
                SnifferCenter.onPageChanged(url)
                onNavigationState(view?.canGoBack() == true, view?.canGoForward() == true)
            }

            override fun onPageFinished(view: WebView?, url: String?) {
                SnifferCenter.onPageChanged(url)
                onNavigationState(view?.canGoBack() == true, view?.canGoForward() == true)
            }

            override fun onReceivedError(
                view: WebView?,
                request: WebResourceRequest?,
                error: WebResourceError?,
            ) {
                if (request?.isForMainFrame == true) {
                    onMessage("网页加载失败：${error?.description ?: "网络错误"}")
                }
            }

            override fun doUpdateVisitedHistory(view: WebView?, url: String?, isReload: Boolean) {
                SnifferCenter.onPageChanged(url)
                onNavigationState(view?.canGoBack() == true, view?.canGoForward() == true)
            }
        }
        webChromeClient = object : WebChromeClient() {
            override fun onShowCustomView(view: View?, callback: CustomViewCallback?) {
                if (view != null) onShowFullscreen(view, callback)
            }

            override fun onHideCustomView() {
                onHideFullscreen()
            }
        }
    }

/** 承载 WebChromeClient 的全屏视频视图；挂到 Activity 内容根上，退出时移除并回调 WebView。 */
private class FullscreenController(private val activity: Activity?) {
    private var container: FrameLayout? = null
    private var callback: CustomViewCallback? = null

    val isFullscreen: Boolean get() = container != null

    fun show(view: View, callback: CustomViewCallback?) {
        val target = activity ?: return
        if (container != null) {
            callback?.onCustomViewHidden()
            return
        }
        this.callback = callback
        val frame = FrameLayout(target).apply {
            setBackgroundColor(Color.BLACK)
            addView(
                view,
                FrameLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT,
                    ViewGroup.LayoutParams.MATCH_PARENT,
                ),
            )
        }
        val root = target.findViewById<ViewGroup>(android.R.id.content) ?: return
        root.addView(
            frame,
            ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT,
            ),
        )
        container = frame
    }

    fun hide() {
        val frame = container ?: return
        container = null
        (frame.parent as? ViewGroup)?.removeView(frame)
        callback?.onCustomViewHidden()
        callback = null
    }
}

@Composable
private fun ManualImportDialog(
    onDismiss: () -> Unit,
    onSubmit: (url: String, referer: String, cookie: String, userAgent: String, key: String) -> Unit,
) {
    var url by remember { mutableStateOf("") }
    var referer by remember { mutableStateOf("") }
    var cookie by remember { mutableStateOf("") }
    var userAgent by remember { mutableStateOf("") }
    var manualKey by remember { mutableStateOf("") }
    var showUrlError by remember { mutableStateOf(false) }

    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("手动导入播放列表") },
        text = {
            Column(
                modifier = Modifier.verticalScroll(rememberScrollState()),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                OutlinedTextField(
                    value = url,
                    onValueChange = {
                        url = it
                        showUrlError = false
                    },
                    label = { Text("播放列表链接（m3u8）") },
                    singleLine = true,
                    isError = showUrlError,
                    supportingText = if (showUrlError) {
                        { Text("请输入链接") }
                    } else {
                        null
                    },
                    modifier = Modifier.fillMaxWidth(),
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri, imeAction = ImeAction.Next),
                )
                OutlinedTextField(
                    value = referer,
                    onValueChange = { referer = it },
                    label = { Text("Referer（可选）") },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth(),
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri, imeAction = ImeAction.Next),
                )
                OutlinedTextField(
                    value = cookie,
                    onValueChange = { cookie = it },
                    label = { Text("Cookie（可选）") },
                    supportingText = { Text("留空则自动使用已导入的 Cookie / 内置浏览器 Cookie。") },
                    modifier = Modifier.fillMaxWidth(),
                )
                OutlinedTextField(
                    value = userAgent,
                    onValueChange = { userAgent = it },
                    label = { Text("User-Agent（可选）") },
                    modifier = Modifier.fillMaxWidth(),
                )
                OutlinedTextField(
                    value = manualKey,
                    onValueChange = { manualKey = it },
                    label = { Text("AES-128 密钥（可选）") },
                    supportingText = { Text("十六进制或 Base64；留空则自动获取密钥地址。") },
                    modifier = Modifier.fillMaxWidth(),
                )
            }
        },
        confirmButton = {
            TextButton(onClick = {
                if (url.isBlank()) {
                    showUrlError = true
                } else {
                    val trimmed = url.trim()
                    val normalized = if (trimmed.startsWith("http://") || trimmed.startsWith("https://")) {
                        trimmed
                    } else {
                        "https://$trimmed"
                    }
                    onSubmit(normalized, referer, cookie, userAgent, manualKey)
                }
            }) { Text("开始解析") }
        },
        dismissButton = { TextButton(onClick = onDismiss) { Text("取消") } },
    )
}

@Composable
private fun DownloadOptionsDialog(
    candidate: MediaCandidate,
    onDismiss: () -> Unit,
    onSubmit: (HlsVariant, HlsRendition?, HlsRendition?) -> Unit,
) {
    val variants = remember(candidate.variants) {
        candidate.variants.sortedByDescending { it.bandwidth ?: 0L }
    }
    if (variants.isEmpty()) return
    var selectedUri by remember(candidate.url) { mutableStateOf(variants.first().uri) }
    val selectedVariant = variants.firstOrNull { it.uri == selectedUri } ?: variants.first()
    val allAudio = candidate.audioRenditions.filter { it.uri != null }
    val audioChoices = allAudio.filter {
        selectedVariant.audioGroup == null || it.groupId == selectedVariant.audioGroup
    }.ifEmpty { allAudio }
    val allSubtitles = candidate.subtitleRenditions.filter { it.uri != null }
    val subtitleChoices = allSubtitles.filter {
        selectedVariant.subtitleGroup == null || it.groupId == selectedVariant.subtitleGroup
    }.ifEmpty { allSubtitles }
    var audioUri by remember(candidate.url, selectedVariant.uri) {
        mutableStateOf<String?>(audioChoices.firstOrNull { it.isDefault }?.uri ?: audioChoices.firstOrNull()?.uri)
    }
    var subtitleUri by remember(candidate.url, selectedVariant.uri) {
        mutableStateOf<String?>(null)
    }

    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("下载选项") },
        text = {
            Column(
                modifier = Modifier.verticalScroll(rememberScrollState()),
                verticalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                Text(
                    candidate.title,
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
                Text(
                    "清晰度",
                    style = MaterialTheme.typography.titleSmall,
                    color = MaterialTheme.colorScheme.primary,
                )
                variants.forEach { variant ->
                    ChoiceRow(
                        label = variantLabel(variant),
                        selected = selectedVariant.uri == variant.uri,
                        onClick = { selectedUri = variant.uri },
                    )
                }
                if (audioChoices.isNotEmpty()) {
                    Text(
                        "音轨（单独导出，不混流）",
                        style = MaterialTheme.typography.titleSmall,
                        color = MaterialTheme.colorScheme.primary,
                    )
                    ChoiceRow(
                        label = "不下载",
                        selected = audioUri == null,
                        onClick = { audioUri = null },
                    )
                    audioChoices.forEach { rendition ->
                        ChoiceRow(
                            label = "${renditionLabel(rendition)} · 单独保存",
                            selected = audioUri == rendition.uri,
                            onClick = { audioUri = rendition.uri },
                        )
                    }
                }
                if (subtitleChoices.isNotEmpty()) {
                    Text(
                        "字幕（单独导出 WebVTT）",
                        style = MaterialTheme.typography.titleSmall,
                        color = MaterialTheme.colorScheme.primary,
                    )
                    ChoiceRow(
                        label = "不下载",
                        selected = subtitleUri == null,
                        onClick = { subtitleUri = null },
                    )
                    subtitleChoices.forEach { rendition ->
                        ChoiceRow(
                            label = "${renditionLabel(rendition)} · 单独保存",
                            selected = subtitleUri == rendition.uri,
                            onClick = { subtitleUri = rendition.uri },
                        )
                    }
                }
                if (candidate.media?.endList == false) {
                    Text(
                        "直播流会持续录制，达到设置中的时长上限后自动停止并保存。",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
                if (candidate.media?.hasMap == true) {
                    Text(
                        "fMP4 会把初始化段与媒体分片按顺序合并为 .mp4。",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
                Text(
                    "选择独立音轨或字幕后会分别导出为单独文件，不会混流进视频。",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        },
        confirmButton = {
            TextButton(onClick = {
                val audio = audioChoices.firstOrNull { it.uri == audioUri }
                val subtitle = subtitleChoices.firstOrNull { it.uri == subtitleUri }
                onSubmit(selectedVariant, audio, subtitle)
            }) { Text("开始下载") }
        },
        dismissButton = { TextButton(onClick = onDismiss) { Text("取消") } },
    )
}

@Composable
private fun ChoiceRow(label: String, selected: Boolean, onClick: () -> Unit) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .heightIn(min = 48.dp)
            .selectable(selected = selected, onClick = onClick, role = Role.RadioButton),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        RadioButton(selected = selected, onClick = null)
        Text(
            label,
            style = MaterialTheme.typography.bodyMedium,
            modifier = Modifier.weight(1f).padding(end = 8.dp),
        )
    }
}
