package com.arieldrop.app.ui.components

import android.graphics.Bitmap
import androidx.compose.foundation.MutatePriority
import androidx.compose.foundation.gestures.Scrollable2DState
import androidx.compose.foundation.gestures.ScrollableState
import androidx.compose.foundation.gestures.stopScroll
import androidx.compose.runtime.Stable
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableDoubleStateOf
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.unit.IntRect
import androidx.compose.ui.unit.IntSize
import com.arieldrop.app.core.document.PdfPages
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlin.math.abs
import kotlin.math.ceil
import kotlin.math.floor
import kotlin.math.roundToInt
import kotlin.math.sqrt

internal val DocumentZooms = listOf(0.5f, 0.75f, 1f, 1.25f, 1.5f, 2f, 3f)

/** Of an A4 page. Taken for pages whose size is not known yet. */
internal const val DEFAULT_PAGE_RATIO = 297f / 210f

/** Part of the screen height above which the top of a page makes it the current one. */
private const val CURRENT_PAGE_LINE = 0.4

/** Pages whose sizes are read before the document is shown. The others follow meanwhile. */
private const val PAGES_MEASURED_FIRST = 3

/** A page is painted again in its new size once scrolling and zooming have rested this long. */
private const val SHARPEN_DELAY_MS = 120L

/**
 * Where every page lies, in pixels. At zoom 1 a page is as wide as the screen without [gap] on its
 * sides, so nothing is left to scroll sideways.
 */
internal class PageGeometry(
    private val ratios: List<Float>,
    val viewport: IntSize,
    val gap: Float,
    val zoom: Float,
) {
    val fitWidth: Float = (viewport.width - 2 * gap).coerceAtLeast(1f)
    val pageWidth: Float = fitWidth * zoom
    private val tops = DoubleArray(ratios.size + 1).also { tops ->
        tops[0] = gap.toDouble()
        ratios.forEachIndexed { index, ratio -> tops[index + 1] = tops[index] + pageWidth * ratio + gap }
    }
    val pageCount: Int get() = ratios.size

    /** Room on the left of a page. A page that is narrower than the screen stands in the middle. */
    val pageLeft: Float = maxOf(gap, (viewport.width - pageWidth) / 2f)
    val maxScrollX: Double = maxOf(0.0, pageWidth + 2.0 * gap - viewport.width)
    val maxScrollY: Double = maxOf(0.0, tops.last() - viewport.height)

    fun top(index: Int): Double = tops[index]
    fun height(index: Int): Float = pageWidth * ratios[index]

    /** Scroll position that brings a page to the upper edge, with the gap above it. */
    fun scrollTo(index: Int): Double = (tops[index] - gap).coerceIn(0.0, maxScrollY)

    /** The last page that starts at or above [y]. */
    fun pageAt(y: Double): Int {
        var low = 0
        var high = pageCount - 1
        while (low < high) {
            val middle = (low + high + 1) / 2
            if (tops[middle] <= y) low = middle else high = middle - 1
        }
        return low
    }

    fun visiblePages(scrollY: Double): IntRange = pageAt(scrollY)..pageAt(scrollY + viewport.height)

    /** The page to show as the current one: the first at the very top, the last at the very end. */
    fun currentPage(scrollY: Double): Int = when {
        scrollY <= 1.0 -> 0
        scrollY >= maxScrollY - 2.0 -> pageCount - 1
        else -> pageAt(scrollY + gap + viewport.height * CURRENT_PAGE_LINE)
    }
}

/** A painted part of a page. [area] tells which one, as fractions of the page. */
internal class PageImage(val bitmap: Bitmap, val area: Rect) {
    val image: ImageBitmap = bitmap.asImageBitmap()
}

/**
 * Position, zoom and pictures of a document with pages. Only the visible pages and one on either side
 * have a picture, and none is much larger than the screen: an enlarged page shows its whole picture
 * with the visible part painted sharply on top.
 */
@Stable
internal class PagedDocumentState private constructor(private val pages: PdfPages, firstRatios: List<Float?>) {
    private var ratios by mutableStateOf(List(pages.pageCount) { firstRatios.getOrNull(it) ?: DEFAULT_PAGE_RATIO })
    private var measuredCount = firstRatios.size

    val pageCount: Int = pages.pageCount

    /** Starts with 1. */
    var page by mutableIntStateOf(1)
        private set
    var zoom by mutableFloatStateOf(1f)
        private set

    var geometry by mutableStateOf(PageGeometry(ratios, IntSize.Zero, 0f, 1f))
        private set
    var scrollX by mutableDoubleStateOf(0.0)
        private set
    var scrollY by mutableDoubleStateOf(0.0)
        private set

    /**
     * Where a button has scrolled to. Near the end a page cannot come up to the upper edge, so the one
     * that was asked for stays the current one until the user scrolls.
     */
    private var jumpedTo: Double? = null

    private val wholePages = mutableStateMapOf<Int, PageImage>()
    private val sharpParts = mutableStateMapOf<Int, PageImage>()

    val visiblePages: IntRange by derivedStateOf { geometry.visiblePages(scrollY) }
    val canZoomOut: Boolean get() = zoom > DocumentZooms.first()
    val canZoomIn: Boolean get() = zoom < DocumentZooms.last()

    fun wholePage(index: Int): PageImage? = wholePages[index]
    fun sharpPart(index: Int): PageImage? = sharpParts[index]

    /** The room for the pages, which differs between the lightbox and the full screen. */
    fun resize(viewport: IntSize, gap: Float) {
        if (viewport == geometry.viewport && gap == geometry.gap) return
        geometry = PageGeometry(ratios, viewport, gap, zoom)
        scrollX = scrollX.coerceIn(0.0, geometry.maxScrollX)
        goTo(page)
    }

    /** Hold a scroll of the user, so that a button can end it before it moves anywhere itself. */
    val verticalScroll = ScrollableState { delta -> -scrollBy(Offset(0f, -delta)).y }
    val freeScroll = Scrollable2DState { delta -> -scrollBy(-delta) }

    private suspend fun endScroll() {
        verticalScroll.stopScroll()
        freeScroll.scroll(MutatePriority.PreventUserInput) {}
    }

    suspend fun showPage(target: Int) {
        endScroll()
        goTo(target)
    }

    /** The next larger ([direction] 1) or smaller (-1) step. */
    suspend fun stepZoom(direction: Int) {
        endScroll()
        val next = if (direction > 0) DocumentZooms.firstOrNull { it > zoom } else DocumentZooms.lastOrNull { it < zoom }
        next?.let(::zoomTo)
    }

    suspend fun showOriginalSize() {
        endScroll()
        zoomTo(1f)
    }

    fun goTo(target: Int) {
        if (target !in 1..pageCount) return
        page = target
        scrollY = geometry.scrollTo(target - 1)
        jumpedTo = scrollY
    }

    /** Leaves the enlargement, as the lightbox and the full screen each start without one. */
    fun resetZoom() {
        val current = page
        applyZoom(1f, Offset(geometry.viewport.width / 2f, 0f))
        goTo(current)
    }

    /** Scrolls by a movement of the user. Returns how much of it there was room for. */
    fun scrollBy(delta: Offset): Offset {
        val x = (scrollX + delta.x).coerceIn(0.0, geometry.maxScrollX)
        val y = (scrollY + delta.y).coerceIn(0.0, geometry.maxScrollY)
        val moved = Offset((x - scrollX).toFloat(), (y - scrollY).toFloat())
        scrollX = x
        scrollY = y
        followPage()
        return moved
    }

    private fun followPage() {
        jumpedTo?.let { if (abs(scrollY - it) < 2.0) return }
        jumpedTo = null
        page = geometry.currentPage(scrollY) + 1
    }

    /** The middle of the screen and the current page stay in place. */
    private fun zoomTo(target: Float) {
        applyZoom(target, Offset(geometry.viewport.width / 2f, geometry.viewport.height / 2f))
        jumpedTo = scrollY
    }

    /** Two fingers around [center] that move by [pan]. */
    fun pinch(center: Offset, pan: Offset, change: Float) {
        applyZoom((zoom * change).coerceIn(DocumentZooms.first(), DocumentZooms.last()), center)
        scrollBy(-pan)
    }

    /** What lies under [focus] stays there, as far as the edges allow. */
    private fun applyZoom(target: Float, focus: Offset) {
        if (target == zoom) return
        val before = geometry
        val index = before.pageAt(scrollY + focus.y)
        // Within a page everything grows, but the gaps between the pages do not.
        val inPage = scrollY + focus.y - before.top(index)
        val across = scrollX + focus.x - before.pageLeft
        val growth = target / zoom
        zoom = target
        geometry = PageGeometry(ratios, before.viewport, before.gap, target)
        val grownInPage = if (inPage > before.height(index)) {
            geometry.height(index) + (inPage - before.height(index))
        } else {
            inPage * growth
        }
        scrollY = (geometry.top(index) + grownInPage - focus.y).coerceIn(0.0, geometry.maxScrollY)
        scrollX = (geometry.pageLeft + across * growth - focus.x).coerceIn(0.0, geometry.maxScrollX)
    }

    /** Paints what is visible as long as the caller runs. */
    suspend fun paint() = coroutineScope {
        launch { measureOtherPages() }
        launch { snapshotFlow { wantedPages() }.collectLatest { paintWholePages(it) } }
        launch {
            snapshotFlow { Triple(geometry, scrollX, scrollY) }.collectLatest {
                delay(SHARPEN_DELAY_MS)
                paintSharpParts()
            }
        }
    }

    private suspend fun measureOtherPages() {
        val measured = ratios.toMutableList()
        for (index in measuredCount until measured.size) {
            pages.ratioOf(index)?.let { measured[index] = it }
        }
        measuredCount = measured.size
        if (measured == ratios) return
        // The page at the upper edge stays where it is, even if those above it change.
        val anchor = geometry.pageAt(scrollY)
        val into = scrollY - geometry.top(anchor)
        val hadJumped = jumpedTo != null
        ratios = measured
        geometry = PageGeometry(measured, geometry.viewport, geometry.gap, zoom)
        if (hadJumped) {
            goTo(page)
        } else {
            scrollY = (geometry.top(anchor) + into).coerceIn(0.0, geometry.maxScrollY)
        }
    }

    private data class WantedPages(val visible: IntRange, val sizes: List<IntSize>, val pageCount: Int) {
        val kept: IntRange get() = maxOf(0, visible.first - 1)..minOf(pageCount - 1, visible.last + 1)

        /** The visible pages come first. */
        val order: List<Int> get() = visible + (kept - visible)
        fun sizeOf(index: Int): IntSize = sizes[index - kept.first]
    }

    private fun wantedPages(): WantedPages {
        val visible = visiblePages
        val kept = maxOf(0, visible.first - 1)..minOf(pageCount - 1, visible.last + 1)
        return WantedPages(visible, kept.map(::wholePageSize), pageCount)
    }

    /** Size of the picture of a whole page. It has no more pixels than the screen. */
    private fun wholePageSize(index: Int): IntSize {
        // A few sizes only, or a pinch would paint every page over and over.
        val scale = DocumentZooms.first { it >= minOf(zoom, 1f) }
        val width = geometry.fitWidth * scale
        val height = width * ratios[index]
        val room = geometry.viewport.width.toFloat() * geometry.viewport.height
        val shrink = minOf(1f, sqrt(room / (width * height)))
        return IntSize((width * shrink).roundToInt().coerceAtLeast(1), (height * shrink).roundToInt().coerceAtLeast(1))
    }

    private suspend fun paintWholePages(wanted: WantedPages) {
        if (geometry.viewport == IntSize.Zero) return
        (wholePages.keys - wanted.kept.toSet()).forEach(wholePages::remove)
        (sharpParts.keys - wanted.visible.toSet()).forEach(sharpParts::remove)
        for (index in wanted.order) {
            val size = wanted.sizeOf(index)
            val present = wholePages[index]?.bitmap
            if (present?.width == size.width && present.height == size.height) continue
            // A page that is being painted is worth keeping, even if the user has moved on a little.
            withContext(NonCancellable) {
                val bitmap = pages.render(index, size, IntRect(0, 0, size.width, size.height))
                if (bitmap != null && index in geometry.keptPages()) {
                    wholePages[index] = PageImage(bitmap, Rect(0f, 0f, 1f, 1f))
                }
            }
        }
    }

    private fun PageGeometry.keptPages(): IntRange = visiblePages(scrollY).let { it.first - 1..it.last + 1 }

    private suspend fun paintSharpParts() {
        val shape = geometry
        if (shape.viewport == IntSize.Zero) return
        val visible = shape.visiblePages(scrollY)
        for (index in visible) {
            val size = IntSize(shape.pageWidth.roundToInt(), shape.height(index).roundToInt())
            if (size.width <= wholePageSize(index).width * SHARP_ENOUGH) {
                sharpParts.remove(index)
                continue
            }
            val left = scrollX - shape.pageLeft
            val top = scrollY - shape.top(index)
            val region = IntRect(
                floor(left).toInt().coerceIn(0, size.width),
                floor(top).toInt().coerceIn(0, size.height),
                ceil(left + shape.viewport.width).toInt().coerceIn(0, size.width),
                ceil(top + shape.viewport.height).toInt().coerceIn(0, size.height),
            )
            if (region.width <= 0 || region.height <= 0) continue
            val area = Rect(
                region.left.toFloat() / size.width,
                region.top.toFloat() / size.height,
                region.right.toFloat() / size.width,
                region.bottom.toFloat() / size.height,
            )
            val present = sharpParts[index]
            if (present?.area == area && present.bitmap.width == region.width) continue
            pages.render(index, size, region)?.let { sharpParts[index] = PageImage(it, area) }
        }
    }

    companion object {
        /** A picture this close to the size on the screen needs no sharper one. */
        private const val SHARP_ENOUGH = 1.05f

        suspend fun of(pages: PdfPages): PagedDocumentState {
            val first = List(minOf(pages.pageCount, PAGES_MEASURED_FIRST)) { pages.ratioOf(it) }
            return PagedDocumentState(pages, first)
        }
    }
}
