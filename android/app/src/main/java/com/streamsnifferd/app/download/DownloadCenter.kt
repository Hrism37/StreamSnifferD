package com.streamsnifferd.app.download

import android.content.ContentValues
import android.content.Context
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import android.util.Log
import com.streamsnifferd.app.common.AppException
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

/**
 * Android 端下载中心：播放列表解析 → 分片并发下载 → AES-128 解密 → 顺序拼接 → 导出到公共下载目录。
 * 任务状态通过 StateFlow 交给 Compose；历史记录持久化到 filesDir。
 */
object DownloadCenter {
    private const val TAG = "StreamSnifferD"
    private lateinit var appContext: Context
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val persistExecutor = Executors.newSingleThreadExecutor()
    private val activeJobs = ConcurrentHashMap<String, Job>()
    private val _tasks = MutableStateFlow<List<DownloadTask>>(emptyList())
    val tasks: StateFlow<List<DownloadTask>> = _tasks.asStateFlow()
    private val historyFile: File get() = File(appContext.filesDir, "download-history.json")
    private val settingsPrefs get() = appContext.getSharedPreferences("settings", Context.MODE_PRIVATE)

    /** 分片并发数 1..8，默认 6；修改后对新启动/继续的任务生效。 */
    var concurrency: Int
        get() = settingsPrefs.getInt("concurrency", 6).coerceIn(1, 8)
        set(value) {
            settingsPrefs.edit().putInt("concurrency", value.coerceIn(1, 8)).apply()
        }

    fun init(context: Context) {
        appContext = context.applicationContext
        loadHistory()
    }

    fun startDownload(
        candidate: MediaCandidate,
        variantUri: String? = null,
        variantLabel: String? = null,
    ): String {
        val url = variantUri ?: candidate.url
        val title = if (variantLabel != null) "${candidate.title} $variantLabel" else candidate.title
        val task = DownloadTask(
            id = UUID.randomUUID().toString(),
            title = title,
            url = url,
            headers = candidate.headers,
            manualKeyText = candidate.manualKeyText,
        )
        _tasks.update { listOf(task) + it }
        persist()
        launchTask(task.id)
        return task.id
    }

    fun pause(id: String) {
        val task = _tasks.value.firstOrNull { it.id == id } ?: return
        if (task.status != TaskStatus.RUNNING && task.status != TaskStatus.QUEUED) return
        updateTask(id) { it.copy(status = TaskStatus.PAUSED, message = "已暂停，可点继续。") }
        activeJobs[id]?.cancel()
    }

    /** 继续 / 重试：从已有工作目录继续，已完成的分片会跳过。 */
    fun resume(id: String) {
        val task = _tasks.value.firstOrNull { it.id == id } ?: return
        if (task.status != TaskStatus.PAUSED && task.status != TaskStatus.FAILED && task.status != TaskStatus.CANCELED) return
        updateTask(id) { it.copy(status = TaskStatus.QUEUED, error = null, message = null) }
        launchTask(id)
    }

    fun cancel(id: String) {
        val task = _tasks.value.firstOrNull { it.id == id } ?: return
        if (task.status == TaskStatus.COMPLETED || task.status == TaskStatus.CANCELED) return
        updateTask(id) { it.copy(status = TaskStatus.CANCELED, message = "已取消。", error = null) }
        if (task.status == TaskStatus.PAUSED || task.status == TaskStatus.FAILED) cleanupWorkDir(id)
        activeJobs[id]?.cancel()
    }

    fun removeTask(id: String) {
        val task = _tasks.value.firstOrNull { it.id == id } ?: return
        if (task.isActive) return
        if (task.status != TaskStatus.COMPLETED) cleanupWorkDir(id)
        _tasks.update { list -> list.filterNot { it.id == id } }
        persist()
    }

    /** 只清除已结束的历史记录（保留排队/下载中的任务），同时清理其工作目录。 */
    fun clearHistory() {
        val keep = _tasks.value.filter { it.isActive }
        _tasks.value.filter { !it.isActive && it.status != TaskStatus.COMPLETED }.forEach { cleanupWorkDir(it.id) }
        _tasks.value = keep
        persist()
    }

    fun userAgent(): String = SnifferCenterDefaultUserAgent

    fun hasActiveTasks(): Boolean = _tasks.value.any { it.isActive }

    private val SnifferCenterDefaultUserAgent: String
        get() = com.streamsnifferd.app.sniff.SnifferCenter.DEFAULT_USER_AGENT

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
                updateTask(taskId) { it.copy(status = TaskStatus.RUNNING, error = null) }
                execute(task)
                updateTask(taskId) {
                    it.copy(
                        status = TaskStatus.COMPLETED,
                        progress = 1f,
                        message = it.message ?: "下载完成。",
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
                    updateTask(taskId) { it.copy(status = TaskStatus.FAILED, error = message) }
                }
            } finally {
                coroutineContext[Job]?.let { activeJobs.remove(taskId, it) }
                persist()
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

        val workDir = workDirFor(task.id)
        workDir.mkdirs()
        val total = media.segments.size
        updateTask(task.id) {
            it.copy(totalSegments = total, completedSegments = 0, progress = 0f, bytesDownloaded = 0L)
        }

        val concurrencyLevel = concurrency
        val completed = AtomicInteger(0)
        val bytes = AtomicLong(0L)
        val keyCache = ConcurrentHashMap<String, ByteArray>()
        val semaphore = Semaphore(concurrencyLevel)
        coroutineScope {
            media.segments.forEach { segment ->
                launch {
                    semaphore.withPermit {
                        checkState(task.id)
                        val outFile = File(workDir, decryptedFileName(segment.index))
                        if (outFile.exists() && outFile.length() > 0L) {
                            completed.incrementAndGet()
                            updateProgress(task.id, completed.get(), total, bytes.get())
                            return@withPermit
                        }
                        val raw = downloadSegmentWithRetry(segment, task.headers, task.id)
                        val decrypted = decryptIfNeeded(segment, raw, task.headers, manualKey, keyCache)
                        val partFile = File(workDir, "${decryptedFileName(segment.index)}.part")
                        FileOutputStream(partFile).use { it.write(decrypted) }
                        if (!partFile.renameTo(outFile)) {
                            partFile.copyTo(outFile, overwrite = true)
                            partFile.delete()
                        }
                        bytes.addAndGet(decrypted.size.toLong())
                        completed.incrementAndGet()
                        updateProgress(task.id, completed.get(), total, bytes.get())
                    }
                }
            }
        }

        // 顺序拼接，保证分片顺序与播放列表一致。
        val merged = File(workDir, "merged.ts")
        FileOutputStream(merged).use { out ->
            for (segment in media.segments) {
                checkState(task.id)
                val f = File(workDir, decryptedFileName(segment.index))
                if (!f.exists() || f.length() == 0L) {
                    throw AppException(
                        "DOWNLOAD_FAILED", "分片缺失：第 ${segment.index + 1} 个，请重试任务。", retryable = true,
                    )
                }
                f.inputStream().use { input -> input.copyTo(out, 64 * 1024) }
            }
        }
        checkState(task.id)
        val saved = exportOutput(task, merged)
        runCatching { workDir.deleteRecursively() }
        updateTask(task.id) {
            it.copy(
                outputPath = saved.path,
                exported = saved.exported,
                message = saved.message,
                progress = 1f,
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
        if (media.hasMap) throw AppException("PLAYLIST_UNSUPPORTED", "暂不支持 fMP4（EXT-X-MAP）播放列表。")
        if (!media.endList) {
            throw AppException(
                "PLAYLIST_UNSUPPORTED",
                "暂不支持直播流（播放列表没有 EXT-X-ENDLIST）；请等直播结束后重试。",
            )
        }
        if (media.segments.isEmpty()) throw AppException("PLAYLIST_EMPTY", "播放列表里没有分片。")
    }

    private suspend fun downloadSegmentWithRetry(
        segment: HlsSegment,
        headers: SessionHeaders,
        taskId: String,
    ): ByteArray {
        var lastError: AppException? = null
        for (attempt in 1..3) {
            checkState(taskId)
            val rangeHeader = segment.byteRange?.let { "bytes=${it.offset}-${it.offset + it.length - 1}" }
            try {
                return Http.getBytes(
                    segment.uri, headers, rangeHeader,
                    maxBytes = 512L * 1024 * 1024,
                    errorCode = "DOWNLOAD_FAILED",
                    tooLargeMessage = "分片体积超过 512 MiB，已停止下载。",
                ).body
            } catch (e: AppException) {
                lastError = e
                if (!e.retryable || attempt == 3) break
                delay(400L * attempt * attempt)
            }
        }
        throw lastError ?: AppException("DOWNLOAD_FAILED", "下载分片失败：${segment.uri}")
    }

    private fun decryptIfNeeded(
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

    private fun fetchKey(uri: String, headers: SessionHeaders): ByteArray {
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
        val body = try {
            Http.getBytes(
                uri, headers, null,
                maxBytes = 1L * 1024 * 1024,
                errorCode = "KEY_FETCH_FAILED",
                tooLargeMessage = "密钥响应过大，无法解析。",
            ).body
        } catch (e: AppException) {
            throw AppException(e.code, "获取 AES-128 密钥失败：${e.message}", e.retryable)
        }
        return KeyFormat.normalize(body)
    }

    private suspend fun checkState(taskId: String) {
        currentCoroutineContext().ensureActive()
        when (statusOf(taskId)) {
            TaskStatus.PAUSED -> throw PauseSignal()
            TaskStatus.CANCELED -> throw CancelSignal()
            else -> Unit
        }
    }

    private fun updateProgress(taskId: String, completed: Int, total: Int, bytes: Long) {
        updateTask(taskId) {
            it.copy(
                completedSegments = completed,
                totalSegments = total,
                progress = if (total > 0) completed.toFloat() / total else 0f,
                bytesDownloaded = bytes,
            )
        }
    }

    private fun updateTask(taskId: String, transform: (DownloadTask) -> DownloadTask) {
        _tasks.update { list -> list.map { if (it.id == taskId) transform(it) else it } }
        persist()
    }

    private fun statusOf(taskId: String): TaskStatus =
        _tasks.value.firstOrNull { it.id == taskId }?.status ?: TaskStatus.CANCELED

    private fun decryptedFileName(index: Int): String = String.format(Locale.US, "seg_%06d.dec.ts", index)

    private fun workDirFor(taskId: String): File = File(appContext.filesDir, "downloads/$taskId")

    private fun cleanupWorkDir(taskId: String) {
        runCatching { workDirFor(taskId).deleteRecursively() }
    }

    private fun exportOutput(task: DownloadTask, merged: File): SavedOutput {
        val fileName = sanitizeFileName(task.title) + ".ts"
        val dir = File(
            appContext.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS) ?: appContext.filesDir,
            "StreamSnifferD",
        )
        dir.mkdirs()
        val target = uniqueFile(dir, fileName)
        merged.copyTo(target, overwrite = false)

        var exported = false
        var message = "已保存到应用文件目录，可点分享。"
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            try {
                val values = ContentValues().apply {
                    put(MediaStore.MediaColumns.DISPLAY_NAME, target.name)
                    put(MediaStore.MediaColumns.MIME_TYPE, "video/mp2t")
                    put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/StreamSnifferD")
                    put(MediaStore.MediaColumns.IS_PENDING, 1)
                }
                val resolver = appContext.contentResolver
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

    private fun persist() {
        if (!::appContext.isInitialized) return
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
                        put("message", t.message ?: JSONObject.NULL)
                        put("error", t.error ?: JSONObject.NULL)
                        put("outputPath", t.outputPath ?: JSONObject.NULL)
                        put("exported", t.exported)
                        put("createdAt", t.createdAt)
                        put("manualKeyText", t.manualKeyText ?: JSONObject.NULL)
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
                            status = if (interrupted) TaskStatus.PAUSED else rawStatus,
                            progress = o.optDouble("progress", 0.0).toFloat(),
                            completedSegments = o.optInt("completedSegments", 0),
                            totalSegments = o.optInt("totalSegments", 0),
                            bytesDownloaded = o.optLong("bytesDownloaded", 0L),
                            message = if (interrupted) "应用上次退出时任务中断，可点继续。"
                            else optNullable(o, "message"),
                            error = optNullable(o, "error"),
                            outputPath = optNullable(o, "outputPath"),
                            exported = o.optBoolean("exported", false),
                            createdAt = o.optLong("createdAt", System.currentTimeMillis()),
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
}
