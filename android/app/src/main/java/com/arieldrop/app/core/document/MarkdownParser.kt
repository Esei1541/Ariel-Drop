package com.arieldrop.app.core.document

import org.commonmark.ext.gfm.strikethrough.Strikethrough
import org.commonmark.ext.gfm.strikethrough.StrikethroughExtension
import org.commonmark.ext.gfm.tables.TableBlock
import org.commonmark.ext.gfm.tables.TableCell
import org.commonmark.ext.gfm.tables.TableHead
import org.commonmark.ext.gfm.tables.TableRow
import org.commonmark.ext.gfm.tables.TablesExtension
import org.commonmark.node.BlockQuote
import org.commonmark.node.Code
import org.commonmark.node.Emphasis
import org.commonmark.node.FencedCodeBlock
import org.commonmark.node.HardLineBreak
import org.commonmark.node.Heading
import org.commonmark.node.HtmlBlock
import org.commonmark.node.HtmlInline
import org.commonmark.node.Image
import org.commonmark.node.IndentedCodeBlock
import org.commonmark.node.Link
import org.commonmark.node.ListBlock
import org.commonmark.node.ListItem
import org.commonmark.node.Node
import org.commonmark.node.OrderedList
import org.commonmark.node.Paragraph
import org.commonmark.node.SoftLineBreak
import org.commonmark.node.StrongEmphasis
import org.commonmark.node.Text
import org.commonmark.node.ThematicBreak
import org.commonmark.parser.Parser

/** How a piece of a paragraph looks. */
internal data class InlineStyle(
    val isBold: Boolean = false,
    val isItalic: Boolean = false,
    val isStruck: Boolean = false,
    val isCode: Boolean = false,
    val link: String? = null,
)

internal data class InlineText(val text: String, val style: InlineStyle)

internal enum class CellAlignment { START, CENTER, END }

internal sealed interface MarkdownBlock {
    data class Heading(val level: Int, val content: List<InlineText>) : MarkdownBlock

    /** [isTight] ones stand in a list whose items follow each other closely. */
    data class Paragraph(val content: List<InlineText>, val isTight: Boolean = false) : MarkdownBlock
    data class Code(val text: String) : MarkdownBlock
    data class Quote(val blocks: List<MarkdownBlock>) : MarkdownBlock

    /** [firstNumber] is null for bullets. A nested list stands in an item of another one. */
    data class Items(
        val firstNumber: Int?,
        val items: List<List<MarkdownBlock>>,
        val isNested: Boolean = false,
    ) : MarkdownBlock

    /** The first row is the head. */
    data class Table(val rows: List<List<List<InlineText>>>, val alignments: List<CellAlignment>) : MarkdownBlock
    data object Rule : MarkdownBlock
}

private val OpenableLink = Regex("^(?:https?:|mailto:)", RegexOption.IGNORE_CASE)
private val BareLink = Regex("https?://[^\\s<>\"']+", RegexOption.IGNORE_CASE)

/** Deeper nesting is taken as text. No real document has it, but one could end the app that way. */
private const val MAX_NESTING = 40

private val MarkdownParser: Parser by lazy {
    Parser.builder()
        .extensions(listOf(TablesExtension.create(), StrikethroughExtension.create()))
        .maxOpenBlockParsers(MAX_NESTING)
        .build()
}

/**
 * Reads Markdown. HTML inside it comes out as the text it is, and pictures as their description, so
 * that opening a file runs and loads nothing.
 */
internal fun parseMarkdown(text: String): List<MarkdownBlock> = try {
    MarkdownParser.parse(text).children().mapNotNull { it.toBlock(isTight = false) }
} catch (_: StackOverflowError) {
    listOf(MarkdownBlock.Paragraph(listOf(InlineText(text, InlineStyle()))))
}

private fun Node.children(): List<Node> = generateSequence(firstChild) { it.next }.toList()

private fun Node.toBlock(isTight: Boolean): MarkdownBlock? = when (this) {
    is Heading -> MarkdownBlock.Heading(level, inlines())
    is Paragraph -> MarkdownBlock.Paragraph(inlines(), isTight)
    is FencedCodeBlock -> MarkdownBlock.Code(literal.orEmpty().removeSuffix("\n"))
    is IndentedCodeBlock -> MarkdownBlock.Code(literal.orEmpty().removeSuffix("\n"))
    is HtmlBlock -> MarkdownBlock.Paragraph(listOf(InlineText(literal.orEmpty(), InlineStyle())), isTight)
    is BlockQuote -> MarkdownBlock.Quote(blocks())
    is ListBlock -> MarkdownBlock.Items(
        firstNumber = (this as? OrderedList)?.let { it.markerStartNumber ?: 1 },
        items = children().map { item -> item.blocks(isTight = this.isTight) },
        isNested = parent is ListItem,
    )
    is TableBlock -> toTable()
    is ThematicBreak -> MarkdownBlock.Rule
    else -> null
}

private fun Node.blocks(isTight: Boolean = false): List<MarkdownBlock> = children().mapNotNull { it.toBlock(isTight) }

private fun TableBlock.toTable(): MarkdownBlock.Table {
    val rows = children().flatMap { it.children() }.filterIsInstance<TableRow>()
    val head = children().filterIsInstance<TableHead>().firstOrNull()?.children()?.firstOrNull()
    val columns = head?.children().orEmpty().filterIsInstance<TableCell>()
    return MarkdownBlock.Table(
        rows = rows.map { row ->
            val cells = row.children().map { it.inlines() }
            List(columns.size) { cells.getOrNull(it).orEmpty() }
        },
        alignments = columns.map {
            when (it.alignment) {
                TableCell.Alignment.CENTER -> CellAlignment.CENTER
                TableCell.Alignment.RIGHT -> CellAlignment.END
                else -> CellAlignment.START
            }
        },
    )
}

private fun Node.inlines(): List<InlineText> = buildList { children().forEach { addInline(it, InlineStyle()) } }

private fun MutableList<InlineText>.addInline(node: Node, style: InlineStyle) {
    fun addChildren(style: InlineStyle) = node.children().forEach { addInline(it, style) }
    when (node) {
        is Text -> addLinkedText(node.literal, style)
        is Code -> add(InlineText(node.literal, style.copy(isCode = true)))
        is HtmlInline -> add(InlineText(node.literal, style))
        is SoftLineBreak -> add(InlineText(" ", style))
        is HardLineBreak -> add(InlineText("\n", style))
        is Emphasis -> addChildren(style.copy(isItalic = true))
        is StrongEmphasis -> addChildren(style.copy(isBold = true))
        is Strikethrough -> addChildren(style.copy(isStruck = true))
        is Link -> addChildren(style.copy(link = node.destination.takeIf { OpenableLink.containsMatchIn(it) }))
        // The description of the picture.
        is Image -> addChildren(style)
        else -> addChildren(style)
    }
}

/** Addresses are links even without the brackets of Markdown. */
private fun MutableList<InlineText>.addLinkedText(text: String, style: InlineStyle) {
    var at = 0
    if (style.link == null) {
        for (match in BareLink.findAll(text)) {
            var address = match.value.trimEnd('.', ',', ':', ';', '!', '?', '*', '_', '~')
            // A bracket at the end belongs to the text around the address, unless it was opened in it.
            while (address.endsWith(')') && address.count { it == ')' } > address.count { it == '(' }) address = address.dropLast(1)
            if (match.range.first > at) add(InlineText(text.substring(at, match.range.first), style))
            add(InlineText(address, style.copy(link = address)))
            at = match.range.first + address.length
        }
    }
    if (at < text.length) add(InlineText(text.substring(at), style))
}
