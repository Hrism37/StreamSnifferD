package com.streamsnifferd.app.browser

import android.content.Context
import android.content.Intent
import android.net.Uri

/**
 * 外部浏览器入口。Android 无法无侵入继承 Chrome/Edge/Yandex 的登录 Cookie，
 * 因此这里只负责把当前页面交给外部浏览器打开；嗅探仍以应用内 WebView 或手动导入为准。
 */
enum class ExternalBrowser(val id: String, val label: String, val packages: List<String>) {
    CHROME("chrome", "Chrome", listOf("com.android.chrome")),
    EDGE("edge", "Edge", listOf("com.microsoft.emmx")),
    YANDEX("yandex", "Yandex", listOf("ru.yandex.searchplugin", "com.yandex.browser")),
    ;

    companion object {
        fun fromId(id: String?): ExternalBrowser? = entries.firstOrNull { it.id == id }
    }
}

object BrowserLauncher {
    fun isInstalled(context: Context, browser: ExternalBrowser): Boolean = resolvePackage(context, browser) != null

    fun installedBrowsers(context: Context): List<ExternalBrowser> =
        ExternalBrowser.entries.filter { isInstalled(context, it) }

    /** 使用指定浏览器打开链接；未安装时返回 false，由界面提示用户。 */
    fun open(context: Context, browser: ExternalBrowser, url: String): Boolean {
        val packageName = resolvePackage(context, browser) ?: return false
        val normalized = if (url.startsWith("http://") || url.startsWith("https://")) url else "https://$url"
        return try {
            val intent = Intent(Intent.ACTION_VIEW, Uri.parse(normalized)).apply {
                setPackage(packageName)
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            context.startActivity(intent)
            true
        } catch (e: Exception) {
            false
        }
    }

    private fun resolvePackage(context: Context, browser: ExternalBrowser): String? =
        browser.packages.firstOrNull { pkg ->
            runCatching { context.packageManager.getPackageInfo(pkg, 0) }.isSuccess
        }
}
