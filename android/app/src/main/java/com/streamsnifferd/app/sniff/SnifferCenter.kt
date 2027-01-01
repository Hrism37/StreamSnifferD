package com.streamsnifferd.app.sniff

import android.webkit.CookieManager
import com.streamsnifferd.app.common.AppException
import com.streamsnifferd.app.hls.HlsParser
import com.streamsnifferd.app.hls.HlsRendition
import com.streamsnifferd.app.hls.HlsVariant
import com.streamsnifferd.app.hls.MediaPlaylist
import com.streamsnifferd.app.hls.ParsedPlaylist
import com.streamsnifferd.app.net.Http
import com.streamsnifferd.app.net.CookieStore
import com.streamsnifferd.app.net.SessionHeaders
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import java.net.URL

enum class CandidateKind { HLS, DASH, DRM }

enum class CandidateStatus { PARSING, READY, MASTER, UNSUPPORTED, ERROR }

enum class CandidateSource { WEBVIEW, MANUAL }

data class MediaCandidate(
    val id: String,
    val url: String,
    val kind: CandidateKind,
    val title: String,
    val discoveredAt: Long,
    val headers: SessionHeaders,
    val status: CandidateStatus,
    val variants: List<HlsVariant> = emptyList(),
    val audioRenditions: List<HlsRendition> = emptyList(),
    val subtitleRenditions: List<HlsRendition> = emptyList(),
    val media: MediaPlaylist? = null,
    val message: String? = null,
    val manualKeyText: String? = null,
    val source: CandidateSource = CandidateSource.WEBVIEW,
) {
    val isDownloadable: Boolean get() = status == CandidateStatus.READY || status == CandidateStatus.MASTER
    val isLive: Boolean get() = media?.endList == false
}

/**
 * 嗅探中心：WebView 拦截到的 m3u8/mpd/许可地址 + 手动导入的链接，
 * 解析成候选媒体供下载页使用。状态全部通过 StateFlow 暴露给 Compose。
 */
object SnifferCenter {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val _candidates = MutableStateFlow<List<MediaCandidate>>(emptyList())
    val candidates: StateFlow<List<MediaCandidate>> = _candidates.asStateFlow()
    private val _pageUrl = MutableStateFlow<String?>(null)
    val pageUrl: StateFlow<String?> = _pageUrl.asStateFlow()
    private val jobs = HashMap<String, Job>()
    private val jobsLock = Any()

    fun onPageChanged(url: String?) {
        if (url.isNullOrBlank() || url == "about:blank") {
            _pageUrl.value = null
            return
        }
        _pageUrl.value = url
        val cookie = runCatching { CookieManager.getInstance().getCookie(url) }.getOrNull()
        CookieStore.recordHeader(url, cookie)
    }

    /** 回到浏览器启动页时清空当前页面地址。 */
    fun clearPage() {
        _pageUrl.value = null
    }

    /** WebView 的 shouldInterceptRequest 回调可能在线程池线程，这里只入队和更新 StateFlow。 */
    fun onWebRequest(
        url: String,
        method: String,
        requestHeaders: Map<String, String>,
        pageUrl: String?,
        userAgent: String?,
    ) {
        if (!method.equals("GET", ignoreCase = true)) return
        // 普通网页资源直接放过：不要在 WebView 的请求线程里做 Cookie/落盘等耗时操作。
        if (!isInterestingRequest(url)) return
        fun header(name: String): String? =
            requestHeaders.entries.firstOrNull { it.key.equals(name, ignoreCase = true) }?.value
        val cookie = header("cookie")?.takeIf { it.isNotBlank() }
            ?: CookieStore.storedCookieHeaderFor(url)
        CookieStore.recordHeader(url, cookie)
        val headers = SessionHeaders(
            userAgent = userAgent?.takeIf { it.isNotBlank() } ?: header("user-agent"),
            referer = header("referer")?.takeIf { it.isNotBlank() } ?: pageUrl,
            cookie = cookie?.takeIf { it.isNotBlank() },
            origin = header("origin")?.takeIf { it.isNotBlank() },
        )
        when {
            isPlaylistUrl(url) -> {
                if (_candidates.value.any { it.url == url && it.status != CandidateStatus.ERROR }) return
                insertCandidate(url, headers, manualKeyText = null, source = CandidateSource.WEBVIEW)
            }

            isDashUrl(url) -> insertUnsupported(
                url, CandidateKind.DASH,
                "DASH（MPD）播放列表暂不支持下载，请改用同一站点的 HLS 源。", headers,
            )

            isLicenseUrl(url) -> insertUnsupported(
                url, CandidateKind.DRM,
                "检测到 DRM 许可地址，本工具不下载受 DRM 保护的内容。", headers,
            )
        }
    }

    fun manualImport(
        url: String,
        referer: String?,
        cookie: String?,
        userAgent: String?,
        manualKeyText: String?,
    ) {
        val headers = SessionHeaders(
            userAgent = userAgent?.takeIf { it.isNotBlank() } ?: DEFAULT_USER_AGENT,
            referer = referer?.trim()?.takeIf { it.isNotBlank() },
            cookie = cookie?.trim()?.takeIf { it.isNotBlank() } ?: CookieStore.storedCookieHeaderFor(url),
            origin = null,
        )
        insertCandidate(url, headers, manualKeyText?.trim()?.takeIf { it.isNotBlank() }, CandidateSource.MANUAL)
    }

    fun refresh(url: String) {
        val candidate = _candidates.value.firstOrNull { it.url == url } ?: return
        if (candidate.kind != CandidateKind.HLS) return
        synchronized(jobsLock) { jobs[url]?.cancel() }
        val job = scope.launch {
            try {
                val fetched = Http.getText(candidate.url, candidate.headers)
                when (val parsed = HlsParser.parse(fetched.text, fetched.finalUrl)) {
                    is ParsedPlaylist.Master -> {
                        val master = parsed.master
                        val status = when {
                            master.hasDrm -> CandidateStatus.UNSUPPORTED
                            master.variants.isEmpty() -> CandidateStatus.ERROR
                            else -> CandidateStatus.MASTER
                        }
                        val message = when {
                            master.hasDrm -> master.drmMessage ?: "检测到 DRM，本工具不下载受 DRM 保护的内容。"
                            master.variants.isEmpty() -> "主播放列表里没有可用的清晰度。"
                            else -> null
                        }
                        updateCandidate(url) {
                            it.copy(
                                status = status,
                                variants = master.variants,
                                audioRenditions = master.audioRenditions,
                                subtitleRenditions = master.subtitleRenditions,
                                message = message,
                                media = null,
                            )
                        }
                    }

                    is ParsedPlaylist.Media -> {
                        val media = parsed.media
                        val (status, message) = analyzeMedia(media)
                        updateCandidate(url) {
                            it.copy(
                                status = status,
                                media = media,
                                message = message,
                                variants = emptyList(),
                                audioRenditions = emptyList(),
                                subtitleRenditions = emptyList(),
                            )
                        }
                    }
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                val message = (e as? AppException)?.message ?: "解析播放列表失败：${e.message ?: "未知错误"}"
                updateCandidate(url) { it.copy(status = CandidateStatus.ERROR, message = message) }
            }
        }
        synchronized(jobsLock) { jobs[url] = job }
    }

    fun remove(url: String) {
        synchronized(jobsLock) {
            jobs.remove(url)?.cancel()
        }
        _candidates.update { list -> list.filterNot { it.url == url } }
    }

    fun clear() {
        synchronized(jobsLock) {
            jobs.values.forEach { it.cancel() }
            jobs.clear()
        }
        _candidates.value = emptyList()
    }

    private fun analyzeMedia(media: MediaPlaylist): Pair<CandidateStatus, String?> = when {
        media.hasDrm -> CandidateStatus.UNSUPPORTED to
            (media.drmMessage ?: "检测到 DRM，本工具不下载受 DRM 保护的内容。")

        media.segments.isEmpty() -> CandidateStatus.ERROR to "播放列表里没有分片。"
        !media.endList -> CandidateStatus.READY to "直播流：下载时会持续录制，可在设置里调整录制时长上限。"
        media.hasMap -> CandidateStatus.READY to "fMP4（EXT-X-MAP）流，初始化段会与媒体分片合并保存。"
        else -> CandidateStatus.READY to null
    }

    private fun insertCandidate(
        url: String,
        headers: SessionHeaders,
        manualKeyText: String?,
        source: CandidateSource,
    ) {
        val now = System.currentTimeMillis()
        _candidates.update { list ->
            val existing = list.firstOrNull { it.url == url }
            val base = MediaCandidate(
                id = url,
                url = url,
                kind = CandidateKind.HLS,
                title = titleFor(url),
                discoveredAt = existing?.discoveredAt ?: now,
                headers = headers,
                status = CandidateStatus.PARSING,
                manualKeyText = manualKeyText ?: existing?.manualKeyText,
                source = source,
            )
            if (existing == null) listOf(base) + list
            else list.map { if (it.url == url) base else it }
        }
        refresh(url)
    }

    private fun insertUnsupported(url: String, kind: CandidateKind, message: String, headers: SessionHeaders) {
        if (_candidates.value.any { it.url == url }) return
        val candidate = MediaCandidate(
            id = url,
            url = url,
            kind = kind,
            title = titleFor(url),
            discoveredAt = System.currentTimeMillis(),
            headers = headers,
            status = CandidateStatus.UNSUPPORTED,
            message = message,
        )
        _candidates.update { listOf(candidate) + it }
    }

    private fun updateCandidate(url: String, transform: (MediaCandidate) -> MediaCandidate) {
        _candidates.update { list -> list.map { if (it.url == url) transform(it) else it } }
    }

    private fun isPlaylistUrl(url: String): Boolean {
        val path = url.substringBefore('?').substringBefore('#').lowercase()
        return path.endsWith(".m3u8") || path.endsWith(".m3u")
    }

    private fun isDashUrl(url: String): Boolean {
        val path = url.substringBefore('?').substringBefore('#').lowercase()
        return path.endsWith(".mpd")
    }

    private fun isLicenseUrl(url: String): Boolean {
        val lower = url.lowercase()
        return lower.contains("license") || lower.contains("widevine") ||
            lower.contains("playready") || lower.contains("fairplay")
    }

    fun isInterestingRequest(url: String): Boolean =
        isPlaylistUrl(url) || isDashUrl(url) || isLicenseUrl(url)

    private fun titleFor(url: String): String {
        val path = url.substringBefore('?').substringBefore('#')
        val file = path.substringAfterLast('/').ifBlank { "播放列表" }
        val host = try {
            URL(url).host ?: ""
        } catch (e: Exception) {
            ""
        }
        return if (host.isNotBlank()) "$host · $file" else file
    }

    const val DEFAULT_USER_AGENT =
        "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36 StreamSnifferD/0.1"
}
