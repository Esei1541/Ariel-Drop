package com.arieldrop.app.ui.components

import androidx.compose.foundation.gestures.Orientation
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.calculateCentroid
import androidx.compose.foundation.gestures.calculatePan
import androidx.compose.foundation.gestures.calculateZoom
import androidx.compose.foundation.gestures.scrollable
import androidx.compose.foundation.gestures.scrollable2D
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.key
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.composed
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.FilterQuality
import androidx.compose.ui.graphics.RectangleShape
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.input.nestedscroll.NestedScrollConnection
import androidx.compose.ui.input.nestedscroll.NestedScrollSource
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.PointerInputScope
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.layout.layoutId
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.ScrollAxisRange
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.scrollBy
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.verticalScrollAxisRange
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.Velocity
import androidx.compose.ui.unit.dp
import com.arieldrop.app.ui.theme.cssShadow
import kotlin.math.roundToInt

/** Design `.docv-pages`: white sheets below each other that can be enlarged with two fingers. */
@Composable
internal fun PagedDocumentView(state: PagedDocumentState, vs: Float, modifier: Modifier = Modifier) {
    LaunchedEffect(state) { state.paint() }
    BoxWithConstraints(modifier.clipToBounds().testTag("document_pages")) {
        val viewport = IntSize(constraints.maxWidth, constraints.maxHeight)
        val gap = with(LocalDensity.current) { (10.dp * vs).toPx() }
        state.resize(viewport, gap)
        val isWide = state.geometry.maxScrollX > 0.0
        Layout(
            modifier = Modifier
                .fillMaxSize()
                .pointerInput(state) { detectPinch(state) }
                .then(
                    // A page that fits leaves sideways movements to the lightbox.
                    if (isWide) {
                        Modifier.scrollable2D(state.freeScroll)
                    } else {
                        Modifier.scrollable(state.verticalScroll, Orientation.Vertical)
                    },
                )
                .semantics {
                    verticalScrollAxisRange = ScrollAxisRange(
                        value = { state.scrollY.toFloat() },
                        maxValue = { state.geometry.maxScrollY.toFloat() },
                    )
                    scrollBy { x, y -> state.scrollBy(Offset(x, y)) != Offset.Zero }
                },
            content = {
                for (index in state.visiblePages) {
                    key(index) { DocumentPage(state, index) }
                }
            },
        ) { measurables, constraints ->
            val geometry = state.geometry
            val width = geometry.pageWidth.roundToInt()
            val pages = measurables.map { page ->
                val index = page.layoutId as Int
                val height = geometry.height(index).roundToInt()
                // Shortens a page that is too long to be laid out, which only a strip of dozens of screens is.
                index to page.measure(Constraints.fitPrioritizingWidth(width, width, height, height))
            }
            layout(constraints.maxWidth, constraints.maxHeight) {
                pages.forEach { (index, page) ->
                    page.place(
                        (geometry.pageLeft - state.scrollX).roundToInt(),
                        (geometry.top(index) - state.scrollY).roundToInt(),
                    )
                }
            }
        }
    }
}

@Composable
private fun DocumentPage(state: PagedDocumentState, index: Int) {
    Box(
        Modifier
            .layoutId(index)
            // The shadow of an enlarged page would be painted far beyond the screen.
            .then(
                if (state.zoom <= 1f) {
                    Modifier.cssShadow(RectangleShape, 2.dp, 10.dp, Color.Black.copy(alpha = 0.34f))
                } else {
                    Modifier
                },
            )
            .semantics(mergeDescendants = true) { contentDescription = "${index + 1}쪽" }
            .testTag("document_page_${index + 1}")
            .drawBehind {
                drawRect(Color.White)
                state.wholePage(index)?.let { drawPart(it) }
                state.sharpPart(index)?.let { drawPart(it) }
            },
    )
}

private fun DrawScope.drawPart(part: PageImage) {
    val left = (part.area.left * size.width).roundToInt()
    val top = (part.area.top * size.height).roundToInt()
    val target = IntSize(
        (part.area.right * size.width).roundToInt() - left,
        (part.area.bottom * size.height).roundToInt() - top,
    )
    val isExact = target.width == part.image.width && target.height == part.image.height
    drawImage(
        image = part.image,
        dstOffset = IntOffset(left, top),
        dstSize = target,
        filterQuality = if (isExact) FilterQuality.None else FilterQuality.Medium,
    )
}

/** Takes two fingers before anything else does, so that they neither scroll nor leaf through the files. */
private suspend fun PointerInputScope.detectPinch(state: PagedDocumentState) = awaitEachGesture {
    awaitFirstDown(requireUnconsumed = false, pass = PointerEventPass.Initial)
    do {
        val event = awaitPointerEvent(PointerEventPass.Initial)
        val pressed = event.changes.count { it.pressed && it.previousPressed }
        if (pressed >= 2) {
            val center = event.calculateCentroid(useCurrent = false)
            state.pinch(center, event.calculatePan(), event.calculateZoom())
        }
        if (event.changes.size >= 2) event.changes.forEach { it.consume() }
    } while (event.changes.any { it.pressed })
}

/**
 * A finger that scrolls something sideways inside the viewer does not go on to the next file when it
 * comes to the end. Only one that finds nothing left to scroll does.
 */
internal fun Modifier.keepSidewaysScroll(): Modifier = composed {
    val guard = remember { SidewaysGuard() }
    nestedScroll(guard).pointerInput(guard) {
        awaitEachGesture {
            awaitFirstDown(requireUnconsumed = false, pass = PointerEventPass.Initial)
            guard.scrollsInside = null
        }
    }
}

private class SidewaysGuard : NestedScrollConnection {
    /** Decided by the first sideways movement of a gesture. */
    var scrollsInside: Boolean? = null

    override fun onPostScroll(consumed: Offset, available: Offset, source: NestedScrollSource): Offset {
        if (scrollsInside == null && (consumed.x != 0f || available.x != 0f)) scrollsInside = consumed.x != 0f
        return if (scrollsInside == true) Offset(available.x, 0f) else Offset.Zero
    }

    override suspend fun onPostFling(consumed: Velocity, available: Velocity): Velocity =
        if (scrollsInside == true) Velocity(available.x, 0f) else Velocity.Zero
}
