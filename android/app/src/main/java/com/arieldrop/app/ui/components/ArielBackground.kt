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
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.PointMode
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.unit.dp
import com.arieldrop.app.ui.theme.ArielColors

@Composable
fun ArielBackground(
    modifier: Modifier = Modifier,
    content: @Composable BoxScope.() -> Unit,
) {
    Box(
        modifier = modifier
            .fillMaxSize()
            .drawWithCache {
                val width = size.width
                val height = size.height
                val base = Brush.linearGradient(
                    0f to ArielColors.BackgroundTop,
                    0.62f to ArielColors.BackgroundMiddle,
                    1f to ArielColors.BackgroundBottom,
                    start = Offset(width * 0.4f, 0f),
                    end = Offset(width * 0.6f, height),
                )
                val lowerLeftCenter = Offset(width * 0.18f, height * 0.84f)
                val lowerLeftRadius = maxOf(width, height) * 0.44f
                val lowerLeftGlow = Brush.radialGradient(
                    listOf(ArielColors.GlowLowerLeft, ArielColors.GlowLowerLeft.copy(alpha = 0f)),
                    center = lowerLeftCenter,
                    radius = lowerLeftRadius.coerceAtLeast(1f),
                )
                val upperRightCenter = Offset(width * 0.86f, height * 0.12f)
                val upperRightRadius = maxOf(width, height) * 0.40f
                val upperRightGlow = Brush.radialGradient(
                    listOf(ArielColors.GlowUpperRight, ArielColors.GlowUpperRight.copy(alpha = 0f)),
                    center = upperRightCenter,
                    radius = upperRightRadius.coerceAtLeast(1f),
                )

                val spacing = 24.dp.toPx()
                val dots = buildList {
                    var y = spacing / 2f
                    while (y < height) {
                        var x = spacing / 2f
                        while (x < width) {
                            add(Offset(x, y))
                            x += spacing
                        }
                        y += spacing
                    }
                }
                val dotSize = 2.2.dp.toPx()

                val ringCenter = Offset(width * 0.34f, height * 0.69f)
                val ringColor = Color(0xFFCEA24E)
                val thin = Stroke(width = 1.dp.toPx())
                val dashed = Stroke(
                    width = 1.dp.toPx(),
                    pathEffect = PathEffect.dashPathEffect(floatArrayOf(3.dp.toPx(), 7.dp.toPx())),
                )

                onDrawBehind {
                    drawRect(base)
                    drawRect(lowerLeftGlow)
                    drawRect(upperRightGlow)
                    drawPoints(
                        points = dots,
                        pointMode = PointMode.Points,
                        color = ArielColors.BackgroundDot,
                        strokeWidth = dotSize,
                        cap = StrokeCap.Round,
                    )
                    drawCircle(ringColor.copy(alpha = 0.13f), width * 0.46f, ringCenter, style = thin)
                    drawCircle(ringColor.copy(alpha = 0.10f), width * 0.56f, ringCenter, style = dashed)
                    drawCircle(ringColor.copy(alpha = 0.07f), width * 0.68f, ringCenter, style = thin)
                    drawCircle(
                        ringColor.copy(alpha = 0.09f),
                        width * 0.22f,
                        Offset(width * 0.93f, height * 0.09f),
                        style = thin,
                    )
                }
            },
        content = content,
    )
}
