package com.arieldrop.app.core.document

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class MarkdownParserTest {
    private fun plain(text: String) = InlineText(text, InlineStyle())
    private fun inlines(text: String) = (parseMarkdown(text).single() as MarkdownBlock.Paragraph).content

    @Test
    fun readsTheBlocksOfADocument() {
        val blocks = parseMarkdown(
            """
            # 제목

            문단 하나
            이어지는 줄

            1. 하나
            2. `코드`

            - 가
              - 나

            ```bash
            npm install
            ```

            | 옵션 | 값 |
            | :-- | --: |
            | a | b |

            ---
            > 인용
            """.trimIndent(),
        )
        assertEquals(MarkdownBlock.Heading(1, listOf(plain("제목"))), blocks[0])
        assertEquals(MarkdownBlock.Paragraph(listOf(plain("문단 하나"), plain(" "), plain("이어지는 줄"))), blocks[1])
        val numbered = blocks[2] as MarkdownBlock.Items
        assertEquals(1, numbered.firstNumber)
        assertEquals(
            listOf(MarkdownBlock.Paragraph(listOf(InlineText("코드", InlineStyle(isCode = true))), isTight = true)),
            numbered.items[1],
        )
        val bullets = blocks[3] as MarkdownBlock.Items
        assertEquals(null, bullets.firstNumber)
        assertTrue(bullets.items.single()[1] is MarkdownBlock.Items)
        assertEquals(MarkdownBlock.Code("npm install"), blocks[4])
        val table = blocks[5] as MarkdownBlock.Table
        assertEquals(listOf(CellAlignment.START, CellAlignment.END), table.alignments)
        assertEquals(listOf(plain("a")), table.rows[1][0])
        assertEquals(MarkdownBlock.Rule, blocks[6])
        assertEquals(MarkdownBlock.Quote(listOf(MarkdownBlock.Paragraph(listOf(plain("인용"))))), blocks[7])
        assertEquals(8, blocks.size)
    }

    @Test
    fun htmlStaysTextAndPicturesBecomeTheirDescription() {
        assertEquals("<script>alert(1)</script>", inlines("<script>alert(1)</script>").joinToString("") { it.text })
        assertEquals("a <b>c</b> 사진", inlines("a <b>c</b> ![사진](https://a.test/x.png)").joinToString("") { it.text })
    }

    @Test
    fun onlyWebAndMailLinksOpen() {
        fun links(text: String) = inlines(text).mapNotNull { it.style.link }
        assertEquals(listOf("https://a.test/x"), links("[a](https://a.test/x)"))
        assertEquals(listOf("mailto:a@b.test"), links("[a](mailto:a@b.test)"))
        assertEquals(emptyList<String>(), links("[a](javascript:alert(1)) [b](file:///x) [c](intent://x) [d](other.md)"))
        assertEquals(listOf("https://a.test/(b)"), links("(보기: https://a.test/(b))."))
    }

    @Test
    fun deepNestingEndsAsText() {
        parseMarkdown(">".repeat(20_000) + " a")
        parseMarkdown("[".repeat(20_000))
        parseMarkdown("*a ".repeat(20_000))
    }
}
