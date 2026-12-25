package com.arieldrop.app.core.document

import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.ByteArrayInputStream
import java.io.IOException

class TextLoaderTest {
    private class Bytes(private val content: ByteArray) : DocumentBytes {
        val reads = mutableListOf<Long>()
        var failsNext = false

        override suspend fun read(offset: Long, maxBytes: Int): DocumentPiece {
            reads += offset
            if (failsNext) {
                failsNext = false
                throw IOException("lost")
            }
            val end = minOf(offset.toInt() + maxBytes, content.size)
            return DocumentPiece(content.copyOfRange(offset.toInt(), end), isLast = end == content.size)
        }

        override fun close() = Unit
    }

    private fun TextLoader.readAll(): List<TextRow> = runBlocking {
        buildList { while (!isFinished) next { addAll(it) } }
    }

    private fun rows(text: String, name: String = "a.txt") = TextLoader(Bytes(text.toByteArray()), highlighterFor(name)).readAll()

    private fun List<TextRow>.joined() = joinToString("") { if (it.endsLine) it.text + "\n" else it.text }

    @Test
    fun numbersLinesAsTheWebDoes() {
        assertEquals(listOf(1 to "a", 2 to "", 3 to "b"), rows("a\r\n\nb").map { it.number to it.text })
        // The line ending of the last line opens no further one.
        assertEquals(listOf(1 to "a"), rows("a\n").map { it.number to it.text })
        assertEquals(listOf(1 to ""), rows("").map { it.number to it.text })
        listOf("a\n\nb", "a\n", "a\n\n", "", "\n").forEach { assertEquals(it, rows(it).joined()) }
    }

    @Test
    fun joinsLinesAndCharactersThatPiecesShare() {
        // Hangul takes three bytes, so the pieces of 256 KiB end within a character.
        val text = (1..60_000).joinToString("\r\n") { "$it 가나다" }
        val shown = rows(text)
        assertEquals(60_000, shown.size)
        assertEquals((1..60_000).toList(), shown.map { it.number })
        assertEquals(text.replace("\r\n", "\n"), shown.joined())
    }

    @Test
    fun cutsAVeryLongLineIntoRows() {
        val text = "[" + (1..150_000).joinToString(",") { "\"value😀\"" } + "]\nnext"
        val shown = rows(text, "a.json")
        assertTrue(shown.all { it.text.length <= MAX_ROW_LENGTH })
        assertEquals(listOf(1, 2), shown.mapNotNull { it.number })
        assertEquals(text, shown.joined())
        assertTrue(shown.none { it.text.isNotEmpty() && it.text.last().isHighSurrogate() })
        shown.forEach { row -> row.spans.forEach { assertTrue(it.start < it.end && it.end <= row.text.length) } }
        assertEquals(TokenSpan(1, 10, TokenKind.STR), shown.first().spans.first())
    }

    @Test
    fun keepsColorsOverPieces() {
        val shown = rows("/* open\n" + "x".repeat(TEXT_PIECE_BYTES) + "\nend */ 1", "a.js")
        assertEquals(listOf(TokenSpan(0, 6, TokenKind.COM), TokenSpan(7, 8, TokenKind.NUM)), shown.last().spans)
    }

    @Test
    fun aFailedPieceCanBeReadAgain() = runBlocking {
        val text = "a".repeat(TEXT_PIECE_BYTES) + "\nb"
        val bytes = Bytes(text.toByteArray())
        val loader = TextLoader(bytes, null)
        val shown = mutableListOf<TextRow>()
        loader.next { shown += it }
        bytes.failsNext = true
        assertThrows(IOException::class.java) { runBlocking { loader.next { shown += it } } }
        loader.next { shown += it }
        assertEquals(text, shown.joined())
        assertEquals(listOf(0L, TEXT_PIECE_BYTES.toLong(), TEXT_PIECE_BYTES.toLong()), bytes.reads)
    }

    @Test
    fun readsTheRestWithoutShowingIt() = runBlocking {
        val text = (1..60_000).joinToString("\n") { "$it 가나다" } + "\n"
        val rest = Bytes(text.toByteArray())
        val loader = TextLoader(Bytes(text.toByteArray()), null)
        val shown = mutableListOf<TextRow>()
        loader.next { shown += it }
        val copied = StringBuilder()
        loader.readRest({ rest }, shown = { copied.append(shown.joined()) }, onText = { copied.append(it) })
        assertEquals(text, copied.toString())
        assertFalse("What is shown must not be asked for again", 0L in rest.reads)
        assertFalse(loader.isFinished)
        // The text on the screen goes on where it was.
        while (!loader.isFinished) loader.next { shown += it }
        assertEquals(text, shown.joined())
    }

    @Test
    fun streamsStartAnewAfterAFailure() = runBlocking {
        val content = ByteArray(1_000) { it.toByte() }
        var opened = 0
        val bytes = StreamBytes {
            opened++
            if (opened == 1) {
                object : ByteArrayInputStream(content) {
                    override fun read(b: ByteArray, off: Int, len: Int): Int =
                        if (pos >= 600) throw IOException("lost") else super.read(b, off, minOf(len, 600 - pos))
                }
            } else {
                ByteArrayInputStream(content)
            }
        }
        assertEquals(400, bytes.read(0, 400).bytes.size)
        assertThrows(IOException::class.java) { runBlocking { bytes.read(400, 400) } }
        val piece = bytes.read(400, 400)
        assertTrue(piece.bytes.contentEquals(content.copyOfRange(400, 800)))
        assertFalse(piece.isLast)
        assertTrue(bytes.read(800, 400).isLast)
        assertEquals(2, opened)
        bytes.close()
        assertThrows(IOException::class.java) { runBlocking { bytes.read(1_000, 1) } }
        Unit
    }
}
