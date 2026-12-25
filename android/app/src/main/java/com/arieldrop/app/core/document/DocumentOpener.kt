package com.arieldrop.app.core.document

import android.content.ContentResolver
import android.content.Context
import android.net.Uri
import android.os.ParcelFileDescriptor
import com.arieldrop.app.core.contracts.DocumentLoader
import com.arieldrop.app.core.model.ArielApiException
import com.arieldrop.app.core.model.UploadFileDraft
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.Closeable
import java.io.File
import java.io.FileNotFoundException
import java.io.IOException
import java.io.InputStream

/** Where a document of the viewer lies. */
internal sealed interface DocumentSource {
    /** On the server. [cacheKey] stands for its content. */
    data class Stored(val path: String, val cacheKey: String) : DocumentSource

    /** Picked on this device and not sent yet. */
    data class Picked(val draft: UploadFileDraft) : DocumentSource
}

internal sealed interface DocumentContent {
    class Paged(val pages: PdfPages) : DocumentContent

    /** [open] starts another reading of the same text. */
    class Text(val open: () -> DocumentBytes) : DocumentContent
}

/** The document needs a password, or another one when [isWrong]. */
internal class DocumentLockedException(val isWrong: Boolean) : Exception()

/** Everything an open document holds. What comes in after [close] is closed right away. */
internal class DocumentResources : Closeable {
    private val held = mutableListOf<Closeable>()
    private var isClosed = false

    fun <T : Closeable> hold(resource: T): T {
        val isLate = synchronized(held) {
            if (!isClosed) held += resource
            isClosed
        }
        if (isLate) runCatching { resource.close() }
        return resource
    }

    override fun close() {
        val closing = synchronized(held) {
            isClosed = true
            held.toList().also { held.clear() }
        }
        closing.asReversed().forEach { runCatching { it.close() } }
    }
}

internal class DocumentOpener(
    private val context: Context,
    private val loader: DocumentLoader?,
    private val files: DocumentFiles = DocumentFiles.of(context),
    private val openPdf: suspend (ParcelFileDescriptor, DocumentResources) -> PdfPages = PlatformPdfPages::open,
) {
    private val resolver: ContentResolver get() = context.contentResolver

    /** Throws [DocumentLockedException], or any other exception when the document cannot be opened. */
    suspend fun open(
        source: DocumentSource,
        kind: DocumentKind,
        password: String?,
        resources: DocumentResources,
    ): DocumentContent {
        if (!kind.isPaged) return DocumentContent.Text { textOf(source) }
        val pages = try {
            withContext(Dispatchers.IO) {
                when (source) {
                    is DocumentSource.Stored -> openStored(source, password, resources)
                    is DocumentSource.Picked -> openPicked(source.draft, kind, password, resources)
                }
            }
        } catch (_: LockedPdfException) {
            throw DocumentLockedException(isWrong = false)
        } catch (failure: ArielApiException) {
            throw when (failure.code) {
                "DOCUMENT_PASSWORD_REQUIRED" -> DocumentLockedException(isWrong = false)
                "DOCUMENT_PASSWORD_WRONG" -> DocumentLockedException(isWrong = true)
                else -> failure
            }
        }
        return DocumentContent.Paged(pages)
    }

    private fun requireLoader(): DocumentLoader = loader ?: throw IOException("No server to open the document with")

    private fun textOf(source: DocumentSource): DocumentBytes = when (source) {
        is DocumentSource.Stored -> StoredBytes(requireLoader(), source.path)
        is DocumentSource.Picked -> StreamBytes { openPickedStream(source.draft) }
    }

    private suspend fun openStored(
        source: DocumentSource.Stored,
        password: String?,
        resources: DocumentResources,
    ): PdfPages {
        if (password != null) {
            return openTemporary(resources) { requireLoader().unlock(source.path, password, it) }
        }
        val pdf = files.cachedPdf(source.cacheKey)
            ?: files.cachePdf(source.cacheKey) { requireLoader().download(source.path, it) }
        // A PDF that is larger than the whole cache goes as soon as it is closed.
        resources.hold(Closeable { files.trimPdfs() })
        val pages = try {
            openFile(pdf, resources)
        } catch (failure: Exception) {
            if (failure !is LockedPdfException && failure !is CancellationException) files.forgetPdf(source.cacheKey)
            throw failure
        }
        files.trimPdfs(keep = pdf)
        return pages
    }

    private suspend fun openPicked(
        draft: UploadFileDraft,
        kind: DocumentKind,
        password: String?,
        resources: DocumentResources,
    ): PdfPages {
        if (kind == DocumentKind.OFFICE || password != null) {
            return openTemporary(resources) { requireLoader().convert(draft, password, it) }
        }
        return try {
            val direct = resolver.openFileDescriptor(Uri.parse(draft.uriString), "r") ?: throw FileNotFoundException()
            openPdf(direct, resources)
        } catch (failure: Exception) {
            if (failure is LockedPdfException || failure is CancellationException) throw failure
            // Some providers only hand out what can be read from start to end.
            openTemporary(resources) { copy ->
                openPickedStream(draft).use { input -> copy.outputStream().use { input.copyTo(it) } }
            }
        }
    }

    /** A file of its own that is deleted with the viewer. */
    private suspend fun openTemporary(resources: DocumentResources, write: suspend (File) -> Unit): PdfPages {
        val file = files.newTemporaryFile()
        resources.hold(Closeable { file.delete() })
        write(file)
        return openFile(file, resources)
    }

    private suspend fun openFile(file: File, resources: DocumentResources): PdfPages =
        openPdf(ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY), resources)

    private fun openPickedStream(draft: UploadFileDraft): InputStream =
        resolver.openInputStream(Uri.parse(draft.uriString)) ?: throw FileNotFoundException()
}

private class StoredBytes(private val loader: DocumentLoader, private val path: String) : DocumentBytes {
    override suspend fun read(offset: Long, maxBytes: Int): DocumentPiece = loader.read(path, offset, maxBytes)
    override fun close() = Unit
}

/** Reads a stream from start to end. After a failure it starts anew and skips what was read before. */
internal class StreamBytes(private val open: () -> InputStream) : DocumentBytes {
    private var stream: InputStream? = null
    private var position = 0L
    private var isClosed = false

    override suspend fun read(offset: Long, maxBytes: Int): DocumentPiece = withContext(Dispatchers.IO) {
        synchronized(this@StreamBytes) {
            if (isClosed) throw IOException("Closed")
            if (position != offset) reset()
            try {
                val input = stream ?: open().also { stream = it }
                while (position < offset) {
                    val skipped = input.skip(offset - position)
                    position += if (skipped > 0L) skipped else if (input.read() < 0) throw IOException("The file got shorter") else 1L
                }
                val buffer = ByteArray(maxBytes)
                var filled = 0
                while (filled < maxBytes) {
                    val count = input.read(buffer, filled, maxBytes - filled)
                    if (count < 0) break
                    filled += count
                }
                position += filled
                DocumentPiece(buffer.copyOf(filled), isLast = filled < maxBytes)
            } catch (failure: Exception) {
                reset()
                throw failure
            }
        }
    }

    private fun reset() {
        runCatching { stream?.close() }
        stream = null
        position = 0L
    }

    override fun close() = synchronized(this) {
        isClosed = true
        reset()
    }
}
