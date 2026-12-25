package com.arieldrop.app.ui.components

import androidx.compose.foundation.relocation.BringIntoViewRequester
import androidx.compose.foundation.relocation.bringIntoViewRequester
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp

/** 16dp clear the faded edge, which is 14dp high. */
@Composable
internal fun rememberRevealRequester(): RevealRequester {
    val margin = with(LocalDensity.current) { 16.dp.toPx() }
    return remember { RevealRequester(margin) }
}

/** Scrolls something that has just appeared into view, clear of the faded edge below it. */
internal class RevealRequester(private val margin: Float) {
    val requester = BringIntoViewRequester()
    var size = IntSize.Zero

    suspend fun reveal() = requester.bringIntoView(Rect(0f, 0f, size.width.toFloat(), size.height + margin))
}

internal fun Modifier.revealTarget(target: RevealRequester): Modifier = this
    .bringIntoViewRequester(target.requester)
    .onSizeChanged { target.size = it }
