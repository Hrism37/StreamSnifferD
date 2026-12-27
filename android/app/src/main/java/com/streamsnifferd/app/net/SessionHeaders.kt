package com.streamsnifferd.app.net

/** 捕获或手动填写的会话头；下载阶段随请求一起发送。 */
data class SessionHeaders(
    val userAgent: String? = null,
    val referer: String? = null,
    val cookie: String? = null,
    val origin: String? = null,
) {
    fun toMap(): Map<String, String> = buildMap {
        userAgent?.takeIf { it.isNotBlank() }?.let { put("User-Agent", it) }
        referer?.takeIf { it.isNotBlank() }?.let { put("Referer", it) }
        cookie?.takeIf { it.isNotBlank() }?.let { put("Cookie", it) }
        origin?.takeIf { it.isNotBlank() }?.let { put("Origin", it) }
    }
}
