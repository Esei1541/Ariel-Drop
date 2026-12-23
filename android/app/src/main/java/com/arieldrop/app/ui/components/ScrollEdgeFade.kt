package com.arieldrop.app.ui.components

import androidx.compose.foundation.ScrollState
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.BlendMode
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.CompositingStrategy
import androidx.compose.ui.graphics.drawscope.ContentDrawScope
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp

/** Fades scrolled content softly at the top and optional bottom edge of a LazyColumn. */
internal fun Modifier.verticalEdgeFade(
    state: LazyListState,
    fadeTop: Dp = 10.dp,
    fadeBottom: Dp = 0.dp,
): Modifier = this
    .graphicsLayer(compositingStrategy = CompositingStrategy.Offscreen)
    .drawWithContent {
        drawContent()
        val topMax = fadeTop.toPx()
        val bottomMax = fadeBottom.toPx()
        val hiddenTop = when {
            topMax <= 0f || !state.canScrollBackward -> 0f
            state.firstVisibleItemIndex > 0 -> topMax
            else -> state.firstVisibleItemScrollOffset.toFloat()
        }
        val layout = state.layoutInfo
        val last = layout.visibleItemsInfo.lastOrNull()
        val hiddenBottom = when {
            bottomMax <= 0f || !state.canScrollForward || last == null -> 0f
            last.index < layout.totalItemsCount - 1 -> bottomMax
            else -> (last.offset + last.size + layout.afterContentPadding - layout.viewportEndOffset).toFloat()
        }
        drawVerticalEdgeFade(
            top = hiddenTop.coerceIn(0f, topMax),
            bottom = hiddenBottom.coerceIn(0f, bottomMax),
        )
    }

/** Fades scrolled content softly at the top and optional bottom edge of a verticalScroll container. */
internal fun Modifier.verticalEdgeFade(
    state: ScrollState,
    fadeTop: Dp = 10.dp,
    fadeBottom: Dp = 0.dp,
): Modifier = this
    .graphicsLayer(compositingStrategy = CompositingStrategy.Offscreen)
    .drawWithContent {
        drawContent()
        val topMax = fadeTop.toPx()
        val bottomMax = fadeBottom.toPx()
        val hiddenTop = if (topMax > 0f && state.canScrollBackward) state.value.toFloat() else 0f
        val hiddenBottom = if (bottomMax > 0f && state.canScrollForward) {
            (state.maxValue - state.value).toFloat()
        } else {
            0f
        }
        drawVerticalEdgeFade(
            top = hiddenTop.coerceIn(0f, topMax),
            bottom = hiddenBottom.coerceIn(0f, bottomMax),
        )
    }

/** Fades the content of a horizontalScroll container only at an edge that hides a part of it. */
internal fun Modifier.horizontalEdgeFade(state: ScrollState, fade: Dp = 8.dp): Modifier = this
    .graphicsLayer(compositingStrategy = CompositingStrategy.Offscreen)
    .drawWithContent {
        drawContent()
        val max = fade.toPx()
        val left = if (state.canScrollBackward) state.value.toFloat().coerceIn(0f, max) else 0f
        val right = if (state.canScrollForward) (state.maxValue - state.value).toFloat().coerceIn(0f, max) else 0f
        if (left > 0f) {
            drawRect(
                brush = Brush.horizontalGradient(listOf(Color.Transparent, Color.Black), startX = 0f, endX = left),
                size = Size(left, size.height),
                blendMode = BlendMode.DstIn,
            )
        }
        if (right > 0f) {
            drawRect(
                brush = Brush.horizontalGradient(
                    listOf(Color.Black, Color.Transparent),
                    startX = size.width - right,
                    endX = size.width,
                ),
                topLeft = Offset(size.width - right, 0f),
                size = Size(right, size.height),
                blendMode = BlendMode.DstIn,
            )
        }
    }

private fun ContentDrawScope.drawVerticalEdgeFade(top: Float, bottom: Float) {
    if (top > 0f) {
        drawRect(
            brush = Brush.verticalGradient(listOf(Color.Transparent, Color.Black), startY = 0f, endY = top),
            size = Size(size.width, top),
            blendMode = BlendMode.DstIn,
        )
    }
    if (bottom > 0f) {
        drawRect(
            brush = Brush.verticalGradient(
                listOf(Color.Black, Color.Transparent),
                startY = size.height - bottom,
                endY = size.height,
            ),
            topLeft = Offset(0f, size.height - bottom),
            size = Size(size.width, bottom),
            blendMode = BlendMode.DstIn,
        )
    }
}
