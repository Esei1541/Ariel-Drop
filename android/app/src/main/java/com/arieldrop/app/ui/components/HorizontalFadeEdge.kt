package com.arieldrop.app.ui.components

import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.graphics.BlendMode
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.CompositingStrategy
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp

/**
 * Applies soft horizontal edge fade ONLY on the side(s) that still have scrollable overflow,
 * keeping the start and end items completely crisp when at rest.
 */
fun Modifier.dynamicHorizontalEdgeFade(
    listState: LazyListState,
    fadeWidth: Dp = 22.dp,
): Modifier = this
    .graphicsLayer(compositingStrategy = CompositingStrategy.Offscreen)
    .drawWithContent {
        drawContent()
        val showLeft = listState.canScrollBackward
        val showRight = listState.canScrollForward
        if (!showLeft && !showRight) return@drawWithContent
        val w = size.width
        if (w <= 0f) return@drawWithContent
        val fadePx = fadeWidth.toPx().coerceAtMost(w * 0.25f)
        val leftStop = if (showLeft) (fadePx / w).coerceIn(0.01f, 0.45f) else 0f
        val rightStop = if (showRight) (1f - fadePx / w).coerceIn(0.55f, 0.99f) else 1f
        val stops = buildList {
            if (showLeft) {
                add(0f to Color.Transparent)
                add(leftStop to Color.Black)
            } else {
                add(0f to Color.Black)
            }
            if (showRight) {
                add(rightStop to Color.Black)
                add(1f to Color.Transparent)
            } else {
                add(1f to Color.Black)
            }
        }.toTypedArray()
        drawRect(
            brush = Brush.horizontalGradient(*stops),
            blendMode = BlendMode.DstIn,
        )
    }
