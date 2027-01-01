package com.streamsnifferd.app.hls

data class HlsKey(
    val method: String,
    val uri: String,
    val ivHex: String? = null,
)

data class ByteRange(val length: Long, val offset: Long)

data class HlsMap(val uri: String, val byteRange: ByteRange? = null)

data class HlsSegment(
    val index: Int,
    val mediaSequence: Long,
    val uri: String,
    val duration: Double,
    val byteRange: ByteRange? = null,
    val key: HlsKey? = null,
    val map: HlsMap? = null,
    val discontinuity: Boolean = false,
)

data class HlsVariant(
    val uri: String,
    val bandwidth: Long? = null,
    val resolution: String? = null,
    val codecs: String? = null,
    val audioGroup: String? = null,
    val subtitleGroup: String? = null,
)

/** EXT-X-MEDIA 中的独立音轨/字幕轨。 */
data class HlsRendition(
    val type: String,
    val groupId: String,
    val name: String,
    val language: String? = null,
    val uri: String? = null,
    val isDefault: Boolean = false,
    val autoselect: Boolean = false,
    val forced: Boolean = false,
)

data class MediaPlaylist(
    val baseUrl: String,
    val targetDuration: Double,
    val mediaSequence: Long,
    val endList: Boolean,
    val playlistType: String?,
    val segments: List<HlsSegment>,
    val totalDuration: Double,
    val hasDrm: Boolean,
    val drmMessage: String?,
    val hasMap: Boolean,
)

data class MasterPlaylist(
    val baseUrl: String,
    val variants: List<HlsVariant>,
    val audioRenditions: List<HlsRendition> = emptyList(),
    val subtitleRenditions: List<HlsRendition> = emptyList(),
    val hasDrm: Boolean,
    val drmMessage: String?,
)

sealed interface ParsedPlaylist {
    data class Master(val master: MasterPlaylist) : ParsedPlaylist
    data class Media(val media: MediaPlaylist) : ParsedPlaylist
}
