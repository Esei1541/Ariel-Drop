package com.arieldrop.app.ui.components

import android.content.ActivityNotFoundException
import android.content.ClipData
import android.content.Intent
import androidx.compose.foundation.background
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.text.InlineTextContent
import androidx.compose.foundation.text.appendInlineContent
import androidx.compose.foundation.text.selection.DisableSelection
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.platform.ClipEntry
import androidx.compose.ui.platform.Clipboard
import androidx.compose.ui.platform.LocalClipboard
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalFontFamilyResolver
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.platform.UriHandler
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.MultiParagraphIntrinsics
import androidx.compose.ui.text.Placeholder
import androidx.compose.ui.text.PlaceholderVerticalAlign
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.text.TextLinkStyles
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.intl.LocaleList
import androidx.compose.ui.text.style.LineBreak
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.em
import androidx.core.net.toUri
import com.arieldrop.app.core.document.CellAlignment
import com.arieldrop.app.core.document.InlineText
import com.arieldrop.app.core.document.MarkdownBlock
import com.arieldrop.app.core.document.parseMarkdown
import com.arieldrop.app.ui.theme.ArielColors
import com.arieldrop.app.ui.theme.cssTextStyle
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.withContext
import kotlin.math.ceil

/*
 * Design `.docv-md`: Markdown with its formatting. Sizes and spaces are CSS `em` of the text size, and
 * the spaces between two blocks collapse into the larger one, as CSS margins do.
 */

private val CodeSurface = Color(0xFFF7EFDE)
private val TableHeadSurface = Color(0xFFFBF5E8)
private val TableLine = Color(0xFFE8DCC4)
private val HeadingLine = Color(0xFFEFE5D2)
private val LinkInk = Color(0xFF8A5A0C)

private const val CODE_SIZE = 0.88f
private const val TABLE_SIZE = 0.94f
private const val CODE_TAG = "code"

/** Text sizes of the headings by their level. */
private val HeadingSizes = listOf(1.7f, 1.28f, 1.08f, 1.08f, 1.08f, 1.08f)

private const val BULLET_INDENT = 1.4f
private val NumberIndent = 40.dp
private const val ITEM_SPACE = 0.2f

private fun MarkdownBlock.spaceAbove(): Float = when (this) {
    is MarkdownBlock.Heading -> HeadingSizes[level - 1] * (if (level == 1) 0f else if (level == 2) 1.4f else 1.2f)
    is MarkdownBlock.Items -> maxOf(if (firstNumber == null || isNested) 0f else 1f, ITEM_SPACE, items.firstOrNull()?.firstOrNull()?.spaceAbove() ?: 0f)
    MarkdownBlock.Rule -> 1.6f
    else -> 0f
}

private fun MarkdownBlock.spaceBelow(): Float = when (this) {
    is MarkdownBlock.Heading -> HeadingSizes[level - 1] * (if (level == 1) 0.6f else if (level == 2) 0.5f else 0.4f)
    is MarkdownBlock.Paragraph -> if (isTight) 0f else 0.9f
    is MarkdownBlock.Code -> 1f
    is MarkdownBlock.Quote -> 1f
    is MarkdownBlock.Items -> maxOf(if (isNested) 0f else if (firstNumber == null) 0.9f else 1f, items.lastOrNull()?.itemSpaceBelow() ?: 0f)
    is MarkdownBlock.Table -> TABLE_SIZE
    MarkdownBlock.Rule -> 1.6f
}

private fun List<MarkdownBlock>.itemSpaceAbove(): Float = maxOf(ITEM_SPACE, firstOrNull()?.spaceAbove() ?: 0f)
private fun List<MarkdownBlock>.itemSpaceBelow(): Float = maxOf(ITEM_SPACE, lastOrNull()?.spaceBelow() ?: 0f)

/** What the list on the screen consists of: a block, or an item of a list, since lists may be long. */
internal class MarkdownRow(val spaceAbove: Float, val block: MarkdownBlock?, val item: ListItem?)

internal class ListItem(val marker: String?, val blocks: List<MarkdownBlock>)

private fun MarkdownBlock.Items.listItems(): List<ListItem> =
    items.mapIndexed { index, blocks -> ListItem(firstNumber?.let { "${it + index}. " }, blocks) }

/** Markdown made of the first [textRows] rows of a text. */
internal class FormattedText(val textRows: Int, val rows: List<MarkdownRow>)

private fun rowsOf(blocks: List<MarkdownBlock>): List<MarkdownRow> = buildList {
    var below = 0f
    blocks.forEachIndexed { index, block ->
        val above = if (index == 0) 0f else maxOf(below, block.spaceAbove())
        if (block is MarkdownBlock.Items) {
            block.listItems().forEachIndexed { at, item ->
                val gap = if (at == 0) above else maxOf(block.items[at - 1].itemSpaceBelow(), item.blocks.itemSpaceAbove())
                add(MarkdownRow(gap, block = null, item = item))
            }
        } else {
            add(MarkdownRow(above, block, item = null))
        }
        below = block.spaceBelow()
    }
}

/** Opens links in the browser or the mail app. A device without one ignores them. */
@Composable
private fun rememberLinkOpener(): UriHandler {
    val context = LocalContext.current
    return remember(context) {
        object : UriHandler {
            override fun openUri(uri: String) {
                try {
                    context.startActivity(Intent(Intent.ACTION_VIEW, uri.toUri()))
                } catch (_: ActivityNotFoundException) {
                    // Nothing to open it with.
                }
            }
        }
    }
}

@Composable
internal fun MarkdownDocumentView(state: TextDocumentState, modifier: Modifier = Modifier) {
    LaunchedEffect(state) {
        snapshotFlow { state.rowCount }.collectLatest { count ->
            if (state.formatted?.textRows == count) return@collectLatest
            val text = state.loadedText()
            state.formatted = FormattedText(count, withContext(Dispatchers.Default) { rowsOf(parseMarkdown(text)) })
        }
    }
    ReadAheadEffect(state, state.formattedPosition) {
        state.formatted?.takeIf { it.textRows == state.rowCount }?.rows?.size
    }
    val size = state.textSize + 2f
    val rows = state.formatted?.rows ?: return Box(modifier.fillMaxSize())
    CompositionLocalProvider(
        LocalUriHandler provides rememberLinkOpener(),
        LocalClipboard provides rememberPlainClipboard(),
    ) {
        SelectionContainer(modifier) {
            LazyColumn(
                state = state.formattedPosition,
                contentPadding = PaddingValues(
                    start = (1.5f * size).dp,
                    end = (1.5f * size).dp,
                    top = (1.6f * size).dp,
                    bottom = (2.4f * size).dp,
                ),
                modifier = Modifier.fillMaxSize().testTag("document_markdown"),
            ) {
                items(rows.size) { index ->
                    val row = rows[index]
                    Column(
                        Modifier
                            .semantics(mergeDescendants = true) {}
                            .fillMaxWidth()
                            .padding(top = (row.spaceAbove * size).dp),
                    ) {
                        row.block?.let { MarkdownBlockView(it, size) }
                        row.item?.let { ListItemView(it, size) }
                    }
                }
            }
        }
    }
}

@Composable
private fun MarkdownBlocks(blocks: List<MarkdownBlock>, size: Float) {
    Column(Modifier.fillMaxWidth()) {
        blocks.forEachIndexed { index, block ->
            val gap = if (index == 0) 0f else maxOf(blocks[index - 1].spaceBelow(), block.spaceAbove())
            Column(Modifier.fillMaxWidth().padding(top = (gap * size).dp)) { MarkdownBlockView(block, size) }
        }
    }
}

@Composable
private fun MarkdownBlockView(block: MarkdownBlock, size: Float) {
    when (block) {
        is MarkdownBlock.Heading -> HeadingView(block, size)
        is MarkdownBlock.Paragraph -> InlineView(block.content, markdownStyle(size))
        is MarkdownBlock.Code -> CodeView(block.text, size)
        is MarkdownBlock.Quote -> Box(
            Modifier
                .fillMaxWidth()
                .drawBehind { drawRect(TableLine, size = Size(3.dp.toPx(), this.size.height)) }
                .padding(start = 3.dp + size.dp),
        ) {
            CompositionLocalProvider(LocalMarkdownInk provides ArielColors.InkSub) { MarkdownBlocks(block.blocks, size) }
        }
        is MarkdownBlock.Items -> Column(Modifier.fillMaxWidth()) {
            block.listItems().forEachIndexed { index, item ->
                val gap = if (index == 0) 0f else maxOf(block.items[index - 1].itemSpaceBelow(), item.blocks.itemSpaceAbove())
                Box(Modifier.padding(top = (gap * size).dp)) { ListItemView(item, size) }
            }
        }
        is MarkdownBlock.Table -> TableView(block, size * TABLE_SIZE)
        MarkdownBlock.Rule -> Box(Modifier.fillMaxWidth().height(1.dp).background(HeadingLine))
    }
}

private val LocalMarkdownInk = compositionLocalOf { ArielColors.Ink }

@Composable
private fun markdownStyle(size: Float, weight: FontWeight = FontWeight.Normal, lineHeight: Float = 1.7f): TextStyle =
    cssTextStyle(size, weight, LocalMarkdownInk.current, lineHeight = size * lineHeight).copy(
        // Korean words stay whole where the device can do that.
        lineBreak = LineBreak(LineBreak.Strategy.Simple, LineBreak.Strictness.Default, LineBreak.WordBreak.Phrase),
        localeList = LocaleList("ko-KR"),
    )

@Composable
private fun HeadingView(heading: MarkdownBlock.Heading, size: Float) {
    val ownSize = size * HeadingSizes[heading.level - 1]
    val isTitle = heading.level == 1
    InlineView(
        content = heading.content,
        style = markdownStyle(ownSize, FontWeight.ExtraBold, lineHeight = if (isTitle) 1.3f else if (heading.level == 2) 1.35f else 1.4f),
        modifier = if (isTitle) {
            Modifier
                .fillMaxWidth()
                .drawBehind {
                    val line = 1.dp.toPx()
                    drawRect(HeadingLine, topLeft = Offset(0f, this.size.height - line), size = Size(this.size.width, line))
                }
                .padding(bottom = (0.35f * ownSize).dp + 1.dp)
        } else {
            Modifier
        },
    )
}

@Composable
private fun ListItemView(item: ListItem, size: Float) {
    val indent: Dp = if (item.marker == null) (BULLET_INDENT * size).dp else NumberIndent
    Row(Modifier.fillMaxWidth()) {
        DisableSelection {
            if (item.marker == null) {
                Box(
                    Modifier
                        .width(indent)
                        .height((1.7f * size).dp)
                        .drawBehind {
                            drawCircle(ArielColors.Ink, radius = 0.15f * size.dp.toPx(), center = Offset(this.size.width - 0.93f * size.dp.toPx(), center.y))
                        },
                )
            } else {
                BasicText(
                    text = item.marker,
                    style = markdownStyle(size).copy(textAlign = TextAlign.End),
                    softWrap = false,
                    modifier = Modifier.width(indent),
                )
            }
        }
        Box(Modifier.weight(1f)) { MarkdownBlocks(item.blocks, size) }
    }
}

@Composable
private fun CodeView(text: String, size: Float) {
    Box(
        Modifier
            .fillMaxWidth()
            .background(CodeSurface, RoundedCornerShape(10.dp))
            .horizontalScroll(rememberScrollState())
            .padding(horizontal = size.dp, vertical = (0.9f * size).dp),
    ) {
        BasicText(text, style = fixedWidthStyle(size * CODE_SIZE, lineHeight = size * 1.55f), softWrap = false)
    }
}

private fun annotated(content: List<InlineText>): AnnotatedString = buildAnnotatedString {
    content.forEach { part ->
        val style = part.style
        val edge = length
        if (style.isCode) appendInlineContent(CODE_TAG, CODE_EDGE)
        val start = length
        val span = SpanStyle(
            fontWeight = if (style.isBold) FontWeight.Bold else null,
            fontStyle = if (style.isItalic) FontStyle.Italic else null,
            textDecoration = if (style.isStruck) TextDecoration.LineThrough else null,
        )
        val link = style.link
        if (link != null) {
            val shown = SpanStyle(color = LinkInk, textDecoration = TextDecoration.Underline)
            pushLink(LinkAnnotation.Url(link, TextLinkStyles(shown)))
        }
        pushStyle(span)
        append(part.text)
        pop()
        if (link != null) pop()
        if (style.isCode) {
            addStyle(SpanStyle(fontFamily = FontFamily.Monospace, fontSize = CODE_SIZE.em), start, length)
            appendInlineContent(CODE_TAG, CODE_EDGE)
            addStringAnnotation(CODE_TAG, "", edge, length)
        }
    }
}

/** Beside the code, in `em` of the text around it. */
private const val CODE_PADDING = 0.4f * CODE_SIZE

/** Stands for the padding on either side of a code. It is invisible and does not part lines. */
private const val CODE_EDGE = "\u2060"

private val CodeEdge = Placeholder(CODE_PADDING.em, 0.1.em, PlaceholderVerticalAlign.AboveBaseline)
private val CodeEdges = mapOf(CODE_TAG to InlineTextContent(CodeEdge) {})

/** Copies what is selected without the edges of its codes, which would break a command that is pasted. */
@Composable
private fun rememberPlainClipboard(): Clipboard {
    val clipboard = LocalClipboard.current
    return remember(clipboard) {
        object : Clipboard by clipboard {
            override suspend fun setClipEntry(clipEntry: ClipEntry?) {
                val text = clipEntry?.clipData?.takeIf { it.itemCount == 1 }?.getItemAt(0)?.text
                val plain = text?.toString()?.replace(CODE_EDGE, "")
                clipboard.setClipEntry(plain?.let { ClipEntry(ClipData.newPlainText(null, it)) } ?: clipEntry)
            }
        }
    }
}

@Composable
private fun InlineView(content: List<InlineText>, style: TextStyle, modifier: Modifier = Modifier) {
    val text = remember(content) { annotated(content) }
    val codes = remember(text) { text.getStringAnnotations(CODE_TAG, 0, text.length) }
    if (codes.isEmpty()) {
        BasicText(text, modifier, style = style)
        return
    }
    var layout by remember { mutableStateOf<TextLayoutResult?>(null) }
    BasicText(
        text = text,
        style = style,
        inlineContent = CodeEdges,
        onTextLayout = { layout = it },
        modifier = modifier.drawBehind {
            val shown = layout?.takeIf { it.layoutInput.text == text } ?: return@drawBehind
            val codeSize = style.fontSize.toPx() * CODE_SIZE
            codes.forEach { code ->
                for (line in shown.getLineForOffset(code.start)..shown.getLineForOffset(code.end - 1)) {
                    val first = maxOf(code.start, shown.getLineStart(line))
                    val last = minOf(code.end, shown.getLineEnd(line, visibleEnd = true)) - 1
                    // Nothing but an edge has come into this line.
                    if ((first..last).all { text[it] == CODE_EDGE[0] }) continue
                    val left = shown.getBoundingBox(first).left
                    drawRoundRect(
                        color = CodeSurface,
                        topLeft = Offset(left, shown.getLineBaseline(line) - 1.03f * codeSize),
                        size = Size(shown.getBoundingBox(last).right - left, 1.37f * codeSize),
                        cornerRadius = CornerRadius(5.dp.toPx()),
                    )
                }
            }
        },
    )
}

/** Columns take their share of the width by what is in them. A table with too much in it scrolls sideways. */
@Composable
private fun TableView(table: MarkdownBlock.Table, size: Float) {
    val columns = table.alignments.size
    if (columns == 0) return
    val edges = remember { TableEdges() }
    val styles = listOf(markdownStyle(size, FontWeight.Bold), markdownStyle(size))
    val density = LocalDensity.current
    val fonts = LocalFontFamilyResolver.current
    val cellWidths = remember(table, styles, density, fonts) {
        table.rows.flatMapIndexed { row, cells ->
            cells.map { cell ->
                val text = annotated(cell)
                val codeEdges = text.getStringAnnotations(CODE_TAG, 0, text.length)
                    .flatMap { listOf(it.start, it.end - 1) }
                    .map { AnnotatedString.Range(CodeEdge, it, it + 1) }
                MultiParagraphIntrinsics(text, styles[minOf(row, 1)], codeEdges, density, fonts, softWrap = true)
            }
        }
    }
    Layout(
        modifier = Modifier
            .fillMaxWidth()
            .horizontalScroll(rememberScrollState())
            .drawBehind {
                val line = 1.dp.toPx()
                if (edges.rows.size > 1) drawRect(TableHeadSurface, size = Size(this.size.width, edges.rows[1].toFloat()))
                edges.rows.forEach { drawRect(TableLine, Offset(0f, it.toFloat()), Size(this.size.width, line)) }
                edges.columns.forEach { drawRect(TableLine, Offset(it.toFloat(), 0f), Size(line, this.size.height)) }
            },
        content = {
            table.rows.forEachIndexed { row, cells ->
                cells.forEachIndexed { column, cell ->
                    val align = when (table.alignments[column]) {
                        CellAlignment.START -> TextAlign.Start
                        CellAlignment.CENTER -> TextAlign.Center
                        CellAlignment.END -> TextAlign.End
                    }
                    Box(Modifier.padding(horizontal = (0.7f * size).dp, vertical = (0.45f * size).dp)) {
                        InlineView(
                            content = cell,
                            style = styles[minOf(row, 1)].copy(textAlign = align),
                            modifier = Modifier.fillMaxWidth(),
                        )
                    }
                }
            }
        },
    ) { cells, constraints ->
        val line = 1.dp.roundToPx()
        val padding = 2 * (0.7f * size).dp.roundToPx()
        // The width of the viewer comes as the least one, since the table may be wider and scroll. The
        // last line lies within the padding of its column.
        val room = constraints.minWidth - line * columns
        fun widest(width: (MultiParagraphIntrinsics) -> Float) = List(columns) { column ->
            (column until cellWidths.size step columns).maxOf { ceil(width(cellWidths[it])).toInt() } + padding
        }
        val wanted = widest { it.maxIntrinsicWidth }
        val widths = if (wanted.sum() <= room) {
            shareOut(room, wanted, wanted)
        } else {
            val least = widest { it.minIntrinsicWidth }
            if (least.sum() >= room) least else shareOut(room, least, wanted.zip(least) { most, few -> most - few })
        }
        val placed = cells.mapIndexed { index, cell -> cell.measure(Constraints.fixedWidth(widths[index % columns])) }
        val heights = placed.chunked(columns) { row -> row.maxOf { it.height } }
        val total = widths.sum() + line * columns
        edges.columns = widths.dropLast(1).runningFold(0) { x, width -> x + line + width } + (total - line)
        edges.rows = heights.runningFold(0) { y, height -> y + line + height }
        layout(total, edges.rows.last() + line) {
            placed.forEachIndexed { index, cell ->
                val row = index / columns
                cell.place(edges.columns[index % columns] + line, edges.rows[row] + line + (heights[row] - cell.height) / 2)
            }
        }
    }
}

/** Where the lines of a table are. Set while it is laid out and read while it is drawn afterwards. */
private class TableEdges {
    var columns: List<Int> = emptyList()
    var rows: List<Int> = emptyList()
}

/** Adds to [base] what is left of [room], split by [weights]. */
private fun shareOut(room: Int, base: List<Int>, weights: List<Int>): List<Int> {
    val left = room - base.sum()
    val total = weights.sum().coerceAtLeast(1)
    val shares = base.zip(weights) { width, weight -> width + (left.toLong() * weight / total).toInt() }
    return shares.dropLast(1) + (shares.last() + room - shares.sum())
}
