package com.streamsnifferd.app.browser

import android.content.ClipboardManager
import android.content.Context
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow

/**
 * 前台时检查系统剪贴板：只在内容是 HLS/MPD 播放列表链接时发布，
 * 避免普通复制文本时反复弹窗。Android 10+ 只允许前台/聚焦应用读取剪贴板。
 */
object ClipboardMonitor {
    private val _url = MutableStateFlow<String?>(null)
    val url: StateFlow<String?> = _url.asStateFlow()
    private var lastHandled: String? = null

    fun check(context: Context) {
        try {
            val clipboard = context.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager ?: return
            val clip = clipboard.primaryClip ?: return
            if (clip.itemCount == 0) return
            val text = clip.getItemAt(0).coerceToText(context)?.toString()?.trim() ?: return
            if (text.length > 4096 || text == lastHandled) return
            val url = extractPlaylistUrl(text) ?: return
            lastHandled = url
            _url.value = url
        } catch (e: Exception) {
            // 剪贴板读取失败不影响主流程。
        }
    }

    fun clear() {
        _url.value = null
    }

    private fun extractPlaylistUrl(text: String): String? {
        val token = text.lineSequence().map { it.trim() }.firstOrNull { it.startsWith("http://") || it.startsWith("https://") }
            ?: return null
        val lower = token.lowercase()
        val path = lower.substringBefore('?').substringBefore('#')
        return if (path.endsWith(".m3u8") || path.endsWith(".m3u") || path.endsWith(".mpd")) token else null
    }
}
