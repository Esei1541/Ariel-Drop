package com.arieldrop.app.core.document

import java.util.Locale

/** Color classes of the design: names, attributes, strings, numbers and comments. */
internal enum class TokenKind { TAG, ATTR, STR, NUM, COM }

/** A colored part of a line, from [start] up to but without [end]. */
internal data class TokenSpan(val start: Int, val end: Int, val kind: TokenKind)

/** What a line leaves open for the next one: a comment, a string or a tag. */
internal sealed interface LineState {
    data class Open(val until: String, val kind: TokenKind) : LineState
    data object InTag : LineState
}

internal class HighlightedLine(val spans: List<TokenSpan>, val state: LineState?)

/** web/src/document/highlight.ts colors a text by the same rules. */
internal fun interface Highlighter {
    fun highlight(line: String, state: LineState?): HighlightedLine
}

private class SpanList {
    val spans = mutableListOf<TokenSpan>()

    fun add(start: Int, end: Int, kind: TokenKind) {
        if (start >= end) return
        val last = spans.lastOrNull()
        if (last != null && last.kind == kind && last.end == start) {
            spans[spans.lastIndex] = last.copy(end = end)
        } else {
            spans += TokenSpan(start, end, kind)
        }
    }

    /** Continues a comment or string that an earlier line opened. Returns where it ends, or -1. */
    fun finish(line: String, open: LineState.Open): Int {
        val found = line.indexOf(open.until)
        val end = if (found < 0) line.length else found + open.until.length
        add(0, end, open.kind)
        return if (found < 0) -1 else end
    }
}

// The classes of regular expressions differ between the JVM, Android and browsers, so these are spelled out.
private fun Char.isAsciiLetter() = this in 'a'..'z' || this in 'A'..'Z'
private fun Char.isAsciiDigit() = this in '0'..'9'
private fun Char.isWordChar() = isAsciiLetter() || isAsciiDigit() || this == '_'
private fun Char.isSpace() = isWhitespace() || this == '\u00A0' || this == '\u2007' || this == '\u202F' || this == '\uFEFF'

private inline fun String.skip(from: Int, matches: (Char) -> Boolean): Int {
    var at = from
    while (at < length && matches(this[at])) at++
    return at
}

private object MarkupHighlighter : Highlighter {
    override fun highlight(line: String, state: LineState?): HighlightedLine {
        val out = SpanList()
        var at = 0
        var inTag = state == LineState.InTag
        if (state is LineState.Open) {
            at = out.finish(line, state)
            if (at < 0) return HighlightedLine(out.spans, state)
            inTag = state.kind == TokenKind.STR
        }
        while (at < line.length) {
            if (!inTag) {
                if (line.startsWith("<!--", at)) {
                    val end = line.indexOf("-->", at + 4)
                    if (end < 0) {
                        out.add(at, line.length, TokenKind.COM)
                        return HighlightedLine(out.spans, LineState.Open("-->", TokenKind.COM))
                    }
                    out.add(at, end + 3, TokenKind.COM)
                    at = end + 3
                    continue
                }
                val open = tagOpenEnd(line, at)
                if (open > at) {
                    out.add(at, open, TokenKind.TAG)
                    at = open
                    inTag = true
                    continue
                }
                val next = line.indexOf('<', at + 1)
                at = if (next < 0) line.length else next
                continue
            }
            val close = when {
                line[at] == '>' -> at + 1
                (line[at] == '/' || line[at] == '?') && line.startsWith(">", at + 1) -> at + 2
                else -> at
            }
            if (close > at) {
                out.add(at, close, TokenKind.TAG)
                at = close
                inTag = false
                continue
            }
            val char = line[at]
            if (char == '"' || char == '\'') {
                val end = line.indexOf(char, at + 1)
                if (end < 0) {
                    out.add(at, line.length, TokenKind.STR)
                    return HighlightedLine(out.spans, LineState.Open(char.toString(), TokenKind.STR))
                }
                out.add(at, end + 1, TokenKind.STR)
                at = end + 1
                continue
            }
            val name = line.skip(at) { !it.isSpace() && it !in "\"'=<>/?" }
            out.add(at, name, TokenKind.ATTR)
            at = maxOf(name, at + 1)
        }
        return HighlightedLine(out.spans, if (inTag) LineState.InTag else null)
    }

    /** End of `<name`, `</name`, `<!name` or `<?name`, or [at] when there is none. */
    private fun tagOpenEnd(line: String, at: Int): Int {
        if (line[at] != '<') return at
        val mark = line.getOrNull(at + 1)
        val name = if (mark == '/' || mark == '!' || mark == '?') at + 2 else at + 1
        if (line.getOrNull(name)?.isAsciiLetter() != true) return at
        return line.skip(name) { it.isWordChar() || it == ':' || it == '.' || it == '-' }
    }
}

private object JsonHighlighter : Highlighter {
    override fun highlight(line: String, state: LineState?): HighlightedLine {
        val out = SpanList()
        var at = 0
        while (at < line.length) {
            val char = line[at]
            if (char == '"') {
                val end = stringEnd(line, at)
                val isName = line.getOrNull(line.skip(end) { it.isSpace() }) == ':'
                out.add(at, end, if (isName) TokenKind.TAG else TokenKind.STR)
                at = end
                continue
            }
            val end = numberEnd(line, at).takeIf { it > at } ?: literalEnd(line, at)
            out.add(at, end, TokenKind.NUM)
            at = maxOf(end, at + 1)
        }
        return HighlightedLine(out.spans, null)
    }

    /** A string without an end reaches to the end of the line. */
    private fun stringEnd(line: String, start: Int): Int {
        var at = start + 1
        while (at < line.length && line[at] != '"') {
            if (line[at] == '\\') {
                if (at + 1 == line.length) return at
                at++
            }
            at++
        }
        return if (at < line.length) at + 1 else at
    }

    private fun isBoundary(line: String, at: Int): Boolean =
        (line.getOrNull(at - 1)?.isWordChar() == true) != (line.getOrNull(at)?.isWordChar() == true)

    private fun numberEnd(line: String, start: Int): Int {
        val first = if (line[start] == '-') start + 1 else start
        if (line.getOrNull(first)?.isAsciiDigit() != true || !isBoundary(line, first)) return start
        var end = line.skip(first) { it.isAsciiDigit() || it == '.' }
        if (line.getOrNull(end) == 'e' || line.getOrNull(end) == 'E') {
            val sign = line.getOrNull(end + 1)
            val digits = if (sign == '+' || sign == '-') end + 2 else end + 1
            val exponent = line.skip(digits) { it.isAsciiDigit() }
            if (exponent > digits && isBoundary(line, exponent)) return exponent
        }
        while (end > first && !isBoundary(line, end)) end--
        return if (end > first) end else start
    }

    private fun literalEnd(line: String, start: Int): Int {
        if (!isBoundary(line, start)) return start
        val word = listOf("true", "false", "null").firstOrNull { line.startsWith(it, start) } ?: return start
        val end = start + word.length
        return if (isBoundary(line, end)) end else start
    }
}

private fun words(list: String): Set<String> = list.split(' ').toSet()

private val JsWords = words(
    "as async await break case catch class const continue debugger default delete do else enum export " +
        "extends false finally for from function get if implements import in instanceof interface let new " +
        "null of private protected public readonly return set static super switch this throw true try type " +
        "typeof undefined var void while yield",
)
private val CWords = words(
    "abstract alignas auto base bool boolean break byte case catch chan char class const constexpr " +
        "continue decimal default defer delegate delete do double else enum event explicit export extends " +
        "extern false final finally fixed float fn for foreach friend func go goto if impl implements import " +
        "in inline int interface internal is let lock long loop map match mod mut namespace native new nil " +
        "null nullptr object operator out override package params private protected pub public range readonly " +
        "ref return sealed select self short signed sizeof static string struct super switch synchronized " +
        "template this throw throws trait transient true try type typedef typename union unsafe unsigned use " +
        "using var virtual void volatile where while",
)
private val KotlinWords = words(
    "abstract actual annotation as async await break by catch class companion const constructor continue " +
        "data def do dynamic else enum expect extension external false final finally for fun func get guard if " +
        "import in init inline inner interface internal is lateinit let nil null object open operator out " +
        "override package private protected protocol public return sealed self set static struct super suspend " +
        "switch this throw throws true try typealias val var vararg when where while",
)
private val ScriptWords = words(
    "and as assert async await begin break case class continue def del do done echo elif else elsif end " +
        "ensure esac except export false False fi finally for from function global if import in is lambda " +
        "local module next nil None nonlocal not null or param pass raise require rescue return self set then " +
        "true True try undef unless until when while with yield",
)
private val PhpWords = words(
    "abstract and array as break case catch class const continue default do echo else elseif extends false " +
        "final finally fn for foreach function global if implements include instanceof interface match " +
        "namespace new null or private protected public readonly require require_once return static switch " +
        "this throw trait true try use var while yield",
)
private val SqlWords = words(
    "add all alter and as asc begin between by case check column commit constraint create cross database " +
        "default delete desc distinct drop else end exists false foreign from full group having if in index " +
        "inner insert into is join key left like limit not null offset on or order outer primary references " +
        "returning right rollback select set table then transaction trigger true union unique update values " +
        "view when where with",
)
private val BatchWords = words(
    "call cd copy defined del do echo else endlocal errorlevel exist exit for goto if in mkdir move not off " +
        "on pause rd set setlocal shift start",
)
private val ValueWords = words("false no null off on true yes")

private val SlashStar = listOf("/*" to "*/")

private data class CodeHighlighter(
    val lineMarks: List<String>,
    val blockMarks: List<Pair<String, String>> = emptyList(),
    val quotes: String = "\"'",
    /** Quotes that go on over several lines. */
    val longQuotes: List<String> = emptyList(),
    val keywords: Set<String> = emptySet(),
    val ignoreCase: Boolean = false,
) : Highlighter {
    override fun highlight(line: String, state: LineState?): HighlightedLine {
        val out = SpanList()
        var at = 0
        if (state is LineState.Open) {
            at = out.finish(line, state)
            if (at < 0) return HighlightedLine(out.spans, state)
        }
        while (at < line.length) {
            if (startsComment(line, at)) {
                out.add(at, line.length, TokenKind.COM)
                break
            }
            val block = blockMarks.firstOrNull { line.startsWith(it.first, at) }
            val longQuote = if (block == null) longQuotes.firstOrNull { line.startsWith(it, at) } else null
            if (block != null || longQuote != null) {
                val open = block?.first ?: longQuote.orEmpty()
                val close = block?.second ?: longQuote.orEmpty()
                val kind = if (block != null) TokenKind.COM else TokenKind.STR
                val end = line.indexOf(close, at + open.length)
                if (end < 0) {
                    out.add(at, line.length, kind)
                    return HighlightedLine(out.spans, LineState.Open(close, kind))
                }
                out.add(at, end + close.length, kind)
                at = end + close.length
                continue
            }
            val char = line[at]
            if (char in quotes) {
                var end = at + 1
                while (end < line.length && line[end] != char) end += if (line[end] == '\\') 2 else 1
                // A quote without an end, as in `don't`, is no string.
                if (end < line.length) {
                    out.add(at, end + 1, TokenKind.STR)
                    at = end + 1
                    continue
                }
            }
            at = when {
                char.isAsciiLetter() || char == '_' || char == '$' -> {
                    val end = line.skip(at) { it.isWordChar() || it == '$' }
                    if (isKeyword(line.substring(at, end))) out.add(at, end, TokenKind.TAG)
                    end
                }
                char.isAsciiDigit() -> numberEnd(line, at).also { out.add(at, it, TokenKind.NUM) }
                else -> at + 1
            }
        }
        return HighlightedLine(out.spans, null)
    }

    private fun startsComment(line: String, at: Int): Boolean {
        val before = line.getOrNull(at - 1)
        return lineMarks.any { mark ->
            // `#` and the like inside a word or an address start no comment.
            line.startsWith(mark, at, ignoreCase) &&
                if (mark == "//") before != ':' else before == null || before.isSpace() || before in ";{}()[],"
        }
    }

    private fun isKeyword(word: String): Boolean =
        word in keywords || (ignoreCase && word.lowercase(Locale.ROOT) in keywords)

    /** A number with its unit or suffix. */
    private fun numberEnd(line: String, start: Int): Int {
        val hexStart = start + 2
        val isHex = line[start] == '0' && line.getOrNull(start + 1)?.let { it in "xXbBoO" } == true
        var end = if (isHex) line.skip(hexStart) { it.isAsciiDigit() || it in 'a'..'f' || it in 'A'..'F' || it == '_' } else hexStart
        if (!isHex || end == hexStart) {
            end = line.skip(start) { it.isAsciiDigit() || it == '_' }
            if (line.getOrNull(end) == '.' && line.getOrNull(end + 1)?.isAsciiDigit() == true) {
                end = line.skip(end + 1) { it.isAsciiDigit() }
            }
            if (line.getOrNull(end) == 'e' || line.getOrNull(end) == 'E') {
                val sign = line.getOrNull(end + 1)
                val digits = if (sign == '+' || sign == '-') end + 2 else end + 1
                if (line.getOrNull(digits)?.isAsciiDigit() == true) end = line.skip(digits) { it.isAsciiDigit() }
            }
        }
        end = line.skip(end) { it.isWordChar() }
        return if (line.getOrNull(end) == '%') end + 1 else end
    }
}

private val Js = CodeHighlighter(listOf("//"), SlashStar, longQuotes = listOf("`"), keywords = JsWords)
private val C = Js.copy(keywords = CWords)
private val Kotlin = Js.copy(longQuotes = listOf("\"\"\""), keywords = KotlinWords)
private val Php = CodeHighlighter(listOf("//", "#"), SlashStar, keywords = PhpWords)
private val Css = CodeHighlighter(emptyList(), SlashStar)
private val Scss = CodeHighlighter(listOf("//"), SlashStar)
private val Script = CodeHighlighter(listOf("#"), keywords = ScriptWords)
private val Python = Script.copy(longQuotes = listOf("\"\"\"", "'''"))
private val PowerShell = Script.copy(blockMarks = listOf("<#" to "#>"), ignoreCase = true)
private val Batch = CodeHighlighter(listOf("REM ", "::"), quotes = "\"", keywords = BatchWords, ignoreCase = true)
private val Sql = CodeHighlighter(listOf("--"), SlashStar, keywords = SqlWords, ignoreCase = true)
private val Values = CodeHighlighter(listOf("#"), keywords = ValueWords)
private val Ini = Values.copy(lineMarks = listOf("#", ";"), ignoreCase = true)

/** Null for plain text, which has no colors. */
internal fun highlighterFor(fileName: String): Highlighter? = when (extensionOf(fileName)) {
    "html", "htm", "xml" -> MarkupHighlighter
    "json", "jsonl" -> JsonHighlighter
    "js", "mjs", "cjs", "jsx", "ts", "tsx" -> Js
    "java", "rs", "go", "c", "h", "cpp", "hpp", "cs" -> C
    "kt", "kts", "swift", "gradle" -> Kotlin
    "php" -> Php
    "css" -> Css
    "scss" -> Scss
    "py" -> Python
    "rb", "sh", "bash" -> Script
    "ps1" -> PowerShell
    "bat" -> Batch
    "sql" -> Sql
    "yaml", "yml", "toml", "properties" -> Values
    "ini", "conf", "cfg" -> Ini
    else -> null
}
