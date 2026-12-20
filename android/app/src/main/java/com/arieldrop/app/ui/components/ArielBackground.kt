package com.arieldrop.app.ui.components

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.PointMode
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.unit.dp
import com.arieldrop.app.ui.theme.cssLinearGradient
import kotlin.math.hypot

private data class Glow(val x: Float, val y: Float, val color: Color, val reach: Float)

private val PearlBase = cssLinearGradient(
    168f,
    0f to Color(0xFFFFFFFF),
    0.62f to Color(0xFFFFFEFC),
    1f to Color(0xFFFBF9F4),
)
private val PearlGlows = listOf(
    Glow(0.86f, 0.12f, Color(244, 224, 174).copy(alpha = 0.12f), 0.42f),
    Glow(0.18f, 0.84f, Color(238, 206, 134).copy(alpha = 0.16f), 0.46f),
)
private val DirectBase = cssLinearGradient(
    168f,
    0f to Color(0xFFFFFDF9),
    0.56f to Color(0xFFFBF6EC),
    1f to Color(0xFFF7EFE0),
)
private val DirectGlows = listOf(
    Glow(0.18f, 0.84f, Color(247, 224, 166).copy(alpha = 0.26f), 0.48f),
    Glow(0.74f, 0.78f, Color(238, 198, 108).copy(alpha = 0.32f), 0.54f),
)
private val RingColor = Color(212, 165, 74)
private val DotColor = Color(196, 158, 86).copy(alpha = 0.11f * 0.72f)

/** Full screen backdrop. [direct] selects the warmer direct transfer variant. */
@Composable
fun ArielBackground(
    modifier: Modifier = Modifier,
    direct: Boolean = false,
    content: @Composable BoxScope.() -> Unit,
) {
    Box(
        modifier = modifier
            .fillMaxSize()
            .drawWithCache {
                val glows = (if (direct) DirectGlows else PearlGlows).map { glow ->
                    val center = Offset(size.width * glow.x, size.height * glow.y)
                    val farthestCorner = hypot(
                        maxOf(center.x, size.width - center.x),
                        maxOf(center.y, size.height - center.y),
                    )
                    Brush.radialGradient(
                        0f to glow.color,
                        glow.reach to glow.color.copy(alpha = 0f),
                        center = center,
                        radius = farthestCorner.coerceAtLeast(1f),
                    )
                }
                val canvas = size
                val step = 26.dp.toPx()
                val dots = buildList {
                    var y = step / 2f
                    while (y < canvas.height) {
                        var x = step / 2f
                        while (x < canvas.width) {
                            add(Offset(x, y))
                            x += step
                        }
                        y += step
                    }
                }
                // Rings are authored on a 412x915 canvas that scales to fit the screen.
                val unit = minOf(size.width / 412f, size.height / 915f)
                val origin = Offset((size.width - 412f * unit) / 2f, (size.height - 915f * unit) / 2f)
                fun ringPoint(x: Float, y: Float) = origin + Offset(x * unit, y * unit)
                val mainRing = if (direct) ringPoint(292f, 742f) else ringPoint(160f, 620f)

                onDrawBehind {
                    drawRect(if (direct) DirectBase else PearlBase)
                    glows.forEach { drawRect(it) }
                    drawPoints(
                        points = dots,
                        pointMode = PointMode.Points,
                        color = DotColor,
                        strokeWidth = 2.dp.toPx(),
                        cap = StrokeCap.Round,
                    )
                    drawCircle(RingColor.copy(alpha = 0.16f), 145f * unit, mainRing, style = Stroke(1.2f * unit))
                    drawCircle(RingColor.copy(alpha = 0.11f), 228f * unit, mainRing, style = Stroke(unit))
                    drawCircle(RingColor.copy(alpha = 0.06f), 315f * unit, mainRing, style = Stroke(unit))
                    drawCircle(
                        RingColor.copy(alpha = 0.13f),
                        105f * unit,
                        ringPoint(380f, 70f),
                        style = Stroke(unit),
                    )
                }
            },
        content = content,
    )
}
