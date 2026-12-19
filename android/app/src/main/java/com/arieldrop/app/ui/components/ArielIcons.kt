package com.arieldrop.app.ui.components

import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import java.util.Locale

@Composable
fun ArielFramelessIconButton(
    contentDescription: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    touchSize: Dp = 40.dp,
    icon: @Composable () -> Unit,
) {
    Box(
        modifier = modifier
            .size(touchSize)
            .alpha(if (enabled) 1f else 0.4f)
            .clip(CircleShape)
            .semantics { this.contentDescription = contentDescription }
            .clickable(enabled = enabled, role = Role.Button, onClick = onClick),
        contentAlignment = Alignment.Center,
    ) {
        icon()
    }
}

@Composable
fun ArielArrowBackIcon(
    color: Color,
    modifier: Modifier = Modifier,
) {
    Canvas(modifier = modifier.size(20.dp)) {
        val stroke = Stroke(width = 2.dp.toPx(), cap = StrokeCap.Round, join = StrokeJoin.Round)
        val midY = size.height * 0.5f
        val leftX = size.width * 0.2f
        val rightX = size.width * 0.82f
        drawLine(color, Offset(rightX, midY), Offset(leftX, midY), strokeWidth = stroke.width, cap = StrokeCap.Round)
        val head = Path().apply {
            moveTo(size.width * 0.48f, size.height * 0.22f)
            lineTo(leftX, midY)
            lineTo(size.width * 0.48f, size.height * 0.78f)
        }
        drawPath(head, color, style = stroke)
    }
}

@Composable
fun ArielRefreshIcon(
    color: Color,
    modifier: Modifier = Modifier,
    spinning: Boolean = false,
) {
    val rotation = if (spinning) {
        val transition = rememberInfiniteTransition(label = "refresh_spin")
        val value by transition.animateFloat(
            initialValue = 0f,
            targetValue = 360f,
            animationSpec = infiniteRepeatable(
                animation = tween(durationMillis = 900, easing = LinearEasing),
                repeatMode = RepeatMode.Restart,
            ),
            label = "refresh_angle",
        )
        value
    } else {
        0f
    }

    Canvas(
        modifier = modifier
            .size(20.dp)
            .graphicsLayer { rotationZ = rotation },
    ) {
        // Exact Lucide RotateCw 24x24 geometry: single continuous circular arrow + top-right arrowhead.
        val unit = size.minDimension / 24f
        val stroke = Stroke(width = 2.1f * unit, cap = StrokeCap.Round, join = StrokeJoin.Round)
        val arcLeft = 3f * unit
        val arcTop = 3f * unit
        val arcDiameter = 18f * unit
        drawArc(
            color = color,
            startAngle = 0f,
            sweepAngle = 315f,
            useCenter = false,
            topLeft = Offset(arcLeft, arcTop),
            size = Size(arcDiameter, arcDiameter),
            style = stroke,
        )
        // Smooth continuation from 315° (18.36, 5.64) into arrowhead apex (21, 8)
        drawLine(
            color = color,
            start = Offset(18.36f * unit, 5.64f * unit),
            end = Offset(21f * unit, 8f * unit),
            strokeWidth = stroke.width,
            cap = StrokeCap.Round,
        )
        val head = Path().apply {
            moveTo(21f * unit, 3f * unit)
            lineTo(21f * unit, 8f * unit)
            lineTo(16f * unit, 8f * unit)
        }
        drawPath(head, color, style = stroke)
    }
}

@Composable
fun ArielCloseIcon(
    color: Color,
    modifier: Modifier = Modifier,
) {
    Canvas(modifier = modifier.size(21.dp)) {
        val unit = size.minDimension / 24f
        val stroke = 2.1f * unit
        drawLine(color, Offset(18f * unit, 6f * unit), Offset(6f * unit, 18f * unit), strokeWidth = stroke, cap = StrokeCap.Round)
        drawLine(color, Offset(6f * unit, 6f * unit), Offset(18f * unit, 18f * unit), strokeWidth = stroke, cap = StrokeCap.Round)
    }
}

@Composable
fun ArielChevronLeftIcon(
    color: Color,
    modifier: Modifier = Modifier,
) {
    Canvas(modifier = modifier.size(24.dp)) {
        val unit = size.minDimension / 24f
        val stroke = Stroke(width = 2.2f * unit, cap = StrokeCap.Round, join = StrokeJoin.Round)
        val path = Path().apply {
            moveTo(15f * unit, 18f * unit)
            lineTo(9f * unit, 12f * unit)
            lineTo(15f * unit, 6f * unit)
        }
        drawPath(path, color, style = stroke)
    }
}

@Composable
fun ArielChevronRightIcon(
    color: Color,
    modifier: Modifier = Modifier,
) {
    Canvas(modifier = modifier.size(24.dp)) {
        val unit = size.minDimension / 24f
        val stroke = Stroke(width = 2.2f * unit, cap = StrokeCap.Round, join = StrokeJoin.Round)
        val path = Path().apply {
            moveTo(9f * unit, 18f * unit)
            lineTo(15f * unit, 12f * unit)
            lineTo(9f * unit, 6f * unit)
        }
        drawPath(path, color, style = stroke)
    }
}

@Composable
fun ArielChevronDownIcon(
    color: Color,
    expanded: Boolean = false,
    modifier: Modifier = Modifier,
) {
    Canvas(
        modifier = modifier
            .size(16.dp)
            .graphicsLayer { rotationZ = if (expanded) 180f else 0f },
    ) {
        val unit = size.minDimension / 24f
        val stroke = Stroke(width = 2.2f * unit, cap = StrokeCap.Round, join = StrokeJoin.Round)
        val path = Path().apply {
            moveTo(6f * unit, 9f * unit)
            lineTo(12f * unit, 15f * unit)
            lineTo(18f * unit, 9f * unit)
        }
        drawPath(path, color, style = stroke)
    }
}

@Composable
fun ArielTrashIcon(
    color: Color,
    modifier: Modifier = Modifier,
) {
    Canvas(modifier = modifier.size(17.dp)) {
        val stroke = Stroke(width = 1.7.dp.toPx(), cap = StrokeCap.Round, join = StrokeJoin.Round)
        drawLine(
            color,
            Offset(size.width * 0.15f, size.height * 0.25f),
            Offset(size.width * 0.85f, size.height * 0.25f),
            strokeWidth = stroke.width,
            cap = StrokeCap.Round,
        )
        val handle = Path().apply {
            moveTo(size.width * 0.36f, size.height * 0.25f)
            lineTo(size.width * 0.36f, size.height * 0.13f)
            lineTo(size.width * 0.64f, size.height * 0.13f)
            lineTo(size.width * 0.64f, size.height * 0.25f)
        }
        drawPath(handle, color, style = stroke)
        val body = Path().apply {
            moveTo(size.width * 0.24f, size.height * 0.25f)
            lineTo(size.width * 0.29f, size.height * 0.84f)
            lineTo(size.width * 0.71f, size.height * 0.84f)
            lineTo(size.width * 0.76f, size.height * 0.25f)
        }
        drawPath(body, color, style = stroke)
        drawLine(
            color,
            Offset(size.width * 0.42f, size.height * 0.43f),
            Offset(size.width * 0.43f, size.height * 0.69f),
            strokeWidth = stroke.width,
            cap = StrokeCap.Round,
        )
        drawLine(
            color,
            Offset(size.width * 0.58f, size.height * 0.43f),
            Offset(size.width * 0.57f, size.height * 0.69f),
            strokeWidth = stroke.width,
            cap = StrokeCap.Round,
        )
    }
}

@Composable
fun ArielDownloadIcon(
    color: Color,
    modifier: Modifier = Modifier,
) {
    Canvas(modifier = modifier.size(15.dp)) {
        val stroke = Stroke(width = 1.9.dp.toPx(), cap = StrokeCap.Round, join = StrokeJoin.Round)
        val midX = size.width * 0.5f
        drawLine(
            color,
            Offset(midX, size.height * 0.14f),
            Offset(midX, size.height * 0.65f),
            strokeWidth = stroke.width,
            cap = StrokeCap.Round,
        )
        val arrow = Path().apply {
            moveTo(size.width * 0.28f, size.height * 0.45f)
            lineTo(midX, size.height * 0.67f)
            lineTo(size.width * 0.72f, size.height * 0.45f)
        }
        drawPath(arrow, color, style = stroke)
        val tray = Path().apply {
            moveTo(size.width * 0.15f, size.height * 0.68f)
            lineTo(size.width * 0.15f, size.height * 0.86f)
            lineTo(size.width * 0.85f, size.height * 0.86f)
            lineTo(size.width * 0.85f, size.height * 0.68f)
        }
        drawPath(tray, color, style = stroke)
    }
}

@Composable
fun ArielFileKindIcon(
    mimeType: String,
    color: Color,
    modifier: Modifier = Modifier,
) {
    val mime = mimeType.lowercase(Locale.ROOT)
    Canvas(modifier = modifier.size(19.dp)) {
        val stroke = Stroke(width = 1.65.dp.toPx(), cap = StrokeCap.Round, join = StrokeJoin.Round)
        when {
            mime.startsWith("image/") -> {
                drawRoundRect(
                    color = color,
                    topLeft = Offset(size.width * 0.12f, size.height * 0.14f),
                    size = Size(size.width * 0.76f, size.height * 0.72f),
                    cornerRadius = CornerRadius(3.dp.toPx(), 3.dp.toPx()),
                    style = stroke,
                )
                drawCircle(color, radius = size.width * 0.07f, center = Offset(size.width * 0.34f, size.height * 0.36f))
                val hill = Path().apply {
                    moveTo(size.width * 0.16f, size.height * 0.78f)
                    lineTo(size.width * 0.44f, size.height * 0.50f)
                    lineTo(size.width * 0.62f, size.height * 0.66f)
                    lineTo(size.width * 0.74f, size.height * 0.56f)
                    lineTo(size.width * 0.86f, size.height * 0.72f)
                }
                drawPath(hill, color, style = stroke)
            }
            mime.startsWith("video/") -> {
                drawRoundRect(
                    color = color,
                    topLeft = Offset(size.width * 0.10f, size.height * 0.18f),
                    size = Size(size.width * 0.80f, size.height * 0.64f),
                    cornerRadius = CornerRadius(3.dp.toPx(), 3.dp.toPx()),
                    style = stroke,
                )
                val play = Path().apply {
                    moveTo(size.width * 0.42f, size.height * 0.35f)
                    lineTo(size.width * 0.66f, size.height * 0.50f)
                    lineTo(size.width * 0.42f, size.height * 0.65f)
                    close()
                }
                drawPath(play, color)
            }
            mime.startsWith("audio/") -> {
                val note = Path().apply {
                    moveTo(size.width * 0.38f, size.height * 0.72f)
                    lineTo(size.width * 0.38f, size.height * 0.22f)
                    lineTo(size.width * 0.78f, size.height * 0.15f)
                    lineTo(size.width * 0.78f, size.height * 0.64f)
                }
                drawPath(note, color, style = stroke)
                drawCircle(color, radius = size.width * 0.11f, center = Offset(size.width * 0.29f, size.height * 0.74f), style = stroke)
                drawCircle(color, radius = size.width * 0.11f, center = Offset(size.width * 0.69f, size.height * 0.66f), style = stroke)
            }
            mime.contains("zip") || mime.contains("tar") || mime.contains("rar") || mime.contains("7z") || mime.contains("compressed") -> {
                drawRoundRect(
                    color = color,
                    topLeft = Offset(size.width * 0.16f, size.height * 0.14f),
                    size = Size(size.width * 0.68f, size.height * 0.72f),
                    cornerRadius = CornerRadius(3.dp.toPx(), 3.dp.toPx()),
                    style = stroke,
                )
                drawLine(color, Offset(size.width * 0.50f, size.height * 0.16f), Offset(size.width * 0.50f, size.height * 0.84f), strokeWidth = stroke.width)
                drawLine(color, Offset(size.width * 0.41f, size.height * 0.34f), Offset(size.width * 0.50f, size.height * 0.34f), strokeWidth = stroke.width)
                drawLine(color, Offset(size.width * 0.50f, size.height * 0.50f), Offset(size.width * 0.59f, size.height * 0.50f), strokeWidth = stroke.width)
                drawLine(color, Offset(size.width * 0.41f, size.height * 0.66f), Offset(size.width * 0.50f, size.height * 0.66f), strokeWidth = stroke.width)
            }
            else -> {
                val page = Path().apply {
                    moveTo(size.width * 0.22f, size.height * 0.12f)
                    lineTo(size.width * 0.58f, size.height * 0.12f)
                    lineTo(size.width * 0.78f, size.height * 0.32f)
                    lineTo(size.width * 0.78f, size.height * 0.88f)
                    lineTo(size.width * 0.22f, size.height * 0.88f)
                    close()
                }
                drawPath(page, color, style = stroke)
                val fold = Path().apply {
                    moveTo(size.width * 0.58f, size.height * 0.12f)
                    lineTo(size.width * 0.58f, size.height * 0.32f)
                    lineTo(size.width * 0.78f, size.height * 0.32f)
                }
                drawPath(fold, color, style = stroke)
                if (mime.startsWith("text/") || mime == "application/pdf") {
                    drawLine(color, Offset(size.width * 0.34f, size.height * 0.52f), Offset(size.width * 0.66f, size.height * 0.52f), strokeWidth = stroke.width, cap = StrokeCap.Round)
                    drawLine(color, Offset(size.width * 0.34f, size.height * 0.68f), Offset(size.width * 0.56f, size.height * 0.68f), strokeWidth = stroke.width, cap = StrokeCap.Round)
                }
            }
        }
    }
}

@Composable
fun ArielSendIcon(
    color: Color,
    modifier: Modifier = Modifier,
) {
    Canvas(modifier = modifier.size(19.dp)) {
        val unit = size.minDimension / 24f
        val stroke = Stroke(width = 1.95f * unit, cap = StrokeCap.Round, join = StrokeJoin.Round)
        val plane = Path().apply {
            moveTo(21.5f * unit, 2.5f * unit)
            lineTo(15f * unit, 21.5f * unit)
            lineTo(11f * unit, 13f * unit)
            lineTo(2.5f * unit, 9f * unit)
            close()
        }
        drawPath(plane, color, style = stroke)
        drawLine(
            color = color,
            start = Offset(21.5f * unit, 2.5f * unit),
            end = Offset(11f * unit, 13f * unit),
            strokeWidth = stroke.width,
            cap = StrokeCap.Round,
        )
    }
}

@Composable
fun ArielSettingsIcon(
    color: Color,
    modifier: Modifier = Modifier,
) {
    Canvas(modifier = modifier.size(19.dp)) {
        val unit = size.minDimension / 24f
        val stroke = Stroke(width = 1.9f * unit, cap = StrokeCap.Round, join = StrokeJoin.Round)
        val cx = 12f * unit
        val cy = 12f * unit
        drawCircle(color = color, radius = 3.2f * unit, center = Offset(cx, cy), style = stroke)
        drawCircle(color = color, radius = 7.4f * unit, center = Offset(cx, cy), style = stroke)
        for (i in 0 until 8) {
            val angleRad = Math.toRadians(i * 45.0)
            val cos = kotlin.math.cos(angleRad).toFloat()
            val sin = kotlin.math.sin(angleRad).toFloat()
            drawLine(
                color = color,
                start = Offset(cx + cos * 7.6f * unit, cy + sin * 7.6f * unit),
                end = Offset(cx + cos * 10.2f * unit, cy + sin * 10.2f * unit),
                strokeWidth = 2.1f * unit,
                cap = StrokeCap.Round,
            )
        }
    }
}

@Composable
fun ArielArrowRightIcon(
    color: Color,
    modifier: Modifier = Modifier,
) {
    Canvas(modifier = modifier.size(18.dp)) {
        val stroke = Stroke(width = 2.dp.toPx(), cap = StrokeCap.Round, join = StrokeJoin.Round)
        val midY = size.height * 0.5f
        val leftX = size.width * 0.18f
        val rightX = size.width * 0.80f
        drawLine(color, Offset(leftX, midY), Offset(rightX, midY), strokeWidth = stroke.width, cap = StrokeCap.Round)
        val head = Path().apply {
            moveTo(size.width * 0.52f, size.height * 0.22f)
            lineTo(rightX, midY)
            lineTo(size.width * 0.52f, size.height * 0.78f)
        }
        drawPath(head, color, style = stroke)
    }
}

@Composable
fun ArielFolderIcon(
    color: Color,
    modifier: Modifier = Modifier,
) {
    Canvas(modifier = modifier.size(18.dp)) {
        val unit = size.minDimension / 24f
        val stroke = Stroke(width = 1.9f * unit, cap = StrokeCap.Round, join = StrokeJoin.Round)
        val folder = Path().apply {
            moveTo(3f * unit, 6f * unit)
            lineTo(3f * unit, 19f * unit)
            lineTo(21f * unit, 19f * unit)
            lineTo(21f * unit, 8f * unit)
            lineTo(11.5f * unit, 8f * unit)
            lineTo(9.5f * unit, 5f * unit)
            lineTo(4f * unit, 5f * unit)
            close()
        }
        drawPath(folder, color, style = stroke)
    }
}

@Composable
fun ArielSmartphoneIcon(
    color: Color,
    modifier: Modifier = Modifier,
) {
    Canvas(modifier = modifier.size(20.dp)) {
        val unit = size.minDimension / 24f
        val stroke = Stroke(width = 1.9f * unit, cap = StrokeCap.Round, join = StrokeJoin.Round)
        drawRoundRect(
            color = color,
            topLeft = Offset(5.5f * unit, 2.5f * unit),
            size = Size(13f * unit, 19f * unit),
            cornerRadius = CornerRadius(2.4f * unit, 2.4f * unit),
            style = stroke,
        )
        drawCircle(
            color = color,
            radius = 1f * unit,
            center = Offset(12f * unit, 18f * unit),
        )
    }
}

@Composable
fun ArielCheckIcon(
    color: Color,
    modifier: Modifier = Modifier,
) {
    Canvas(modifier = modifier.size(13.dp)) {
        val unit = size.minDimension / 24f
        val stroke = Stroke(width = 2.6f * unit, cap = StrokeCap.Round, join = StrokeJoin.Round)
        val path = Path().apply {
            moveTo(5f * unit, 12.5f * unit)
            lineTo(10f * unit, 17.5f * unit)
            lineTo(19f * unit, 7f * unit)
        }
        drawPath(path, color, style = stroke)
    }
}
