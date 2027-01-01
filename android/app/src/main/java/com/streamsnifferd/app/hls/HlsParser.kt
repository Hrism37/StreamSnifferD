package com.streamsnifferd.app.hls

import com.streamsnifferd.app.common.AppException
import java.net.URL

/**
 * Android 端 HLS 解析器（m3u8 主列表 / 媒体列表）。
 * 支持基础 AES-128、未加密流、EXT-X-MAP(fMP4)、直播播放列表以及独立音轨/字幕轨；
 * DASH 和 DRM 仍明确拒绝。LL-HLS 的 PART/PRELOAD 标签会被忽略（只使用完整分片）。
 */
object HlsParser {
    private val BYTE_RANGE_REGEX = Regex("^(\\d+)(?:@(\\d+))?$")
    private val IV_REGEX = Regex("^[0-9a-fA-F]{1,32}$")
    private const val SESSION_KEY_MESSAGE = "该播放列表声明了 EXT-X-SESSION-KEY（DRM 会话密钥），本工具不支持下载。"

    fun parse(text: String, baseUrl: String): ParsedPlaylist {
        val cleaned = text.removePrefix("\uFEFF")
        val lines = cleaned.split('\n').map { it.trim() }.filter { it.isNotEmpty() }
        if (lines.isEmpty()) throw AppException("PLAYLIST_UNSUPPORTED", "播放列表为空。")
        if (lines.first() != "#EXTM3U") {
            throw AppException("PLAYLIST_UNSUPPORTED", "不是有效的 HLS 播放列表：缺少 #EXTM3U 头。")
        }
        return if (lines.any { it.startsWith("#EXT-X-STREAM-INF:") }) {
            ParsedPlaylist.Master(parseMaster(lines, baseUrl))
        } else {
            ParsedPlaylist.Media(parseMedia(lines, baseUrl))
        }
    }

    private fun parseMaster(lines: List<String>, baseUrl: String): MasterPlaylist {
        val variants = mutableListOf<HlsVariant>()
        val audioRenditions = mutableListOf<HlsRendition>()
        val subtitleRenditions = mutableListOf<HlsRendition>()
        var pendingStream: Map<String, String>? = null
        var drmMessage: String? = null
        for (line in lines) {
            when {
                line.startsWith("#EXT-X-SESSION-KEY:") -> drmMessage = SESSION_KEY_MESSAGE
                line.startsWith("#EXT-X-MEDIA:") -> {
                    val attrs = parseAttributes(line.substringAfter(':'))
                    val type = attrs["TYPE"]?.uppercase() ?: continue
                    if (type != "AUDIO" && type != "SUBTITLES") continue
                    val groupId = attrs["GROUP-ID"]?.takeIf { it.isNotBlank() } ?: continue
                    val name = attrs["NAME"]?.takeIf { it.isNotBlank() }
                        ?: attrs["LANGUAGE"]?.takeIf { it.isNotBlank() }
                        ?: groupId
                    val rawUri = attrs["URI"]?.takeIf { it.isNotBlank() }
                    val rendition = HlsRendition(
                        type = type,
                        groupId = groupId,
                        name = name,
                        language = attrs["LANGUAGE"],
                        uri = rawUri?.let { resolveUri(it, baseUrl) },
                        isDefault = attrs["DEFAULT"].equals("YES", ignoreCase = true),
                        autoselect = attrs["AUTOSELECT"].equals("YES", ignoreCase = true),
                        forced = attrs["FORCED"].equals("YES", ignoreCase = true),
                    )
                    if (type == "AUDIO") audioRenditions.add(rendition) else subtitleRenditions.add(rendition)
                }
                line.startsWith("#EXT-X-STREAM-INF:") -> pendingStream = parseAttributes(line.substringAfter(':'))
                line.startsWith("#") -> continue
                else -> {
                    val attrs = pendingStream ?: continue
                    pendingStream = null
                    variants.add(
                        HlsVariant(
                            uri = resolveUri(line, baseUrl),
                            bandwidth = attrs["BANDWIDTH"]?.toLongOrNull() ?: attrs["AVERAGE-BANDWIDTH"]?.toLongOrNull(),
                            resolution = attrs["RESOLUTION"],
                            codecs = attrs["CODECS"],
                            audioGroup = attrs["AUDIO"],
                            subtitleGroup = attrs["SUBTITLES"],
                        ),
                    )
                }
            }
        }
        return MasterPlaylist(
            baseUrl = baseUrl,
            variants = variants,
            audioRenditions = audioRenditions,
            subtitleRenditions = subtitleRenditions,
            hasDrm = drmMessage != null,
            drmMessage = drmMessage,
        )
    }

    private fun parseMedia(lines: List<String>, baseUrl: String): MediaPlaylist {
        var targetDuration = 0.0
        var mediaSequence = 0L
        var endList = false
        var playlistType: String? = null
        var totalDuration = 0.0
        val segments = mutableListOf<HlsSegment>()
        var pendingDuration: Double? = null
        var pendingByteRange: ByteRange? = null
        var pendingDiscontinuity = false
        var pendingMap: HlsMap? = null
        var mapSeen = false
        var currentKey: HlsKey? = null
        var drmMessage: String? = null
        val lastEndByUri = HashMap<String, Long>()

        for (line in lines) {
            if (line.startsWith("#")) {
                when {
                    line.startsWith("#EXT-X-TARGETDURATION:") ->
                        targetDuration = line.substringAfter(':').trim().toDoubleOrNull() ?: 0.0

                    line.startsWith("#EXT-X-MEDIA-SEQUENCE:") ->
                        mediaSequence = line.substringAfter(':').trim().toLongOrNull() ?: 0L

                    line == "#EXT-X-ENDLIST" -> endList = true

                    line.startsWith("#EXT-X-PLAYLIST-TYPE:") -> playlistType = line.substringAfter(':').trim()

                    line.startsWith("#EXTINF:") -> {
                        val duration = line.substringAfter(':').substringBefore(',').trim().toDoubleOrNull()
                        pendingDuration = duration ?: throw AppException(
                            "PLAYLIST_UNSUPPORTED", "EXTINF 时长无法解析：$line",
                        )
                    }

                    line.startsWith("#EXT-X-BYTERANGE:") ->
                        pendingByteRange = parseByteRange(line.substringAfter(':').trim())

                    line.startsWith("#EXT-X-DISCONTINUITY") && !line.startsWith("#EXT-X-DISCONTINUITY-SEQUENCE") ->
                        pendingDiscontinuity = true

                    line.startsWith("#EXT-X-MAP:") -> {
                        val attrs = parseAttributes(line.substringAfter(':'))
                        val uri = attrs["URI"]?.takeIf { it.isNotBlank() }
                            ?: throw AppException("PLAYLIST_UNSUPPORTED", "EXT-X-MAP 缺少 URI。")
                        val br = attrs["BYTERANGE"]?.let { text ->
                            val parsed = parseByteRange(text)
                            if (parsed.offset >= 0) parsed else parsed.copy(offset = 0)
                        }
                        pendingMap = HlsMap(uri = resolveUri(uri, baseUrl), byteRange = br)
                        mapSeen = true
                    }

                    line.startsWith("#EXT-X-SESSION-KEY:") -> drmMessage = SESSION_KEY_MESSAGE

                    line.startsWith("#EXT-X-KEY:") -> {
                        val attrs = parseAttributes(line.substringAfter(':'))
                        val method = (attrs["METHOD"] ?: "AES-128").uppercase()
                        if (method == "NONE") {
                            currentKey = null
                        } else {
                            val keyFormat = attrs["KEYFORMAT"] ?: "identity"
                            val drm = detectDrm(method, keyFormat)
                            if (drm != null) {
                                drmMessage = drm
                                currentKey = null
                            } else {
                                val uri = attrs["URI"]?.takeIf { it.isNotBlank() }
                                    ?: throw AppException(
                                        "PLAYLIST_UNSUPPORTED", "EXT-X-KEY 缺少 URI，无法获取 AES-128 密钥。",
                                    )
                                val resolved = if (uri.startsWith("data:")) uri else resolveUri(uri, baseUrl)
                                currentKey = HlsKey(
                                    method = "AES-128",
                                    uri = resolved,
                                    ivHex = attrs["IV"]?.let { validateIv(it) },
                                )
                            }
                        }
                    }

                    // LL-HLS 的 PART/PRELOAD/SERVER-CONTROL/RENDITION-REPORT 等标签不参与下载，
                    // 忽略它们并仅使用完整分片；其他未知标签按 HLS 规范也可安全忽略。
                    else -> Unit
                }
                continue
            }

            val uri = resolveUri(line, baseUrl)
            val byteRange = pendingByteRange?.let { range ->
                val offset = if (range.offset >= 0) range.offset else lastEndByUri[uri] ?: 0L
                lastEndByUri[uri] = offset + range.length
                ByteRange(length = range.length, offset = offset)
            }
            val duration = pendingDuration ?: 0.0
            segments.add(
                HlsSegment(
                    index = segments.size,
                    mediaSequence = mediaSequence + segments.size,
                    uri = uri,
                    duration = duration,
                    byteRange = byteRange,
                    key = currentKey,
                    map = pendingMap,
                    discontinuity = pendingDiscontinuity,
                ),
            )
            totalDuration += duration
            pendingDuration = null
            pendingByteRange = null
            pendingDiscontinuity = false
        }

        return MediaPlaylist(
            baseUrl = baseUrl,
            targetDuration = targetDuration,
            mediaSequence = mediaSequence,
            endList = endList,
            playlistType = playlistType,
            segments = segments,
            totalDuration = totalDuration,
            hasDrm = drmMessage != null,
            drmMessage = drmMessage,
            hasMap = mapSeen,
        )
    }

    private fun detectDrm(method: String, keyFormat: String): String? {
        if (method.startsWith("SAMPLE-AES")) {
            return "该播放列表使用了 SAMPLE-AES 加密，Sample-AES 变体不受支持。"
        }
        if (keyFormat != "identity") {
            val lower = keyFormat.lowercase()
            return when {
                lower.contains("widevine") || lower.contains("edef8ba9-79d6-4ace-a3c8-27dcd51d21ed") ->
                    "检测到 Widevine DRM，本工具不下载受 DRM 保护的内容。"
                lower.contains("fairplay") || lower == "com.apple.streamingkeydelivery" ||
                    lower.contains("94ce86fb-07ff-4f43-adb8-93d2fa968ca2") ->
                    "检测到 FairPlay DRM，本工具不下载受 DRM 保护的内容。"
                lower.contains("playready") || lower.contains("9a04f079-9840-4286-ab92-e65be0885f95") ->
                    "检测到 PlayReady DRM，本工具不下载受 DRM 保护的内容。"
                else -> "检测到未知 DRM 密钥格式（KEYFORMAT=$keyFormat），本工具不下载受 DRM 保护的内容。"
            }
        }
        if (method != "AES-128") {
            return "不支持的加密方式：$method（仅支持 AES-128 与未加密流）。"
        }
        return null
    }

    private fun validateIv(text: String): String {
        val trimmed = text.trim()
        val hex = if (trimmed.startsWith("0x", ignoreCase = true)) trimmed.substring(2) else trimmed
        if (!IV_REGEX.matches(hex)) {
            throw AppException("PLAYLIST_UNSUPPORTED", "EXT-X-KEY 的 IV 不是有效的十六进制值：$trimmed")
        }
        return hex.lowercase().padStart(32, '0')
    }

    /** 返回的 offset 中 -1 表示未写 @ 偏移，稍后按同 URI 上一分片末尾自动递进。 */
    private fun parseByteRange(text: String): ByteRange {
        val match = BYTE_RANGE_REGEX.matchEntire(text.trim())
            ?: throw AppException("PLAYLIST_UNSUPPORTED", "无法解析 BYTERANGE：$text")
        val length = match.groupValues[1].toLong()
        val offset = match.groupValues[2].toLongOrNull() ?: -1L
        return ByteRange(length = length, offset = offset)
    }

    private fun parseAttributes(payload: String): Map<String, String> {
        val out = LinkedHashMap<String, String>()
        var i = 0
        val n = payload.length
        while (i < n) {
            while (i < n && (payload[i] == ',' || payload[i] == ' ')) i++
            if (i >= n) break
            val eq = payload.indexOf('=', i)
            if (eq < 0) break
            val key = payload.substring(i, eq).trim()
            i = eq + 1
            val value: String
            if (i < n && payload[i] == '"') {
                i++
                val sb = StringBuilder()
                while (i < n) {
                    val c = payload[i]
                    if (c == '\\' && i + 1 < n) {
                        sb.append(payload[i + 1])
                        i += 2
                        continue
                    }
                    if (c == '"') {
                        i++
                        break
                    }
                    sb.append(c)
                    i++
                }
                value = sb.toString()
            } else {
                val start = i
                while (i < n && payload[i] != ',') i++
                value = payload.substring(start, i).trim()
            }
            out[key] = value
            if (i < n && payload[i] == ',') i++
        }
        return out
    }

    private fun resolveUri(uri: String, base: String): String {
        return try {
            URL(URL(base), uri).toString()
        } catch (e: Exception) {
            throw AppException("PLAYLIST_UNSUPPORTED", "无法解析播放列表中的 URI：$uri")
        }
    }
}
