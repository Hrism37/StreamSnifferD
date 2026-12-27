package com.streamsnifferd.app.keys

import com.streamsnifferd.app.common.AppException
import java.util.Base64

/**
 * AES-128 密钥归一化：16 字节原始密钥、32 位十六进制（0x/冒号/空白分隔均可）或 Base64。
 * 逻辑与桌面端 src/main/keys/keyFormat.ts 的 normalizeKeyResponse 保持一致。
 */
object KeyFormat {
    private const val KEY_BYTES = 16
    private val HEX_REGEX = Regex("^[0-9a-fA-F]+$")
    private val BASE64_REGEX = Regex("^[A-Za-z0-9+/=_-]+$")

    fun normalize(body: ByteArray): ByteArray {
        if (body.isEmpty()) invalidFormat()
        if (body.size == KEY_BYTES) return body.copyOf()
        if (!isTextLike(body)) invalidLength(body.size)

        var text = String(body, Charsets.UTF_8).trim()
        if (text.length >= 2) {
            val first = text.first()
            val last = text.last()
            if ((first == '"' && last == '"') || (first == '\'' && last == '\'')) {
                text = text.substring(1, text.length - 1).trim()
            }
        }
        if (text.isEmpty()) invalidFormat()

        val compact = text.replace(Regex("^0[xX]"), "").replace(Regex("[\\s:]"), "")
        if (compact.isNotEmpty() && HEX_REGEX.matches(compact)) {
            if (compact.length != 32) invalidLength(compact.length / 2)
            return ByteArray(KEY_BYTES) { i ->
                compact.substring(i * 2, i * 2 + 2).toInt(16).toByte()
            }
        }

        if (!BASE64_REGEX.matches(text)) invalidFormat()
        val normalized = text.replace('-', '+').replace('_', '/').replace(Regex("=+$"), "")
        if (normalized.length % 4 == 1) invalidFormat()
        val padded = normalized.padEnd(((normalized.length + 3) / 4) * 4, '=')
        val decoded = try {
            Base64.getDecoder().decode(padded)
        } catch (e: IllegalArgumentException) {
            invalidFormat()
        }
        if (decoded.isEmpty()) invalidFormat()
        if (decoded.size != KEY_BYTES) invalidLength(decoded.size)
        return decoded
    }

    private fun isTextLike(bytes: ByteArray): Boolean = bytes.all { value ->
        val c = value.toInt() and 0xFF
        c == 0x09 || c == 0x0A || c == 0x0D || (c in 0x20..0x7E)
    }

    private fun invalidFormat(): Nothing = throw AppException(
        "KEY_FORMAT_INVALID",
        "密钥格式无法识别（支持 16 字节原始密钥、32 位十六进制或 Base64）；请改用「手动密钥」粘贴正确内容。",
    )

    private fun invalidLength(actualBytes: Int): Nothing = throw AppException(
        "KEY_LENGTH_INVALID",
        "密钥长度不正确：AES-128 需要 16 字节，实际得到 $actualBytes 字节。",
    )
}
