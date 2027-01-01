package com.streamsnifferd.app.hls

import com.streamsnifferd.app.common.AppException
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

private const val BASE_URL = "https://example.com/live/index.m3u8"

private fun parseMedia(text: String, baseUrl: String = BASE_URL): MediaPlaylist {
    val parsed = HlsParser.parse(text, baseUrl)
    assertTrue("Expected a media playlist but got $parsed", parsed is ParsedPlaylist.Media)
    return (parsed as ParsedPlaylist.Media).media
}

private fun parseMaster(text: String, baseUrl: String = BASE_URL): MasterPlaylist {
    val parsed = HlsParser.parse(text, baseUrl)
    assertTrue("Expected a master playlist but got $parsed", parsed is ParsedPlaylist.Master)
    return (parsed as ParsedPlaylist.Master).master
}

private fun expectPlaylistError(block: () -> Unit): AppException {
    try {
        block()
    } catch (e: AppException) {
        assertEquals("PLAYLIST_UNSUPPORTED", e.code)
        return e
    }
    fail("Expected AppException(PLAYLIST_UNSUPPORTED) but nothing was thrown")
    throw AssertionError("unreachable")
}

class HlsParserTest {

    // ---------- 主列表 ----------

    @Test
    fun masterPlaylistParsesVariantsAndResolvesUris() {
        val text = """
            #EXTM3U
            #EXT-X-STREAM-INF:BANDWIDTH=1280000,RESOLUTION=1280x720,CODECS="avc1.4d401f,mp4a.40.2"
            720p/index.m3u8
            #EXT-X-STREAM-INF:AVERAGE-BANDWIDTH=640000
            480p/index.m3u8
            #EXT-X-STREAM-INF:BANDWIDTH=3000000,RESOLUTION=1920x1080
            https://cdn.example.com/1080p/index.m3u8
        """.trimIndent()

        val master = parseMaster(text)

        assertEquals(BASE_URL, master.baseUrl)
        assertEquals(3, master.variants.size)

        val hd = master.variants[0]
        assertEquals("https://example.com/live/720p/index.m3u8", hd.uri)
        assertEquals(1280000L, hd.bandwidth ?: -1L)
        assertEquals("1280x720", hd.resolution)
        assertEquals("avc1.4d401f,mp4a.40.2", hd.codecs)

        val sd = master.variants[1]
        assertEquals("https://example.com/live/480p/index.m3u8", sd.uri)
        assertEquals(640000L, sd.bandwidth ?: -1L)
        assertNull(sd.resolution)
        assertNull(sd.codecs)

        val fhd = master.variants[2]
        assertEquals("https://cdn.example.com/1080p/index.m3u8", fhd.uri)
        assertEquals(3000000L, fhd.bandwidth ?: -1L)
        assertEquals("1920x1080", fhd.resolution)
        assertNull(fhd.codecs)

        assertFalse(master.hasDrm)
        assertNull(master.drmMessage)
    }

    @Test
    fun masterPlaylistSessionKeyMarksDrm() {
        val text = """
            #EXTM3U
            #EXT-X-SESSION-KEY:METHOD=AES-128,URI="key.bin"
            #EXT-X-STREAM-INF:BANDWIDTH=1000000
            v.m3u8
        """.trimIndent()

        val master = parseMaster(text)

        assertTrue(master.hasDrm)
        assertNotNull(master.drmMessage)
        assertTrue(master.drmMessage!!.contains("EXT-X-SESSION-KEY"))
        assertEquals(1, master.variants.size)
        assertEquals("https://example.com/live/v.m3u8", master.variants[0].uri)
    }

    // ---------- 媒体列表基础 ----------

    @Test
    fun mediaPlaylistParsesSegmentsDurationsAndSequence() {
        val text = """
            #EXTM3U
            #EXT-X-VERSION:3
            #EXT-X-TARGETDURATION:10
            #EXT-X-MEDIA-SEQUENCE:42
            #EXT-X-PLAYLIST-TYPE:VOD
            #EXTINF:9.5,
            seg0.ts
            #EXTINF:4.25,title ignored
            seg1.ts
            #EXTINF:10,
            seg2.ts
            #EXT-X-ENDLIST
        """.trimIndent()

        val media = parseMedia(text)

        assertEquals(BASE_URL, media.baseUrl)
        assertEquals(10.0, media.targetDuration, 1e-9)
        assertEquals(42L, media.mediaSequence)
        assertEquals("VOD", media.playlistType)
        assertTrue(media.endList)
        assertFalse(media.hasDrm)
        assertNull(media.drmMessage)
        assertFalse(media.hasMap)

        assertEquals(3, media.segments.size)
        val durations = doubleArrayOf(9.5, 4.25, 10.0)
        for (i in 0 until 3) {
            val seg = media.segments[i]
            assertEquals(i, seg.index)
            assertEquals(42L + i, seg.mediaSequence)
            assertEquals(durations[i], seg.duration, 1e-9)
            assertEquals("https://example.com/live/seg$i.ts", seg.uri)
            assertNull(seg.key)
            assertNull(seg.map)
            assertNull(seg.byteRange)
            assertFalse(seg.discontinuity)
        }
        assertEquals(23.75, media.totalDuration, 1e-9)
    }

    @Test
    fun mediaPlaylistWithoutEndListIsLive() {
        val text = """
            #EXTM3U
            #EXT-X-TARGETDURATION:6
            #EXTINF:6.0,
            a.ts
        """.trimIndent()

        val media = parseMedia(text)

        assertFalse(media.endList)
        assertEquals(0L, media.mediaSequence)
        assertNull(media.playlistType)
        assertEquals(1, media.segments.size)
        assertEquals(0L, media.segments[0].mediaSequence)
    }

    @Test
    fun mediaPlaylistMarksDiscontinuity() {
        val text = """
            #EXTM3U
            #EXT-X-TARGETDURATION:6
            #EXT-X-DISCONTINUITY-SEQUENCE:2
            #EXTINF:6.0,
            a.ts
            #EXT-X-DISCONTINUITY
            #EXTINF:6.0,
            b.ts
            #EXT-X-ENDLIST
        """.trimIndent()

        val media = parseMedia(text)

        assertEquals(2, media.segments.size)
        assertFalse(media.segments[0].discontinuity)
        assertTrue(media.segments[1].discontinuity)
    }

    @Test
    fun stripsUtf8Bom() {
        val text = "\uFEFF#EXTM3U\n#EXT-X-TARGETDURATION:6\n#EXTINF:6.0,\nseg.ts\n#EXT-X-ENDLIST"
        val media = parseMedia(text)
        assertTrue(media.endList)
        assertEquals(1, media.segments.size)
        assertEquals("https://example.com/live/seg.ts", media.segments[0].uri)
    }

    // ---------- URI 解析 ----------

    @Test
    fun resolvesRelativeAndAbsoluteUris() {
        val text = """
            #EXTM3U
            #EXT-X-TARGETDURATION:6
            #EXTINF:6.0,
            seg.ts
            #EXTINF:6.0,
            /abs/seg.ts
            #EXTINF:6.0,
            ../up/seg.ts
            #EXTINF:6.0,
            https://cdn.example.com/x/seg.ts
            #EXT-X-ENDLIST
        """.trimIndent()

        val media = parseMedia(text, "https://example.com/live/sub/index.m3u8")

        assertEquals(4, media.segments.size)
        assertEquals("https://example.com/live/sub/seg.ts", media.segments[0].uri)
        assertEquals("https://example.com/abs/seg.ts", media.segments[1].uri)
        assertEquals("https://example.com/live/up/seg.ts", media.segments[2].uri)
        assertEquals("https://cdn.example.com/x/seg.ts", media.segments[3].uri)
    }

    // ---------- BYTERANGE ----------

    @Test
    fun byteRangeParsesExplicitAndAutoAdvancingOffsets() {
        val text = """
            #EXTM3U
            #EXT-X-TARGETDURATION:10
            #EXT-X-MEDIA-SEQUENCE:0
            #EXTINF:10.0,
            #EXT-X-BYTERANGE:1000@0
            seg.ts
            #EXTINF:10.0,
            #EXT-X-BYTERANGE:1000@2000
            seg.ts
            #EXTINF:10.0,
            #EXT-X-BYTERANGE:500
            seg.ts
            #EXTINF:10.0,
            #EXT-X-BYTERANGE:500
            other.ts
            #EXTINF:10.0,
            #EXT-X-BYTERANGE:300
            other.ts
            #EXTINF:10.0,
            plain.ts
            #EXT-X-ENDLIST
        """.trimIndent()

        val media = parseMedia(text)

        assertEquals(6, media.segments.size)
        assertEquals(ByteRange(1000L, 0L), media.segments[0].byteRange)
        assertEquals(ByteRange(1000L, 2000L), media.segments[1].byteRange)
        // 未写 @ 偏移时，按同一 URI 上一分片的末尾自动递进
        assertEquals(ByteRange(500L, 3000L), media.segments[2].byteRange)
        // 不同 URI 的自动偏移互不影响
        assertEquals(ByteRange(500L, 0L), media.segments[3].byteRange)
        assertEquals(ByteRange(300L, 500L), media.segments[4].byteRange)
        // 没有 BYTERANGE 的分片保持 null
        assertNull(media.segments[5].byteRange)
        assertEquals("https://example.com/live/plain.ts", media.segments[5].uri)
    }

    @Test
    fun invalidByteRangeThrows() {
        val text = """
            #EXTM3U
            #EXT-X-TARGETDURATION:10
            #EXTINF:10.0,
            #EXT-X-BYTERANGE:not-a-range
            seg.ts
            #EXT-X-ENDLIST
        """.trimIndent()

        val error = expectPlaylistError { parseMedia(text) }
        assertTrue(error.message!!.contains("BYTERANGE"))
    }

    // ---------- EXT-X-KEY ----------

    @Test
    fun aes128KeyUsesExplicitIvAndResolvesRelativeUri() {
        val text = """
            #EXTM3U
            #EXT-X-TARGETDURATION:10
            #EXT-X-KEY:METHOD=AES-128,URI="keys/key.bin",IV=00000000000000000000000000000001
            #EXTINF:10.0,
            seg0.ts
            #EXT-X-KEY:METHOD=AES-128,URI="https://other.example.com/k2.bin"
            #EXTINF:10.0,
            seg1.ts
            #EXT-X-ENDLIST
        """.trimIndent()

        val media = parseMedia(text)

        assertFalse(media.hasDrm)
        assertNull(media.drmMessage)
        assertEquals(2, media.segments.size)

        val key0 = media.segments[0].key
        assertNotNull(key0)
        assertEquals("AES-128", key0!!.method)
        assertEquals("https://example.com/live/keys/key.bin", key0.uri)
        assertEquals("00000000000000000000000000000001", key0.ivHex)

        val key1 = media.segments[1].key
        assertNotNull(key1)
        assertEquals("AES-128", key1!!.method)
        assertEquals("https://other.example.com/k2.bin", key1.uri)
        assertNull(key1.ivHex)
    }

    @Test
    fun aes128KeyShortIvIsPaddedTo32HexChars() {
        val text = """
            #EXTM3U
            #EXT-X-TARGETDURATION:10
            #EXT-X-KEY:METHOD=AES-128,URI="k1.bin",IV=ABCDEF
            #EXTINF:10.0,
            seg0.ts
            #EXT-X-KEY:METHOD=AES-128,URI="k2.bin",IV="0000000000000000000000000000000A"
            #EXTINF:10.0,
            seg1.ts
            #EXT-X-ENDLIST
        """.trimIndent()

        val media = parseMedia(text)

        assertEquals("00000000000000000000000000abcdef", media.segments[0].key!!.ivHex)
        assertEquals("0000000000000000000000000000000a", media.segments[1].key!!.ivHex)
    }

    @Test
    fun aes128KeyAccepts0xPrefixedIv() {
        val text = """
            #EXTM3U
            #EXT-X-TARGETDURATION:10
            #EXT-X-KEY:METHOD=AES-128,URI="k.bin",IV=0x0A0B0C
            #EXTINF:10.0,
            seg.ts
            #EXT-X-ENDLIST
        """.trimIndent()

        val media = parseMedia(text)

        assertEquals("000000000000000000000000000a0b0c", media.segments[0].key!!.ivHex)
    }

    @Test
    fun aes128KeyKeepsDataUriAsIs() {
        val text = """
            #EXTM3U
            #EXT-X-TARGETDURATION:6
            #EXT-X-KEY:METHOD=AES-128,URI="data:text/plain;base64,AAECAwQFBgcICQoLDA0ODw=="
            #EXTINF:6.0,
            seg.ts
            #EXT-X-ENDLIST
        """.trimIndent()

        val key = parseMedia(text).segments[0].key
        assertNotNull(key)
        assertEquals("data:text/plain;base64,AAECAwQFBgcICQoLDA0ODw==", key!!.uri)
    }

    @Test
    fun noneMethodClearsCurrentKey() {
        val text = """
            #EXTM3U
            #EXT-X-TARGETDURATION:10
            #EXT-X-KEY:METHOD=AES-128,URI="k.bin"
            #EXTINF:10.0,
            encrypted.ts
            #EXT-X-KEY:METHOD=NONE
            #EXTINF:10.0,
            plain.ts
            #EXT-X-ENDLIST
        """.trimIndent()

        val media = parseMedia(text)

        assertEquals(2, media.segments.size)
        assertNotNull(media.segments[0].key)
        assertEquals("AES-128", media.segments[0].key!!.method)
        assertNull(media.segments[1].key)
        assertFalse(media.hasDrm)
    }

    @Test
    fun aes128KeyWithoutUriThrows() {
        val text = """
            #EXTM3U
            #EXT-X-TARGETDURATION:6
            #EXT-X-KEY:METHOD=AES-128,IV=00000000000000000000000000000001
            #EXTINF:6.0,
            seg.ts
            #EXT-X-ENDLIST
        """.trimIndent()

        val error = expectPlaylistError { parseMedia(text) }
        assertTrue(error.message!!.contains("EXT-X-KEY"))
    }

    @Test
    fun invalidIvThrows() {
        val text = """
            #EXTM3U
            #EXT-X-TARGETDURATION:6
            #EXT-X-KEY:METHOD=AES-128,URI="k.bin",IV=not-hex
            #EXTINF:6.0,
            seg.ts
            #EXT-X-ENDLIST
        """.trimIndent()

        val error = expectPlaylistError { parseMedia(text) }
        assertTrue(error.message!!.contains("IV"))
    }

    // ---------- DRM ----------

    @Test
    fun sampleAesMarksDrmAndDropsKey() {
        val text = """
            #EXTM3U
            #EXT-X-TARGETDURATION:10
            #EXT-X-KEY:METHOD=SAMPLE-AES,URI="https://example.com/key.bin"
            #EXTINF:10.0,
            seg.ts
            #EXT-X-ENDLIST
        """.trimIndent()

        val media = parseMedia(text)

        assertTrue(media.hasDrm)
        assertNotNull(media.drmMessage)
        assertTrue(media.drmMessage!!.contains("SAMPLE-AES"))
        assertNull(media.segments[0].key)
    }

    @Test
    fun widevineKeyFormatMarksDrm() {
        val text = """
            #EXTM3U
            #EXT-X-TARGETDURATION:10
            #EXT-X-KEY:METHOD=AES-128,URI="https://example.com/key",KEYFORMAT="com.widevine.alpha"
            #EXTINF:10.0,
            seg.ts
            #EXT-X-ENDLIST
        """.trimIndent()

        val media = parseMedia(text)

        assertTrue(media.hasDrm)
        assertNotNull(media.drmMessage)
        assertTrue(media.drmMessage!!.contains("Widevine"))
        assertNull(media.segments[0].key)
    }

    @Test
    fun widevineAndFairPlayUuidKeyFormatsAreRecognised() {
        val widevine = parseMedia(
            """
            #EXTM3U
            #EXT-X-TARGETDURATION:10
            #EXT-X-KEY:METHOD=AES-128,URI="https://example.com/key",KEYFORMAT="urn:uuid:edef8ba9-79d6-4ace-a3c8-27dcd51d21ed"
            #EXTINF:10.0,
            seg.ts
            #EXT-X-ENDLIST
            """.trimIndent(),
        )
        assertTrue(widevine.drmMessage!!.contains("Widevine"))

        val fairPlay = parseMedia(
            """
            #EXTM3U
            #EXT-X-TARGETDURATION:10
            #EXT-X-KEY:METHOD=AES-128,URI="https://example.com/key",KEYFORMAT="com.apple.streamingkeydelivery"
            #EXTINF:10.0,
            seg.ts
            #EXT-X-ENDLIST
            """.trimIndent(),
        )
        assertTrue(fairPlay.drmMessage!!.contains("FairPlay"))
    }

    @Test
    fun unknownKeyFormatMarksDrm() {
        val text = """
            #EXTM3U
            #EXT-X-TARGETDURATION:10
            #EXT-X-KEY:METHOD=AES-128,URI="https://example.com/key",KEYFORMAT="com.example.custom-drm"
            #EXTINF:10.0,
            seg.ts
            #EXT-X-ENDLIST
        """.trimIndent()

        val media = parseMedia(text)

        assertTrue(media.hasDrm)
        assertNotNull(media.drmMessage)
        assertTrue(media.drmMessage!!.contains("未知 DRM"))
        assertNull(media.segments[0].key)
    }

    // ---------- EXT-X-MAP ----------

    @Test
    fun extXMapSetsHasMapAndAttachesToFollowingSegments() {
        val text = """
            #EXTM3U
            #EXT-X-TARGETDURATION:6
            #EXT-X-MAP:URI="init.mp4",BYTERANGE="720@0"
            #EXTINF:6.0,
            seg0.m4s
            #EXTINF:6.0,
            seg1.m4s
            #EXT-X-ENDLIST
        """.trimIndent()

        val media = parseMedia(text)

        assertTrue(media.hasMap)
        assertEquals(2, media.segments.size)

        val map = media.segments[0].map
        assertNotNull(map)
        assertEquals("https://example.com/live/init.mp4", map!!.uri)
        assertEquals(ByteRange(720L, 0L), map.byteRange)
        assertEquals(map, media.segments[1].map)
    }

    @Test
    fun extXMapWithoutByteRangeHasNullRange() {
        val text = """
            #EXTM3U
            #EXT-X-TARGETDURATION:6
            #EXT-X-MAP:URI="init.mp4"
            #EXTINF:6.0,
            seg0.m4s
            #EXT-X-ENDLIST
        """.trimIndent()

        val media = parseMedia(text)

        assertTrue(media.hasMap)
        val map = media.segments[0].map
        assertNotNull(map)
        assertEquals("https://example.com/live/init.mp4", map!!.uri)
        assertNull(map.byteRange)
    }

    @Test
    fun extXMapWithoutUriThrows() {
        val text = """
            #EXTM3U
            #EXT-X-TARGETDURATION:6
            #EXT-X-MAP:BYTERANGE="720@0"
            #EXTINF:6.0,
            seg0.m4s
            #EXT-X-ENDLIST
        """.trimIndent()

        val error = expectPlaylistError { parseMedia(text) }
        assertTrue(error.message!!.contains("EXT-X-MAP"))
    }

    // ---------- 错误处理 ----------

    @Test
    fun llHlsTagsAreIgnoredForCompleteSegments() {
        val tags = listOf(
            "#EXT-X-PART:DURATION=1.0,URI=\"part0.m4s\"",
            "#EXT-X-PART-INF:PART-TARGET=1.0",
            "#EXT-X-PRELOAD-HINT:TYPE=PART,URI=\"part1.m4s\"",
            "#EXT-X-RENDITION-REPORT:URI=\"other.m3u8\"",
            "#EXT-X-SKIP:SKIPPED-SEGMENTS=1",
            "#EXT-X-SERVER-CONTROL:CAN-BLOCK-RELOAD=YES",
        )

        for (tag in tags) {
            val text = "#EXTM3U\n#EXT-X-TARGETDURATION:4\n$tag\n#EXTINF:4.0,\nseg.ts\n#EXT-X-ENDLIST"
            val media = parseMedia(text)
            assertEquals(1, media.segments.size)
            assertEquals("https://example.com/live/seg.ts", media.segments[0].uri)
        }
    }

    @Test
    fun masterPlaylistParsesAudioAndSubtitleRenditions() {
        val text = """
            #EXTM3U
            #EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aac",NAME="English",LANGUAGE="en",DEFAULT=YES,AUTOSELECT=YES,URI="../audio/index.m3u8"
            #EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="subs",NAME="中文",LANGUAGE="zh",DEFAULT=NO,AUTOSELECT=YES,FORCED=NO,URI="../subs/index.m3u8"
            #EXT-X-STREAM-INF:BANDWIDTH=1200000,RESOLUTION=1280x720,AUDIO="aac",SUBTITLES="subs"
            ../v720/index.m3u8
        """.trimIndent()

        val master = parseMaster(text)

        assertEquals(1, master.variants.size)
        assertEquals("aac", master.variants[0].audioGroup)
        assertEquals("subs", master.variants[0].subtitleGroup)
        assertEquals(1, master.audioRenditions.size)
        assertEquals("English", master.audioRenditions[0].name)
        assertTrue(master.audioRenditions[0].isDefault)
        assertEquals("https://example.com/audio/index.m3u8", master.audioRenditions[0].uri)
        assertEquals(1, master.subtitleRenditions.size)
        assertEquals("中文", master.subtitleRenditions[0].name)
        assertFalse(master.subtitleRenditions[0].isDefault)
        assertEquals("https://example.com/subs/index.m3u8", master.subtitleRenditions[0].uri)
    }

    @Test
    fun missingExtM3uHeaderThrows() {
        val text = "#EXT-X-TARGETDURATION:10\n#EXTINF:10.0,\nseg.ts\n#EXT-X-ENDLIST"

        val error = expectPlaylistError { HlsParser.parse(text, BASE_URL) }
        assertTrue(error.message!!.contains("#EXTM3U"))
    }

    @Test
    fun emptyPlaylistThrows() {
        val error = expectPlaylistError { HlsParser.parse("", BASE_URL) }
        assertTrue(error.message!!.contains("为空"))

        val whitespace = expectPlaylistError { HlsParser.parse("  \n\n\t ", BASE_URL) }
        assertTrue(whitespace.message!!.contains("为空"))
    }

    @Test
    fun invalidExtinfThrows() {
        val text = """
            #EXTM3U
            #EXT-X-TARGETDURATION:6
            #EXTINF:abc,
            seg.ts
            #EXT-X-ENDLIST
        """.trimIndent()

        val error = expectPlaylistError { parseMedia(text) }
        assertTrue(error.message!!.contains("EXTINF"))
    }
}
