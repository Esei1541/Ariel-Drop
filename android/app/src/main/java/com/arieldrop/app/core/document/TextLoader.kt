package com.arieldrop.app.core.document

import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import java.io.Closeable

internal const val TEXT_PIECE_BYTES = 256 * 1024

/** Colors are worked out over parts of this length, as in the web viewer. */
private const val HIGHLIGHT_LENGTH = 20_000

/** Longer lines are laid out in parts: a line of megabytes would freeze the screen. */
internal const val MAX_ROW_LENGTH = 2_000

class DocumentPiece(val bytes: ByteArray, val isLast: Boolean)

/** Content of a text that is read in parts. */
interface DocumentBytes : Closeable {
    /** Up to [maxBytes] from [offset] on. Offsets only grow. */
    suspend fun read(offset: Long, maxBytes: Int): DocumentPiece
}

/** A line of a text, or a part of a very long one. */
internal class TextRow(
    /** Null for what goes on from the row before. */
    val number: Int?,
    val text: String,
    val spans: List<TokenSpan>,
    /** False when the next row goes on with this line, and for the end of the text. */
    val endsLine: Boolean,
)

/** Reads a text piece by piece and turns it into colored rows. */
internal class TextLoader(
    private val bytes: DocumentBytes,
    private val highlighter: Highlighter?,
    private val dispatcher: CoroutineDispatcher = Dispatchers.Default,
) {
    /** Everything that changes from one piece to the next. */
    private class Progress(
        val offset: Long = 0L,
        val decoder: TextPieceDecoder = TextPieceDecoder(),
        /** Start of a line whose end is not read yet. */
        val rest: String = "",
        /** Rows of the last line that are out already, while the line itself goes on. */
        val restIsContinued: Boolean = false,
        val lineCount: Int = 0,
        val state: LineState? = null,
        val isFinished: Boolean = false,
    )

    private val mutex = Mutex()
    private var progress = Progress()

    val isFinished: Boolean get() = progress.isFinished

    /** Hands the next rows to [onRows], unless the text is at its end. A failed piece can be read again. */
    suspend fun next(onRows: (List<TextRow>) -> Unit) = mutex.withLock {
        val before = progress
        if (before.isFinished) return@withLock
        val piece = bytes.read(before.offset, TEXT_PIECE_BYTES)
        val (after, rows) = withContext(dispatcher) { advance(before, piece) }
        progress = after
        onRows(rows)
    }

    /**
     * Hands the text behind the rows that are out so far to [onText], without making rows of it. Those
     * rows do not change while [shown] looks at them.
     */
    suspend fun readRest(openBytes: () -> DocumentBytes, shown: () -> Unit, onText: (String) -> Unit) {
        val from = mutex.withLock {
            shown()
            progress
        }
        if (from.isFinished) return
        val decoder = from.decoder.fork()
        var offset = from.offset
        onText(from.rest)
        openBytes().use { rest ->
            while (true) {
                val piece = rest.read(offset, TEXT_PIECE_BYTES)
                offset += piece.bytes.size
                onText(withContext(dispatcher) { decoder.decode(piece.bytes, piece.isLast) })
                if (piece.isLast) break
            }
        }
    }

    private fun advance(from: Progress, piece: DocumentPiece): Pair<Progress, List<TextRow>> {
        val decoder = from.decoder.fork()
        val rows = RowBuilder(from)
        val text = from.rest + decoder.decode(piece.bytes, piece.isLast)
        var at = 0
        while (true) {
            val end = text.indexOf('\n', at)
            if (end < 0) break
            rows.add(text.substring(at, end), endsLine = true)
            at = end + 1
        }
        var rest = text.substring(at)
        if (piece.isLast) {
            // The line ending of the last line opens no further one.
            if (rest.isNotEmpty() || rows.lineCount == 0) rows.add(rest, endsLine = false)
            rest = ""
        } else if (rest.length >= HIGHLIGHT_LENGTH) {
            val whole = rest.length - rest.length % HIGHLIGHT_LENGTH
            rows.add(rest.substring(0, whole), endsLine = false)
            rest = rest.substring(whole)
        }
        val after = Progress(
            offset = from.offset + piece.bytes.size,
            decoder = decoder,
            rest = rest,
            restIsContinued = rows.isContinued,
            lineCount = rows.lineCount,
            state = rows.state,
            isFinished = piece.isLast,
        )
        return after to rows.rows
    }

    private inner class RowBuilder(from: Progress) {
        val rows = mutableListOf<TextRow>()
        var lineCount = from.lineCount
            private set
        var state = from.state
            private set
        var isContinued = from.restIsContinued
            private set

        fun add(line: String, endsLine: Boolean) {
            var at = 0
            do {
                val end = minOf(at + HIGHLIGHT_LENGTH, line.length)
                addPart(line.substring(at, end), endsLine = endsLine && end == line.length)
                at = end
            } while (at < line.length)
        }

        private fun addPart(part: String, endsLine: Boolean) {
            val highlighted = highlighter?.highlight(part, state)
            if (highlighted != null) state = highlighted.state
            var at = 0
            do {
                var end = minOf(at + MAX_ROW_LENGTH, part.length)
                if (end < part.length && part[end - 1].isHighSurrogate()) end--
                if (!isContinued) lineCount++
                rows += TextRow(
                    number = if (isContinued) null else lineCount,
                    text = part.substring(at, end),
                    spans = highlighted?.spans?.within(at, end).orEmpty(),
                    endsLine = endsLine && end == part.length,
                )
                isContinued = !rows.last().endsLine
                at = end
            } while (at < part.length)
        }

        private fun List<TokenSpan>.within(start: Int, end: Int): List<TokenSpan> =
            if (start == 0 && (isEmpty() || last().end <= end)) {
                this
            } else {
                filter { it.start < end && it.end > start }
                    .map { TokenSpan(maxOf(it.start, start) - start, minOf(it.end, end) - start, it.kind) }
            }
    }
}
