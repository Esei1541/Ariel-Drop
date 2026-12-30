package com.arieldrop.app.ui.components

import androidx.compose.foundation.ScrollState
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.arieldrop.app.ui.theme.ArielColors
import com.arieldrop.app.ui.theme.ArielText
import com.arieldrop.app.ui.theme.cssShadow

enum class SpeechBubbleVariant {
    LOBBY,
    DOCK,
}

/** Half diagonal of the 12dp square rotated by 45 degrees that forms the tail. */
private const val TAIL_HALF_DIAGONAL = 8.485f

private fun DrawScope.drawTail(center: Offset, pointsDown: Boolean, borderColor: Color) {
    val reach = TAIL_HALF_DIAGONAL.dp.toPx()
    val line = 1.dp.toPx()
    val inner = reach - line * 0.707f
    val diamond = Path().apply {
        moveTo(center.x, center.y - reach)
        lineTo(center.x + reach, center.y)
        lineTo(center.x, center.y + reach)
        lineTo(center.x - reach, center.y)
        close()
    }
    drawPath(diamond, Color(0xFFFFFEFB))
    val edges = Path().apply {
        if (pointsDown) {
            moveTo(center.x - inner, center.y)
            lineTo(center.x, center.y + inner)
            lineTo(center.x + inner, center.y)
        } else {
            moveTo(center.x, center.y - inner)
            lineTo(center.x - inner, center.y)
            lineTo(center.x, center.y + inner)
        }
    }
    drawPath(edges, borderColor, style = Stroke(width = line, join = StrokeJoin.Miter))
}

/**
 * Ariel's bubble. The `ARIEL` label always stays visible; only the line itself scrolls when it is
 * taller than [maxHeight] allows.
 */
@Composable
fun SpeechBubble(
    text: String,
    variant: SpeechBubbleVariant,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    maxWidth: Dp = Dp.Infinity,
    maxHeight: Dp = Dp.Infinity,
    verticalPadding: Dp = if (variant == SpeechBubbleVariant.LOBBY) 14.dp else 11.dp,
    enabled: Boolean = true,
) {
    val lobby = variant == SpeechBubbleVariant.LOBBY
    val shape = RoundedCornerShape(if (lobby) 18.dp else 16.dp)
    val borderColor = ArielColors.GoldLine.copy(alpha = if (lobby) 0.46f else 0.42f)
    val sizing = if (lobby) {
        Modifier.widthIn(min = 144.dp, max = maxWidth).heightIn(max = maxHeight)
    } else {
        Modifier.heightIn(min = 62.dp, max = 108.dp)
    }
    val scrollState = remember(text) { ScrollState(0) }
    Column(
        modifier = modifier
            .testTag("speech_bubble")
            .then(sizing)
            .then(
                if (lobby) {
                    Modifier.cssShadow(shape, 8.dp, 24.dp, ArielColors.ShadowGold.copy(alpha = 0.08f))
                } else {
                    Modifier.cssShadow(shape, 6.dp, 16.dp, ArielColors.ShadowGold.copy(alpha = 0.07f))
                },
            )
            .drawWithContent {
                drawContent()
                val center = if (lobby) Offset(55.dp.toPx(), size.height) else Offset(0f, size.height / 2f)
                drawTail(center, pointsDown = lobby, borderColor = borderColor)
            }
            .clip(shape)
            .background(ArielColors.BubbleSurface)
            .border(1.dp, borderColor, shape)
            .clickable(enabled = enabled, role = Role.Button, onClick = onClick)
            .padding(
                horizontal = if (lobby) 17.dp else 15.dp,
                vertical = verticalPadding,
            ),
    ) {
        ArielText(
            text = "ARIEL",
            size = 10f,
            weight = FontWeight.ExtraBold,
            color = ArielColors.GoldDeep,
            lineHeight = 10f,
            letterSpacingEm = 0.16f,
            maxLines = 1,
            modifier = Modifier.testTag("speech_bubble_label"),
        )
        ArielText(
            text = text,
            size = 13.5f,
            weight = FontWeight.Medium,
            lineHeight = 20.25f,
            modifier = Modifier
                .padding(top = 4.dp)
                .weight(1f, fill = false)
                .verticalScroll(scrollState)
                .testTag("speech_bubble_text"),
        )
    }
}
