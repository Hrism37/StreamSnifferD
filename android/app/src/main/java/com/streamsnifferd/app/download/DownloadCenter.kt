package com.streamsnifferd.app.download

import android.content.ContentResolver
import android.content.ContentValues
import android.content.Context
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import android.util.Log
import com.streamsnifferd.app.common.AppException
import com.streamsnifferd.app.hls.ByteRange
import com.streamsnifferd.app.hls.HlsMap
import com.streamsnifferd.app.hls.HlsParser
import com.streamsnifferd.app.hls.HlsSegment
import com.streamsnifferd.app.hls.MediaPlaylist
import com.streamsnifferd.app.hls.ParsedPlaylist
import com.streamsnifferd.app.keys.Aes128
import com.streamsnifferd.app.keys.KeyFormat
import com.streamsnifferd.app.net.Http
import com.streamsnifferd.app.net.SessionHeaders
import com.streamsnifferd.app.sniff.MediaCandidate
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.util.Locale
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicLong
import kotlin.coroutines.coroutineContext

private class PauseSignal : Exception()
private class CancelSignal : Exception()

private data class SavedOutput(val path: String, val exported: Boolean, val message: String)

private class ProgressState(
    val completed: AtomicInteger = AtomicInteger(0),
    val bytes: AtomicLong = AtomicLong(0L),
)

private class MapCache {
    val data = ConcurrentHashMap<String, ByteArray>()
}

/**
 * Android 端下载中心：播放列表解析 → 分片并发下载 → AES-128 解密 → 顺序合并 → 导出到公共下载目录。
 *
 * 支持范围：
 * - 普通 TS、fMP4（EXT-X-MAP，初始化段只写一次，输出 .mp4 分片容器）；
 * - 直播播放列表（轮询新分片，达到录制时长上限、遇到 ENDLIST 或长时间无新分片后停止并保存）；
 * - 独立音轨与 WebVTT 字幕（Android 没有内置 ffmpeg，因此单独导出音轨/字幕文件，不强行混流）；
 * - 手动密钥、密钥轮换、BYTERANGE、1..32 分片并发、失败重试、断点续传、速度/ETA。
 *
 * 不实现也不能绕过任何 DRM；遇到 SAMPLE-AES / Widevine / FairPlay / PlayReady 明确失败。
 */
object DownloadCenter {
    private const val TAG = "StreamSnifferD"
    private const val LIVE_POLL_MS = 1_000L
    private const val LIVE_STALL_MS = 15_000L
    private const val MAX_SEGMENT_BYTES = 1024L * 1024 * 1024
    private const val MAX_MAP_BYTES = 64L * 1024 * 1024
    private lateinit var appContext: Context
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val persistExecutor = Executors.newSingleThreadExecutor()
    private val activeJobs = ConcurrentHashMap<String, Job>()
    private val lastPersistAt = AtomicLong(0L)
    private val _tasks = MutableStateFlow<List<DownloadTask>>(emptyList())
    val tasks: StateFlow<List<DownloadTask>> = _tasks.asStateFlow()
    private val historyFile: File get() = File(appContext.filesDir, "download-history.json")
    private val settingsPrefs get() = appContext.getSharedPreferences("settings", Context.MODE_PRIVATE)

    /** 分片并发数 1..32，默认 8；修改后对新启动/继续的任务生效。 */
    var concurrency: Int
        get() = settingsPrefs.getInt("concurrency", 8).coerceIn(1, 32)
        set(value) {
            settingsPrefs.edit().putInt("concurrency", value.coerceIn(1, 32)).apply()
        }

    /** 单个分片/密钥请求失败后的重试次数 0..20，默认 5。 */
    var retries: Int
        get() = settingsPrefs.getInt("retries", 5).coerceIn(0, 20)
        set(value) {
            settingsPrefs.edit().putInt("retries", value.coerceIn(0, 20)).apply()
        }

    /** 网络连接/读取/写入超时秒数 5..120，默认 30。 */
    var timeoutSeconds: Int
        get() = settingsPrefs.getInt("timeoutSeconds", 30).coerceIn(5, 120)
        set(value) {
            val v = value.coerceIn(5, 120)
            settingsPrefs.edit().putInt("timeoutSeconds", v).apply()
            Http.setTimeoutSeconds(v)
        }

    /** 直播最长录制时长（秒）1..86400，默认 1800。 */
    var liveMaxDurationSec: Int
        get() = settingsPrefs.getInt("liveMaxDurationSec", 1800).coerceIn(1, 86_400)
        set(value) {
            settingsPrefs.edit().putInt("liveMaxDurationSec", value.coerceIn(1, 86_400)).apply()
        }

    fun init(context: Context) {
        appContext = context.applicationContext
        loadHistory()
        Http.setTimeoutSeconds(timeoutSeconds)
    }

    fun startDownload(
        candidate: MediaCandidate,
        variantUri: String? = null,
        variantLabel: String? = null,
        options: DownloadOptions = DownloadOptions(),
    ): String {
        val url = variantUri ?: candidate.url
        val chosenLabel = variantLabel ?: options.variantLabel
        val title = if (chosenLabel != null) "${candidate.title} $chosenLabel" else candidate.title
        val task = DownloadTask(
            id = UUID.randomUUID().toString(),
            title = title,
            url = url,
            headers = candidate.headers,
            manualKeyText = candidate.manualKeyText,
            variantLabel = chosenLabel,
            audioUri = options.audioUri,
            audioLabel = options.audioLabel,
            subtitleUri = options.subtitleUri,
            subtitleLabel = options.subtitleLabel,
            concurrency = (options.concurrency ?: concurrency).coerceIn(1, 32),
            retries = (options.retries ?: retries).coerceIn(0, 20),
            liveMaxDurationSec = (options.liveMaxDurationSec ?: liveMaxDurationSec).coerceIn(1, 86_400),
        )
        _tasks.update { listOf(task) + it }
        persist(force = true)
        launchTask(task.id)
        return task.id
    }

    fun pause(id: String) {
        val task = _tasks.value.firstOrNull { it.id == id } ?: return
        if (task.status != TaskStatus.RUNNING && task.status != TaskStatus.QUEUED) return
        updateTask(id) { it.copy(status = TaskStatus.PAUSED, message = "已暂停，可点继续。") }
        persist(force = true)
        activeJobs[id]?.cancel()
    }

    /** 继续 / 重试：从已有工作目录继续，已完成的分片会跳过。 */
    fun resume(id: String) {
        val task = _tasks.value.firstOrNull { it.id == id } ?: return
        if (task.status != TaskStatus.PAUSED && task.status != TaskStatus.FAILED && task.status != TaskStatus.CANCELED) return
        updateTask(id) { it.copy(status = TaskStatus.QUEUED, error = null, message = null) }
        persist(force = true)
        launchTask(id)
    }

    fun cancel(id: String) {
        val task = _tasks.value.firstOrNull { it.id == id } ?: return
        if (task.status == TaskStatus.COMPLETED || task.status == TaskStatus.CANCELED) return
        updateTask(id) { it.copy(status = TaskStatus.CANCELED, message = "已取消。", error = null) }
        persist(force = true)
        if (task.status == TaskStatus.PAUSED || task.status == TaskStatus.FAILED) cleanupWorkDir(id)
        activeJobs[id]?.cancel()
    }

    fun removeTask(id: String) {
        val task = _tasks.value.firstOrNull { it.id == id } ?: return
        if (task.isActive) return
        if (task.status != TaskStatus.COMPLETED) cleanupWorkDir(id)
        _tasks.update { list -> list.filterNot { it.id == id } }
        persist(force = true)
    }

    /** 只清除已结束的历史记录（保留排队/下载中的任务），同时清理其工作目录。 */
    fun clearHistory() {
        val keep = _tasks.value.filter { it.isActive }
        _tasks.value.filter { !it.isActive && it.status != TaskStatus.COMPLETED }.forEach { cleanupWorkDir(it.id) }
        _tasks.value = keep
        persist(force = true)
    }

    fun hasActiveTasks(): Boolean = _tasks.value.any { it.isActive }

    private fun launchTask(taskId: String) {
        val existing = activeJobs[taskId]
        if (existing != null && existing.isActive) {
            // 暂停/取消后旧协程可能还没退出；等它彻底结束后再启动，避免任务卡在 QUEUED。
            scope.launch {
                existing.join()
                launchTask(taskId)
            }
            return
        }
        DownloadService.start(appContext)
        val job = scope.launch(start = CoroutineStart.LAZY) {
            try {
                if (statusOf(taskId) != TaskStatus.QUEUED) return@launch
                val task = _tasks.value.firstOrNull { it.id == taskId } ?: return@launch
                updateTask(taskId) {
                    it.copy(
                        status = TaskStatus.RUNNING,
                        error = null,
                        startedAt = System.currentTimeMillis(),
                        updatedAt = System.currentTimeMillis(),
                    )
                }
                persist(force = true)
                execute(task)
                updateTask(taskId) {
                    it.copy(
                        status = TaskStatus.COMPLETED,
                        progress = 1f,
                        speedBytesPerSec = 0L,
                        etaSeconds = null,
                        message = it.message ?: "下载完成。",
                        updatedAt = System.currentTimeMillis(),
                    )
                }
            } catch (e: CancellationException) {
                if (statusOf(taskId) == TaskStatus.CANCELED) cleanupWorkDir(taskId)
            } catch (e: PauseSignal) {
                // pause() 已写入 PAUSED 状态；保留工作目录以便继续。
            } catch (e: CancelSignal) {
                cleanupWorkDir(taskId)
            } catch (e: Exception) {
                if (statusOf(taskId) != TaskStatus.CANCELED) {
                    val message = (e as? AppException)?.message ?: "下载失败：${e.message ?: "未知错误"}"
                    updateTask(taskId) {
                        it.copy(
                            status = TaskStatus.FAILED,
                            error = message,
                            speedBytesPerSec = 0L,
                            etaSeconds = null,
                            updatedAt = System.currentTimeMillis(),
                        )
                    }
                }
            } finally {
                coroutineContext[Job]?.let { activeJobs.remove(taskId, it) }
                persist(force = true)
                DownloadService.stopIfIdle(appContext)
            }
        }
        activeJobs[taskId] = job
        job.start()
    }

    private suspend fun execute(task: DownloadTask) {
        val fetched = Http.getText(task.url, task.headers)
        val parsed = HlsParser.parse(fetched.text, fetched.finalUrl)
        val media: MediaPlaylist = when (parsed) {
            is ParsedPlaylist.Master -> {
                val master = parsed.master
                if (master.hasDrm) {
                    throw AppException(
                        "DRM_DETECTED", master.drmMessage ?: "检测到 DRM，本工具不下载受 DRM 保护的内容。",
                    )
                }
                val variant = master.variants.maxByOrNull { it.bandwidth ?: 0L }
                    ?: throw AppException("PLAYLIST_UNSUPPORTED", "主播放列表里没有可用的清晰度。")
                fetchMedia(variant.uri, task.headers)
            }

            is ParsedPlaylist.Media -> parsed.media
        }
        checkMediaSupported(media)

        val manualKey = task.manualKeyText?.takeIf { it.isNotBlank() }?.let { text ->
            KeyFormat.normalize(text.toByteArray(Charsets.UTF_8))
        }
        val format = if (media.hasMap) "fmp4" else "ts"
        val isLive = !media.endList

        val workDir = workDirFor(task.id)
        workDir.mkdirs()
        updateTask(task.id) {
            it.copy(
                totalSegments = media.segments.size,
                completedSegments = 0,
                progress = 0f,
                bytesDownloaded = 0L,
                totalDuration = media.totalDuration,
                format = format,
                isLive = isLive,
                speedBytesPerSec = 0L,
                etaSeconds = null,
                updatedAt = System.currentTimeMillis(),
            )
        }
        persist(force = true)
        val activeTask = _tasks.value.firstOrNull { it.id == task.id } ?: task

        val progress = ProgressState()
        val keyCache = ConcurrentHashMap<String, ByteArray>()
        val mapCache = MapCache()
        val mediaUrl = media.baseUrl
        val segments: List<HlsSegment> = if (isLive) {
            recordLive(activeTask, media, mediaUrl, workDir, manualKey, keyCache, progress)
        } else {
            downloadSegments(
                activeTask, media.segments, workDir, manualKey, keyCache, progress, updateUi = true,
            )
            media.segments
        }
        checkState(task.id)
        if (segments.isEmpty()) throw AppException("PLAYLIST_EMPTY", "播放列表里没有可下载的分片。")

        val merged = mergeSegments(
            activeTask, segments, workDir, media.hasMap, mapCache, manifestFileName(media.hasMap),
        )
        checkState(task.id)

        // 独立音轨/字幕只在 VOD 场景下载；直播流本身已包含音轨，且不做额外混流。
        var messageSuffix = ""
        var audioPath: String? = null
        var subtitlePath: String? = null
        if (!isLive && activeTask.audioUri != null) {
            val (path, error) = tryDownloadExtra(
                activeTask, activeTask.audioUri, "audio", workDir, manualKey, keyCache, progress,
            )
            if (path != null) {
                audioPath = path
                messageSuffix += "；独立音轨已单独保存"
            } else if (error != null) {
                messageSuffix += "；音轨下载失败：$error"
            }
        }
        if (!isLive && activeTask.subtitleUri != null) {
            val (path, error) = tryDownloadExtra(
                activeTask, activeTask.subtitleUri, "subtitle", workDir, manualKey, keyCache, progress,
            )
            if (path != null) {
                subtitlePath = path
                messageSuffix += "；字幕已单独保存"
            } else if (error != null) {
                messageSuffix += "；字幕下载失败：$error"
            }
        }
        checkState(task.id)

        val saved = exportOutput(activeTask, merged, format)
        runCatching { workDir.deleteRecursively() }
        updateTask(task.id) {
            it.copy(
                outputPath = saved.path,
                audioPath = audioPath,
                subtitlePath = subtitlePath,
                exported = saved.exported,
                message = saved.message + messageSuffix,
                progress = 1f,
                speedBytesPerSec = 0L,
                etaSeconds = null,
                updatedAt = System.currentTimeMillis(),
            )
        }
    }

    private fun fetchMedia(uri: String, headers: SessionHeaders): MediaPlaylist {
        val fetched = Http.getText(uri, headers)
        val parsed = HlsParser.parse(fetched.text, fetched.finalUrl)
        return (parsed as? ParsedPlaylist.Media)?.media
            ?: throw AppException("PLAYLIST_UNSUPPORTED", "清晰度播放列表不是媒体播放列表，无法下载。")
    }

    private fun checkMediaSupported(media: MediaPlaylist) {
        if (media.hasDrm) {
            throw AppException("DRM_DETECTED", media.drmMessage ?: "检测到 DRM，本工具不下载受 DRM 保护的内容。")
        }
        if (media.segments.isEmpty()) throw AppException("PLAYLIST_EMPTY", "播放列表里没有分片。")
    }

    /** 直播录制：轮询播放列表，按 media sequence 去重，新分片立即下载；达到上限/ENDLIST/长时间无新分片时停止。 */
    private suspend fun recordLive(
        task: DownloadTask,
        initial: MediaPlaylist,
        mediaUrl: String,
        workDir: File,
        manualKey: ByteArray?,
        keyCache: ConcurrentHashMap<String, ByteArray>,
        progress: ProgressState,
    ): List<HlsSegment> {
        val all = mutableListOf<HlsSegment>()
        val seen = HashSet<String>()
        val started = System.currentTimeMillis()
        var lastNewAt = started
        var current = initial
        var stoppedByLimit = false

        while (true) {
            checkState(task.id)
            val fresh = mutableListOf<HlsSegment>()
            for (segment in current.segments) {
                if (seen.add(segmentKey(segment))) fresh.add(segment)
            }
            if (fresh.isNotEmpty()) {
                all.addAll(fresh)
                lastNewAt = System.currentTimeMillis()
                updateTask(task.id) {
                    it.copy(
                        totalSegments = all.size,
                        totalDuration = all.sumOf { seg -> seg.duration },
                        updatedAt = System.currentTimeMillis(),
                    )
                }
                downloadSegments(
                    task, fresh, workDir, manualKey, keyCache, progress, updateUi = true,
                )
            }
            if (current.endList) break

            val now = System.currentTimeMillis()
            if (now - started >= task.liveMaxDurationSec * 1000L) {
                stoppedByLimit = true
                updateTask(task.id) {
                    it.copy(
                        message = "已达到直播录制时长上限（${task.liveMaxDurationSec} 秒），已停止录制并保存当前内容。",
                    )
                }
                break
            }
            if (now - lastNewAt >= LIVE_STALL_MS) {
                updateTask(task.id) {
                    it.copy(
                        message = "直播播放列表超过 ${LIVE_STALL_MS / 1000} 秒没有新分片，已停止录制并保存当前内容。",
                    )
                }
                break
            }
            delay(LIVE_POLL_MS)
            checkState(task.id)
            current = fetchMedia(mediaUrl, task.headers)
            checkMediaSupported(current)
        }

        if (stoppedByLimit && all.isEmpty()) {
            throw AppException("PLAYLIST_EMPTY", "直播录制时长上限内没有录制到任何分片。")
        }
        return all
    }

    private suspend fun downloadSegments(
        task: DownloadTask,
        segments: List<HlsSegment>,
        workDir: File,
        manualKey: ByteArray?,
        keyCache: ConcurrentHashMap<String, ByteArray>,
        progress: ProgressState,
        updateUi: Boolean,
    ) {
        if (segments.isEmpty()) return
        val semaphore = Semaphore(task.concurrency.coerceIn(1, 32))
        coroutineScope {
            segments.forEach { segment ->
                launch {
                    semaphore.withPermit {
                        checkState(task.id)
                        val outFile = segmentFile(workDir, segment, task.format)
                        if (outFile.exists() && outFile.length() > 0L) {
                            progress.bytes.addAndGet(outFile.length())
                            progress.completed.incrementAndGet()
                            if (updateUi) updateProgress(task.id, progress, segments.size)
                            return@withPermit
                        }
                        val raw = downloadSegmentWithRetry(segment, task.headers, task.id, task.retries)
                        val decrypted = decryptIfNeeded(segment, raw, task.headers, manualKey, keyCache)
                        val partFile = File(workDir, "${outFile.name}.part")
                        FileOutputStream(partFile).use { it.write(decrypted) }
                        if (!partFile.renameTo(outFile)) {
                            partFile.copyTo(outFile, overwrite = true)
                            partFile.delete()
                        }
                        progress.bytes.addAndGet(decrypted.size.toLong())
                        progress.completed.incrementAndGet()
                        if (updateUi) updateProgress(task.id, progress, segments.size)
                    }
                }
            }
        }
    }

    private suspend fun downloadSegmentWithRetry(
        segment: HlsSegment,
        headers: SessionHeaders,
        taskId: String,
        retries: Int,
    ): ByteArray {
        var lastError: AppException? = null
        val attempts = retries.coerceIn(0, 20) + 1
        for (attempt in 1..attempts) {
            checkState(taskId)
            try {
                return fetchRangeBytes(
                    url = segment.uri,
                    headers = headers,
                    byteRange = segment.byteRange,
                    maxBytes = MAX_SEGMENT_BYTES,
                    errorCode = "DOWNLOAD_FAILED",
                    tooLargeMessage = "分片体积超过 1 GiB，已停止下载。",
                    taskId = taskId,
                )
            } catch (e: AppException) {
                lastError = e
                if (!e.retryable || attempt == attempts) break
                delay(400L * attempt * attempt)
            }
        }
        throw lastError ?: AppException("DOWNLOAD_FAILED", "下载分片失败：${segment.uri}")
    }

    /** 下载一个资源，并按需要截取 BYTERANGE；服务器忽略 Range 返回 200 时也能正确截取。 */
    private suspend fun fetchRangeBytes(
        url: String,
        headers: SessionHeaders,
        byteRange: ByteRange?,
        maxBytes: Long,
        errorCode: String,
        tooLargeMessage: String,
        taskId: String,
    ): ByteArray {
        checkState(taskId)
        val rangeHeader = byteRange?.let { "bytes=${it.offset}-${it.offset + it.length - 1}" }
        val response = Http.getBytes(
            url, headers, rangeHeader,
            maxBytes = maxBytes,
            errorCode = errorCode,
            tooLargeMessage = tooLargeMessage,
        )
        if (byteRange == null) return response.body
        val body = response.body
        val length = byteRange.length
        if (length <= 0L || length > Int.MAX_VALUE) {
            throw AppException(errorCode, "BYTERANGE 长度无效：$length")
        }
        if (response.status == 200 && body.size.toLong() > length) {
            val start = byteRange.offset.toInt()
            val end = (start.toLong() + length).toInt()
            if (start < 0 || end > body.size) {
                throw AppException(errorCode, "服务器未按 BYTERANGE 返回数据，且响应长度不足。")
            }
            return body.copyOfRange(start, end)
        }
        if (body.size.toLong() > length) return body.copyOfRange(0, length.toInt())
        return body
    }

    private suspend fun decryptIfNeeded(
        segment: HlsSegment,
        raw: ByteArray,
        headers: SessionHeaders,
        manualKey: ByteArray?,
        keyCache: ConcurrentHashMap<String, ByteArray>,
    ): ByteArray {
        val keyInfo = segment.key ?: return raw
        if (keyInfo.method != "AES-128") {
            throw AppException("PLAYLIST_UNSUPPORTED", "不支持的加密方式：${keyInfo.method}。")
        }
        val key = manualKey ?: run {
            val cached = keyCache[keyInfo.uri]
            if (cached != null) {
                cached
            } else {
                val loaded = fetchKey(keyInfo.uri, headers)
                keyCache[keyInfo.uri] = loaded
                loaded
            }
        }
        val iv = Aes128.ivFor(keyInfo, segment.mediaSequence)
        return Aes128.decrypt(raw, key, iv)
    }

    private suspend fun fetchKey(uri: String, headers: SessionHeaders): ByteArray {
        if (uri.startsWith("data:")) {
            val comma = uri.indexOf(',')
            if (comma < 0) throw AppException("KEY_FETCH_FAILED", "密钥 data URI 格式无效。")
            val meta = uri.substring(0, comma)
            val payload = uri.substring(comma + 1)
            val bytes = if (meta.contains(";base64", ignoreCase = true)) {
                try {
                    java.util.Base64.getMimeDecoder().decode(payload)
                } catch (e: IllegalArgumentException) {
                    throw AppException("KEY_FORMAT_INVALID", "密钥 data URI 的 Base64 无法解析。")
                }
            } else {
                try {
                    java.net.URLDecoder.decode(payload, "UTF-8").toByteArray(Charsets.UTF_8)
                } catch (e: IllegalArgumentException) {
                    throw AppException("KEY_FORMAT_INVALID", "密钥 data URI 无法解析。")
                }
            }
            return KeyFormat.normalize(bytes)
        }
        val attempts = retries.coerceIn(0, 20) + 1
        var lastError: AppException? = null
        for (attempt in 1..attempts) {
            try {
                val body = Http.getBytes(
                    uri, headers, null,
                    maxBytes = 1L * 1024 * 1024,
                    errorCode = "KEY_FETCH_FAILED",
                    tooLargeMessage = "密钥响应过大，无法解析。",
                ).body
                return KeyFormat.normalize(body)
            } catch (e: AppException) {
                lastError = e
                if (!e.retryable || attempt == attempts) break
                try {
                    delay(300L * attempt)
                } catch (e: InterruptedException) {
                    Thread.currentThread().interrupt()
                    break
                }
            }
        }
        val wrapped = lastError ?: AppException("KEY_FETCH_FAILED", "获取 AES-128 密钥失败。")
        throw AppException(wrapped.code, "获取 AES-128 密钥失败：${wrapped.message}", wrapped.retryable)
    }

    /** 合并主视频或独立音轨；fMP4 只在初始化段变化时写入一次 map，之后顺序追加媒体分片。 */
    private suspend fun mergeSegments(
        task: DownloadTask,
        segments: List<HlsSegment>,
        workDir: File,
        hasMap: Boolean,
        mapCache: MapCache,
        outputName: String,
    ): File {
        val merged = File(workDir, outputName)
        val fmt = if (hasMap) "fmp4" else "ts"
        var lastMapKey: String? = null
        FileOutputStream(merged).use { out ->
            for (segment in segments) {
                checkState(task.id)
                if (hasMap) {
                    val map = segment.map
                        ?: throw AppException("PLAYLIST_UNSUPPORTED", "fMP4 分片缺少 EXT-X-MAP 初始化段。")
                    val mapKey = mapKey(map)
                    if (mapKey != lastMapKey) {
                        val cached = mapCache.data[mapKey]
                        if (cached == null) {
                            val loaded = downloadMapWithRetry(map, task.headers, task.id, task.retries)
                            mapCache.data[mapKey] = loaded
                            out.write(loaded)
                        } else {
                            out.write(cached)
                        }
                        lastMapKey = mapKey
                    }
                }
                val f = segmentFile(workDir, segment, fmt)
                if (!f.exists() || f.length() == 0L) {
                    throw AppException(
                        "DOWNLOAD_FAILED", "分片缺失：第 ${segment.index + 1} 个，请重试任务。", retryable = true,
                    )
                }
                f.inputStream().use { input -> input.copyTo(out, 64 * 1024) }
            }
        }
        return merged
    }

    private suspend fun downloadMapWithRetry(
        map: HlsMap,
        headers: SessionHeaders,
        taskId: String,
        retries: Int,
    ): ByteArray {
        var lastError: AppException? = null
        val attempts = retries.coerceIn(0, 20) + 1
        for (attempt in 1..attempts) {
            checkState(taskId)
            try {
                return fetchRangeBytes(
                    url = map.uri,
                    headers = headers,
                    byteRange = map.byteRange,
                    maxBytes = MAX_MAP_BYTES,
                    errorCode = "DOWNLOAD_FAILED",
                    tooLargeMessage = "fMP4 初始化段过大，已停止下载。",
                    taskId = taskId,
                )
            } catch (e: AppException) {
                lastError = e
                if (!e.retryable || attempt == attempts) break
                delay(400L * attempt * attempt)
            }
        }
        throw lastError ?: AppException("DOWNLOAD_FAILED", "下载 fMP4 初始化段失败：${map.uri}")
    }

    /** 独立音轨/字幕是主视频的附加产物：失败时只记录警告，不让已下载的主视频失败。 */
    private suspend fun tryDownloadExtra(
        task: DownloadTask,
        uri: String,
        kind: String,
        workDir: File,
        manualKey: ByteArray?,
        keyCache: ConcurrentHashMap<String, ByteArray>,
        progress: ProgressState,
    ): Pair<String?, String?> {
        return try {
            downloadExtraTrack(task, uri, kind, workDir, manualKey, keyCache, progress) to null
        } catch (e: CancellationException) {
            throw e
        } catch (e: PauseSignal) {
            throw e
        } catch (e: CancelSignal) {
            throw e
        } catch (e: Exception) {
            null to (e.message ?: "未知错误")
        }
    }

    /** 下载并导出独立音轨/字幕，返回导出后的文件路径。 */
    private suspend fun downloadExtraTrack(
        task: DownloadTask,
        uri: String,
        kind: String,
        workDir: File,
        manualKey: ByteArray?,
        keyCache: ConcurrentHashMap<String, ByteArray>,
        progress: ProgressState,
    ): String {
        val media = fetchMedia(uri, task.headers)
        checkMediaSupported(media)
        if (!media.endList) {
            throw AppException("PLAYLIST_UNSUPPORTED", "直播流暂不支持单独下载音轨/字幕，主视频已保存。")
        }
        val extraDir = File(workDir, if (kind == "audio") "extra-audio" else "extra-subtitle")
        extraDir.mkdirs()
        val extraProgress = ProgressState()
        downloadSegments(
            task = task.copy(format = if (media.hasMap) "fmp4" else "ts"),
            segments = media.segments,
            workDir = extraDir,
            manualKey = manualKey,
            keyCache = keyCache,
            progress = extraProgress,
            updateUi = false,
        )
        checkState(task.id)
        val mapCache = MapCache()
        val merged = if (kind == "subtitle") {
            mergeSubtitle(media.segments, extraDir, task.id)
        } else {
            mergeSegments(
                task, media.segments, extraDir, media.hasMap, mapCache, manifestFileName(media.hasMap),
            )
        }
        val extension = if (kind == "subtitle") "vtt" else if (media.hasMap) "mp4" else "ts"
        val mime = if (kind == "subtitle") "text/vtt" else if (media.hasMap) "audio/mp4" else "video/mp2t"
        val saved = exportExtra(task, merged, kind, extension, mime)
        return saved.path
    }

    private suspend fun mergeSubtitle(segments: List<HlsSegment>, dir: File, taskId: String): File {
        val out = File(dir, "merged.vtt")
        var headerWritten = false
        FileOutputStream(out).use { output ->
            for (segment in segments) {
                checkState(taskId)
                val f = segmentFile(dir, segment, "ts")
                if (!f.exists()) continue
                val lines = f.readText(Charsets.UTF_8).removePrefix("\uFEFF").lines()
                    .dropWhile { line ->
                        line.isBlank() || line.startsWith("WEBVTT") || line.startsWith("X-TIMESTAMP-MAP")
                    }
                val body = lines.joinToString("\n").trim()
                if (body.isEmpty()) continue
                if (!headerWritten) {
                    output.write("WEBVTT\n\n".toByteArray(Charsets.UTF_8))
                    headerWritten = true
                }
                output.write(body.toByteArray(Charsets.UTF_8))
                output.write("\n\n".toByteArray(Charsets.UTF_8))
            }
        }
        if (out.length() == 0L) out.writeText("WEBVTT\n\n", Charsets.UTF_8)
        return out
    }

    private suspend fun checkState(taskId: String) {
        currentCoroutineContext().ensureActive()
        when (statusOf(taskId)) {
            TaskStatus.PAUSED -> throw PauseSignal()
            TaskStatus.CANCELED -> throw CancelSignal()
            else -> Unit
        }
    }

    private fun updateProgress(taskId: String, progress: ProgressState, batchTotal: Int) {
        val now = System.currentTimeMillis()
        updateTask(taskId) { task ->
            val elapsedSeconds = ((now - (task.startedAt ?: now)) / 1000.0).coerceAtLeast(1.0)
            val speed = (progress.bytes.get() / elapsedSeconds).toLong()
            val total = maxOf(task.totalSegments, batchTotal)
            val completed = progress.completed.get()
            val ratio = if (total > 0) completed.toFloat() / total else 0f
            val liveProgress = if (task.isLive) {
                (elapsedSeconds / task.liveMaxDurationSec.coerceAtLeast(1)).toFloat().coerceIn(0f, 0.99f)
            } else {
                ratio.coerceIn(0f, 1f)
            }
            val eta = if (!task.isLive && speed > 0 && completed > 0 && total > completed) {
                ((total - completed).toLong() * elapsedSeconds / completed).toLong()
            } else {
                null
            }
            task.copy(
                completedSegments = completed,
                totalSegments = total,
                progress = liveProgress,
                bytesDownloaded = progress.bytes.get(),
                speedBytesPerSec = speed,
                etaSeconds = eta,
                updatedAt = now,
            )
        }
    }

    private fun updateTask(taskId: String, transform: (DownloadTask) -> DownloadTask) {
        _tasks.update { list -> list.map { if (it.id == taskId) transform(it) else it } }
        persist()
    }

    private fun statusOf(taskId: String): TaskStatus =
        _tasks.value.firstOrNull { it.id == taskId }?.status ?: TaskStatus.CANCELED

    private fun segmentKey(segment: HlsSegment): String =
        "${segment.mediaSequence}|${segment.uri}|${segment.byteRange?.offset ?: -1}|${segment.byteRange?.length ?: -1}"

    private fun mapKey(map: HlsMap): String =
        "${map.uri}|${map.byteRange?.offset ?: -1}|${map.byteRange?.length ?: -1}"

    private fun manifestFileName(hasMap: Boolean): String = if (hasMap) "merged.mp4" else "merged.ts"

    private fun segmentFileName(segment: HlsSegment, format: String): String {
        val ext = if (format == "fmp4") "m4s" else "ts"
        return String.format(Locale.US, "seg_%09d.dec.%s", segment.mediaSequence, ext)
    }

    /** 兼容旧版本使用 index + %06d 命名的已完成分片，便于旧历史任务继续。 */
    private fun segmentFile(workDir: File, segment: HlsSegment, format: String): File {
        val current = File(workDir, segmentFileName(segment, format))
        if (current.exists()) return current
        val legacyExt = if (format == "fmp4") "m4s" else "ts"
        val legacy = File(workDir, String.format(Locale.US, "seg_%06d.dec.%s", segment.index, legacyExt))
        return if (legacy.exists() && legacy.length() > 0L) legacy else current
    }

    private fun workDirFor(taskId: String): File = File(appContext.filesDir, "downloads/$taskId")

    private fun cleanupWorkDir(taskId: String) {
        runCatching { workDirFor(taskId).deleteRecursively() }
    }

    private fun exportOutput(task: DownloadTask, merged: File, format: String): SavedOutput {
        val extension = if (format == "fmp4") "mp4" else "ts"
        val mime = if (format == "fmp4") "video/mp4" else "video/mp2t"
        val fileName = sanitizeFileName(task.title) + "." + extension
        return exportToDownloads(task, merged, fileName, mime)
    }

    private fun exportExtra(
        task: DownloadTask,
        merged: File,
        kind: String,
        extension: String,
        mime: String,
    ): SavedOutput {
        val suffix = if (kind == "audio") " audio" else " 字幕"
        val fileName = sanitizeFileName(task.title + suffix) + "." + extension
        return exportToDownloads(task, merged, fileName, mime)
    }

    private fun exportToDownloads(
        task: DownloadTask,
        source: File,
        fileName: String,
        mime: String,
    ): SavedOutput {
        val dir = File(
            appContext.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS) ?: appContext.filesDir,
            "StreamSnifferD",
        )
        dir.mkdirs()
        val target = uniqueFile(dir, fileName)
        source.copyTo(target, overwrite = false)

        var exported = false
        var message = "已保存到应用文件目录，可点分享。"
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            try {
                val values = ContentValues().apply {
                    put(MediaStore.MediaColumns.DISPLAY_NAME, target.name)
                    put(MediaStore.MediaColumns.MIME_TYPE, mime)
                    put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/StreamSnifferD")
                    put(MediaStore.MediaColumns.IS_PENDING, 1)
                }
                val resolver: ContentResolver = appContext.contentResolver
                val uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values)
                if (uri != null) {
                    try {
                        resolver.openOutputStream(uri)?.use { out ->
                            target.inputStream().use { input -> input.copyTo(out) }
                        }
                        resolver.update(uri, ContentValues().apply { put(MediaStore.MediaColumns.IS_PENDING, 0) }, null, null)
                        exported = true
                        message = "已保存到「下载 / StreamSnifferD / ${target.name}」。"
                    } catch (e: Exception) {
                        runCatching { resolver.delete(uri, null, null) }
                        Log.w(TAG, "export failed: ${e.message}")
                    }
                }
            } catch (e: Exception) {
                Log.w(TAG, "export failed: ${e.message}")
            }
        }
        return SavedOutput(target.absolutePath, exported, message)
    }

    private fun sanitizeFileName(title: String): String {
        val cleaned = title
            .replace(Regex("[\\\\/:*?\"<>|\\r\\n\\t]"), "_")
            .replace(Regex("\\s+"), " ")
            .trim()
            .trimEnd('.')
            .ifBlank { "视频" }
        return cleaned.take(80)
    }

    private fun uniqueFile(dir: File, fileName: String): File {
        var candidate = File(dir, fileName)
        if (!candidate.exists()) return candidate
        val base = fileName.substringBeforeLast('.')
        val ext = fileName.substringAfterLast('.', "")
        var i = 2
        while (candidate.exists()) {
            candidate = File(dir, if (ext.isNotEmpty()) "$base ($i).$ext" else "$base ($i)")
            i++
        }
        return candidate
    }

    private fun persist(force: Boolean = false) {
        if (!::appContext.isInitialized) return
        val now = System.currentTimeMillis()
        if (!force) {
            val previous = lastPersistAt.get()
            if (now - previous < 1_000L) return
            if (!lastPersistAt.compareAndSet(previous, now)) return
        } else {
            lastPersistAt.set(now)
        }
        val snapshot = _tasks.value
        persistExecutor.execute {
            try {
                val array = JSONArray()
                for (t in snapshot) {
                    array.put(JSONObject().apply {
                        put("id", t.id)
                        put("title", t.title)
                        put("url", t.url)
                        put("status", t.status.name)
                        put("progress", t.progress.toDouble())
                        put("completedSegments", t.completedSegments)
                        put("totalSegments", t.totalSegments)
                        put("bytesDownloaded", t.bytesDownloaded)
                        put("speedBytesPerSec", t.speedBytesPerSec)
                        put("etaSeconds", t.etaSeconds ?: JSONObject.NULL)
                        put("totalDuration", t.totalDuration)
                        put("format", t.format)
                        put("isLive", t.isLive)
                        put("message", t.message ?: JSONObject.NULL)
                        put("error", t.error ?: JSONObject.NULL)
                        put("outputPath", t.outputPath ?: JSONObject.NULL)
                        put("audioPath", t.audioPath ?: JSONObject.NULL)
                        put("subtitlePath", t.subtitlePath ?: JSONObject.NULL)
                        put("exported", t.exported)
                        put("createdAt", t.createdAt)
                        put("startedAt", t.startedAt ?: JSONObject.NULL)
                        put("updatedAt", t.updatedAt)
                        put("manualKeyText", t.manualKeyText ?: JSONObject.NULL)
                        put("variantLabel", t.variantLabel ?: JSONObject.NULL)
                        put("audioUri", t.audioUri ?: JSONObject.NULL)
                        put("audioLabel", t.audioLabel ?: JSONObject.NULL)
                        put("subtitleUri", t.subtitleUri ?: JSONObject.NULL)
                        put("subtitleLabel", t.subtitleLabel ?: JSONObject.NULL)
                        put("concurrency", t.concurrency)
                        put("retries", t.retries)
                        put("liveMaxDurationSec", t.liveMaxDurationSec)
                        put("userAgent", t.headers.userAgent ?: JSONObject.NULL)
                        put("referer", t.headers.referer ?: JSONObject.NULL)
                        put("cookie", t.headers.cookie ?: JSONObject.NULL)
                        put("origin", t.headers.origin ?: JSONObject.NULL)
                    })
                }
                historyFile.writeText(array.toString())
            } catch (e: Exception) {
                Log.w(TAG, "persist history failed: ${e.message}")
            }
        }
    }

    private fun loadHistory() {
        if (!historyFile.exists()) return
        try {
            val array = JSONArray(historyFile.readText())
            val loaded = buildList {
                for (i in 0 until array.length()) {
                    val o = array.getJSONObject(i)
                    val rawStatus = runCatching { TaskStatus.valueOf(o.optString("status", "PAUSED")) }
                        .getOrDefault(TaskStatus.PAUSED)
                    val interrupted = rawStatus == TaskStatus.QUEUED || rawStatus == TaskStatus.RUNNING
                    add(
                        DownloadTask(
                            id = o.optString("id"),
                            title = o.optString("title"),
                            url = o.optString("url"),
                            headers = SessionHeaders(
                                userAgent = optNullable(o, "userAgent"),
                                referer = optNullable(o, "referer"),
                                cookie = optNullable(o, "cookie"),
                                origin = optNullable(o, "origin"),
                            ),
                            manualKeyText = optNullable(o, "manualKeyText"),
                            variantLabel = optNullable(o, "variantLabel"),
                            audioUri = optNullable(o, "audioUri"),
                            audioLabel = optNullable(o, "audioLabel"),
                            subtitleUri = optNullable(o, "subtitleUri"),
                            subtitleLabel = optNullable(o, "subtitleLabel"),
                            concurrency = o.optInt("concurrency", concurrency).coerceIn(1, 32),
                            retries = o.optInt("retries", retries).coerceIn(0, 20),
                            liveMaxDurationSec = o.optInt("liveMaxDurationSec", liveMaxDurationSec).coerceIn(1, 86_400),
                            status = if (interrupted) TaskStatus.PAUSED else rawStatus,
                            progress = o.optDouble("progress", 0.0).toFloat(),
                            completedSegments = o.optInt("completedSegments", 0),
                            totalSegments = o.optInt("totalSegments", 0),
                            bytesDownloaded = o.optLong("bytesDownloaded", 0L),
                            speedBytesPerSec = if (interrupted) 0L else o.optLong("speedBytesPerSec", 0L),
                            etaSeconds = if (interrupted) null else optNullableLong(o, "etaSeconds"),
                            totalDuration = o.optDouble("totalDuration", 0.0),
                            format = o.optString("format", "ts").ifBlank { "ts" },
                            isLive = o.optBoolean("isLive", false),
                            message = if (interrupted) "应用上次退出时任务中断，可点继续。"
                            else optNullable(o, "message"),
                            error = optNullable(o, "error"),
                            outputPath = optNullable(o, "outputPath"),
                            audioPath = optNullable(o, "audioPath"),
                            subtitlePath = optNullable(o, "subtitlePath"),
                            exported = o.optBoolean("exported", false),
                            createdAt = o.optLong("createdAt", System.currentTimeMillis()),
                            startedAt = optNullableLong(o, "startedAt"),
                            updatedAt = o.optLong("updatedAt", System.currentTimeMillis()),
                        ),
                    )
                }
            }
            _tasks.value = loaded
        } catch (e: Exception) {
            Log.w(TAG, "load history failed: ${e.message}")
        }
    }

    private fun optNullable(o: JSONObject, key: String): String? =
        if (o.isNull(key)) null else o.optString(key)

    private fun optNullableLong(o: JSONObject, key: String): Long? =
        if (o.isNull(key)) null else o.optLong(key)
}
