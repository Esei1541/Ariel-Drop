package com.arieldrop.app.ui.components

import android.os.ParcelFileDescriptor
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.platform.LocalContext
import com.arieldrop.app.core.contracts.DocumentLoader
import com.arieldrop.app.core.document.DocumentContent
import com.arieldrop.app.core.document.DocumentKind
import com.arieldrop.app.core.document.DocumentLockedException
import com.arieldrop.app.core.document.DocumentOpener
import com.arieldrop.app.core.document.DocumentResources
import com.arieldrop.app.core.document.DocumentSource
import com.arieldrop.app.core.document.PdfPages
import com.arieldrop.app.core.document.PlatformPdfPages
import com.arieldrop.app.core.document.documentKindOf
import com.arieldrop.app.core.document.highlighterFor
import com.arieldrop.app.core.model.DirectTransferFileDto
import com.arieldrop.app.core.model.FileDto
import com.arieldrop.app.core.model.UploadFileDraft
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch

/** A document in the lightbox: a file of the server, or one picked on this device. */
internal data class LightboxDocument(
    val key: String,
    val name: String,
    val kind: DocumentKind,
    val source: DocumentSource,
)

/** Null when the server cannot show the file, as every server without the viewer. */
internal fun FileDto.toLightboxDocument(): LightboxDocument? {
    val path = documentUrl ?: return null
    val kind = DocumentKind.fromId(documentKind) ?: return null
    return LightboxDocument(id, originalName, kind, DocumentSource.Stored(path, cacheKey = "$id:$sha256"))
}

internal fun UploadFileDraft.toLightboxDocument(): LightboxDocument? =
    documentKindOf(mimeType, displayName)?.let { LightboxDocument(uriString, displayName, it, DocumentSource.Picked(this)) }

internal fun FileDto.isDocumentFile(): Boolean = toLightboxDocument() != null

internal fun DirectTransferFileDto.isDocumentFile(): Boolean = toFileDto().isDocumentFile()

internal fun UploadFileDraft.isDocumentFile(): Boolean = toLightboxDocument() != null

/** Asks the server for documents. Without it only picked files can be shown, and no office files. */
internal val LocalDocumentLoader = staticCompositionLocalOf<DocumentLoader?> { null }

/** Robolectric cannot read PDFs, so tests put something else in here. */
internal val LocalPdfOpener =
    staticCompositionLocalOf<suspend (ParcelFileDescriptor, DocumentResources) -> PdfPages> { PlatformPdfPages::open }

internal sealed interface DocumentPhase {
    data object Opening : DocumentPhase
    data object Failed : DocumentPhase
    data class Locked(val isWrong: Boolean) : DocumentPhase
    data class Paged(val state: PagedDocumentState) : DocumentPhase
    data class Text(val state: TextDocumentState) : DocumentPhase
}

/**
 * One open document. The lightbox and the full screen show the same instance, so switching between
 * them keeps the place.
 */
@Stable
internal class DocumentController(
    val document: LightboxDocument,
    private val opener: DocumentOpener,
    private val scope: CoroutineScope,
) {
    private var resources = DocumentResources()
    private var opening: Job? = null

    var phase by mutableStateOf<DocumentPhase>(DocumentPhase.Opening)
        private set
    var isFullscreen by mutableStateOf(false)
        private set

    fun open(password: String? = null) {
        opening?.cancel()
        release()
        val holding = DocumentResources().also { resources = it }
        phase = DocumentPhase.Opening
        opening = scope.launch {
            phase = try {
                show(opener.open(document.source, document.kind, password, holding), holding)
            } catch (cancellation: CancellationException) {
                throw cancellation
            } catch (locked: DocumentLockedException) {
                DocumentPhase.Locked(locked.isWrong)
            } catch (_: Exception) {
                DocumentPhase.Failed
            }
        }
    }

    private suspend fun show(content: DocumentContent, holding: DocumentResources): DocumentPhase = when (content) {
        is DocumentContent.Paged -> DocumentPhase.Paged(PagedDocumentState.of(content.pages))
        is DocumentContent.Text -> {
            val state = holding.hold(
                TextDocumentState(
                    openBytes = content.open,
                    highlighter = highlighterFor(document.name),
                    isMarkdown = document.kind == DocumentKind.MARKDOWN,
                ),
            )
            state.loadNext()
            DocumentPhase.Text(state)
        }
    }

    fun unlock(password: String) {
        if (password.isEmpty()) phase = DocumentPhase.Locked(isWrong = true) else open(password)
    }

    fun enterFullscreen() {
        (phase as? DocumentPhase.Paged)?.state?.resetZoom()
        isFullscreen = true
    }

    fun exitFullscreen() {
        when (val shown = phase) {
            is DocumentPhase.Paged -> shown.state.resetZoom()
            is DocumentPhase.Text -> shown.state.showsSource = !shown.state.isMarkdown
            else -> Unit
        }
        isFullscreen = false
    }

    /** Takes a back press for the full screen. False when the lightbox may close. */
    fun handleBack(): Boolean {
        if (!isFullscreen) return false
        exitFullscreen()
        return true
    }

    fun close() {
        opening?.cancel()
        release()
    }

    /** Closing may have to wait for a file that is being read. */
    private fun release() {
        val holding = resources
        CoroutineScope(Dispatchers.IO).launch { holding.close() }
    }
}

/** Opens [document] and keeps it open as long as it stays in the composition. */
@Composable
internal fun rememberDocumentController(document: LightboxDocument): DocumentController {
    val context = LocalContext.current.applicationContext
    val loader = LocalDocumentLoader.current
    val openPdf = LocalPdfOpener.current
    val scope = rememberCoroutineScope()
    val controller = remember(document, loader, openPdf) {
        DocumentController(document, DocumentOpener(context, loader, openPdf = openPdf), scope)
    }
    DisposableEffect(controller) {
        controller.open()
        onDispose { controller.close() }
    }
    return controller
}
