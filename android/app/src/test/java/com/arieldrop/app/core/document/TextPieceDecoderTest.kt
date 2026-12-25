package com.arieldrop.app.core.document

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class TextPieceDecoderTest {
    private fun bytes(vararg values: Int) = ByteArray(values.size) { values[it].toByte() }

    /** 가나다 in CP949. */
    private val cp949 = bytes(0xB0, 0xA1, 0xB3, 0xAA, 0xB4, 0xD9)

    private fun decodeIn(bytes: ByteArray, size: Int): String {
        val decoder = TextPieceDecoder()
        var at = 0
        return buildString {
            do {
                val end = minOf(at + size, bytes.size)
                append(decoder.decode(bytes.copyOfRange(at, end), last = end == bytes.size))
                at = end
            } while (at < bytes.size)
        }
    }

    @Test
    fun readsEveryEncodingInPiecesOfAnySize() {
        for (size in listOf(1, 2, 3, 5, 7, 1000)) {
            fun check(expected: String, bytes: ByteArray) = assertEquals("pieces of $size", expected, decodeIn(bytes, size))
            check("abc 가나다 😀\n끝\n", "abc 가나다 😀\r\n끝\r".toByteArray())
            check("plain ascii first\n가나다\nend", "plain ascii first\r\n".toByteArray() + cp949 + "\r\nend".toByteArray())
            check("가", bytes(0xEF, 0xBB, 0xBF) + "가".toByteArray())
            check("가\n", bytes(0xFF, 0xFE, 0x00, 0xAC, 0x0A, 0x00))
            check("가😀", bytes(0xFF, 0xFE) + "가😀".toByteArray(Charsets.UTF_16LE))
            check("가😀", bytes(0xFE, 0xFF) + "가😀".toByteArray(Charsets.UTF_16BE))
            check("", ByteArray(0))
        }
    }

    @Test
    fun readsTheExtendedHangulOfCp949() {
        // 똠방각하: the first letter is not in EUC-KR.
        assertEquals("똠방각하", decodeIn(bytes(0x8C, 0x63, 0xB9, 0xE6, 0xB0, 0xA2, 0xC7, 0xCF), 3))
    }

    @Test
    fun survivesAFileCutOffWithinACharacter() {
        assertTrue(decodeIn("가".toByteArray().copyOf(2), 10).isNotEmpty())
        assertEquals("가나\uFFFD", decodeIn("가나".toByteArray() + bytes(0xEA), 10))
    }

    @Test
    fun goesOnFromAForkWithoutChangingTheOriginal() {
        val text = "가\r\n나".toByteArray()
        val decoder = TextPieceDecoder()
        assertEquals("가", decoder.decode(text.copyOf(4), last = false))
        val rest = text.copyOfRange(4, text.size)
        repeat(2) { assertEquals("\n나", decoder.fork().decode(rest, last = true)) }
        assertEquals("\n나", decoder.decode(rest, last = true))
    }
}
