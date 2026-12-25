package com.arieldrop.app.core.document

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** web/tests/highlight.test.ts of the web viewer holds the same samples. */
class HighlighterTest {
    /** `kind:text` of every colored part, line by line. */
    private fun colors(fileName: String, text: String): List<String> {
        val highlighter = checkNotNull(highlighterFor(fileName))
        var state: LineState? = null
        return text.split('\n').flatMap { line ->
            val result = highlighter.highlight(line, state)
            state = result.state
            result.spans.zipWithNext { a, b -> assertTrue(a.end <= b.start) }
            result.spans.map { "${it.kind.name.lowercase()}:${line.substring(it.start, it.end)}" }
        }
    }

    @Test
    fun leavesPlainTextAlone() {
        listOf("a.txt", "a.log", "a.csv", "a.md", "LICENSE").forEach { assertNull(it, highlighterFor(it)) }
    }

    @Test
    fun colorsHtmlAlsoOverSeveralLines() {
        assertEquals(
            listOf(
                "tag:<!doctype", "attr:html", "tag:>", "tag:<img", "attr:src", "str:\"a.jpg\"", "attr:alt", "str:'b'",
                "attr:hidden", "tag:/>",
            ),
            colors("a.html", "<!doctype html>\n<img src=\"a.jpg\"\n  alt='b' hidden/> 1 < 2"),
        )
        assertEquals(
            listOf("com:<!-- one", "com:two -->", "tag:<a>", "tag:</a>"),
            colors("a.xml", "<!-- one\ntwo --><a>x</a>"),
        )
    }

    @Test
    fun tellsNamesFromValuesInJson() {
        assertEquals(
            listOf(
                "tag:\"a:b\"", "str:\"c\"", "tag:\"d\"", "num:1", "num:-2.5e3", "num:true", "num:null", "str:\"\\\"x\"",
            ),
            colors("a.json", "{\"a:b\": \"c\", \"d\" : [1, -2.5e3, true, null, \"\\\"x\"]}"),
        )
    }

    /** What the expressions of the web viewer make of these odd values. */
    @Test
    fun followsTheWebInOddJson() {
        assertEquals(
            listOf("num:1.", "num:12", "str:\"open", "str:\"b"),
            colors("a.json", "1.a 1e 12. a1 truex\n\"open\n\"b\\"),
        )
        assertEquals(listOf("num:1", "num:-3"), colors("a.json", "가1 x-3"))
    }

    @Test
    fun colorsCode() {
        fun check(name: String, text: String, vararg expected: String) = assertEquals(name, expected.toList(), colors(name, text))
        check(
            "a.ts", "const a = 'x'; // https://b\nlet s = `1\n2`; /* c\nd */ 0xff",
            "tag:const", "str:'x'", "com:// https://b", "tag:let", "str:`1", "str:2`", "com:/* c", "com:d */", "num:0xff",
        )
        check("a.kt", "val url = \"https://a\" // b", "tag:val", "str:\"https://a\"", "com:// b")
        check(
            "a.py", "def f(): # don't\n  \"\"\"a\n  b\"\"\" + 1",
            "tag:def", "com:# don't", "str:\"\"\"a", "str:  b\"\"\"", "num:1",
        )
        check("a.sh", "echo \"$#\" a#b #c", "tag:echo", "str:\"$#\"", "com:#c")
        check(
            "a.sql", "SELECT 1 -- a\nFROM t WHERE x = 'y'",
            "tag:SELECT", "num:1", "com:-- a", "tag:FROM", "tag:WHERE", "str:'y'",
        )
        check("a.ini", "; a\nk = true", "com:; a", "tag:true")
        check("a.bat", "rem a\n@echo OFF", "com:rem a", "tag:echo", "tag:OFF")
        check("a.css", "a { width: 10px; } /* b */", "num:10px", "com:/* b */")
        check("a.yml", "a: it's # b\nc: 3", "com:# b", "num:3")
    }
}
