package com.arieldrop.app.ui.components

import android.graphics.Bitmap
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.unit.IntRect
import androidx.compose.ui.unit.IntSize
import com.arieldrop.app.core.document.PdfPages
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class PageGeometryTest {
    private val viewport = IntSize(420, 500)

    /** Pages of 400 by 600 with gaps of 10. */
    private fun geometry(count: Int = 5, zoom: Float = 1f) = PageGeometry(List(count) { 1.5f }, viewport, gap = 10f, zoom = zoom)

    private class Pages(override val pageCount: Int, private val ratio: Float = 1.5f) : PdfPages {
        override suspend fun ratioOf(index: Int): Float = ratio
        override suspend fun render(index: Int, size: IntSize, region: IntRect): Bitmap? = null
        override fun close() = Unit
    }

    private fun state(count: Int = 5) = runBlocking { PagedDocumentState.of(Pages(count)) }.also { it.resize(viewport, 10f) }

    @Test
    fun pagesFillTheWidthWithoutSidewaysScrolling() {
        val shape = geometry()
        assertEquals(400f, shape.pageWidth, 0f)
        assertEquals(10f, shape.pageLeft, 0f)
        assertEquals(0.0, shape.maxScrollX, 0.0)
        assertEquals(10.0, shape.top(0), 0.0)
        assertEquals(620.0, shape.top(1), 0.0)
        assertEquals(5 * 600 + 6 * 10 - 500.0, shape.maxScrollY, 0.0)
        assertEquals(400.0, geometry(zoom = 2f).maxScrollX, 0.0)
        assertEquals(110f, geometry(zoom = 0.5f).pageLeft, 0f)
        // A page that takes more than its share is not cut at any width.
        for (width in 100..700) {
            assertEquals(0.0, PageGeometry(listOf(1f), IntSize(width, 100), 11.8f, 1f).maxScrollX, 0.001)
        }
    }

    @Test
    fun theCurrentPageFollowsTheScrollPosition() {
        val shape = geometry()
        assertEquals(0, shape.currentPage(0.0))
        // The second page takes over once its top is above two fifths of the screen.
        assertEquals(0, shape.currentPage(409.0))
        assertEquals(1, shape.currentPage(410.0))
        assertEquals(4, shape.currentPage(shape.maxScrollY - 1))
        // Even if several pages are visible at the very top, it is the first one.
        assertEquals(0, geometry(zoom = 0.25f).currentPage(1.0))
        assertEquals(0..0, shape.visiblePages(0.0))
        assertEquals(0..1, shape.visiblePages(300.0))
    }

    @Test
    fun aButtonKeepsItsPageUntilTheUserScrolls() {
        val state = state(count = 2)
        state.goTo(2)
        assertEquals(2, state.page)
        assertEquals(state.geometry.scrollTo(1), state.scrollY, 0.0)
        state.scrollBy(Offset(0f, -1f))
        assertEquals("A touch without a real movement changes nothing", 2, state.page)
        state.scrollBy(Offset(0f, -2_000f))
        assertEquals(1, state.page)

        // On a high screen the last pages cannot come up, but the one asked for stays the current one.
        val short = runBlocking { PagedDocumentState.of(Pages(9, DEFAULT_PAGE_RATIO)) }.also { it.resize(IntSize(420, 2_000), 10f) }
        short.goTo(8)
        assertEquals(8, short.page)
        assertEquals(short.geometry.maxScrollY, short.scrollY, 0.0)
        short.scrollBy(Offset(0f, 0.5f))
        assertEquals(8, short.page)
        short.scrollBy(Offset(0f, -300f))
        assertTrue(short.page < 8)
    }

    @Test
    fun zoomGoesInStepsAndKeepsTheMiddle() = runBlocking {
        val state = state()
        state.scrollBy(Offset(0f, 700f))
        val page = state.page
        val seen = mutableListOf(state.zoom)
        while (state.canZoomIn) {
            state.stepZoom(1)
            seen += state.zoom
        }
        assertEquals(listOf(1f, 1.25f, 1.5f, 2f, 3f), seen)
        assertEquals(page, state.page)
        // The middle of the screen was 330 of 600 down the second page, and halfway across.
        val shape = state.geometry
        assertEquals(330.0 / 600.0, (state.scrollY + 250 - shape.top(1)) / shape.height(1), 0.001)
        assertEquals(0.5, (state.scrollX + 210 - shape.pageLeft) / shape.pageWidth, 0.001)
        while (state.canZoomOut) state.stepZoom(-1)
        assertEquals(0.5f, state.zoom, 0f)
        state.showOriginalSize()
        assertEquals(1f, state.zoom, 0f)
        assertEquals(0.0, state.scrollX, 0.0)
    }

    @Test
    fun aPinchStaysWithinTheStepsAndTheEdges() = runBlocking {
        val state = state()
        state.pinch(Offset(210f, 250f), Offset.Zero, 10f)
        assertEquals(3f, state.zoom, 0f)
        state.pinch(Offset(210f, 250f), Offset(5_000f, 9_000f), 1f)
        assertEquals(0.0, state.scrollX, 0.0)
        assertEquals(1, state.page)
        state.pinch(Offset(210f, 250f), Offset.Zero, 0.4333f)
        state.stepZoom(1)
        assertEquals("The next step after 1.3", 1.5f, state.zoom, 0f)
        state.pinch(Offset(210f, 250f), Offset.Zero, 0.01f)
        assertEquals(0.5f, state.zoom, 0f)
    }

    @Test
    fun anotherRoomKeepsThePage() {
        val state = state()
        state.goTo(3)
        state.resize(IntSize(800, 900), 12f)
        assertEquals(3, state.page)
        assertEquals(state.geometry.scrollTo(2), state.scrollY, 0.0)
    }
}
