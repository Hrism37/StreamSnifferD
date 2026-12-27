package com.streamsnifferd.app.keys

import com.streamsnifferd.app.common.AppException
import com.streamsnifferd.app.hls.HlsKey
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotSame
import org.junit.Test
import org.junit.Assert.fail
import javax.crypto.Cipher
import javax.crypto.spec.IvParameterSpec
import javax.crypto.spec.SecretKeySpec

private fun expectCode(expectedCode: String, block: () -> Unit): AppException {
    try {
        block()
    } catch (e: AppException) {
        assertEquals(expectedCode, e.code)
        return e
    }
    fail("Expected AppException($expectedCode) but nothing was thrown")
    throw AssertionError("unreachable")
}

private fun hexBytes(vararg values: Int): ByteArray = ByteArray(values.size) { values[it].toByte() }

class KeyFormatAndAesTest {

    // ---------- KeyFormat：16 字节原始密钥 ----------

    @Test
    fun normalizeKeepsRaw16ByteKey() {
        val raw = ByteArray(16) { it.toByte() } // 含控制字符，不是文本
        val result = KeyFormat.normalize(raw)
        assertArrayEquals(raw, result)
        assertNotSame(raw, result) // 返回副本，不暴露调用方数组
    }

    @Test
    fun normalizeTreats16ByteTextAsRawKeyNotHex() {
        // 16 字节输入按原始密钥处理，不会当成 32 位 hex / Base64 文本解码
        val raw = "0123456789abcdef".toByteArray(Charsets.UTF_8)
        assertEquals(16, raw.size)
        assertArrayEquals(raw, KeyFormat.normalize(raw))
    }

    // ---------- KeyFormat：hex ----------

    @Test
    fun normalizeParses32CharHex() {
        val expected = hexBytes(0x00, 0x11, 0x22, 0x33, 0x44, 0x55, 0x66, 0x77, 0x88, 0x99, 0xAA, 0xBB, 0xCC, 0xDD, 0xEE, 0xFF)

        assertArrayEquals(expected, KeyFormat.normalize("00112233445566778899aabbccddeeff".toByteArray(Charsets.UTF_8)))
        assertArrayEquals(expected, KeyFormat.normalize("00112233445566778899AABBCCDDEEFF".toByteArray(Charsets.UTF_8)))
    }

    @Test
    fun normalizeParsesHexWithPrefixSeparatorsAndQuotes() {
        val expected = hexBytes(0x00, 0x11, 0x22, 0x33, 0x44, 0x55, 0x66, 0x77, 0x88, 0x99, 0xAA, 0xBB, 0xCC, 0xDD, 0xEE, 0xFF)

        assertArrayEquals(
            expected,
            KeyFormat.normalize("0x00112233445566778899aabbccddeeff".toByteArray(Charsets.UTF_8)),
        )
        assertArrayEquals(
            expected,
            KeyFormat.normalize("0X00112233445566778899AABBCCDDEEFF".toByteArray(Charsets.UTF_8)),
        )
        assertArrayEquals(
            expected,
            KeyFormat.normalize("00:11:22:33:44:55:66:77:88:99:aa:bb:cc:dd:ee:ff".toByteArray(Charsets.UTF_8)),
        )
        assertArrayEquals(
            expected,
            KeyFormat.normalize("00 11 22 33 44 55 66 77 88 99 aa bb cc dd ee ff".toByteArray(Charsets.UTF_8)),
        )
        assertArrayEquals(
            expected,
            KeyFormat.normalize("  \"0x00112233445566778899AABBCCDDEEFF\"  \n".toByteArray(Charsets.UTF_8)),
        )
        assertArrayEquals(
            expected,
            KeyFormat.normalize("0X00:11:22:33:44:55:66:77:88:99:AA:BB:CC:DD:EE:FF".toByteArray(Charsets.UTF_8)),
        )
    }

    // ---------- KeyFormat：Base64 ----------

    @Test
    fun normalizeParsesStandardBase64WithAndWithoutPadding() {
        val expected = ByteArray(16) { it.toByte() }

        assertArrayEquals(
            expected,
            KeyFormat.normalize("AAECAwQFBgcICQoLDA0ODw==".toByteArray(Charsets.UTF_8)),
        )
        assertArrayEquals(
            expected,
            KeyFormat.normalize("AAECAwQFBgcICQoLDA0ODw".toByteArray(Charsets.UTF_8)),
        )
        assertArrayEquals(
            expected,
            KeyFormat.normalize("  AAECAwQFBgcICQoLDA0ODw==  \r\n".toByteArray(Charsets.UTF_8)),
        )
    }

    @Test
    fun normalizeParsesUrlSafeBase64() {
        val expected = hexBytes(
            0xFB, 0xEF, 0xBE, 0xAD, 0xDE, 0xAD, 0xBE, 0xEF,
            0x00, 0x11, 0x22, 0x33, 0x44, 0x55, 0x66, 0x77,
        )

        // URL-safe 字符：- 和 _
        assertArrayEquals(
            expected,
            KeyFormat.normalize("----rd6tvu8AESIzRFVmdw==".toByteArray(Charsets.UTF_8)),
        )
        assertArrayEquals(
            expected,
            KeyFormat.normalize("----rd6tvu8AESIzRFVmdw".toByteArray(Charsets.UTF_8)),
        )
        // 同一密钥的标准 Base64（+ 与 /）也应接受
        assertArrayEquals(
            expected,
            KeyFormat.normalize("++++rd6tvu8AESIzRFVmdw==".toByteArray(Charsets.UTF_8)),
        )
    }

    // ---------- KeyFormat：错误 ----------

    @Test
    fun normalizeRejectsWrongHexLength() {
        // 30 位 hex = 15 字节
        expectCode("KEY_LENGTH_INVALID") {
            KeyFormat.normalize("00112233445566778899aabbccddee".toByteArray(Charsets.UTF_8))
        }
        // 34 位 hex = 17 字节
        expectCode("KEY_LENGTH_INVALID") {
            KeyFormat.normalize("00112233445566778899aabbccddeeff00".toByteArray(Charsets.UTF_8))
        }
        // 31 位 hex（奇数位）
        expectCode("KEY_LENGTH_INVALID") {
            KeyFormat.normalize("00112233445566778899aabbccddeef".toByteArray(Charsets.UTF_8))
        }
        // 带 0x 前缀的 30 位 hex
        expectCode("KEY_LENGTH_INVALID") {
            KeyFormat.normalize("0x00112233445566778899aabbccddee".toByteArray(Charsets.UTF_8))
        }
    }

    @Test
    fun normalizeRejectsWrongBase64Length() {
        // 8 字节
        expectCode("KEY_LENGTH_INVALID") {
            KeyFormat.normalize("AAECAwQFBgc=".toByteArray(Charsets.UTF_8))
        }
        // 15 字节
        expectCode("KEY_LENGTH_INVALID") {
            KeyFormat.normalize("AAECAwQFBgcICQoLDA0O".toByteArray(Charsets.UTF_8))
        }
        // 17 字节
        expectCode("KEY_LENGTH_INVALID") {
            KeyFormat.normalize("AAECAwQFBgcICQoLDA0ODxA=".toByteArray(Charsets.UTF_8))
        }
    }

    @Test
    fun normalizeRejectsInvalidFormat() {
        // 空内容
        expectCode("KEY_FORMAT_INVALID") { KeyFormat.normalize(ByteArray(0)) }
        // 仅空白
        expectCode("KEY_FORMAT_INVALID") { KeyFormat.normalize("   \n\t ".toByteArray(Charsets.UTF_8)) }
        // 含非 hex / 非 Base64 字符
        expectCode("KEY_FORMAT_INVALID") { KeyFormat.normalize("not a key!!!".toByteArray(Charsets.UTF_8)) }
        expectCode("KEY_FORMAT_INVALID") { KeyFormat.normalize("hello@world".toByteArray(Charsets.UTF_8)) }
        // Base64 长度 % 4 == 1（且含非 hex 字符，避免被当成 hex）
        expectCode("KEY_FORMAT_INVALID") { KeyFormat.normalize("GGGGG".toByteArray(Charsets.UTF_8)) }
        // 引号包裹但内容为空
        expectCode("KEY_FORMAT_INVALID") { KeyFormat.normalize("\"\"".toByteArray(Charsets.UTF_8)) }
    }

    @Test
    fun normalizeRejectsRawBinaryOfWrongLength() {
        // 非文本二进制且不是 16 字节
        expectCode("KEY_LENGTH_INVALID") { KeyFormat.normalize(ByteArray(15) { it.toByte() }) }
        expectCode("KEY_LENGTH_INVALID") { KeyFormat.normalize(ByteArray(17) { it.toByte() }) }
    }

    // ---------- Aes128：ivFor ----------

    @Test
    fun ivForUsesExplicitIvFromKey() {
        val key = HlsKey("AES-128", "https://example.com/key.bin", ivHex = "000102030405060708090a0b0c0d0e0f")

        assertArrayEquals(
            Aes128.hexToBytes("000102030405060708090a0b0c0d0e0f"),
            Aes128.ivFor(key, mediaSequence = 99L),
        )
        // 显式 IV 优先于 media sequence
        assertArrayEquals(
            Aes128.hexToBytes("000102030405060708090a0b0c0d0e0f"),
            Aes128.ivFor(key, mediaSequence = 0L),
        )
    }

    @Test
    fun ivForDefaultsToBigEndianMediaSequence() {
        val key = HlsKey("AES-128", "https://example.com/key.bin")

        assertArrayEquals(
            Aes128.hexToBytes("00000000000000000000000000000000"),
            Aes128.ivFor(key, 0L),
        )
        assertArrayEquals(
            Aes128.hexToBytes("00000000000000000000000000000001"),
            Aes128.ivFor(key, 1L),
        )
        assertArrayEquals(
            Aes128.hexToBytes("00000000000000000000000000000102"),
            Aes128.ivFor(key, 258L),
        )
        assertArrayEquals(
            Aes128.hexToBytes("000000000000000000000000075bcd15"),
            Aes128.ivFor(key, 123456789L),
        )
    }

    // ---------- Aes128：decrypt ----------

    @Test
    fun decryptRoundTripsAesCbcPkcs5Data() {
        val key = Aes128.hexToBytes("00112233445566778899aabbccddeeff")
        val iv = Aes128.hexToBytes("0f0e0d0c0b0a09080706050403020100")
        val plaintext = "streamsnifferd AES-128-CBC test payload".toByteArray(Charsets.UTF_8)

        val cipher = Cipher.getInstance("AES/CBC/PKCS5Padding")
        cipher.init(Cipher.ENCRYPT_MODE, SecretKeySpec(key, "AES"), IvParameterSpec(iv))
        val ciphertext = cipher.doFinal(plaintext)

        assertEquals(0, ciphertext.size % 16)
        assertArrayEquals(plaintext, Aes128.decrypt(ciphertext, key, iv))
    }

    @Test
    fun decryptRoundTripsEmptyPlaintext() {
        val key = ByteArray(16) { it.toByte() }
        val iv = ByteArray(16) { (15 - it).toByte() }

        val cipher = Cipher.getInstance("AES/CBC/PKCS5Padding")
        cipher.init(Cipher.ENCRYPT_MODE, SecretKeySpec(key, "AES"), IvParameterSpec(iv))
        val ciphertext = cipher.doFinal(ByteArray(0))

        assertEquals(16, ciphertext.size) // PKCS5 对空明文补一整块
        assertArrayEquals(ByteArray(0), Aes128.decrypt(ciphertext, key, iv))
    }

    @Test
    fun decryptThrowsDecryptFailedOnMalformedCiphertext() {
        val key = ByteArray(16) { it.toByte() }
        val iv = ByteArray(16)

        // 长度不是 16 的倍数
        expectCode("DECRYPT_FAILED") { Aes128.decrypt(ByteArray(5), key, iv) }
        expectCode("DECRYPT_FAILED") { Aes128.decrypt(ByteArray(15), key, iv) }

        // 用 NoPadding 加密（末字节 0x66 不是合法 PKCS5 填充），解密必定失败
        val rawCipher = Cipher.getInstance("AES/CBC/NoPadding")
        rawCipher.init(Cipher.ENCRYPT_MODE, SecretKeySpec(key, "AES"), IvParameterSpec(iv))
        val unpadded = rawCipher.doFinal("0123456789abcdef".toByteArray(Charsets.UTF_8))
        expectCode("DECRYPT_FAILED") { Aes128.decrypt(unpadded, key, iv) }

        // IV 长度不对
        val cipher = Cipher.getInstance("AES/CBC/PKCS5Padding")
        cipher.init(Cipher.ENCRYPT_MODE, SecretKeySpec(key, "AES"), IvParameterSpec(iv))
        val valid = cipher.doFinal("hello world".toByteArray(Charsets.UTF_8))
        expectCode("DECRYPT_FAILED") { Aes128.decrypt(valid, key, ByteArray(8)) }
    }

    @Test
    fun decryptRejectsWrongKeyLength() {
        expectCode("KEY_LENGTH_INVALID") {
            Aes128.decrypt(ByteArray(16), ByteArray(15), ByteArray(16))
        }
        expectCode("KEY_LENGTH_INVALID") {
            Aes128.decrypt(ByteArray(16), ByteArray(17), ByteArray(16))
        }
    }

    // ---------- Aes128：hexToBytes ----------

    @Test
    fun hexToBytesParsesHexAndRejectsInvalidInput() {
        assertArrayEquals(
            hexBytes(0x00, 0x0F, 0x10, 0xFF),
            Aes128.hexToBytes("000F10ff"),
        )
        assertArrayEquals(
            ByteArray(16),
            Aes128.hexToBytes("00000000000000000000000000000000"),
        )

        expectCode("PLAYLIST_UNSUPPORTED") { Aes128.hexToBytes("abc") } // 奇数长度
        expectCode("PLAYLIST_UNSUPPORTED") { Aes128.hexToBytes("zz") } // 非 hex 字符
        expectCode("PLAYLIST_UNSUPPORTED") { Aes128.hexToBytes("0g") }
    }
}
