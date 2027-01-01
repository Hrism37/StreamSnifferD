package com.streamsnifferd.app.ui

import java.net.URLEncoder
import java.nio.charset.StandardCharsets

/** 启动页和地址栏共用的搜索引擎。 */
enum class BrowserSearchEngine(val label: String, private val searchTemplate: String, val homeUrl: String) {
    BAIDU("百度", "https://www.baidu.com/s?wd=%s", "https://www.baidu.com/"),
    BING("必应", "https://www.bing.com/search?q=%s", "https://www.bing.com/"),
    GOOGLE("Google", "https://www.google.com/search?q=%s", "https://www.google.com/"),
    ;

    fun searchUrl(query: String): String = searchTemplate.replace("%s", encodeBrowserQuery(query))
}

data class BrowserQuickLink(val label: String, val url: String)

val BrowserQuickLinks = listOf(
    BrowserQuickLink("百度", "https://www.baidu.com/"),
    BrowserQuickLink("必应", "https://www.bing.com/"),
    BrowserQuickLink("哔哩哔哩", "https://www.bilibili.com/"),
    BrowserQuickLink("腾讯视频", "https://v.qq.com/"),
    BrowserQuickLink("爱奇艺", "https://www.iqiyi.com/"),
    BrowserQuickLink("优酷", "https://www.youku.com/"),
    BrowserQuickLink("YouTube", "https://www.youtube.com/"),
)

private val domainPattern = Regex(
    "^(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\\.)+[A-Za-z]{2,63}(?::\\d{1,5})?(?:[/?#].*)?$",
)
private val ipv4Pattern = Regex("^\\d{1,3}(?:\\.\\d{1,3}){3}(?::\\d{1,5})?(?:[/?#].*)?$")
private val localhostPattern = Regex("^localhost(?::\\d{1,5})?(?:[/?#].*)?$", RegexOption.IGNORE_CASE)

internal fun encodeBrowserQuery(query: String): String =
    URLEncoder.encode(query, StandardCharsets.UTF_8.toString()).replace("+", "%20")

/**
 * 地址栏/搜索框的统一入口：完整 URL 原样返回；域名、IP、localhost 自动补 https://；
 * 其余文本交给当前搜索引擎。空白输入返回 null。
 */
internal fun resolveBrowserInput(
    raw: String,
    engine: BrowserSearchEngine = BrowserSearchEngine.BING,
): String? {
    val text = raw.trim()
    if (text.isEmpty()) return null
    if (text.startsWith("http://", ignoreCase = true) ||
        text.startsWith("https://", ignoreCase = true) ||
        text.startsWith("file://", ignoreCase = true) ||
        text.startsWith("about:", ignoreCase = true)
    ) {
        return text
    }
    if (localhostPattern.matches(text) ||
        ipv4Pattern.matches(text) ||
        domainPattern.matches(text)
    ) {
        return "https://$text"
    }
    return engine.searchUrl(text)
}
