package com.streamsnifferd.app.ui

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class BrowserSearchTest {
    @Test
    fun blankInputReturnsNull() {
        assertNull(resolveBrowserInput("   ", BrowserSearchEngine.BING))
    }

    @Test
    fun schemeUrlsAreKept() {
        assertEquals(
            "https://example.com/video?id=1",
            resolveBrowserInput(" https://example.com/video?id=1 ", BrowserSearchEngine.BING),
        )
        assertEquals("http://example.com/a", resolveBrowserInput("http://example.com/a", BrowserSearchEngine.BING))
        assertEquals("about:blank", resolveBrowserInput("about:blank", BrowserSearchEngine.BING))
    }

    @Test
    fun domainsAndHostsGetHttps() {
        assertEquals("https://example.com", resolveBrowserInput("example.com", BrowserSearchEngine.BING))
        assertEquals(
            "https://www.bilibili.com/video/BV1?p=2",
            resolveBrowserInput("www.bilibili.com/video/BV1?p=2", BrowserSearchEngine.BING),
        )
        assertEquals(
            "https://192.168.1.2:8080/live.m3u8",
            resolveBrowserInput("192.168.1.2:8080/live.m3u8", BrowserSearchEngine.BING),
        )
        assertEquals(
            "https://localhost:8080/",
            resolveBrowserInput("localhost:8080/", BrowserSearchEngine.BING),
        )
        assertEquals(
            "https://localhost/",
            resolveBrowserInput("localhost", BrowserSearchEngine.BING),
        )
    }

    @Test
    fun plainTextUsesSelectedEngineAndEncodesQuery() {
        val bing = resolveBrowserInput("你好 m3u8", BrowserSearchEngine.BING)
        assertTrue(bing!!.startsWith("https://www.bing.com/search?q="))
        assertTrue(bing.contains("%E4%BD%A0%E5%A5%BD%20m3u8"))

        val baidu = resolveBrowserInput("周杰伦", BrowserSearchEngine.BAIDU)
        assertTrue(baidu!!.startsWith("https://www.baidu.com/s?wd="))
        assertTrue(baidu.contains("%E5%91%A8%E6%9D%B0%E4%BC%A6"))

        val notHost = resolveBrowserInput("localhost是什么", BrowserSearchEngine.BING)
        assertTrue(notHost!!.startsWith("https://www.bing.com/search?q="))
    }
}
