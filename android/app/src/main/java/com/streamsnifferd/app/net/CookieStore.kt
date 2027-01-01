package com.streamsnifferd.app.net

import android.content.Context
import android.webkit.CookieManager
import com.streamsnifferd.app.common.AppException
import org.json.JSONArray
import org.json.JSONObject
import java.net.URI
import java.util.Locale
import java.util.concurrent.CopyOnWriteArrayList

data class CookieEntry(
    val domain: String,
    val path: String = "/",
    val secure: Boolean = false,
    val expiresAt: Long? = null,
    val name: String,
    val value: String,
    val hostOnly: Boolean = true,
)

data class CookieImportResult(val imported: Int, val skipped: Int, val format: String)

/**
 * Cookie 导入/导出与会话补充仓库。
 *
 * - 解析 Netscape cookie.txt（含 #HttpOnly_ 前缀）和 Playwright/浏览器扩展常见 JSON 数组；
 * - 显式导入的 Cookie 存于应用私有 SharedPreferences，并同步到 WebView CookieManager；
 * - WebView 登录后嗅探到的 Cookie 也会记到同一个仓库，下载阶段优先用 CookieManager，
 *   空的时候回退到本仓库，避免内置浏览器与 OkHttp 会话不一致；
 * - 不在日志中输出 cookie 值；清除登录数据时一并清空。
 */
object CookieStore {
    private const val PREFS = "cookie-store"
    private const val KEY = "cookies-json"
    private val entries = CopyOnWriteArrayList<CookieEntry>()
    private lateinit var appContext: Context
    private val prefs get() = appContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    fun init(context: Context) {
        appContext = context.applicationContext
        load()
    }

    fun count(): Int = entries.size

    /** 导入文本；支持 JSON 或 Netscape cookie.txt。返回导入/跳过数量。 */
    fun importText(text: String): CookieImportResult {
        val trimmed = text.trim()
        if (trimmed.isEmpty()) throw AppException("COOKIE_FORMAT_INVALID", "Cookie 内容为空。")
        val (parsed, format) = if (trimmed.startsWith("[") || trimmed.startsWith("{")) {
            parseJson(trimmed) to "JSON"
        } else {
            parseNetscape(trimmed) to "Netscape"
        }
        if (parsed.isEmpty()) {
            throw AppException("COOKIE_FORMAT_INVALID", "没有解析到有效的 Cookie（需要 domain/name/value）。")
        }
        val old = entries.toList()
        val merged = LinkedHashMap<String, CookieEntry>()
        entries.forEach { merged[key(it)] = it }
        parsed.forEach { merged[key(it)] = it }
        entries.clear()
        entries.addAll(merged.values)
        save()
        syncToWebView(parsed)
        val changed = parsed.count { p -> old.none { o -> key(o) == key(p) && o.value == p.value } }
        return CookieImportResult(changed, parsed.size - changed, format)
    }

    /** 记录当前 URL 请求/响应里携带的 Cookie，供后续导出和下载回退。 */
    fun recordHeader(url: String, cookieHeader: String?) {
        if (cookieHeader.isNullOrBlank()) return
        val uri = runCatching { URI(url) }.getOrNull() ?: return
        val host = uri.host?.lowercase() ?: return
        val path = uri.path?.takeIf { it.startsWith("/") } ?: "/"
        val added = mutableListOf<CookieEntry>()
        cookieHeader.split(';').forEach { part ->
            val token = part.trim()
            if (token.isEmpty()) return@forEach
            val eq = token.indexOf('=')
            if (eq <= 0) return@forEach
            val name = token.substring(0, eq).trim()
            if (name.isEmpty() || name.lowercase() in SENSITIVE_HEADER_NAMES) return@forEach
            val value = token.substring(eq + 1).trim()
            added.add(CookieEntry(domain = host, path = path, expiresAt = null, name = name, value = value, hostOnly = true))
        }
        if (added.isEmpty()) return
        val merged = LinkedHashMap<String, CookieEntry>()
        entries.forEach { merged[key(it)] = it }
        added.forEach { merged[key(it)] = it }
        val changed = entries.size != merged.size || added.any { entry -> entries.none { key(it) == key(entry) && it.value == entry.value } }
        if (!changed) return
        entries.clear()
        entries.addAll(merged.values)
        save()
    }

    /** 下载请求用：合并显式导入/记录的 Cookie 与 CookieManager 当前值。 */
    fun cookieHeaderFor(url: String): String? {
        val fromManager = runCatching { CookieManager.getInstance().getCookie(url) }.getOrNull()
        val fromStore = matchingHeader(url)
        val parts = LinkedHashMap<String, String>()
        listOfNotNull(fromManager, fromStore).forEach { header ->
            header.split(';').forEach { part ->
                val token = part.trim()
                val eq = token.indexOf('=')
                if (eq > 0) parts[token.substring(0, eq).trim()] = token.substring(eq + 1).trim()
            }
        }
        return parts.takeIf { it.isNotEmpty() }?.entries?.joinToString("; ") { "${it.key}=${it.value}" }
    }

    /** 仅使用应用内部记录/导入的 Cookie，供后台网络线程安全调用（不触碰 WebView）。 */
    fun storedCookieHeaderFor(url: String): String? = matchingHeader(url)

    fun exportJson(): String {
        val array = JSONArray()
        for (c in entries) {
            array.put(JSONObject().apply {
                put("domain", c.domain)
                put("path", c.path)
                put("secure", c.secure)
                put("expirationDate", c.expiresAt ?: JSONObject.NULL)
                put("name", c.name)
                put("value", c.value)
                put("hostOnly", c.hostOnly)
            })
        }
        return array.toString(2)
    }

    fun exportNetscape(): String {
        val sb = StringBuilder("# Netscape HTTP Cookie File\n")
        sb.append("# Exported by StreamSnifferD. Treat this file as a password.\n\n")
        for (c in entries) {
            val domain = if (!c.hostOnly && !c.domain.startsWith(".")) ".${c.domain}" else c.domain
            sb.append(if (c.domain.startsWith("#HttpOnly_")) c.domain else domain)
            sb.append('\t')
            sb.append(if (c.hostOnly) "FALSE" else "TRUE")
            sb.append('\t')
            sb.append(c.path.ifBlank { "/" })
            sb.append('\t')
            sb.append(if (c.secure) "TRUE" else "FALSE")
            sb.append('\t')
            sb.append(c.expiresAt?.toString() ?: "0")
            sb.append('\t')
            sb.append(c.name)
            sb.append('\t')
            sb.append(c.value)
            sb.append('\n')
        }
        return sb.toString()
    }

    fun clear() {
        entries.clear()
        if (::appContext.isInitialized) prefs.edit().remove(KEY).apply()
    }

    private fun load() {
        try {
            val raw = prefs.getString(KEY, null) ?: return
            val parsed = parseJson(raw)
            entries.clear()
            entries.addAll(parsed)
        } catch (e: Exception) {
            // 不记录 cookie 值；仅忽略损坏文件。
            entries.clear()
        }
    }

    private fun save() {
        if (!::appContext.isInitialized) return
        try {
            prefs.edit().putString(KEY, exportJson()).apply()
        } catch (e: Exception) {
            // 私有目录写入失败不影响内存中的会话。
        }
    }

    private fun syncToWebView(parsed: List<CookieEntry>) {
        try {
            val manager = CookieManager.getInstance()
            manager.setAcceptCookie(true)
            for (c in parsed) {
                val host = c.domain.removePrefix("#HttpOnly_").removePrefix(".").lowercase(Locale.ROOT)
                if (host.isBlank()) continue
                val scheme = if (c.secure) "https" else "http"
                val url = "$scheme://$host${c.path.ifBlank { "/" }}"
                val attrs = StringBuilder()
                attrs.append("${c.name}=${c.value}; Path=${c.path.ifBlank { "/" }}")
                if (!c.hostOnly || c.domain.startsWith(".")) {
                    attrs.append("; Domain=${c.domain.removePrefix("#HttpOnly_")}")
                }
                if (c.secure) attrs.append("; Secure")
                c.expiresAt?.takeIf { it > 0L }?.let { expires ->
                    val maxAge = expires - System.currentTimeMillis() / 1000
                    if (maxAge > 0L) attrs.append("; Max-Age=$maxAge")
                }
                manager.setCookie(url, attrs.toString())
            }
            manager.flush()
        } catch (e: Exception) {
            // WebView CookieManager 不可用时仍保留仓库，下载阶段会使用它。
        }
    }

    private fun matchingHeader(url: String): String? {
        val uri = runCatching { URI(url) }.getOrNull() ?: return null
        val host = uri.host?.lowercase() ?: return null
        val path = uri.path?.ifBlank { "/" } ?: "/"
        val now = System.currentTimeMillis() / 1000
        val matched = entries.filter { c ->
            val rawDomain = c.domain.removePrefix("#HttpOnly_").lowercase(Locale.ROOT)
            val domain = rawDomain.removePrefix(".")
            val hostMatch = if (c.hostOnly) host == domain else host == domain || host.endsWith(".$domain")
            val pathMatch = path.startsWith(c.path.ifBlank { "/" })
            val notExpired = c.expiresAt == null || c.expiresAt == 0L || c.expiresAt > now
            hostMatch && pathMatch && notExpired
        }.sortedByDescending { it.path.length }
        if (matched.isEmpty()) return null
        return matched.joinToString("; ") { "${it.name}=${it.value}" }
    }

    private fun parseJson(text: String): List<CookieEntry> {
        val root = runCatching { JSONArray(text) }.getOrNull()
        val array = root ?: runCatching { JSONObject(text).optJSONArray("cookies") }.getOrNull()
            ?: throw AppException("COOKIE_FORMAT_INVALID", "JSON Cookie 需要是数组，或包含 cookies 数组。")
        val out = mutableListOf<CookieEntry>()
        for (i in 0 until array.length()) {
            val o = array.optJSONObject(i) ?: continue
            val domain = o.optString("domain", "").trim()
            val name = o.optString("name", "").trim()
            if (domain.isEmpty() || name.isEmpty() || name.lowercase(Locale.ROOT) in SENSITIVE_HEADER_NAMES) continue
            if (!o.has("value") || o.isNull("value")) continue
            val value = o.optString("value", "")
            val expires = when {
                o.has("expirationDate") && !o.isNull("expirationDate") ->
                    runCatching { o.optDouble("expirationDate").toLong() }.getOrNull()
                o.has("expires") && !o.isNull("expires") ->
                    runCatching { o.optDouble("expires").toLong() }.getOrNull()
                else -> null
            }?.takeIf { it > 1_000_000_000L || it <= 0L }
            val hostOnly = if (o.has("hostOnly")) o.optBoolean("hostOnly", true) else !domain.startsWith(".")
            out.add(
                CookieEntry(
                    domain = domain,
                    path = o.optString("path", "/").ifBlank { "/" },
                    secure = o.optBoolean("secure", false),
                    expiresAt = expires,
                    name = name,
                    value = value,
                    hostOnly = hostOnly,
                ),
            )
        }
        return out
    }

    private fun parseNetscape(text: String): List<CookieEntry> {
        val out = mutableListOf<CookieEntry>()
        for (rawLine in text.lines()) {
            var line = rawLine.trimEnd('\r')
            if (line.isBlank()) continue
            var httpOnly = false
            if (line.startsWith("#HttpOnly_")) {
                httpOnly = true
                line = line.removePrefix("#HttpOnly_")
            }
            if (line.startsWith("#")) continue
            val parts = line.split('\t')
            if (parts.size < 7) continue
            val domain = parts[0].trim()
            val includeSub = parts[1].trim().equals("TRUE", ignoreCase = true)
            val path = parts[2].trim().ifBlank { "/" }
            val secure = parts[3].trim().equals("TRUE", ignoreCase = true)
            val expiry = parts[4].trim().toLongOrNull()
            val name = parts[5].trim()
            val value = parts[6].trim()
            if (domain.isEmpty() || name.isEmpty()) continue
            if (name.lowercase(Locale.ROOT) in SENSITIVE_HEADER_NAMES) continue
            out.add(
                CookieEntry(
                    domain = if (httpOnly) "#HttpOnly_$domain" else domain,
                    path = path,
                    secure = secure,
                    expiresAt = expiry,
                    name = name,
                    value = value,
                    hostOnly = !includeSub && !domain.startsWith("."),
                ),
            )
        }
        return out
    }

    private fun key(c: CookieEntry): String = "${c.domain.lowercase(Locale.ROOT)}|${c.path}|${c.name}"

    private val SENSITIVE_HEADER_NAMES = setOf("set-cookie", "cookie")
}
