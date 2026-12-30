package com.arieldrop.app.ui.components

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.rotate
import androidx.compose.ui.graphics.drawscope.scale
import androidx.compose.ui.graphics.drawscope.translate
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.arieldrop.app.ui.theme.ArielBrushes
import com.arieldrop.app.ui.theme.ArielColors
import com.arieldrop.app.ui.theme.ArielText
import com.arieldrop.app.ui.theme.cssLinearGradient
import com.arieldrop.app.ui.theme.cssShadow

private val RoyalLine = Color(252, 232, 178)
private val PearlLine = Color(212, 165, 74)

private val RectButtonBrush = cssLinearGradient(
    155f,
    0f to Color(255, 255, 253).copy(alpha = 0.97f),
    1f to Color(253, 246, 232).copy(alpha = 0.95f),
)

private val FiligreeOuter = Path().apply {
    moveTo(2f, 14f)
    lineTo(2f, 4f)
    cubicTo(2f, 2.895f, 2.895f, 2f, 4f, 2f)
    lineTo(14f, 2f)
}
private val FiligreeInner = Path().apply {
    moveTo(6f, 10f)
    lineTo(6f, 6f)
    lineTo(10f, 6f)
}

/** Corner ornaments of [size], placed [inset] from the outer edge and mirrored at the opposite corner. */
private fun DrawScope.drawFiligree(color: Color, inset: Dp = 9.dp, size: Dp = 18.dp) {
    fun corner() {
        translate(inset.toPx(), inset.toPx()) {
            scale(size.toPx() / 24f, pivot = Offset.Zero) {
                drawPath(FiligreeOuter, color, style = Stroke(width = 1.25f))
                drawPath(FiligreeInner, color, style = Stroke(width = 1f))
            }
        }
    }
    corner()
    rotate(180f) { corner() }
}

private fun DrawScope.drawCornerGlow(color: Color) {
    val half = 48.dp.toPx()
    val center = Offset(size.width - 1.dp.toPx() - 30.dp.toPx(), size.height - 1.dp.toPx() - 30.dp.toPx())
    drawCircle(
        brush = Brush.radialGradient(
            0f to color,
            0.7f to color.copy(alpha = 0f),
            center = center,
            radius = half * 1.4142f,
        ),
        radius = half,
        center = center,
    )
}

/** Gold or pearl tile surface shared by the lobby menu and the file picker sheet. */
@Composable
fun MenuTileSurface(
    royal: Boolean,
    onClick: () -> Unit,
    filigreeColor: Color,
    modifier: Modifier = Modifier,
    showGlow: Boolean = true,
    enabled: Boolean = true,
    horizontalAlignment: Alignment.Horizontal = Alignment.Start,
    content: @Composable ColumnScope.() -> Unit,
) {
    val shape = RoundedCornerShape(18.dp)
    val shadow = if (royal) {
        Modifier.cssShadow(shape, 10.dp, 24.dp, Color(173, 120, 29).copy(alpha = 0.26f))
    } else {
        Modifier.cssShadow(shape, 8.dp, 22.dp, ArielColors.ShadowGold.copy(alpha = 0.09f))
    }
    Column(
        modifier = modifier
            .height(128.dp)
            .then(shadow)
            .clip(shape)
            .background(if (royal) ArielBrushes.RoyalTile else ArielBrushes.PearlTile)
            .border(1.dp, if (royal) RoyalLine.copy(alpha = 0.82f) else PearlLine.copy(alpha = 0.65f), shape)
            .drawBehind {
                drawFiligree(filigreeColor)
                if (showGlow) {
                    drawCornerGlow(if (royal) RoyalLine.copy(alpha = 0.22f) else PearlLine.copy(alpha = 0.18f))
                }
            }
            .clickable(enabled = enabled, role = Role.Button, onClick = onClick)
            .padding(horizontal = 17.dp),
        horizontalAlignment = horizontalAlignment,
        verticalArrangement = Arrangement.Center,
        content = content,
    )
}

@Composable
fun LobbyMenuTile(
    title: String,
    caption: String,
    royal: Boolean,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
) {
    val textColor = if (royal) ArielColors.OnRoyal else ArielColors.Ink
    MenuTileSurface(
        royal = royal,
        onClick = onClick,
        filigreeColor = if (royal) RoyalLine.copy(alpha = 0.85f) else PearlLine.copy(alpha = 0.72f),
        modifier = modifier,
        enabled = enabled,
    ) {
        TransferIcon(
            color = if (royal) ArielColors.OnRoyal else ArielColors.GoldDeep,
            upward = royal,
            modifier = Modifier.padding(bottom = 10.dp),
        )
        TileCaption(caption, textColor)
        ArielText(
            text = title,
            size = 20f,
            weight = FontWeight.ExtraBold,
            color = textColor,
            lineHeight = 24f,
            letterSpacingEm = -0.02f,
            maxLines = 1,
            modifier = Modifier.padding(top = 3.dp),
        )
    }
}

/** Tile of the landscape lobby: the icon in the top corner and the title in the bottom one, sized by [scale]. */
@Composable
fun LobbyWideTile(
    title: String,
    caption: String,
    royal: Boolean,
    onClick: () -> Unit,
    scale: Float,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
) {
    MenuTileSurface(
        royal = royal,
        onClick = onClick,
        filigreeColor = if (royal) RoyalLine.copy(alpha = 0.85f) else PearlLine.copy(alpha = 0.72f),
        modifier = modifier,
        enabled = enabled,
    ) {
        Column(Modifier.padding(vertical = maxOf(28.dp * scale, 12.dp)).fillMaxHeight()) {
            TransferIcon(
                color = if (royal) ArielColors.OnRoyal else ArielColors.GoldDeep,
                upward = royal,
                size = maxOf(50.dp * scale, 28.dp),
            )
            Spacer(Modifier.weight(1f))
            ArielText(
                text = caption,
                size = maxOf(12f * scale, 9.5f),
                weight = FontWeight.Bold,
                color = if (royal) ArielColors.OnRoyal else ArielColors.GoldDeep,
                lineHeight = maxOf(14.4f * scale, 11.4f),
                letterSpacingEm = 0.18f,
                maxLines = 1,
                modifier = Modifier.alpha(0.9f),
            )
            ArielText(
                text = title,
                size = maxOf(28f * scale, 18f),
                weight = FontWeight.ExtraBold,
                color = if (royal) ArielColors.OnRoyal else ArielColors.Ink,
                lineHeight = maxOf(33.6f * scale, 21.6f),
                letterSpacingEm = -0.025f,
                maxLines = 1,
                modifier = Modifier.padding(top = 2.dp),
            )
        }
    }
}

/**
 * Small pearl button under the lobby tiles: an icon card next to a caption and a title.
 * It is 156x54dp times [scale], or [minHeight] high if given, and only grows for a larger system font.
 */
@Composable
fun LobbyRectButton(
    title: String,
    caption: String,
    icon: ArielIcon,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    scale: Float = 1f,
    minHeight: Dp = 54.dp * scale,
    enabled: Boolean = true,
) {
    val shape = RoundedCornerShape(12.dp * scale)
    val cardShape = RoundedCornerShape(9.dp * scale)
    Row(
        modifier = modifier
            .widthIn(min = 156.dp * scale)
            .heightIn(min = minHeight)
            .cssShadow(shape, 8.dp, 22.dp, ArielColors.ShadowGold.copy(alpha = 0.1f))
            .clip(shape)
            .background(RectButtonBrush)
            .border(1.dp, ArielColors.GoldLine.copy(alpha = 0.48f), shape)
            .drawBehind {
                drawFiligree(
                    PearlLine.copy(alpha = 0.52f),
                    inset = 5.5.dp * scale,
                    size = 9.5.dp * scale,
                )
            }
            .clickable(enabled = enabled, role = Role.Button, onClick = onClick)
            .padding(start = 13.dp * scale, end = 14.dp * scale),
        horizontalArrangement = Arrangement.spacedBy(10.dp * scale),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Box(
            modifier = Modifier
                .size(31.dp * scale)
                .background(ArielColors.GoldLine.copy(alpha = 0.14f), cardShape)
                .border(1.dp, ArielColors.GoldLine.copy(alpha = 0.34f), cardShape),
            contentAlignment = Alignment.Center,
        ) {
            // The paper plane is heavier toward its upper right corner, so its center is moved the other way.
            ArielIconImage(
                icon = icon,
                color = ArielColors.GoldDeep,
                size = 16.dp * scale,
                modifier = Modifier.offset(x = (-0.5).dp * scale, y = 0.5.dp * scale),
                strokeWidth = 1.8f,
            )
        }
        Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
            ArielText(
                text = caption,
                size = 9.5f * scale,
                weight = FontWeight.ExtraBold,
                color = ArielColors.GoldDeep,
                lineHeight = 10.45f * scale,
                letterSpacingEm = 0.16f,
                maxLines = 1,
            )
            ArielText(
                text = title,
                size = 15.5f * scale,
                weight = FontWeight.ExtraBold,
                lineHeight = 18.6f * scale,
                letterSpacingEm = -0.02f,
                maxLines = 1,
            )
        }
    }
}

@Composable
fun TileCaption(text: String, color: Color, modifier: Modifier = Modifier) {
    ArielText(
        text = text,
        size = 10.5f,
        weight = FontWeight.Bold,
        color = color,
        lineHeight = 12.6f,
        letterSpacingEm = 0.16f,
        maxLines = 1,
        modifier = modifier.alpha(0.9f),
    )
}

/** Arrow with a tray and a halo, drawn on the 34x34 canvas of the design. */
@Composable
private fun TransferIcon(color: Color, upward: Boolean, modifier: Modifier = Modifier, size: Dp = 34.dp) {
    Canvas(modifier = modifier.size(size)) {
        scale(this.size.minDimension / 34f, pivot = Offset.Zero) {
            drawOval(
                color = color.copy(alpha = 0.65f),
                topLeft = Offset(17f - 8.8f, 1.8f - 3f),
                size = Size(17.6f, 6f),
                style = Stroke(width = 1.4f),
            )
            val lines = Path().apply {
                moveTo(17f, 6.8f)
                lineTo(17f, 25.8f)
                if (upward) {
                    moveTo(9.2f, 14.6f)
                    lineTo(17f, 6.8f)
                    lineTo(24.8f, 14.6f)
                } else {
                    moveTo(9.2f, 18f)
                    lineTo(17f, 25.8f)
                    lineTo(24.8f, 18f)
                }
                moveTo(3.4f, 26.5f)
                lineTo(3.4f, 32.6f)
                lineTo(30.6f, 32.6f)
                lineTo(30.6f, 26.5f)
            }
            drawPath(
                path = lines,
                color = color,
                style = Stroke(width = 2.2f, cap = StrokeCap.Round, join = StrokeJoin.Round),
            )
        }
    }
}
