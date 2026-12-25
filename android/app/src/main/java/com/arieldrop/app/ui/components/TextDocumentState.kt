package com.arieldrop.app.ui.components

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.arieldrop.app.core.document.DocumentBytes
import com.arieldrop.app.core.document.DocumentFiles
import com.arieldrop.app.core.document.Highlighter
import com.arieldrop.app.core.document.TextLoader
import com.arieldrop.app.core.document.TextRow
import com.arieldrop.app.core.document.TokenSpan
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.Closeable
import java.io.File
import java.io.Writer

internal const val MIN_TEXT_SIZE = 10
internal const val MAX_TEXT_SIZE = 24
private const val FIRST_TEXT_SIZE = 12

/** Longer texts go to the clipboard as a file, since it takes no more than about a megabyte itself. */
internal const val CLIPBOARD_TEXT_LIMIT = 250_000

private const val TAB_COLUMNS = 4

/** Width of a character in a font of fixed width: Hangul and the like take two columns. */
private fun columnsOf(char: Char): Int = if (char >= '\u1100') 2 else 1

private fun columnsOf(text: String): Int {
    var columns = 0
    for (char in text) columns += if (char == '\t') TAB_COLUMNS - columns % TAB_COLUMNS else columnsOf(char)
    return columns
}

/** The platform puts tabs into places of its own, so the row is shown with spaces up to the next stop. */
internal fun TextRow.withoutTabs(): TextRow {
    if ('\t' !in text) return this
    val places = IntArray(text.length + 1)
    var columns = 0
    val spaced = buildString {
        text.forEachIndexed { index, char ->
            places[index] = length
            if (char == '\t') {
                val gap = TAB_COLUMNS - columns % TAB_COLUMNS
                repeat(gap) { append(' ') }
                columns += gap
            } else {
                append(char)
                columns += columnsOf(char)
            }
        }
        places[text.length] = length
    }
    return TextRow(number, spaced, spans.map { TokenSpan(places[it.start], places[it.end], it.kind) }, endsLine)
}

/** Rows of a text document as far as they are read, and how they are shown. */
@Stable
internal class TextDocumentState(
    private val openBytes: () -> DocumentBytes,
    highlighter: Highlighter?,
    val isMarkdown: Boolean,
) : Closeable {
    private val bytes = openBytes()
    private val loader = TextLoader(bytes, highlighter)
    private val loaded = ArrayList<TextRow>()

    /** Grows with every piece that is read. */
    var rowCount by mutableIntStateOf(0)
        private set
    var lineCount by mutableIntStateOf(0)
        private set
    var isFinished by mutableStateOf(false)
        private set

    var isWrapped by mutableStateOf(true)
    var textSize by mutableIntStateOf(FIRST_TEXT_SIZE)
        private set

    /** Shows Markdown as it is written. */
    var showsSource by mutableStateOf(!isMarkdown)

    /** The Markdown of what is read so far. */
    var formatted by mutableStateOf<FormattedText?>(null)
    val rowsPosition = LazyListState()
    val formattedPosition = LazyListState()

    /** How far unwrapped lines are scrolled to the side. */
    var scrollX by mutableFloatStateOf(0f)

    /** The row that takes the most room when it is not wrapped. */
    var widestRow by mutableStateOf<TextRow?>(null)
        private set
    private var widestColumns = 0

    fun row(index: Int): TextRow = loaded[index]

    suspend fun loadNext() = loader.next { rows ->
        loaded += rows
        rows.forEach { row ->
            val columns = columnsOf(row.text)
            if (columns > widestColumns) {
                widestColumns = columns
                widestRow = row
            }
        }
        lineCount = rows.lastOrNull { it.number != null }?.number ?: lineCount
        isFinished = loader.isFinished
        rowCount = loaded.size
    }

    /** What is read so far, with `\n` for every line ending. */
    suspend fun loadedText(): String {
        val rows = loaded.toList()
        return withContext(Dispatchers.Default) { buildString { rows.forEach { appendRow(it) } } }
    }

    private fun Appendable.appendRow(row: TextRow) {
        append(row.text)
        if (row.endsLine) append('\n')
    }

    fun changeTextSize(step: Int) {
        textSize = (textSize + step).coerceIn(MIN_TEXT_SIZE, MAX_TEXT_SIZE)
    }

    /** Copies the whole text, also what is not read yet. */
    suspend fun copyTo(context: Context) {
        val files = DocumentFiles.of(context)
        val collected = CopiedText { files.newCopy() }
        val copy = try {
            withContext(Dispatchers.IO) {
                loader.readRest(openBytes, shown = { loaded.forEach { collected.appendRow(it) } }, onText = collected::append)
                collected.finish()
            }
        } catch (failure: Throwable) {
            collected.discard()
            throw failure
        }
        val clip = when (copy) {
            is CopiedText.Result.InMemory -> ClipData.newPlainText(null, copy.text)
            is CopiedText.Result.InFile ->
                ClipData.newUri(context.contentResolver, null, DocumentFiles.shareableUri(context, copy.file))
        }
        checkNotNull(context.getSystemService(ClipboardManager::class.java)).setPrimaryClip(clip)
        withContext(Dispatchers.IO) { files.forgetOlderCopies((copy as? CopiedText.Result.InFile)?.file) }
    }

    override fun close() = bytes.close()
}

/** Collects a text in memory and moves on to a file once it is too long for the clipboard. */
internal class CopiedText(private val newFile: () -> File) : Appendable {
    sealed interface Result {
        class InMemory(val text: String) : Result
        class InFile(val file: File) : Result
    }

    private val memory = StringBuilder()
    private var file: File? = null
    private var writer: Writer? = null

    private fun target(added: Int): Appendable {
        writer?.let { return it }
        if (memory.length + added <= CLIPBOARD_TEXT_LIMIT) return memory
        val opened = newFile().also { file = it }.bufferedWriter()
        writer = opened
        opened.append(memory)
        memory.setLength(0)
        return opened
    }

    override fun append(text: CharSequence?) = apply { target(text?.length ?: 0).append(text ?: "") }
    override fun append(text: CharSequence?, start: Int, end: Int) = append(text?.subSequence(start, end))
    override fun append(char: Char) = apply { target(1).append(char) }

    fun finish(): Result {
        writer?.close()
        return file?.let(Result::InFile) ?: Result.InMemory(memory.toString())
    }

    fun discard() {
        runCatching { writer?.close() }
        file?.delete()
    }
}
