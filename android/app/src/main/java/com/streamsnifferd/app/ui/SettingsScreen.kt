package com.streamsnifferd.app.ui

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.webkit.CookieManager
import android.webkit.WebStorage
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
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
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Slider
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import com.streamsnifferd.app.BuildConfig
import com.streamsnifferd.app.download.DownloadCenter
import com.streamsnifferd.app.net.CookieStore
import com.streamsnifferd.app.sniff.SnifferCenter
import kotlin.math.roundToInt

@Composable
fun SettingsScreen(onMessage: (String) -> Unit) {
    val context = LocalContext.current
    var concurrency by remember { mutableFloatStateOf(DownloadCenter.concurrency.toFloat()) }
    var concurrencyCommitted by remember { mutableIntStateOf(DownloadCenter.concurrency) }
    var retries by remember { mutableFloatStateOf(DownloadCenter.retries.toFloat()) }
    var retriesCommitted by remember { mutableIntStateOf(DownloadCenter.retries) }
    var timeout by remember { mutableFloatStateOf(DownloadCenter.timeoutSeconds.toFloat()) }
    var timeoutCommitted by remember { mutableIntStateOf(DownloadCenter.timeoutSeconds) }
    var liveMax by remember { mutableIntStateOf(DownloadCenter.liveMaxDurationSec) }
    var customLive by remember { mutableStateOf(DownloadCenter.liveMaxDurationSec.toString()) }
    var customLiveError by remember { mutableStateOf(false) }
    var cookieCount by remember { mutableIntStateOf(CookieStore.count()) }
    var showCookieImport by remember { mutableStateOf(false) }

    fun copyToClipboard(label: String, text: String) {
        try {
            val manager = context.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager
            if (manager == null) {
                onMessage("剪贴板不可用。")
                return
            }
            manager.setPrimaryClip(ClipData.newPlainText(label, text))
            onMessage("$label 已复制到剪贴板，请注意保管。")
        } catch (e: Exception) {
            onMessage("复制失败：${e.message ?: "未知错误"}")
        }
    }

    val openCookieFile = rememberLauncherForActivityResult(
        ActivityResultContracts.OpenDocument(),
    ) { uri ->
        if (uri != null) {
            runCatching {
                context.contentResolver.openInputStream(uri)?.bufferedReader(Charsets.UTF_8)?.use { it.readText() }
                    ?: throw IllegalStateException("无法读取文件")
            }.onSuccess { text ->
                try {
                    val result = CookieStore.importText(text)
                    cookieCount = CookieStore.count()
                    onMessage("已导入 ${result.imported} 条 Cookie（跳过 ${result.skipped} 条，${result.format}）。")
                } catch (e: Exception) {
                    onMessage(e.message ?: "Cookie 导入失败。")
                }
            }.onFailure {
                onMessage("读取文件失败：${it.message ?: "未知错误"}")
            }
        }
    }

    BoxWithConstraints(Modifier.fillMaxSize()) {
        val horizontalPadding = if (maxWidth >= 600.dp) 24.dp else 16.dp
        Box(Modifier.fillMaxSize(), contentAlignment = Alignment.TopCenter) {
            Column(
                modifier = Modifier
                    .widthIn(max = 720.dp)
                    .fillMaxSize()
                    .verticalScroll(rememberScrollState())
                    .padding(horizontal = horizontalPadding, vertical = 16.dp),
                verticalArrangement = Arrangement.spacedBy(24.dp),
            ) {
                SettingsBlock(title = "下载") {
                    SliderSetting(
                        title = "并发分片数",
                        valueText = "$concurrencyCommitted",
                        description = "1–32，默认 8。同时下载的分片越多越快，也越容易触发站点限流；对新开始或继续的任务生效。",
                        value = concurrency,
                        range = 1f..32f,
                        steps = 30,
                        onValueChange = { concurrency = it },
                        onFinished = {
                            val value = concurrency.roundToInt().coerceIn(1, 32)
                            concurrency = value.toFloat()
                            concurrencyCommitted = value
                            DownloadCenter.concurrency = value
                        },
                    )
                    SliderSetting(
                        title = "失败重试次数",
                        valueText = "$retriesCommitted",
                        description = "0–20，默认 5。单个分片、密钥或初始化段请求失败后最多重试次数；对下次请求生效。",
                        value = retries,
                        range = 0f..20f,
                        steps = 19,
                        onValueChange = { retries = it },
                        onFinished = {
                            val value = retries.roundToInt().coerceIn(0, 20)
                            retries = value.toFloat()
                            retriesCommitted = value
                            DownloadCenter.retries = value
                        },
                    )
                    SliderSetting(
                        title = "网络超时",
                        valueText = "${timeoutCommitted} 秒",
                        description = "5–120 秒，默认 30 秒。用于连接、读取和写入超时；对下次请求生效。",
                        value = timeout,
                        range = 5f..120f,
                        steps = 22,
                        onValueChange = { timeout = it },
                        onFinished = {
                            val value = ((timeout / 5f).roundToInt() * 5).coerceIn(5, 120)
                            timeout = value.toFloat()
                            timeoutCommitted = value
                            DownloadCenter.timeoutSeconds = value
                        },
                    )
                    Text("直播最长录制时长", style = MaterialTheme.typography.titleSmall)
                    Row(
                        modifier = Modifier.horizontalScroll(rememberScrollState()),
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        listOf(300 to "5 分钟", 600 to "10 分钟", 1800 to "30 分钟", 3600 to "1 小时").forEach { (seconds, label) ->
                            if (liveMax == seconds) {
                                FilledTonalButton(onClick = {}) { Text(label) }
                            } else {
                                OutlinedButton(onClick = {
                                    DownloadCenter.liveMaxDurationSec = seconds
                                    liveMax = seconds
                                    customLive = seconds.toString()
                                    customLiveError = false
                                    onMessage("直播最长录制已设为 $label。")
                                }) { Text(label) }
                            }
                        }
                    }
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        OutlinedTextField(
                            value = customLive,
                            onValueChange = { value ->
                                customLive = value.filter { it.isDigit() }.take(6)
                                customLiveError = false
                            },
                            label = { Text("自定义秒数（1–86400）") },
                            singleLine = true,
                            isError = customLiveError,
                            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                            modifier = Modifier.weight(1f),
                        )
                        FilledTonalButton(onClick = {
                            val value = customLive.toIntOrNull()
                            if (value != null && value in 1..86_400) {
                                DownloadCenter.liveMaxDurationSec = value
                                liveMax = value
                                customLiveError = false
                                onMessage("直播最长录制已设为 $value 秒。")
                            } else {
                                customLiveError = true
                            }
                        }) { Text("应用") }
                    }
                    if (customLiveError) {
                        Text(
                            "请输入 1–86400 的整数秒。",
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.error,
                        )
                    }
                    Text(
                        "直播流会持续录制新分片，达到上限、遇到 ENDLIST 或长时间没有新分片时停止并保存已录内容。",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }

                SettingsBlock(title = "Cookie 与登录") {
                    Text(
                        "已保存 $cookieCount 条 Cookie。导入的 Cookie 只保存在本机应用私有目录，不写入日志；包含登录凭据，请勿分享导出内容。",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                    OutlinedButton(
                        onClick = { showCookieImport = true },
                        modifier = Modifier.fillMaxWidth(),
                    ) { Text("导入 Cookie 文本") }
                    OutlinedButton(
                        onClick = { openCookieFile.launch(arrayOf("*/*")) },
                        modifier = Modifier.fillMaxWidth(),
                    ) { Text("从文件导入（JSON / Netscape）") }
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        OutlinedButton(
                            onClick = {
                                if (cookieCount == 0) {
                                    onMessage("没有可导出的 Cookie。")
                                } else {
                                    copyToClipboard("Cookie JSON", CookieStore.exportJson())
                                }
                            },
                            modifier = Modifier.weight(1f),
                        ) { Text("导出 JSON") }
                        OutlinedButton(
                            onClick = {
                                if (cookieCount == 0) {
                                    onMessage("没有可导出的 Cookie。")
                                } else {
                                    copyToClipboard("Cookie Netscape", CookieStore.exportNetscape())
                                }
                            },
                            modifier = Modifier.weight(1f),
                        ) { Text("导出 Netscape") }
                    }
                    OutlinedButton(
                        onClick = {
                            CookieStore.clear()
                            cookieCount = 0
                            onMessage("已清除导入的 Cookie。")
                        },
                        modifier = Modifier.fillMaxWidth(),
                    ) { Text("清除已导入的 Cookie") }
                }

                SettingsBlock(title = "嗅探与隐私") {
                    Text(
                        "嗅探结果只在本次运行中保留；登录 Cookie 保存在应用内置浏览器中，可随时清除。手动导入/导出的 Cookie 也会一并清除。",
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
                                CookieStore.clear()
                            } catch (e: Exception) {
                                onMessage("清除网页登录数据失败：${e.message ?: "未知错误"}")
                                return@OutlinedButton
                            }
                            cookieCount = 0
                            onMessage("已清除网页登录数据。")
                        },
                        modifier = Modifier.fillMaxWidth(),
                    ) { Text("清除网页登录数据（Cookie）") }
                }

                SettingsBlock(title = "历史记录") {
                    Text(
                        "已保存的视频文件不会删除；这里只清理下载任务列表和未完成的任务分片。",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                    OutlinedButton(
                        onClick = {
                            DownloadCenter.clearHistory()
                            onMessage("已清除下载历史。")
                        },
                        modifier = Modifier.fillMaxWidth(),
                    ) { Text("清除下载历史") }
                }

                SettingsBlock(title = "关于") {
                    Text(
                        "StreamSnifferD ${BuildConfig.VERSION_NAME}",
                        style = MaterialTheme.typography.titleSmall,
                    )
                    Text(
                        "仅下载你有权保存的内容；不实现、不绕过任何 DRM。\n" +
                            "支持：HLS 点播/直播（有录制时长上限）、AES-128、fMP4（EXT-X-MAP）、独立音轨与字幕（单独导出，不混流）、Cookie 导入/导出。\n" +
                            "不支持：DASH（MPD）、SAMPLE-AES/Widevine/FairPlay/PlayReady 等 DRM、把独立音轨混流进视频。\n" +
                            "MIT License",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            }
        }
    }

    if (showCookieImport) {
        CookieImportDialog(
            onDismiss = { showCookieImport = false },
            onSubmit = { text ->
                try {
                    val result = CookieStore.importText(text)
                    cookieCount = CookieStore.count()
                    onMessage("已导入 ${result.imported} 条 Cookie（跳过 ${result.skipped} 条，${result.format}）。")
                    showCookieImport = false
                } catch (e: Exception) {
                    onMessage(e.message ?: "Cookie 导入失败。")
                }
            },
        )
    }
}

@Composable
private fun SettingsBlock(title: String, content: @Composable () -> Unit) {
    Column {
        SectionTitle(title)
        Spacer(Modifier.height(8.dp))
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) { content() }
    }
}

@Composable
private fun SliderSetting(
    title: String,
    valueText: String,
    description: String,
    value: Float,
    range: ClosedFloatingPointRange<Float>,
    steps: Int,
    onValueChange: (Float) -> Unit,
    onFinished: () -> Unit,
) {
    Column {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(title, style = MaterialTheme.typography.titleSmall)
            Text(
                valueText,
                style = MaterialTheme.typography.titleSmall,
                color = MaterialTheme.colorScheme.primary,
            )
        }
        Slider(
            value = value,
            onValueChange = onValueChange,
            valueRange = range,
            steps = steps,
            onValueChangeFinished = onFinished,
        )
        Text(
            description,
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
    }
}

@Composable
private fun CookieImportDialog(
    onDismiss: () -> Unit,
    onSubmit: (String) -> Unit,
) {
    var text by remember { mutableStateOf("") }
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("导入 Cookie") },
        text = {
            Column(
                modifier = Modifier.verticalScroll(rememberScrollState()),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Text(
                    "粘贴 Netscape cookie.txt（制表符分隔 7 列）或浏览器扩展导出的 JSON 数组。",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                OutlinedTextField(
                    value = text,
                    onValueChange = { text = it },
                    label = { Text("Cookie 文本") },
                    minLines = 6,
                    maxLines = 10,
                    modifier = Modifier.fillMaxWidth(),
                )
                Text(
                    "Cookie 会保存在本机私有目录，并同步到内置浏览器用于下载请求；不会写入日志。",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        },
        confirmButton = {
            TextButton(
                onClick = { onSubmit(text) },
                enabled = text.isNotBlank(),
            ) { Text("导入") }
        },
        dismissButton = { TextButton(onClick = onDismiss) { Text("取消") } },
    )
}
