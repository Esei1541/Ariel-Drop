package com.arieldrop.app.core.document

import java.util.Locale

/**
 * How a file opens in the document viewer. [OFFICE] files, Hangul ones among them, are shown as the
 * PDF the server makes of them.
 */
enum class DocumentKind(val id: String) {
    PDF("pdf"),
    OFFICE("office"),
    MARKDOWN("markdown"),
    TEXT("text"),
    ;

    /** Shown page by page. The other kinds are read as text. */
    val isPaged: Boolean get() = this == PDF || this == OFFICE

    companion object {
        fun fromId(id: String?): DocumentKind? = entries.firstOrNull { it.id == id }
    }
}

// backend/src/storage/documentTypes.ts and web/src/document/documentTypes.ts hold the same lists.
private val OfficeExtensions = setOf("doc", "docx", "xls", "xlsx", "ppt", "pptx", "hwp", "hwpx")
private val MarkdownExtensions = setOf("md", "markdown")
private val TextExtensions = (
    "txt log csv tsv json jsonl xml html htm css scss js mjs cjs jsx ts tsx py kt kts java rs go c h " +
        "cpp hpp cs swift rb php sh bash bat ps1 sql yaml yml toml ini conf cfg properties gradle srt vtt " +
        "diff patch"
    ).split(' ').toSet()

/** Lower case and without the dot. A name that only starts with a dot has none. */
internal fun extensionOf(fileName: String): String {
    val name = fileName.trim().trimEnd('/').substringAfterLast('/')
    val dot = name.lastIndexOf('.')
    return if (dot <= 0) "" else name.substring(dot + 1).lowercase(Locale.ROOT)
}

/** Null for files the viewer does not open. Pictures and videos have viewers of their own. */
internal fun documentKindOf(mimeType: String, fileName: String): DocumentKind? {
    val base = mimeType.substringBefore(';').trim().lowercase(Locale.ROOT)
    // `.ts` is also a video, and some systems say so of TypeScript. Such a file stays a video.
    if (base.startsWith("image/") || base.startsWith("video/") || base.startsWith("audio/")) return null
    return when (extensionOf(fileName)) {
        "pdf" -> DocumentKind.PDF
        in OfficeExtensions -> DocumentKind.OFFICE
        in MarkdownExtensions -> DocumentKind.MARKDOWN
        in TextExtensions -> DocumentKind.TEXT
        else -> when {
            base == "application/pdf" -> DocumentKind.PDF
            base == "text/markdown" -> DocumentKind.MARKDOWN
            base.startsWith("text/") -> DocumentKind.TEXT
            else -> null
        }
    }
}
