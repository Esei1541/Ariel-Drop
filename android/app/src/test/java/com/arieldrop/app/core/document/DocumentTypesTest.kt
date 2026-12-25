package com.arieldrop.app.core.document

import org.junit.Assert.assertEquals
import org.junit.Test

class DocumentTypesTest {
    /** The samples of 'Document types' in backend/tests/documents.test.ts. */
    @Test
    fun opensTheSameFilesAsTheServer() {
        listOf(
            Triple("report.PDF", "application/octet-stream", DocumentKind.PDF),
            Triple("scan", "application/pdf", DocumentKind.PDF),
            Triple("회의록.hwp", "", DocumentKind.OFFICE),
            Triple("plan.hwpx", "application/octet-stream", DocumentKind.OFFICE),
            Triple("old.xls", "application/vnd.ms-excel", DocumentKind.OFFICE),
            Triple("README.md", "text/plain", DocumentKind.MARKDOWN),
            Triple("page.html", "text/html", DocumentKind.TEXT),
            Triple("server.log", "application/octet-stream", DocumentKind.TEXT),
            Triple("notes", "text/plain; charset=utf-8", DocumentKind.TEXT),
            Triple("main.kt", "", DocumentKind.TEXT),
            Triple("icon.svg", "image/svg+xml", null),
            Triple("clip.ts", "video/mp2t", null),
            Triple("archive.zip", "application/zip", null),
            Triple("noextension", "application/octet-stream", null),
        ).forEach { (name, type, kind) -> assertEquals("$name of $type", kind, documentKindOf(type, name)) }
    }

    @Test
    fun readsExtensionsAsTheServerDoes() {
        assertEquals("", extensionOf(".gitignore"))
        assertEquals("", extensionOf("name."))
        assertEquals("", extensionOf("folder.d/name"))
        assertEquals("txt", extensionOf(" a.b.TXT "))
        assertEquals(DocumentKind.PDF, documentKindOf("Application/PDF; x=1", "a.bin"))
        assertEquals(null, documentKindOf("audio/mpeg", "a.txt"))
    }
}
