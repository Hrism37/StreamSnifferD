package com.streamsnifferd.app.keys

import com.streamsnifferd.app.common.AppException
import com.streamsnifferd.app.hls.HlsKey
import javax.crypto.Cipher
import javax.crypto.spec.IvParameterSpec
import javax.crypto.spec.SecretKeySpec

object Aes128 {
    /** 显式 IV 优先；否则按 HLS 规范使用 media sequence 的 16 字节大端表示。 */
    fun ivFor(key: HlsKey, mediaSequence: Long): ByteArray {
        val hex = key.ivHex
        if (hex != null) return hexToBytes(hex)
        val iv = ByteArray(16)
        var value = mediaSequence
        for (i in 15 downTo 0) {
            iv[i] = (value and 0xFF).toByte()
            value = value ushr 8
        }
        return iv
    }

    fun decrypt(data: ByteArray, key: ByteArray, iv: ByteArray): ByteArray {
        if (key.size != 16) {
            throw AppException(
                "KEY_LENGTH_INVALID",
                "密钥长度不正确：AES-128 需要 16 字节，实际得到 ${key.size} 字节。",
            )
        }
        try {
            val cipher = Cipher.getInstance("AES/CBC/PKCS5Padding")
            cipher.init(Cipher.DECRYPT_MODE, SecretKeySpec(key, "AES"), IvParameterSpec(iv))
            return cipher.doFinal(data)
        } catch (e: Exception) {
            throw AppException(
                "DECRYPT_FAILED",
                "分片解密失败：密钥不正确或分片不是标准 AES-128-CBC；可尝试手动填写密钥。",
            )
        }
    }

    fun hexToBytes(hex: String): ByteArray {
        if (hex.length % 2 != 0 || !hex.all { it.isDigit() || it.lowercaseChar() in 'a'..'f' }) {
            throw AppException("PLAYLIST_UNSUPPORTED", "IV 不是有效的十六进制值：$hex")
        }
        return ByteArray(hex.length / 2) { i -> hex.substring(i * 2, i * 2 + 2).toInt(16).toByte() }
    }
}
