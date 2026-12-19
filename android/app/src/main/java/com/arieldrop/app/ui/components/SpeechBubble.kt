package com.arieldrop.app.ui.components

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.RoundRect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Outline
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.PathOperation
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.arieldrop.app.ui.theme.ArielColors

enum class SpeechBubbleVariant {
    LOBBY,
    DOCK,
}

private val TailSize = 9.dp

private class SpeechBubbleShape(private val variant: SpeechBubbleVariant) : Shape {
    override fun createOutline(size: Size, layoutDirection: LayoutDirection, density: Density): Outline =
        with(density) {
            val tail = TailSize.toPx()
            val radius = CornerRadius(16.dp.toPx())
            val overlap = 1.dp.toPx()
            val body = Path()
            val pointer = Path()
            when (variant) {
                SpeechBubbleVariant.LOBBY -> {
                    val bottom = size.height - tail
                    body.addRoundRect(RoundRect(0f, 0f, size.width, bottom, radius))
                    pointer.moveTo(26.dp.toPx(), bottom - overlap)
                    pointer.lineTo(30.dp.toPx(), size.height)
                    pointer.lineTo(45.dp.toPx(), bottom - overlap)
                    pointer.close()
                }
                SpeechBubbleVariant.DOCK -> {
                    val middle = size.height / 2f
                    body.addRoundRect(RoundRect(tail, 0f, size.width, size.height, radius))
                    pointer.moveTo(tail + overlap, middle - 8.dp.toPx())
                    pointer.lineTo(0f, middle)
                    pointer.lineTo(tail + overlap, middle + 8.dp.toPx())
                    pointer.close()
                }
            }
            Outline.Generic(Path.combine(PathOperation.Union, body, pointer))
        }
}

@Composable
fun SpeechBubble(
    text: String,
    variant: SpeechBubbleVariant,
    modifier: Modifier = Modifier,
    maxBubbleHeight: Dp? = null,
    maxBubbleWidth: Dp = 336.dp,
    onClick: (() -> Unit)? = null,
) {
    val shape = SpeechBubbleShape(variant)
    val contentPadding = when (variant) {
        SpeechBubbleVariant.LOBBY -> PaddingValues(start = 16.dp, top = 11.dp, end = 16.dp, bottom = 11.dp + TailSize)
        SpeechBubbleVariant.DOCK -> PaddingValues(start = 14.dp + TailSize, top = 8.dp, end = 14.dp, bottom = 8.dp)
    }
    val sizing = when (variant) {
        SpeechBubbleVariant.LOBBY -> Modifier.widthIn(min = 144.dp, max = maxBubbleWidth).heightIn(max = maxBubbleHeight ?: 140.dp)
        SpeechBubbleVariant.DOCK -> Modifier.heightIn(min = 62.dp, max = maxBubbleHeight ?: 108.dp)
    }
    Column(
        modifier = modifier
            .testTag("speech_bubble")
            .then(sizing)
            .clip(shape)
            .background(ArielColors.BubbleSurface, shape)
            .border(1.dp, ArielColors.PanelBorder, shape)
            .then(if (onClick != null) Modifier.clickable(role = Role.Button, onClick = onClick) else Modifier)
            .padding(contentPadding)
            .verticalScroll(rememberScrollState()),
    ) {
        Text(
            text = "ARIEL",
            color = ArielColors.RoyalEnd,
            fontSize = 10.sp,
            lineHeight = 13.sp,
            fontWeight = FontWeight.Bold,
            letterSpacing = 1.6.sp,
            modifier = Modifier.testTag("speech_bubble_label"),
        )
        Text(
            text = text,
            color = ArielColors.TextPrimary,
            fontSize = 14.sp,
            lineHeight = 20.sp,
            modifier = Modifier
                .padding(top = 2.dp)
                .testTag("speech_bubble_text"),
        )
    }
}
