package com.arieldrop.app.core.document

import java.nio.ByteBuffer
import java.nio.CharBuffer
import java.nio.charset.Charset
import java.nio.charset.CodingErrorAction

/** CP949, which older Korean programs write. The name differs between systems. */
private val Cp949: Charset by lazy {
    listOf("x-windows-949", "ms949", "EUC-KR")
        .firstNotNullOfOrNull { name -> runCatching { Charset.forName(name) }.getOrNull() }
        ?: Charsets.UTF_8
}

private const val UTF8_CHECK_CHARS = 8 * 1024

/** How many bytes a UTF-8 character that starts with this byte takes. 0 when none does. */
private fun utf8Length(first: Int): Int = when (first) {
    in 0x00..0x7F -> 1
    in 0xC2..0xDF -> 2
    in 0xE0..0xEF -> 3
    in 0xF0..0xF4 -> 4
    else -> 0
}

private fun ByteArray.unsigned(index: Int): Int = this[index].toInt() and 0xFF

/** True when nothing breaks the rules of UTF-8, apart from a character that is cut off at the end. */
private fun isUtf8(bytes: ByteArray, from: Int): Boolean {
    val decoder = Charsets.UTF_8.newDecoder()
        .onMalformedInput(CodingErrorAction.REPORT)
        .onUnmappableCharacter(CodingErrorAction.REPORT)
    val source = ByteBuffer.wrap(bytes, from, bytes.size - from)
    val target = CharBuffer.allocate(UTF8_CHECK_CHARS)
    while (true) {
        val result = decoder.decode(source, target, false)
        if (result.isError) return false
        if (result.isUnderflow) return true
        target.clear()
    }
}

/**
 * Decodes a text that arrives in pieces. Without a byte order mark it is UTF-8 or, failing that,
 * CP949. What it is gets decided at the first character beyond ASCII, however late that comes.
 */
internal class TextPieceDecoder private constructor(
    private var charset: Charset?,
    private var started: Boolean,
    private var held: ByteArray,
    private var endedInReturn: Boolean,
) {
    constructor() : this(charset = null, started = false, held = ByteArray(0), endedInReturn = false)

    /** Goes on from here without changing this one. */
    fun fork() = TextPieceDecoder(charset, started, held, endedInReturn)

    /** Every line ending comes out as `\n`. */
    fun decode(piece: ByteArray, last: Boolean): String {
        val bytes = if (held.isEmpty()) piece else held + piece
        held = ByteArray(0)
        return joinLines(decodeBytes(bytes, last), last)
    }

    private fun decodeBytes(bytes: ByteArray, last: Boolean): String {
        var from = 0
        if (!started) {
            if (bytes.size < 3 && !last) {
                held = bytes
                return ""
            }
            started = true
            from = readMark(bytes)
        }
        if (charset == null) {
            val beyond = (from until bytes.size).firstOrNull { bytes.unsigned(it) >= 0x80 }
                ?: return String(bytes, from, bytes.size - from, Charsets.US_ASCII)
            // A character cut off right here tells nothing yet.
            val isCutOff = utf8Length(bytes.unsigned(beyond)) > bytes.size - beyond
            if (isCutOff && !last) {
                held = bytes.copyOfRange(beyond, bytes.size)
                return String(bytes, from, beyond - from, Charsets.US_ASCII)
            }
            charset = if (!isCutOff && isUtf8(bytes, beyond)) Charsets.UTF_8 else Cp949
        }
        val decodedWith = checkNotNull(charset)
        val end = if (last) bytes.size else wholeCharactersEnd(bytes, from, decodedWith)
        if (end < bytes.size) held = bytes.copyOfRange(end, bytes.size)
        return String(bytes, from, end - from, decodedWith)
    }

    /** Length of the byte order mark, which also tells the encoding. */
    private fun readMark(bytes: ByteArray): Int {
        fun startsWith(vararg mark: Int) = bytes.size >= mark.size && mark.indices.all { bytes.unsigned(it) == mark[it] }
        return when {
            startsWith(0xEF, 0xBB, 0xBF) -> 3.also { charset = Charsets.UTF_8 }
            startsWith(0xFF, 0xFE) -> 2.also { charset = Charsets.UTF_16LE }
            startsWith(0xFE, 0xFF) -> 2.also { charset = Charsets.UTF_16BE }
            else -> 0
        }
    }

    /** Where the last character ends that is there as a whole. The rest waits for the next piece. */
    private fun wholeCharactersEnd(bytes: ByteArray, from: Int, charset: Charset): Int = when (charset) {
        Charsets.UTF_8 -> {
            val lead = (bytes.size - 1 downTo maxOf(from, bytes.size - 3))
                .firstOrNull { bytes.unsigned(it) and 0xC0 != 0x80 }
            if (lead != null && utf8Length(bytes.unsigned(lead)) > bytes.size - lead) lead else bytes.size
        }
        Charsets.UTF_16LE, Charsets.UTF_16BE -> {
            val end = bytes.size - (bytes.size - from) % 2
            val high = if (charset == Charsets.UTF_16LE) end - 1 else end - 2
            // The first half of a surrogate pair.
            if (end - from >= 2 && bytes.unsigned(high) and 0xFC == 0xD8) end - 2 else end
        }
        else -> {
            var at = from
            while (at < bytes.size) at += if (bytes.unsigned(at) in 0x81..0xFE) 2 else 1
            if (at > bytes.size) bytes.size - 1 else bytes.size
        }
    }

    /** Also joins the two halves of a line ending that two pieces share. */
    private fun joinLines(text: String, last: Boolean): String {
        var joined = if (endedInReturn) "\r$text" else text
        endedInReturn = !last && joined.endsWith('\r')
        if (endedInReturn) joined = joined.dropLast(1)
        return if ('\r' in joined) joined.replace("\r\n", "\n").replace('\r', '\n') else joined
    }
}
