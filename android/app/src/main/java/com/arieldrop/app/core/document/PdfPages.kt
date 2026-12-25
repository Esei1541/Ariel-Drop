package com.arieldrop.app.core.document

import android.graphics.Bitmap
import android.graphics.Color
import android.graphics.Matrix
import android.graphics.pdf.PdfRenderer
import android.os.ParcelFileDescriptor
import androidx.compose.ui.unit.IntRect
import androidx.compose.ui.unit.IntSize
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.Closeable
import java.io.IOException

/** Pages of an open PDF. */
internal interface PdfPages : Closeable {
    val pageCount: Int

    /** Height of a page by its width. Null when the page is broken. */
    suspend fun ratioOf(index: Int): Float?

    /**
     * Paints [region] of a page that is [size] large as a whole. Null when the page is broken, the memory
     * does not suffice or the PDF is closed by now.
     */
    suspend fun render(index: Int, size: IntSize, region: IntRect): Bitmap?
}

/** A PDF that needs a password. */
internal class LockedPdfException : IOException("The PDF is locked")

/**
 * The renderer of the platform. It opens one page at a time and must not be used from two threads, so
 * everything goes through [dispatcher], which runs one thing after the other. Takes [file] over.
 */
internal class PlatformPdfPages private constructor(
    private val renderer: PdfRenderer,
    private val dispatcher: CoroutineDispatcher,
) : PdfPages {
    private var isClosed = false

    override val pageCount: Int = renderer.pageCount

    override suspend fun ratioOf(index: Int): Float? = withPage(index) { page ->
        if (page.width > 0 && page.height > 0) page.height.toFloat() / page.width else null
    }

    override suspend fun render(index: Int, size: IntSize, region: IntRect): Bitmap? = withPage(index) { page ->
        val bitmap = try {
            Bitmap.createBitmap(region.width, region.height, Bitmap.Config.ARGB_8888)
        } catch (_: OutOfMemoryError) {
            return@withPage null
        }
        bitmap.eraseColor(Color.WHITE)
        val toRegion = Matrix().apply {
            setScale(size.width.toFloat() / page.width, size.height.toFloat() / page.height)
            postTranslate(-region.left.toFloat(), -region.top.toFloat())
        }
        page.render(bitmap, null, toRegion, PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY)
        bitmap
    }

    private suspend fun <T> withPage(index: Int, use: (PdfRenderer.Page) -> T?): T? = withContext(dispatcher) {
        if (isClosed) return@withContext null
        try {
            renderer.openPage(index).use(use)
        } catch (_: RuntimeException) {
            null
        } catch (_: IOException) {
            null
        }
    }

    /** Waits for a page that is being painted, without holding up the caller. */
    override fun close() {
        CoroutineScope(dispatcher).launch {
            if (isClosed) return@launch
            isClosed = true
            runCatching { renderer.close() }
        }
    }

    companion object {
        /** Throws [LockedPdfException], or another exception when [file] holds no PDF that can be read. */
        suspend fun open(file: ParcelFileDescriptor, resources: DocumentResources): PdfPages {
            val dispatcher = Dispatchers.IO.limitedParallelism(1)
            return withContext(dispatcher) {
                val renderer = try {
                    PdfRenderer(file)
                } catch (failure: Exception) {
                    runCatching { file.close() }
                    throw if (failure is SecurityException) LockedPdfException() else failure
                }
                if (renderer.pageCount == 0) {
                    renderer.close()
                    throw IOException("The PDF has no pages")
                }
                // Held in here, since a caller that is cancelled by now gets no result.
                resources.hold(PlatformPdfPages(renderer, dispatcher))
            }
        }
    }
}
