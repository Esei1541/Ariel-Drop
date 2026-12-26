package com.arieldrop.app.ui.screens

import android.app.Application
import android.content.ClipboardManager
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.net.Uri
import android.os.ParcelFileDescriptor
import androidx.activity.ComponentActivity
import androidx.activity.ComponentDialog
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.MutableState
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.semantics.SemanticsNode
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.assertTextEquals
import androidx.compose.ui.test.captureToImage
import androidx.compose.ui.test.click
import androidx.compose.ui.test.getUnclippedBoundsInRoot
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.isRoot
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollToIndex
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.pinch
import androidx.compose.ui.test.swipe
import androidx.compose.ui.test.swipeLeft
import androidx.compose.ui.unit.DpRect
import androidx.compose.ui.unit.IntRect
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.height
import androidx.compose.ui.unit.width
import androidx.test.core.app.ApplicationProvider
import com.arieldrop.app.core.contracts.DocumentLoader
import com.arieldrop.app.core.document.DocumentPiece
import com.arieldrop.app.core.document.DocumentResources
import com.arieldrop.app.core.document.LockedPdfException
import com.arieldrop.app.core.document.PdfPages
import com.arieldrop.app.core.model.ArielApiException
import com.arieldrop.app.core.model.ArielExpression
import com.arieldrop.app.core.model.BundleDto
import com.arieldrop.app.core.model.DeviceStatus
import com.arieldrop.app.core.model.DialogueLine
import com.arieldrop.app.core.model.DirectTransferDto
import com.arieldrop.app.core.model.DirectTransferFileDto
import com.arieldrop.app.core.model.FileDto
import com.arieldrop.app.core.model.UploadFileDraft
import com.arieldrop.app.ui.components.CLIPBOARD_TEXT_LIMIT
import com.arieldrop.app.ui.components.LocalPdfOpener
import com.arieldrop.app.ui.components.PreviewByteCache
import com.arieldrop.app.ui.state.ArielIntent
import com.arieldrop.app.ui.state.ArielUiState
import com.arieldrop.app.ui.state.BundleEditUiState
import com.arieldrop.app.ui.state.DirectInboxUiState
import com.arieldrop.app.ui.state.DirectReceiveUiState
import com.arieldrop.app.ui.state.DirectTransferUiState
import com.arieldrop.app.ui.state.ScreenRoute
import com.arieldrop.app.ui.state.TransferTab
import kotlinx.coroutines.CompletableDeferred
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import org.robolectric.shadows.ShadowDialog
import java.io.ByteArrayInputStream
import java.io.File
import java.io.IOException

/**
 * The document viewer on the screens that open it. Robolectric cannot read PDFs, so [pages] stand in
 * for what the platform makes of one.
 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [36], qualifiers = "w412dp-h915dp-xxhdpi")
class DocumentScreenTest {
    @get:Rule
    val composeRule = createAndroidComposeRule<ComponentActivity>()

    private val context: Application get() = ApplicationProvider.getApplicationContext()
    private val intents = mutableListOf<ArielIntent>()
    private val previewRequests = mutableListOf<String>()
    private val loader = Loader()
    private val opened = mutableListOf<Pages>()

    /** Set when the platform has something to say about the next PDF. */
    private var pdfFailure: Exception? = null

    private class Loader : DocumentLoader {
        val requests = mutableListOf<String>()
        val texts = mutableMapOf<String, ByteArray>()
        var failure: Exception? = null

        /** Holds up the answer. */
        var gate: CompletableDeferred<Unit>? = null
        val written = mutableListOf<File>()

        private suspend fun answer(request: String) {
            requests += request
            gate?.await()
            failure?.let { throw it }
        }

        private fun File.fill() = also { written += it }.writeText("%PDF")

        override suspend fun download(documentPath: String, destinationFile: File) {
            answer("GET $documentPath")
            destinationFile.fill()
        }

        override suspend fun read(documentPath: String, offset: Long, maxBytes: Int): DocumentPiece {
            answer("GET $documentPath $offset")
            val content = checkNotNull(texts[documentPath])
            val end = minOf(offset.toInt() + maxBytes, content.size)
            return DocumentPiece(content.copyOfRange(offset.toInt(), end), isLast = end == content.size)
        }

        override suspend fun unlock(documentPath: String, password: String, destinationFile: File) {
            answer("UNLOCK $documentPath")
            if (password != "ariel") throw ArielApiException(422, "DOCUMENT_PASSWORD_WRONG", "")
            destinationFile.fill()
        }

        override suspend fun convert(draft: UploadFileDraft, password: String?, destinationFile: File) {
            answer("CONVERT ${draft.displayName}" + if (password != null) " with password" else "")
            if (password != null && password != "ariel") throw ArielApiException(422, "DOCUMENT_PASSWORD_WRONG", "")
            destinationFile.fill()
        }
    }

    private class Pages(override val pageCount: Int = 6) : PdfPages {
        val sizes = mutableListOf<IntSize>()
        val rendered = mutableListOf<Int>()
        var isClosed = false

        override suspend fun ratioOf(index: Int): Float = 297f / 210f

        override suspend fun render(index: Int, size: IntSize, region: IntRect): Bitmap {
            sizes += IntSize(region.width, region.height)
            rendered += index
            return Bitmap.createBitmap(region.width, region.height, Bitmap.Config.ARGB_8888).apply {
                eraseColor(Color.WHITE)
                val canvas = Canvas(this)
                canvas.translate(-region.left.toFloat(), -region.top.toFloat())
                val unit = size.width / 21f
                canvas.drawText("${index + 1}쪽", 2 * unit, 3 * unit, Paint().apply { textSize = unit; isAntiAlias = true })
                canvas.drawRect(2 * unit, 5 * unit, 19 * unit, 5.1f * unit, Paint())
            }
        }

        override fun close() {
            isClosed = true
        }
    }

    private fun file(id: String, name: String, mimeType: String, kind: String?, order: Int = 0) = FileDto(
        id = id,
        bundleId = "b",
        originalName = name,
        mimeType = mimeType,
        size = 2_516_582L,
        sha256 = "hash-$id",
        hasThumbnail = kind == null,
        sortOrder = order,
        createdAt = 0L,
        downloadUrl = "/api/v1/files/$id/download",
        documentKind = kind,
        documentUrl = if (kind == null) null else pathOf(id),
    )

    private fun pathOf(id: String) = "/api/v1/files/$id/document"

    private val files = listOf(
        file("p1", "beach.png", "image/png", null, 0),
        file("pdf", "winter_trip_plan.pdf", "application/pdf", "pdf", 1),
        file("doc", "프로젝트_계획서.docx", "application/octet-stream", "office", 2),
        file("log", "server_2026-12-24.log", "application/octet-stream", "text", 3),
        file("html", "index.html", "text/html", "text", 4),
        file("md", "README.md", "text/markdown", "markdown", 5),
        file("zip", "archive.zip", "application/zip", null, 6),
    )

    private val markdown = """
        # 사진 정리 도구

        폴더 안의 사진을 촬영 날짜별로 나눠 담는 작은 명령줄 도구입니다. [안내](https://a.test/guide)

        ## 설치

        ```bash
        npm install
        npm run build
        ```

        1. 정리할 폴더를 정합니다.
        2. `sort-photos <폴더>`를 실행합니다.

        | 옵션 | 설명 | 기본값 |
        | --- | --- | --- |
        | `--by` | 묶는 단위 | `day` |

        - 촬영 날짜가 없는 사진은 `unknown` 폴더로 옮깁니다.
    """.trimIndent()

    private fun state(route: ScreenRoute = ScreenRoute.DOWNLOAD) = ArielUiState(
        route = route,
        dialogue = DialogueLine(ArielExpression.DEFAULT, "뭘 할래요?"),
        serverUrl = "https://drop.example.test",
        serverUrlInput = "https://drop.example.test",
        deviceNameInput = "Pixel",
        deviceStatus = DeviceStatus.APPROVED,
        deviceId = "device-1",
        bundles = listOf(
            BundleDto(
                id = "b", title = "연말 정리 문서", totalSize = 1L, fileCount = files.size, createdAt = 0L,
                archiveUrl = "/archive", files = files,
            ),
        ),
    )

    @Before
    fun setUp() {
        PreviewByteCache.clear(context.cacheDir)
        File(context.cacheDir, "document_pdfs").deleteRecursively()
        loader.texts[pathOf("log")] = (1..40).joinToString("\n") { "2026-12-24 09:00:01 INFO  line $it of the server log, which is long" }.toByteArray()
        loader.texts[pathOf("html")] = "<!doctype html>\n<html lang=\"ko\">\n  <!-- 날짜별 -->\n</html>".toByteArray()
        loader.texts[pathOf("md")] = markdown.toByteArray()
    }

    private fun render(initial: ArielUiState): MutableState<ArielUiState> {
        val holder = mutableStateOf(initial)
        val openPdf: suspend (ParcelFileDescriptor, DocumentResources) -> PdfPages = { file, resources ->
            file.close()
            pdfFailure?.let {
                pdfFailure = null
                throw it
            }
            resources.hold(Pages().also { opened += it })
        }
        composeRule.setContent {
            CompositionLocalProvider(LocalPdfOpener provides openPdf) {
                ArielAppRoot(
                    state = holder.value,
                    onIntent = { intents += it },
                    loadThumbnail = { null },
                    loadPreview = { file ->
                        previewRequests += file.id
                        null
                    },
                    loadDirectPreview = { _, file ->
                        previewRequests += file.id
                        null
                    },
                    documentLoader = loader,
                )
            }
        }
        composeRule.waitForIdle()
        return holder
    }

    /** The lightbox as a whole takes taps, which hides what is in it from the merged tree. */
    private fun node(tag: String) = composeRule.onNodeWithTag(tag, useUnmergedTree = true)

    private fun tap(tag: String) {
        node(tag).performClick()
        composeRule.waitForIdle()
    }

    private fun waitFor(tag: String) = composeRule.waitUntil(tag, 10_000L) {
        composeRule.onAllNodes(hasTestTag(tag), useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty()
    }

    /** Opens the card of a stored file and waits for [shown]. */
    private fun open(id: String, shown: String) {
        node("bundle_file_rail_b").performScrollToIndex(files.indexOfFirst { it.id == id })
        tap("file_preview_$id")
        waitFor(shown)
    }

    private fun bounds(tag: String): DpRect = node(tag).getUnclippedBoundsInRoot()
    private fun assertShown(tag: String) = node(tag).assertIsDisplayed()
    private fun assertMissing(tag: String) = node(tag).assertDoesNotExist()
    private fun assertText(tag: String, text: String) = node(tag).assertTextEquals(text)

    private fun counter(): String = node("lightbox_counter").fetchSemanticsNode().config[SemanticsProperties.Text].single().text

    private fun assertZoom(text: String) = assertTrue(text, text in texts())

    private fun texts(): List<String> {
        val found = mutableListOf<String>()
        fun visit(node: SemanticsNode) {
            node.config.getOrNull(SemanticsProperties.Text)?.forEach { found += it.text }
            node.config.getOrNull(SemanticsProperties.ContentDescription)?.let { found += it }
            node.children.forEach(::visit)
        }
        composeRule.onAllNodes(isRoot(), useUnmergedTree = true).fetchSemanticsNodes().forEach(::visit)
        return found
    }

    private fun assertCleanText() {
        val forbidden = listOf(0x00B7, 0x2022, 0x2014, 0x2013).map { it.toChar() }
        texts().forEach { text -> assertFalse(text, text.any { it in forbidden }) }
    }

    private fun capture(name: String) {
        val directory = System.getProperty("ariel.render.dir")?.takeIf { it.isNotBlank() } ?: return
        val bitmap = node("lightbox_dialog").captureToImage().asAndroidBitmap()
        File(File(directory).apply { mkdirs() }, "$name.png").outputStream().use {
            bitmap.compress(Bitmap.CompressFormat.PNG, 100, it)
        }
    }

    private fun pressBack() {
        val dialog = ShadowDialog.getLatestDialog() as ComponentDialog
        composeRule.runOnUiThread { dialog.onBackPressedDispatcher.onBackPressed() }
        composeRule.waitForIdle()
    }

    // Opening

    @Test
    fun documentsShareTheLightboxAndAreNeverPreloaded() {
        render(state())
        open("p1", "lightbox_unavailable")
        assertText("lightbox_counter", "1 / 6")
        assertEquals("The document beside the picture", emptyList<String>(), loader.requests)
        assertShownBeside("lightbox_document_page_1")

        tap("lightbox_next_button")
        waitFor("document_pages")
        assertText("lightbox_filename", "winter_trip_plan.pdf")
        assertText("document_page_number", "1 / 6")
        assertEquals(listOf("GET ${pathOf("pdf")}"), loader.requests)
        assertEquals("Documents must never be fetched as a preview", listOf("p1"), previewRequests.distinct())
        assertCleanText()

        // The size of the frame in the design.
        val frame = bounds("lightbox_document")
        assertEquals(284f, frame.width.value, 0.5f)
        assertEquals(262f, bounds("document_page_1").width.value, 0.5f)
        assertEquals(10f, (bounds("document_page_1").top - bounds("document_pages").top).value, 0.5f)
        assertEquals(10f, (bounds("document_page_2").top - bounds("document_page_1").bottom).value, 0.5f)
        assertEquals(41f, (frame.bottom - bounds("document_pages").bottom).value - 1f, 0.6f)
        capture("26-android-doc-pdf")

        tap("lightbox_close_button")
        assertMissing("lightbox_dialog")
        composeRule.waitUntil(5_000L) { opened.single().isClosed }
        assertEquals("The button of a card does not open it", emptyList<ArielIntent>(), intents)
    }

    private fun assertShownBeside(tag: String) =
        assertEquals(1, composeRule.onAllNodes(hasTestTag(tag), useUnmergedTree = true).fetchSemanticsNodes().size)

    @Test
    fun cardsKeepTheirButtonsAndOldServersTheirCards() {
        val holder = render(state())
        node("bundle_file_rail_b").performScrollToIndex(1)
        tap("file_save_pdf")
        assertTrue(intents.single() is ArielIntent.DownloadOne)
        assertMissing("lightbox_dialog")

        val old = files.map { it.copy(documentKind = null, documentUrl = null) }
        holder.value = holder.value.copy(bundles = holder.value.bundles.map { it.copy(files = old) })
        composeRule.waitForIdle()
        assertMissing("file_preview_pdf")
        assertShown("file_block_pdf")
    }

    @Test
    fun aStoredPdfIsLoadedOnce() {
        render(state())
        repeat(2) {
            open("pdf", "document_pages")
            tap("lightbox_close_button")
        }
        assertEquals(1, loader.requests.size)
        assertEquals(2, opened.size)
    }

    // Pages

    @Test
    fun pagesTurnWithButtonsAndScrolling() {
        render(state())
        open("pdf", "document_pages")
        node("document_prev_page").assertIsNotEnabled()
        tap("document_next_page")
        assertText("document_page_number", "2 / 6")
        assertEquals(10f, (bounds("document_page_2").top - bounds("document_pages").top).value, 0.6f)
        repeat(4) { tap("document_next_page") }
        assertText("document_page_number", "6 / 6")
        node("document_next_page").assertIsNotEnabled()
        // Only the visible pages and one on either side are kept.
        tap("document_prev_page")
        assertText("document_page_number", "5 / 6")

        node("document_pages").performTouchInput { repeat(12) { swipe(center, center + Offset(0f, 900f), 100) } }
        composeRule.waitForIdle()
        assertText("document_page_number", "1 / 6")
        assertText("lightbox_counter", "2 / 6")
    }

    @Test
    fun fullScreenKeepsThePageAndBackLeavesItFirst() {
        render(state())
        open("pdf", "document_pages")
        repeat(2) { tap("document_next_page") }
        tap("document_fullscreen_button")
        assertShown("document_fullscreen")
        assertMissing("lightbox_close_button")
        assertText("document_name", "winter_trip_plan.pdf")
        assertText("document_page_number", "3 / 6")
        assertZoom("100%")
        assertCleanText()

        tap("document_zoom_in")
        assertZoom("125%")
        assertText("document_page_number", "3 / 6")
        repeat(4) { tap("document_zoom_in") }
        assertZoom("300%")
        node("document_zoom_in").assertIsNotEnabled()
        tap("document_zoom")
        assertZoom("100%")
        repeat(2) { tap("document_zoom_out") }
        node("document_zoom_out").assertIsNotEnabled()

        pressBack()
        assertMissing("document_fullscreen")
        assertShown("lightbox_document")
        assertText("document_page_number", "3 / 6")
        assertEquals("Leaving the full screen leaves the zoom", 262f, bounds("document_page_3").width.value, 0.5f)
        assertEquals(1, opened.size)
        pressBack()
        assertMissing("lightbox_dialog")
    }

    @Test
    fun fullScreenHasTheSizesOfTheDesign() {
        render(state())
        open("pdf", "document_pages")
        tap("document_fullscreen_button")
        composeRule.waitForIdle()
        val pages = bounds("document_pages")
        assertEquals(412f, pages.width.value, 0.1f)
        assertEquals("The lower bar", 915f - 850f, 915f - pages.bottom.value, 0.6f)
        assertEquals(412f - 2 * 11.8f, bounds("document_page_1").width.value, 0.6f)
        assertEquals(29f, bounds("document_exit_fullscreen_button").run { (left + right).value / 2 }, 0.6f)
        assertEquals(383f, bounds("document_zoom_in").run { (left + right).value / 2 }, 0.6f)
        capture("26b-android-doc-pdf-full")
    }

    @Test
    fun picturesStayAsSmallAsTheScreenHoweverLargeAPageGets() {
        render(state())
        open("pdf", "document_pages")
        tap("document_fullscreen_button")
        repeat(4) { tap("document_zoom_in") }
        val pages = opened.single()
        repeat(5) {
            composeRule.mainClock.advanceTimeBy(500)
            tap("document_next_page")
        }
        composeRule.mainClock.advanceTimeBy(500)
        composeRule.waitForIdle()
        val screen = 1236L * 2745L
        assertTrue(pages.sizes.all { it.width.toLong() * it.height <= screen })
        assertTrue("The visible part is painted sharply", pages.sizes.any { it.width in 1236..1237 })
        capture("document-zoomed")
    }

    @Test
    fun twoFingersEnlarge() {
        render(state())
        open("pdf", "document_pages")
        tap("document_fullscreen_button")
        node("document_pages").performTouchInput {
            pinch(center - Offset(50f, 0f), center - Offset(150f, 0f), center + Offset(50f, 0f), center + Offset(150f, 0f))
        }
        composeRule.waitForIdle()
        val zoom = texts().first { it.endsWith("%") }.dropLast(1).toInt()
        assertTrue("$zoom", zoom in 200..300)
        node("document_zoom_out").assertIsEnabled()
    }

    // Swiping between files

    @Test
    fun aSidewaysSwipeLeafsThroughTheFilesUnlessTheDocumentScrolls() {
        render(state())
        open("pdf", "document_pages")
        node("document_pages").performTouchInput {
            pinch(center - Offset(40f, 0f), center - Offset(160f, 0f), center + Offset(40f, 0f), center + Offset(160f, 0f))
        }
        composeRule.waitForIdle()
        assertText("lightbox_counter", "2 / 6")
        node("document_pages").performTouchInput { swipeLeft() }
        composeRule.waitForIdle()
        assertText("lightbox_counter", "2 / 6")
        // Once nothing is left to scroll the next file comes.
        repeat(6) {
            if (counter() == "2 / 6") node("document_pages").performTouchInput { swipeLeft() }
            composeRule.waitForIdle()
        }
        assertText("lightbox_counter", "3 / 6")
        waitFor("document_pages")
        // Without an enlargement the first swipe does it.
        node("document_pages").performTouchInput { swipeLeft() }
        composeRule.waitForIdle()
        assertText("lightbox_counter", "4 / 6")
        waitFor("document_text")
    }

    @Test
    fun unwrappedLinesScrollBeforeTheNextFileComes() {
        render(state())
        open("log", "document_text")
        tap("document_fullscreen_button")
        tap("document_wrap_button")
        node("document_rows").performTouchInput { swipeLeft(startX = right - 50f, endX = right - 250f) }
        composeRule.waitForIdle()
        capture("document-unwrapped")
        pressBack()
        node("document_rows").performTouchInput { swipeLeft() }
        composeRule.waitForIdle()
        assertText("lightbox_counter", "4 / 6")
        repeat(8) {
            if (counter() == "4 / 6") node("document_rows").performTouchInput { swipeLeft() }
            composeRule.waitForIdle()
        }
        assertText("lightbox_counter", "5 / 6")
    }

    // Texts

    @Test
    fun aTextShowsItsLinesAndIsCopiedAsAWhole() {
        render(state())
        open("log", "document_text")
        assertTrue("1" in texts())
        assertMissing("document_page_number")
        capture("26d-android-doc-text")
        copy()
        val clip = context.getSystemService(ClipboardManager::class.java).primaryClip!!.getItemAt(0)
        assertEquals(String(loader.texts.getValue(pathOf("log"))), clip.text.toString())
    }

    /** Copies and sees the button turn into a check mark and back. */
    private fun copy() {
        composeRule.mainClock.autoAdvance = false
        node("document_copy_button").performClick()
        composeRule.waitUntil(10_000L) {
            composeRule.mainClock.advanceTimeByFrame()
            composeRule.onAllNodes(hasTestTag("document_copied"), useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty()
        }
        composeRule.mainClock.advanceTimeBy(1_500)
        assertShown("document_copied")
        composeRule.mainClock.advanceTimeBy(200)
        assertShown("document_copy_button")
        composeRule.mainClock.autoAdvance = true
    }

    @Test
    fun aLongTextIsReadInPiecesAndCopiedAsAFile() {
        val text = (1..30_000).joinToString("\n") { "$it 번째 줄" }
        assertTrue(text.length > CLIPBOARD_TEXT_LIMIT)
        loader.texts[pathOf("log")] = text.toByteArray()
        render(state())
        open("log", "document_text")
        assertEquals("Only the start is read", listOf("GET ${pathOf("log")} 0"), loader.requests)
        copy()
        val uri = context.getSystemService(ClipboardManager::class.java).primaryClip!!.getItemAt(0).uri
        assertEquals("content", uri.scheme)
        assertEquals("text/plain", context.contentResolver.getType(uri))
        assertEquals(text, context.contentResolver.openInputStream(uri)!!.use { String(it.readBytes()) })

        node("document_rows").performScrollToIndex(loadedRows() - 1)
        composeRule.waitUntil(10_000L) { loadedRows() == 30_000 }
    }

    private fun loadedRows(): Int =
        node("document_rows").fetchSemanticsNode().config[SemanticsProperties.CollectionInfo].rowCount
            .takeIf { it >= 0 } ?: 0

    @Test
    fun aFailedCopyLeavesTheButtonAsItWas() {
        // Longer than one piece, but short enough for the clipboard itself.
        val text = (1..5_000).joinToString("\n") { "가나다라마바사아자차카타파하 ".repeat(2) }
        assertTrue(text.length < CLIPBOARD_TEXT_LIMIT)
        loader.texts[pathOf("log")] = text.toByteArray()
        render(state())
        open("log", "document_text")
        loader.failure = IOException("lost")
        tap("document_copy_button")
        composeRule.waitForIdle()
        assertShown("document_copy_button")
        assertMissing("document_copied")
        composeRule.waitUntil(5_000L) { loader.requests.size == 2 }
        loader.failure = null
        // The button takes no tap before the failure has come back to it.
        Thread.sleep(100)
        composeRule.waitForIdle()
        copy()
    }

    @Test
    fun codeInFullScreenChangesItsSizeAndWrapping() {
        render(state())
        open("html", "document_text")
        tap("document_fullscreen_button")
        assertMissing("document_formatted")
        assertText("document_text_size", "12")
        capture("26e-android-doc-code-full")
        repeat(2) { tap("document_text_smaller") }
        assertText("document_text_size", "10")
        node("document_text_smaller").assertIsNotEnabled()
        repeat(14) { tap("document_text_larger") }
        assertText("document_text_size", "24")
        node("document_text_larger").assertIsNotEnabled()
        assertCleanText()
    }

    @Test
    fun markdownShowsItsFormattingOrItsSource() {
        render(state())
        open("md", "document_markdown")
        capture("26f-android-doc-md")
        assertTrue("사진 정리 도구" in texts())
        assertMissing("document_text")
        tap("document_fullscreen_button")
        assertMissing("document_wrap_button")
        capture("26g-android-doc-md-full")
        tap("document_source")
        assertShown("document_text")
        assertShown("document_wrap_button")
        assertTrue("# 사진 정리 도구" in texts())
        capture("document-md-source")
        pressBack()
        assertShown("document_markdown")
    }

    @Test
    fun linksOpenOutsideTheApp() {
        loader.texts[pathOf("md")] = "[안내](https://a.test/guide)".toByteArray()
        render(state())
        open("md", "document_markdown")
        node("document_markdown").performTouchInput { click(Offset(120f, 100f)) }
        composeRule.waitForIdle()
        val started = shadowOf(composeRule.activity).nextStartedActivity
        assertEquals(Intent.ACTION_VIEW, started.action)
        assertEquals(Uri.parse("https://a.test/guide"), started.data)
    }

    @Test
    fun anEmptyTextOpens() {
        loader.texts[pathOf("log")] = ByteArray(0)
        render(state())
        open("log", "document_text")
        assertTrue("1" in texts())
    }

    // States

    @Test
    fun aConversionShowsThatItRuns() {
        loader.gate = CompletableDeferred()
        composeRule.mainClock.autoAdvance = false
        render(state())
        node("bundle_file_rail_b").performScrollToIndex(2)
        node("file_preview_doc").performClick()
        composeRule.mainClock.advanceTimeBy(800)
        assertShown("document_opening")
        assertTrue("문서를 여는 중" in texts())
        assertMissing("document_fullscreen_button")
        capture("26h-android-doc-converting")
        loader.gate?.complete(Unit)
        composeRule.mainClock.autoAdvance = true
        waitFor("document_pages")
    }

    @Test
    fun aFailureCanBeTriedAgain() {
        loader.failure = ArielApiException(422, "DOCUMENT_UNREADABLE", "")
        render(state())
        open("doc", "document_failed")
        assertTrue("문서를 열지 못했습니다." in texts())
        assertMissing("document_fullscreen_button")
        assertCleanText()
        capture("26i-android-doc-failed")
        loader.failure = null
        tap("document_retry_button")
        waitFor("document_pages")
        assertEquals(2, loader.requests.size)
    }

    @Test
    fun aLockedDocumentAsksForItsPassword() {
        loader.failure = ArielApiException(423, "DOCUMENT_PASSWORD_REQUIRED", "")
        render(state())
        open("doc", "document_locked")
        loader.failure = null
        assertTrue("암호가 걸린 문서입니다." in texts())
        assertMissing("document_wrong_password")
        capture("26j-android-doc-locked")

        node("document_password").performTextInput("nope")
        assertFalse("The password is not shown", texts().any { "nope" in it })
        tap("document_unlock_button")
        waitFor("document_wrong_password")
        assertText("document_wrong_password", "암호가 맞지 않습니다.")
        assertCleanText()
        capture("26k-android-doc-locked-wrong")

        // Sliding over the field stays with the file.
        node("document_password").performTouchInput { swipeLeft() }
        composeRule.waitForIdle()
        assertText("lightbox_counter", "3 / 6")

        node("document_password").performTextInput("ariel")
        tap("document_unlock_button")
        waitFor("document_pages")
        assertEquals("UNLOCK ${pathOf("doc")}", loader.requests.last())
        // The unlocked file is gone with the viewer.
        val unlocked = loader.written.last()
        assertTrue(unlocked.isFile)
        tap("lightbox_close_button")
        composeRule.waitUntil(5_000L) { !unlocked.exists() }
        assertNull(File(context.cacheDir, "document_pdfs").listFiles()?.firstOrNull())
    }

    @Test
    fun aLockedPdfIsUnlockedByTheServer() {
        pdfFailure = LockedPdfException()
        render(state())
        open("pdf", "document_locked")
        node("document_password").performTextInput("ariel")
        tap("document_unlock_button")
        waitFor("document_pages")
        assertEquals(listOf("GET ${pathOf("pdf")}", "UNLOCK ${pathOf("pdf")}"), loader.requests)
    }

    // The other screens

    private fun picked(name: String, mimeType: String, content: ByteArray): UploadFileDraft {
        val uri = Uri.parse("content://picker.test/$name")
        shadowOf(context.contentResolver).registerInputStreamSupplier(uri) { ByteArrayInputStream(content) }
        return UploadFileDraft(uri.toString(), name, mimeType, content.size.toLong())
    }

    private val drafts by lazy {
        listOf(
            picked("notes.txt", "text/plain", "고른 파일".toByteArray()),
            picked("plan.pdf", "application/pdf", "%PDF".toByteArray()),
            picked("회의록.hwp", "", ByteArray(4)),
        )
    }

    /** A picked text is read here, a picked PDF opens here and an office file goes to the server. */
    private fun checkPickedFiles(prefix: String) {
        tap("${prefix}_file_preview_0")
        waitFor("document_text")
        assertTrue("고른 파일" in texts())
        tap("lightbox_next_button")
        waitFor("document_pages")
        assertEquals(emptyList<String>(), loader.requests)
        tap("lightbox_next_button")
        composeRule.waitUntil(10_000L) { loader.requests == listOf("CONVERT 회의록.hwp") }
        waitFor("document_pages")
    }

    @Test
    fun uploadOpensPickedDocuments() {
        render(state(ScreenRoute.UPLOAD).copy(uploadFiles = drafts))
        checkPickedFiles("upload")
        assertShown("upload_lightbox_remove_button")
        pressBack()
        tap("upload_remove_0")
        assertEquals(listOf<ArielIntent>(ArielIntent.RemoveFile(drafts[0].uriString)), intents)
        assertMissing("upload_lightbox_dialog")
    }

    @Test
    fun directTransferOpensPickedDocuments() {
        render(state(ScreenRoute.DIRECT_TRANSFER).copy(directTransfer = DirectTransferUiState(files = drafts)))
        checkPickedFiles("direct")
    }

    @Test
    fun aPickedLockedPdfIsUnlockedByTheServer() {
        pdfFailure = LockedPdfException()
        render(state(ScreenRoute.UPLOAD).copy(uploadFiles = drafts))
        tap("upload_file_preview_1")
        waitFor("document_locked")
        node("document_password").performTextInput("ariel")
        tap("document_unlock_button")
        waitFor("document_pages")
        assertEquals(listOf("CONVERT plan.pdf with password"), loader.requests)
    }

    @Test
    fun aPickedPdfThatCannotBeSoughtInIsCopiedFirst() {
        pdfFailure = IllegalArgumentException("not seekable")
        val file = File.createTempFile("picked", ".pdf", context.cacheDir).apply { writeText("%PDF") }
        val draft = UploadFileDraft(Uri.fromFile(file).toString(), "plan.pdf", "application/pdf", 4L)
        render(state(ScreenRoute.UPLOAD).copy(uploadFiles = listOf(drafts[0], draft)))
        tap("upload_file_preview_1")
        waitFor("document_pages")
        assertEquals(emptyList<String>(), loader.requests)
        val copy = File(context.cacheDir, "document_temporary").listFiles()!!.single()
        assertEquals("%PDF", copy.readText())
        tap("lightbox_close_button")
        composeRule.waitUntil(5_000L) { !copy.exists() }
        assertTrue(file.isFile)
    }

    @Test
    fun editingOpensStoredAndNewDocuments() {
        render(
            state(ScreenRoute.BUNDLE_EDIT).copy(
                bundleEdit = BundleEditUiState(
                    bundleId = "b",
                    existingFiles = listOf(files[1]),
                    newFiles = listOf(drafts[0]),
                ),
            ),
        )
        tap("edit_file_preview_pdf")
        waitFor("document_pages")
        assertText("lightbox_counter", "1 / 2")
        assertShown("edit_lightbox_action_button")
        tap("lightbox_next_button")
        waitFor("document_text")
        assertTrue("고른 파일" in texts())
    }

    private val transfer = DirectTransferDto(
        id = "t1",
        senderDeviceId = "d2",
        senderName = "MacBook Pro",
        targetDeviceId = "device-1",
        totalSize = 1L,
        fileCount = 1,
        createdAt = 0L,
        expiresAt = Long.MAX_VALUE,
        files = listOf(
            DirectTransferFileDto(
                id = "f1", transferId = "t1", originalName = "a.log", mimeType = "text/plain", size = 1L, sha256 = "s",
                documentKind = "text", documentUrl = "/api/v1/direct-transfers/t1/files/f1/document",
            ),
        ),
    )

    private fun checkTransferFile(tag: String) {
        loader.texts["/api/v1/direct-transfers/t1/files/f1/document"] = "받은 파일".toByteArray()
        tap(tag)
        waitFor("document_text")
        assertTrue("받은 파일" in texts())
        assertEquals(emptyList<String>(), previewRequests)
    }

    @Test
    fun receivingOpensDocuments() {
        render(state(ScreenRoute.DIRECT_RECEIVE).copy(directReceive = DirectReceiveUiState(transfer = transfer)))
        checkTransferFile("direct_receive_preview_f1")
    }

    @Test
    fun theInboxOpensDocuments() {
        render(
            state(ScreenRoute.INBOX).copy(
                transferTab = TransferTab.RECEIVE,
                directInbox = DirectInboxUiState(pending = listOf(transfer)),
            ),
        )
        checkTransferFile("inbox_preview_f1")
    }
}
