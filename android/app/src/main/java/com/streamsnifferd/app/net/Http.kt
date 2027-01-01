package com.streamsnifferd.app.net

import com.streamsnifferd.app.common.AppException
import okhttp3.OkHttpClient
import okhttp3.Request
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.io.InputStream
import java.util.concurrent.TimeUnit

data class FetchedText(val finalUrl: String, val text: String)

data class HttpResponseData(
    val status: Int,
    val finalUrl: String,
    val contentType: String?,
    val body: ByteArray,
)

/** 统一网络访问：Cookie/Referer/UA 等会话头由调用方给出。 */
object Http {
    @Volatile
    private var timeoutSeconds: Int = 30

    @Volatile
    private var cachedClient: OkHttpClient? = null

    val client: OkHttpClient
        get() {
            cachedClient?.let { return it }
            synchronized(this) {
                cachedClient?.let { return it }
                val timeout = timeoutSeconds.coerceIn(5, 120).toLong()
                val built = OkHttpClient.Builder()
                    .connectTimeout(timeout, TimeUnit.SECONDS)
                    .readTimeout(timeout, TimeUnit.SECONDS)
                    .writeTimeout(timeout, TimeUnit.SECONDS)
                    .followRedirects(true)
                    .followSslRedirects(true)
                    .build()
                cachedClient = built
                return built
            }
        }

    /** 设置连接/读取/写入超时秒数；下一次请求生效。 */
    fun setTimeoutSeconds(seconds: Int) {
        val value = seconds.coerceIn(5, 120)
        if (value == timeoutSeconds) return
        synchronized(this) {
            timeoutSeconds = value
            cachedClient = null
        }
    }

    private fun request(url: String, headers: SessionHeaders, range: String? = null): Request {
        val effectiveHeaders = if (headers.cookie.isNullOrBlank()) {
            headers.copy(cookie = CookieStore.storedCookieHeaderFor(url))
        } else {
            headers
        }
        val builder = Request.Builder().url(url)
        effectiveHeaders.toMap().forEach { (name, value) -> builder.header(name, value) }
        if (range != null) builder.header("Range", range)
        return builder.get().build()
    }

    fun getText(url: String, headers: SessionHeaders, maxBytes: Long = 4L * 1024 * 1024): FetchedText {
        try {
            client.newCall(request(url, headers)).execute().use { response ->
                val code = response.code
                if (code !in 200..299) {
                    val hint = if (code == 401 || code == 403) {
                        "请在页面登录后重试，或手动填写 Cookie/Referer。"
                    } else {
                        "请稍后重试。"
                    }
                    throw AppException(
                        "PLAYLIST_FETCH_FAILED",
                        "获取播放列表失败（HTTP $code），$hint",
                        retryable = code >= 500 || code == 429,
                    )
                }
                val body = response.body ?: throw AppException("PLAYLIST_FETCH_FAILED", "播放列表响应为空。")
                val bytes = readLimited(
                    body.byteStream(), maxBytes,
                    "PLAYLIST_FETCH_FAILED", "播放列表体积过大，已停止解析。",
                )
                if (bytes.isEmpty()) throw AppException("PLAYLIST_FETCH_FAILED", "播放列表响应为空。")
                val text = bytes.toString(Charsets.UTF_8).removePrefix("\uFEFF")
                return FetchedText(response.request.url.toString(), text)
            }
        } catch (e: AppException) {
            throw e
        } catch (e: IOException) {
            throw AppException(
                "PLAYLIST_FETCH_FAILED",
                "获取播放列表失败（网络错误：${e.message ?: "无法连接"}），请检查网络后重试。",
                retryable = true,
            )
        }
    }

    fun getBytes(
        url: String,
        headers: SessionHeaders,
        range: String? = null,
        maxBytes: Long = 512L * 1024 * 1024,
        errorCode: String = "DOWNLOAD_FAILED",
        tooLargeMessage: String = "响应体积过大，已停止下载。",
    ): HttpResponseData {
        try {
            client.newCall(request(url, headers, range)).execute().use { response ->
                val code = response.code
                if (code !in 200..299) {
                    val hint = if (code == 401 || code == 403) {
                        "请回嗅探页重新登录后重试，或手动填写 Cookie/Referer。"
                    } else {
                        "请稍后重试。"
                    }
                    throw AppException(
                        errorCode,
                        "资源请求失败（HTTP $code），$hint",
                        retryable = code >= 500 || code == 429,
                    )
                }
                val body = response.body ?: throw AppException(errorCode, "资源响应为空。")
                val bytes = readLimited(body.byteStream(), maxBytes, errorCode, tooLargeMessage)
                return HttpResponseData(code, response.request.url.toString(), response.header("Content-Type"), bytes)
            }
        } catch (e: AppException) {
            throw e
        } catch (e: IOException) {
            throw AppException(errorCode, "网络请求失败：${e.message ?: "无法连接"}", retryable = true)
        }
    }

    fun readLimited(stream: InputStream, maxBytes: Long, errorCode: String, tooLargeMessage: String): ByteArray {
        val out = ByteArrayOutputStream()
        val buffer = ByteArray(64 * 1024)
        var total = 0L
        while (true) {
            val n = stream.read(buffer)
            if (n < 0) break
            total += n
            if (total > maxBytes) throw AppException(errorCode, tooLargeMessage)
            out.write(buffer, 0, n)
        }
        return out.toByteArray()
    }
}
