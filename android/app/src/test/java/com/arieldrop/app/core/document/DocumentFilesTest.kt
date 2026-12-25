package com.arieldrop.app.core.document

import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.io.IOException

class DocumentFilesTest {
    @get:Rule
    val folder = TemporaryFolder()

    private val files by lazy { DocumentFiles(folder.root, pdfLimitBytes = 250) }

    private fun cache(key: String, size: Int, usedAt: Long): File = runBlocking {
        files.cachePdf(key) { it.writeBytes(ByteArray(size)) }.also { it.setLastModified(usedAt) }
    }

    @Test
    fun forgetsThePdfsThatWereNotUsedTheLongest() {
        cache("a", 100, usedAt = 1_000)
        cache("b", 100, usedAt = 2_000)
        cache("c", 100, usedAt = 3_000)
        assertNotNull("Using a PDF keeps it", files.cachedPdf("a"))
        files.trimPdfs()
        assertNull(files.cachedPdf("b"))
        assertNotNull(files.cachedPdf("a"))
        assertNotNull(files.cachedPdf("c"))
    }

    @Test
    fun aPdfLargerThanTheCacheStaysOnlyWhileItIsOpen() {
        val large = cache("large", 300, usedAt = 1_000)
        files.trimPdfs(keep = large)
        assertTrue(large.isFile)
        files.trimPdfs()
        assertFalse(large.exists())
    }

    @Test
    fun aFailedDownloadLeavesNothing() {
        assertThrows(IOException::class.java) {
            runBlocking {
                files.cachePdf("a") {
                    it.writeBytes(ByteArray(10))
                    throw IOException("lost")
                }
            }
        }
        assertNull(files.cachedPdf("a"))
        assertEquals(emptyList<File>(), folder.root.walk().filter { it.isFile }.toList())
    }

    @Test
    fun deletesWhatAnEarlierRunLeft() {
        val kept = cache("a", 100, usedAt = 1_000)
        val unlocked = files.newTemporaryFile()
        val copy = files.newCopy()
        val part = File(kept.parentFile, "new1.part").apply { writeText("x") }
        files.deleteLeftovers()
        assertTrue(kept.isFile)
        listOf(unlocked, copy, part).forEach { assertFalse(it.name, it.exists()) }
    }
}
