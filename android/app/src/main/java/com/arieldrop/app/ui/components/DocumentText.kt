package com.arieldrop.app.ui.components

import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.Orientation
import androidx.compose.foundation.gestures.rememberScrollableState
import androidx.compose.foundation.gestures.scrollable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.text.selection.DisableSelection
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.remember
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.text.style.LineHeightStyle
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.arieldrop.app.core.document.TextRow
import com.arieldrop.app.core.document.TokenKind
import com.arieldrop.app.ui.theme.ArielColors
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.first
import kotlin.math.roundToInt

internal val DocumentPaper = ArielColors.OnRoyal
private val LineNumberInk = Color(0xFFA08F86)

/** Rows below the screen that make the next part of the text worth reading. */
private const val ROWS_READ_AHEAD = 100

private fun TokenKind.color(): Color = when (this) {
    TokenKind.TAG -> Color(0xFF9C2F50)
    TokenKind.ATTR -> Color(0xFF8A5A0C)
    TokenKind.STR -> Color(0xFF2F6B45)
    TokenKind.NUM -> Color(0xFF2B5FA3)
    TokenKind.COM -> Color(0xFF85786F)
}

private fun TextRow.annotated(): AnnotatedString {
    val shown = withoutTabs()
    return buildAnnotatedString {
        append(shown.text)
        shown.spans.forEach { addStyle(SpanStyle(color = it.kind.color()), it.start, it.end) }
    }
}

internal fun fixedWidthStyle(size: Float, lineHeight: Float) = TextStyle(
    color = ArielColors.Ink,
    fontSize = size.sp,
    fontFamily = FontFamily.Monospace,
    lineHeight = lineHeight.sp,
    lineHeightStyle = LineHeightStyle(LineHeightStyle.Alignment.Center, LineHeightStyle.Trim.None),
)

@Composable
internal fun TextDocumentView(state: TextDocumentState, vs: Float, modifier: Modifier = Modifier) {
    val paper = modifier.background(DocumentPaper)
    if (state.showsSource) TextRows(state, vs, paper) else MarkdownDocumentView(state, paper)
}

/** Reads the next part of the text whenever [position] comes near the end of the [itemCount] items made of it. */
@Composable
internal fun ReadAheadEffect(state: TextDocumentState, position: LazyListState, itemCount: () -> Int?) {
    LaunchedEffect(state, position) {
        while (!state.isFinished) {
            snapshotFlow {
                val shown = position.layoutInfo
                val last = shown.visibleItemsInfo.lastOrNull()?.index ?: 0
                shown.totalItemsCount == itemCount() && last >= shown.totalItemsCount - ROWS_READ_AHEAD
            }.first { it }
            try {
                state.loadNext()
            } catch (cancellation: CancellationException) {
                throw cancellation
            } catch (_: Exception) {
                // What is there stays readable. The next scroll tries again.
                fun place() = position.firstVisibleItemIndex to position.firstVisibleItemScrollOffset
                val before = place()
                snapshotFlow { place() }.first { it != before }
            }
        }
    }
}

/** Design `.docv-text`: every line with its number, which stays in place when lines scroll sideways. */
@Composable
private fun TextRows(state: TextDocumentState, vs: Float, modifier: Modifier) {
    val size = state.textSize.toFloat()
    val style = remember(size) { fixedWidthStyle(size, size * 1.65f) }
    val measurer = rememberTextMeasurer()
    val column = remember(style, measurer) { measurer.measure("0".repeat(10), style).size.width / 10f }
    val numberWidth = (column * (state.lineCount.toString().length + 2.4f)).roundToInt()
    val isWrapped = state.isWrapped
    ReadAheadEffect(state, state.rowsPosition) { state.rowCount }

    BoxWithConstraints(modifier.clipToBounds().testTag("document_text")) {
        val widest = state.widestRow
        val textWidth = remember(widest, style, measurer, isWrapped) {
            if (isWrapped || widest == null) 0 else measurer.measure(widest.annotated(), style, softWrap = false).size.width
        }
        val maxScrollX = if (isWrapped) 0f else (numberWidth + textWidth + column * 2 - constraints.maxWidth).coerceAtLeast(0f)
        SideEffect { if (state.scrollX > maxScrollX) state.scrollX = maxScrollX }
        val sideways = rememberScrollableState { delta ->
            val before = state.scrollX
            state.scrollX = (before - delta).coerceIn(0f, maxScrollX)
            before - state.scrollX
        }
        SelectionContainer(Modifier.scrollable(sideways, Orientation.Horizontal, enabled = maxScrollX > 0f)) {
            LazyColumn(
                state = state.rowsPosition,
                contentPadding = PaddingValues(vertical = 10.dp * vs),
                modifier = Modifier.fillMaxSize().testTag("document_rows"),
            ) {
                items(state.rowCount) { index ->
                    TextRowView(state, state.row(index), style, numberWidth, column)
                }
            }
        }
    }
}

@Composable
private fun TextRowView(state: TextDocumentState, row: TextRow, style: TextStyle, numberWidth: Int, column: Float) {
    val text = remember(row) { row.annotated() }
    val isWrapped = state.isWrapped
    Layout(
        content = {
            BasicText(text, style = style, softWrap = isWrapped)
            DisableSelection {
                // Covers what scrolls below it.
                Box(Modifier.fillMaxSize().background(DocumentPaper), contentAlignment = Alignment.TopEnd) {
                    BasicText(
                        text = row.number?.toString().orEmpty(),
                        style = style.copy(color = LineNumberInk),
                        maxLines = 1,
                        modifier = Modifier.padding(end = with(LocalDensity.current) { (column * 1.2f).toDp() }),
                    )
                }
            }
        },
        // A stop of its own for a screen reader, within the lightbox that takes taps as a whole.
        modifier = Modifier.semantics(mergeDescendants = true) {},
    ) { (line, number), constraints ->
        val room = (constraints.maxWidth - numberWidth - (column * 2).roundToInt()).coerceAtLeast(0)
        val placedLine = line.measure(if (isWrapped) Constraints(maxWidth = room) else Constraints())
        val placedNumber = number.measure(Constraints.fixed(numberWidth, placedLine.height))
        layout(constraints.maxWidth, placedLine.height) {
            placedLine.place(numberWidth - if (isWrapped) 0 else state.scrollX.roundToInt(), 0)
            placedNumber.place(0, 0)
        }
    }
}
