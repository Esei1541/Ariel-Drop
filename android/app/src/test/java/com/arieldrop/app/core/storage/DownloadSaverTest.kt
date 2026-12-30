package com.arieldrop.app.core.storage

import android.app.Application
import android.content.ContentProvider
import android.content.ContentValues
import android.database.Cursor
import android.database.MatrixCursor
import android.net.Uri
import android.os.Environment
import android.provider.MediaStore
import android.webkit.MimeTypeMap
import androidx.core.content.FileProvider
import androidx.test.core.app.ApplicationProvider
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

class RecordingMediaProvider : ContentProvider() {
    val inserted = mutableListOf<ContentValues>()
    val updated = mutableListOf<ContentValues>()
    val deleted = mutableListOf<Uri>()
    var finalDisplayName: String? = null
    var updateResult = 1

    override fun onCreate(): Boolean = true

    override fun insert(uri: Uri, values: ContentValues?): Uri {
        inserted += ContentValues(values!!)
        return uri.buildUpon().appendPath(inserted.size.toString()).build()
    }

    override fun update(
        uri: Uri,
        values: ContentValues?,
        selection: String?,
        selectionArgs: Array<out String>?,
    ): Int {
        updated += ContentValues(values!!)
        return updateResult
    }

    override fun delete(uri: Uri, selection: String?, selectionArgs: Array<out String>?): Int {
        deleted += uri
        return 1
    }

    override fun query(
        uri: Uri,
        projection: Array<out String>?,
        selection: String?,
        selectionArgs: Array<out String>?,
        sortOrder: String?,
    ): Cursor {
        val cursor = MatrixCursor(arrayOf(MediaStore.MediaColumns.DISPLAY_NAME))
        finalDisplayName?.let { cursor.addRow(arrayOf<Any>(it)) }
        return cursor
    }

    override fun getType(uri: Uri): String? = null
}

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [36])
class DownloadSaverTest {
    @get:Rule
    val temporaryFolder = TemporaryFolder()

    private val context: Application
        get() = ApplicationProvider.getApplicationContext()

    // Content-Disposition 파싱

    @Test
    fun utf8ExtendedFilenameWinsOverAsciiFallback() {
        assertEquals(
            "한글 보고서.pdf",
            parse("""attachment; filename="______.pdf"; filename*=UTF-8''%ED%95%9C%EA%B8%80%20%EB%B3%B4%EA%B3%A0%EC%84%9C.pdf"""),
        )
    }

    @Test
    fun extendedFilenameWinsRegardlessOfParameterOrder() {
        assertEquals("가.txt", parse("""attachment; filename*=utf-8''%EA%B0%80.txt; filename="x.txt""""))
    }

    @Test
    fun plusSignIsNotDecodedAsSpace() {
        assertEquals("a+b.txt", parse("attachment; filename*=UTF-8''a+b.txt"))
        assertEquals("a+b.txt", parse("attachment; filename*=UTF-8''a%2Bb.txt"))
    }

    @Test
    fun languageTagIsAccepted() {
        assertEquals("가.txt", parse("attachment; filename*=UTF-8'ko'%EA%B0%80.txt"))
    }

    @Test
    fun quotedFilenameIsUsedWithoutExtendedValue() {
        assertEquals("plain name.txt", parse("""attachment; filename="plain name.txt""""))
        assertEquals("a;b.txt", parse("""attachment; filename="a;b.txt""""))
        assertEquals("""a"b.txt""", parse("""attachment; filename="a\"b.txt""""))
    }

    @Test
    fun malformedExtendedValueFallsBackToQuotedFilename() {
        assertEquals("ok.txt", parse("""attachment; filename*=UTF-8''%ZZ; filename="ok.txt""""))
        assertEquals("ok.txt", parse("""attachment; filename*=UTF-8''%E; filename="ok.txt""""))
        assertEquals("ok.txt", parse("""attachment; filename*=UTF-8''%FF%FE; filename="ok.txt""""))
    }

    @Test
    fun parameterTextInsideQuotesIsNotAParameter() {
        assertEquals(
            "a; filename*=UTF-8''evil.txt",
            parse("""attachment; filename="a; filename*=UTF-8''evil.txt""""),
        )
    }

    @Test
    fun missingFilenameReturnsNull() {
        assertNull(parse(null))
        assertNull(parse(""))
        assertNull(parse("attachment"))
        assertNull(parse("""attachment; filename="""""))
    }

    // 파일명 정리

    @Test
    fun pathTraversalIsReducedToLastSegment() {
        assertEquals("passwd", sanitize("../../etc/passwd"))
        assertEquals("evil.exe", sanitize("""..\..\windows\evil.exe"""))
        assertEquals("c.txt", sanitize("""a/b\c.txt"""))
    }

    @Test
    fun decodedTraversalIsAlsoRemoved() {
        assertEquals("secret.txt", sanitize(parse("attachment; filename*=UTF-8''..%2F..%2Fsecret.txt")))
    }

    @Test
    fun controlCharactersAreRemoved() {
        assertEquals("ab.txt", sanitize("a\u0000b\u001f\u007f.txt"))
        assertEquals("line.txt", sanitize("li\r\nne.txt"))
    }

    @Test
    fun externalStorageRestrictedCharactersAreReplaced() {
        assertEquals("2026-12-18 14_30_00.png", sanitize("2026-12-18 14:30:00.png"))
        assertEquals("a_b_c_d_e_f_g.txt", sanitize("a*b?c\"d<e>f|g.txt"))
    }

    @Test
    fun emptyAndDotNamesUseFallback() {
        for (input in listOf(null, "", "   ", ".", "..", "dir/", "a/..", "\u0001")) {
            assertEquals("file", sanitize(input))
        }
        assertEquals("other", DownloadFilenameHelper.sanitizeDownloadFilename("..", fallback = "other"))
    }

    // 중복 파일명

    @Test
    fun unusedNameIsReturnedAsIs() {
        assertEquals("a.txt", dedupe("a.txt"))
    }

    @Test
    fun counterIsInsertedBeforeExtension() {
        assertEquals("a (1).txt", dedupe("a.txt", "a.txt"))
        assertEquals("a (2).txt", dedupe("a.txt", "a.txt", "a (1).txt"))
    }

    @Test
    fun bareDotfileKeepsWholeNameAsBase() {
        assertEquals(".env (1)", dedupe(".env", ".env"))
        assertEquals(".env (2)", dedupe(".env", ".env", ".env (1)"))
    }

    @Test
    fun dotfileWithExtensionAndMultipleDots() {
        assertEquals(".env (1).local", dedupe(".env.local", ".env.local"))
        assertEquals("backup.tar (1).gz", dedupe("backup.tar.gz", "backup.tar.gz"))
        assertEquals("README (1)", dedupe("README", "README"))
    }

    // API 28 이하 저장 경로

    @Test
    fun legacySaveWritesBytesAndReportsMonotonicProgress() = runBlocking {
        val directory = File(temporaryFolder.root, "ArielDrop")
        val bytes = ByteArray(200_000) { (it % 127).toByte() }
        val progress = mutableListOf<Long>()

        val result = legacy(directory).saveStream(
            "data.bin", "application/octet-stream", bytes.size.toLong(), ByteArrayInputStream(bytes),
        ) { progress += it }

        assertEquals("data.bin", result.fileName)
        assertEquals("Download/ArielDrop/data.bin", result.locationLabel)
        assertArrayEquals(bytes, File(directory, "data.bin").readBytes())
        assertEquals(listOf(65_536L, 131_072L, 196_608L, 200_000L), progress)
    }

    @Test
    fun legacySaveDoesNotOverwriteExistingFiles() = runBlocking {
        val directory = temporaryFolder.newFolder("ArielDrop")
        File(directory, "a.txt").writeText("original")
        val destination = legacy(directory)

        val first = destination.saveStream("a.txt", "text/plain", 3L, stream("one")) {}
        val second = destination.saveStream("a.txt", "text/plain", 3L, stream("two")) {}

        assertEquals("a (1).txt", first.fileName)
        assertEquals("a (2).txt", second.fileName)
        assertEquals("original", File(directory, "a.txt").readText())
        assertEquals("one", File(directory, "a (1).txt").readText())
        assertEquals("two", File(directory, "a (2).txt").readText())
    }

    @Test
    fun legacySaveStaysInsideDirectory() = runBlocking {
        val directory = temporaryFolder.newFolder("ArielDrop")
        val result = legacy(directory).saveStream("../../escape.txt", "text/plain", 1L, stream("x")) {}
        assertEquals("escape.txt", result.fileName)
        assertEquals(listOf("escape.txt"), directory.list()!!.toList())
    }

    @Test
    fun legacyReadFailureLeavesNoFile() {
        val directory = temporaryFolder.newFolder("ArielDrop")
        val failure = saveFailure(legacy(directory), -1L, FailingInputStream(IOException("connection reset")))
        assertEquals("connection reset", failure.message)
        assertTrue(directory.list()!!.isEmpty())
    }

    @Test
    fun legacyCancellationLeavesNoFile() {
        val directory = temporaryFolder.newFolder("ArielDrop")
        val failure = saveFailure(legacy(directory), -1L, FailingInputStream(CancellationException("cancel")))
        assertTrue(failure is CancellationException)
        assertTrue(directory.list()!!.isEmpty())
    }

    @Test
    fun legacyLengthMismatchLeavesNoFile() {
        val directory = temporaryFolder.newFolder("ArielDrop")
        val failure = saveFailure(legacy(directory), 10L, stream("short"))
        assertTrue(failure is IOException)
        assertTrue(directory.list()!!.isEmpty())
    }

    @Test
    fun legacyFailureKeepsUnrelatedExistingFile() {
        val directory = temporaryFolder.newFolder("ArielDrop")
        File(directory, "file.bin").writeText("keep")
        saveFailure(legacy(directory), -1L, FailingInputStream(IOException("boom")))
        assertEquals(listOf("file.bin"), directory.list()!!.toList())
        assertEquals("keep", File(directory, "file.bin").readText())
    }

    @Test
    fun legacySaveInTheDownloadsCanBeOpenedByOtherApps() = runBlocking {
        shadowOf(MimeTypeMap.getSingleton()).addExtensionMimeTypeMapping("jpg", "image/jpeg")
        // FileProvider keeps the storage roots of the first use, which were those of an earlier test.
        val cache = FileProvider::class.java.getDeclaredField("sCache").apply { isAccessible = true }
        (cache.get(null) as MutableMap<*, *>).clear()
        // Where the public downloads of a device are. Robolectric puts them outside of the external storage.
        @Suppress("DEPRECATION")
        val directory = File(Environment.getExternalStorageDirectory(), "Download/ArielDrop")

        val result = legacy(directory).saveStream("a.jpg", "application/octet-stream", 1L, stream("x")) {}

        val file = result.savedFile!!
        assertEquals("content", file.uri.scheme)
        assertEquals("com.arieldrop.app.fileprovider", file.uri.authority)
        assertEquals("a.jpg", file.uri.lastPathSegment)
        assertEquals("image/jpeg", file.mimeType)
    }

    // API 29 이상 MediaStore 경로

    @Test
    fun mediaStoreSaveInsertsPendingThenPublishes() = runBlocking {
        val provider = mediaProvider()
        provider.finalDisplayName = "photo (1).png"
        val output = ByteArrayOutputStream()

        val result = mediaStore { output }.saveStream("photo.png", "image/png", 5L, stream("bytes")) {}

        val values = provider.inserted.single()
        assertEquals("photo.png", values.getAsString(MediaStore.MediaColumns.DISPLAY_NAME))
        assertEquals("image/png", values.getAsString(MediaStore.MediaColumns.MIME_TYPE))
        assertEquals("Download/ArielDrop", values.getAsString(MediaStore.MediaColumns.RELATIVE_PATH))
        assertEquals(1, values.getAsInteger(MediaStore.MediaColumns.IS_PENDING))
        assertEquals(0, provider.updated.single().getAsInteger(MediaStore.MediaColumns.IS_PENDING))
        assertTrue(provider.deleted.isEmpty())
        assertEquals("bytes", output.toString("UTF-8"))
        assertEquals("photo (1).png", result.fileName)
        assertEquals("image/png", result.savedFile?.mimeType)
        assertEquals("content", result.savedFile?.uri?.scheme)
        assertEquals("media", result.savedFile?.uri?.authority)
    }

    @Test
    fun mediaStoreReadFailureDeletesPendingItem() {
        val provider = mediaProvider()
        saveFailure(mediaStore { ByteArrayOutputStream() }, -1L, FailingInputStream(IOException("boom")))
        assertEquals(1, provider.deleted.size)
        assertTrue(provider.updated.isEmpty())
    }

    @Test
    fun mediaStoreCancellationDeletesPendingItem() {
        val provider = mediaProvider()
        val failure = saveFailure(
            mediaStore { ByteArrayOutputStream() }, -1L, FailingInputStream(CancellationException("cancel")),
        )
        assertTrue(failure is CancellationException)
        assertEquals(1, provider.deleted.size)
    }

    @Test
    fun mediaStoreMissingOutputStreamDeletesPendingItem() {
        val provider = mediaProvider()
        val failure = saveFailure(mediaStore { null }, 1L, stream("x"))
        assertTrue(failure is IOException)
        assertEquals(1, provider.deleted.size)
    }

    @Test
    fun mediaStorePublishFailureDeletesPendingItem() {
        val provider = mediaProvider()
        provider.updateResult = 0
        val failure = saveFailure(mediaStore { ByteArrayOutputStream() }, 1L, stream("x"))
        assertTrue(failure is IOException)
        assertEquals(1, provider.deleted.size)
    }

    // SAF 폴백 저장 경로

    @Test
    fun safDocumentSaveWritesBytes() = runBlocking {
        val target = Uri.parse("content://com.android.externalstorage.documents/document/42")
        val output = ByteArrayOutputStream()
        val deleted = mutableListOf<Uri>()
        val saf = SafDownloadDestination(
            context = context,
            targetUri = target,
            isTree = false,
            treeDocumentCreator = { _, _, _, _ -> throw AssertionError("unexpected tree creation") },
            documentDeleter = { _, uri -> deleted += uri },
            outputStreamOpener = { _, uri -> if (uri == target) output else null },
        )

        val result = saf.saveStream("report:1.txt", "text/plain", 5L, stream("hello")) {}
        assertEquals("report_1.txt", result.fileName)
        assertEquals("hello", output.toString("UTF-8"))
        saf.cleanupOnFailure()
        assertTrue(deleted.isEmpty())
    }

    @Test
    fun safDocumentCleanupOnFailureDeletesUnusedCreatedUri() {
        val target = Uri.parse("content://com.android.externalstorage.documents/document/43")
        val deleted = mutableListOf<Uri>()
        val saf = SafDownloadDestination(
            context = context,
            targetUri = target,
            isTree = false,
            treeDocumentCreator = { _, _, _, _ -> throw AssertionError("unexpected tree creation") },
            documentDeleter = { _, uri -> deleted += uri },
            outputStreamOpener = { _, _ -> ByteArrayOutputStream() },
        )
        saf.cleanupOnFailure()
        assertEquals(listOf(target), deleted)
    }

    @Test
    fun safTreeSaveCreatesDocumentAndDeletesOnFailure() = runBlocking {
        val treeUri = Uri.parse("content://com.android.externalstorage.documents/tree/primary")
        val createdUri = Uri.parse("content://com.android.externalstorage.documents/document/99")
        val deleted = mutableListOf<Uri>()
        val saf = SafDownloadDestination(
            context = context,
            targetUri = treeUri,
            isTree = true,
            treeDocumentCreator = { _, _, _, _ -> createdUri },
            documentDeleter = { _, uri -> deleted += uri },
            outputStreamOpener = { _, _ -> ByteArrayOutputStream() },
        )

        val failure = try {
            saf.saveStream("broken.bin", "application/octet-stream", -1L, FailingInputStream(IOException("io"))) {}
            null
        } catch (t: Throwable) {
            t
        }
        assertTrue(failure is IOException)
        assertEquals(listOf(createdUri), deleted)
    }

    private fun parse(header: String?): String? =
        DownloadFilenameHelper.parseContentDispositionFilename(header)

    private fun sanitize(name: String?): String = DownloadFilenameHelper.sanitizeDownloadFilename(name)

    private fun dedupe(name: String, vararg existing: String): String =
        DownloadFilenameHelper.deduplicateFilename(name) { it in existing }

    private fun stream(value: String): InputStream = ByteArrayInputStream(value.toByteArray(Charsets.UTF_8))

    private fun legacy(directory: File) = MediaStoreDownloadDestination(
        context = context,
        sdkInt = 28,
        legacyDirectoryProvider = { directory },
        outputStreamOpener = { _, _ -> throw AssertionError("MediaStore must not be used below API 29") },
    )

    private fun mediaStore(output: () -> OutputStream?) = MediaStoreDownloadDestination(
        context = context,
        sdkInt = 36,
        legacyDirectoryProvider = { throw AssertionError("legacy directory must not be used on API 29+") },
        outputStreamOpener = { _, _ -> output() },
    )

    private fun mediaProvider(): RecordingMediaProvider =
        Robolectric.buildContentProvider(RecordingMediaProvider::class.java)
            .create(MediaStore.AUTHORITY)
            .get()

    private fun saveFailure(
        destination: MediaStoreDownloadDestination,
        contentLength: Long,
        source: InputStream,
    ): Throwable {
        try {
            runBlocking {
                destination.saveStream("file.bin", "application/octet-stream", contentLength, source) {}
            }
        } catch (failure: Throwable) {
            return failure
        }
        throw AssertionError("saveStream was expected to fail")
    }

    /** 일부 바이트를 내보낸 뒤 지정한 예외를 던져 전송 도중 실패를 재현한다. */
    private class FailingInputStream(private val failure: Exception) : InputStream() {
        private var emitted = false

        override fun read(): Int = throw UnsupportedOperationException()

        override fun read(b: ByteArray, off: Int, len: Int): Int {
            if (emitted) throw failure
            emitted = true
            val count = minOf(len, 16)
            b.fill(7, off, off + count)
            return count
        }
    }
}
