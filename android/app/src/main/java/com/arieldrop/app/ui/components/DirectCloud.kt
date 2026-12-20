package com.arieldrop.app.ui.components

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.GenericShape
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.arieldrop.app.ui.theme.ArielColors
import com.arieldrop.app.ui.theme.cssShadow

private val CloudFill = Brush.verticalGradient(
    0f to Color(0xFFFFFFFF),
    0.76f to Color(0xFFFFFEF9),
    1f to Color(0xFFFFF8E8),
)
private val CloudLine = ArielColors.GoldLine.copy(alpha = 0.72f)
private val DotFill = Brush.verticalGradient(listOf(Color(0xFFFFFDF9), Color(0xFFFFF6E2)))

/** Lower cloud edge on the 412x652 canvas, from the right side to the left. */
private fun Path.cloudEdge(sx: Float, sy: Float) {
    quadraticTo(376f * sx, 638f * sy, 334f * sx, 612f * sy)
    quadraticTo(286f * sx, 646f * sy, 232f * sx, 616f * sy)
    quadraticTo(176f * sx, 648f * sy, 124f * sx, 614f * sy)
    quadraticTo(76f * sx, 638f * sy, 38f * sx, 604f * sy)
    quadraticTo(16f * sx, 614f * sy, 0f, 590f * sy)
}

private val CloudShape = GenericShape { size, _ ->
    val sx = size.width / 412f
    val sy = size.height / 652f
    moveTo(0f, 0f)
    lineTo(size.width, 0f)
    lineTo(size.width, 598f * sy)
    cloudEdge(sx, sy)
    close()
}

/** Cloud that hangs from the top edge of the direct transfer screen. */
@Composable
fun TopCloud(modifier: Modifier = Modifier) {
    Canvas(
        modifier = modifier
            .cssShadow(CloudShape, 12.dp, 48.dp, ArielColors.GoldDeep.copy(alpha = 0.14f))
            .background(CloudFill, CloudShape),
    ) {
        val edge = Path().apply {
            moveTo(size.width, 598f * size.height / 652f)
            cloudEdge(size.width / 412f, size.height / 652f)
        }
        drawPath(edge, CloudLine, style = Stroke(width = 2.dp.toPx(), cap = StrokeCap.Round))
    }
}

/** Three shrinking bubbles between the cloud and Ariel. */
@Composable
fun ThoughtDots(modifier: Modifier = Modifier) {
    Box(modifier) {
        ThoughtDot(size = 17.dp, x = 2.dp, y = 0.dp)
        ThoughtDot(size = 12.dp, x = 22.dp, y = 19.dp)
        ThoughtDot(size = 7.5.dp, x = 37.dp, y = 34.dp)
    }
}

@Composable
private fun ThoughtDot(size: Dp, x: Dp, y: Dp) {
    Box(
        Modifier
            .offset(x = x, y = y)
            .size(size)
            .cssShadow(CircleShape, 3.dp, 8.dp, ArielColors.GoldDeep.copy(alpha = 0.14f))
            .background(DotFill, CircleShape)
            .border(2.dp, CloudLine, CircleShape),
    )
}
