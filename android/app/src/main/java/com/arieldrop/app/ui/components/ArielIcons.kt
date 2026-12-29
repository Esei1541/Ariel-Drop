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
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.Fill
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.scale
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.vector.PathParser
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.arieldrop.app.ui.theme.ArielColors
import java.util.Locale

private const val FILE_OUTLINE =
    "M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.704.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2z" +
        "M14 2v5a1 1 0 0 0 1 1h5"

private const val BOOKMARK_OUTLINE = "M19 21l-7-4-7 4V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v16z"

private const val SPEAKER_OUTLINE =
    "M11 4.702a.705.705 0 0 0-1.203-.498L6.413 7.587A1.4 1.4 0 0 1 5.416 8H3a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2.416" +
        "a1.4 1.4 0 0 1 .997.413l3.383 3.384A.705.705 0 0 0 11 19.298z"

private const val PADLOCK_BODY =
    "M5 11h14a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2z"

/** 24x24 stroke icons with the exact path data used by the UI design. [filled] ones are painted inside as well. */
enum class ArielIcon(val pathData: String, val filled: Boolean = false) {
    SEND(
        "M14.536 21.686a.5.5 0 0 0 .937-.024l6.5-19a.496.496 0 0 0-.635-.635l-19 6.5a.5.5 0 0 0-.024.937" +
            "l7.93 3.18a2 2 0 0 1 1.112 1.11zM21.854 2.147L10.914 13.086",
    ),
    SETTINGS(
        "M9.671 4.136a2.34 2.34 0 0 1 4.659 0 2.34 2.34 0 0 0 3.319 1.915 2.34 2.34 0 0 1 2.33 4.033 " +
            "2.34 2.34 0 0 0 0 3.831 2.34 2.34 0 0 1-2.33 4.033 2.34 2.34 0 0 0-3.319 1.915 " +
            "2.34 2.34 0 0 1-4.659 0 2.34 2.34 0 0 0-3.32-1.915 2.34 2.34 0 0 1-2.33-4.033 " +
            "2.34 2.34 0 0 0 0-3.831A2.34 2.34 0 0 1 6.35 6.051a2.34 2.34 0 0 0 3.319-1.915" +
            "M9 12a3 3 0 1 0 6 0a3 3 0 1 0-6 0",
    ),
    ARROW_LEFT("M12 19l-7-7 7-7M19 12H5"),
    ARROW_RIGHT("M5 12h14M12 5l7 7-7 7"),
    CHEVRON_LEFT("M15 18l-6-6 6-6"),
    CHEVRON_RIGHT("M9 18l6-6-6-6"),
    CHEVRON_DOWN("M6 9l6 6 6-6"),
    SEARCH("M21 21l-4.34-4.34M3 11a8 8 0 1 0 16 0a8 8 0 1 0-16 0"),
    BOOKMARK(BOOKMARK_OUTLINE),
    BOOKMARK_FILLED(BOOKMARK_OUTLINE, filled = true),
    TAG(
        "M12.586 2.586A2 2 0 0 0 11.172 2H4a2 2 0 0 0-2 2v7.172a2 2 0 0 0 .586 1.414l8.704 8.704" +
            "a2.426 2.426 0 0 0 3.42 0l6.58-6.58a2.426 2.426 0 0 0 0-3.42z" +
            "M7 7.5a.5.5 0 1 0 1 0a.5.5 0 1 0-1 0",
    ),
    PLUS("M5 12h14M12 5v14"),
    MINUS("M5 12h14"),
    COPY(
        "M10 8h10a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H10a2 2 0 0 1-2-2V10a2 2 0 0 1 2-2z" +
            "M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2",
    ),
    LINK(
        "M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" +
            "M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71",
    ),
    WRAP_TEXT("M16 16l-3 3 3 3M3 12h14.5a1 1 0 0 1 0 7H13M3 19h6M3 5h18"),
    LETTER_SIZE("M21 14h-5M16 16v-3.5a2.5 2.5 0 0 1 5 0V16M4.5 13h6M3 16l4.5-9 4.5 9"),
    CIRCLE_ALERT("M2 12a10 10 0 1 0 20 0a10 10 0 1 0-20 0M12 8v4M12 16h.01"),
    FOLDER(
        "M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4" +
            "a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z",
    ),
    SMARTPHONE("M7 2h10a2 2 0 0 1 2 2v16a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2zM12 18h.01"),
    TABLET("M6 2h12a2 2 0 0 1 2 2v16a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2zM12 18h.01"),
    LAPTOP("M20 16V7a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v9m16 0H4m16 0 1.28 2.55a1 1 0 0 1-.9 1.45H3.62a1 1 0 0 1-.9-1.45L4 16"),
    INBOX("M22 12h-6l-2 3h-4l-2-3H2M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z"),
    DOWNLOAD("M12 15V3M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M7 10l5 5 5-5"),
    UPLOAD("M12 3v12M17 8l-5-5-5 5M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"),
    CLOSE("M18 6L6 18M6 6l12 12"),
    CHECK("M20 6L9 17l-5-5"),
    FILE(FILE_OUTLINE),
    FILE_TEXT(FILE_OUTLINE + "M10 9H8M16 13H8M16 17H8"),
    FILE_IMAGE(
        FILE_OUTLINE + "M8 12a2 2 0 1 0 4 0a2 2 0 1 0-4 0" +
            "M20 17l-1.296-1.296a2.41 2.41 0 0 0-3.408 0L9 22",
    ),
    FILM(
        "M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z" +
            "M7 3v18M3 7.5h4M3 12h18M3 16.5h4M17 3v18M17 7.5h4M17 16.5h4",
    ),
    FILE_AUDIO(FILE_OUTLINE + "M8 17a2 2 0 1 0 4 0a2 2 0 1 0-4 0M12 17v-6l3 1.5"),
    ROTATE("M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8M21 3v5h-5"),
    ROTATE_CCW("M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8M3 3v5h5"),
    PENCIL(
        "M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622" +
            "l4.353-1.32a2 2 0 0 0 .83-.497zM15 5l4 4",
    ),
    TRASH(
        "M10 11v6M14 11v6M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6M3 6h18" +
            "M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2",
    ),
    PLAY("M4 5a2 2 0 0 1 3.008-1.728l11.997 6.998a2 2 0 0 1 .003 3.458l-12 7A2 2 0 0 1 4 19z", filled = true),
    PAUSE(
        "M15 3h3a1 1 0 0 1 1 1v16a1 1 0 0 1-1 1h-3a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1z" +
            "M6 3h3a1 1 0 0 1 1 1v16a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1z",
        filled = true,
    ),
    MAXIMIZE("M8 3H5a2 2 0 0 0-2 2v3M21 8V5a2 2 0 0 0-2-2h-3M3 16v3a2 2 0 0 0 2 2h3M16 21h3a2 2 0 0 0 2-2v-3"),
    MINIMIZE("M8 3v3a2 2 0 0 1-2 2H3M21 8h-3a2 2 0 0 1-2-2V3M3 16h3a2 2 0 0 1 2 2v3M16 21v-3a2 2 0 0 1 2-2h3"),
    VOLUME(SPEAKER_OUTLINE + "M16 9a5 5 0 0 1 0 6M19.364 18.364a9 9 0 0 0 0-12.728"),
    VOLUME_OFF(SPEAKER_OUTLINE + "M22 9l-6 6M16 9l6 6"),
    SUN(
        "M8 12a4 4 0 1 0 8 0a4 4 0 1 0-8 0M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41" +
            "M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41",
    ),
    LOCK(PADLOCK_BODY + "M7 11V7a5 5 0 0 1 10 0v4"),
    UNLOCK(PADLOCK_BODY + "M7 11V7a5 5 0 0 1 9.9-1"),
    SLIDERS("M10 5H3M12 19H3M14 3v4M16 17v4M21 12h-9M21 19h-5M21 5h-7M8 10v4M8 12H3"),
    GAUGE("M12 14l4-4M3.34 19a10 10 0 1 1 17.32 0"),
    FAST_FORWARD(
        "M12 6a2 2 0 0 1 3.414-1.414l6 6a2 2 0 0 1 0 2.828l-6 6A2 2 0 0 1 12 18z" +
            "M2 6a2 2 0 0 1 3.414-1.414l6 6a2 2 0 0 1 0 2.828l-6 6A2 2 0 0 1 2 18z",
        filled = true,
    ),
    REWIND(
        "M12 6a2 2 0 0 0-3.414-1.414l-6 6a2 2 0 0 0 0 2.828l6 6A2 2 0 0 0 12 18z" +
            "M22 6a2 2 0 0 0-3.414-1.414l-6 6a2 2 0 0 0 0 2.828l6 6A2 2 0 0 0 22 18z",
        filled = true,
    ),
    WIFI("M12 20h.01M2 8.82a15 15 0 0 1 20 0M5 12.859a10 10 0 0 1 14 0M8.5 16.429a5 5 0 0 1 7 0"),
    SIGNAL("M2 20h.01M7 20v-4M12 20v-8M17 20V8M22 4v16"),
    PROPORTIONS("M4 4h16a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2zM12 9v11M2 9h13a2 2 0 0 1 2 2v9"),
    ARCHIVE("M3 3h18a1 1 0 0 1 1 1v3a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1zM4 8v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8M10 12h4"),
    ARROW_LEFT_RIGHT("M8 3L4 7l4 4M4 7h16M16 21l4-4-4-4M20 17H4"),
    MORE_VERTICAL(
        "M11 5a1 1 0 1 0 2 0a1 1 0 1 0-2 0M11 12a1 1 0 1 0 2 0a1 1 0 1 0-2 0M11 19a1 1 0 1 0 2 0a1 1 0 1 0-2 0",
        filled = true,
    ),
}

@Composable
fun ArielIconImage(
    icon: ArielIcon,
    color: Color,
    size: Dp,
    modifier: Modifier = Modifier,
    strokeWidth: Float = 1.9f,
) {
    val path = remember(icon) { PathParser().parsePathString(icon.pathData).toPath() }
    Canvas(modifier = modifier.size(size)) {
        scale(this.size.minDimension / 24f, pivot = Offset.Zero) {
            if (icon.filled) drawPath(path = path, color = color, style = Fill)
            drawPath(
                path = path,
                color = color,
                style = Stroke(width = strokeWidth, cap = StrokeCap.Round, join = StrokeJoin.Round),
            )
        }
    }
}

/** Angle of something that keeps turning, one turn every 0.9 seconds. */
@Composable
private fun spinAngle(): Float {
    val transition = rememberInfiniteTransition(label = "spin")
    val angle by transition.animateFloat(
        initialValue = 0f,
        targetValue = 360f,
        animationSpec = infiniteRepeatable(
            animation = tween(durationMillis = 900, easing = LinearEasing),
            repeatMode = RepeatMode.Restart,
        ),
        label = "spin_angle",
    )
    return angle
}

/** Design `.direct-spinner`: a pale ring with one turning gold quarter. */
@Composable
fun ArielSpinner(modifier: Modifier = Modifier, size: Dp = 48.dp, strokeWidth: Dp = 4.dp) {
    val angle = spinAngle()
    Canvas(modifier.size(size)) {
        val stroke = strokeWidth.toPx()
        val topLeft = Offset(stroke / 2f, stroke / 2f)
        val arcSize = Size(this.size.width - stroke, this.size.height - stroke)
        drawArc(
            color = ArielColors.GoldLine.copy(alpha = 0.24f),
            startAngle = 0f,
            sweepAngle = 360f,
            useCenter = false,
            topLeft = topLeft,
            size = arcSize,
            style = Stroke(stroke),
        )
        drawArc(
            color = ArielColors.GoldRoyal,
            startAngle = angle - 135f,
            sweepAngle = 90f,
            useCenter = false,
            topLeft = topLeft,
            size = arcSize,
            style = Stroke(stroke),
        )
    }
}

/** Refresh arrow that keeps turning while [spinning]. */
@Composable
fun ArielRefreshIcon(
    color: Color,
    size: Dp,
    modifier: Modifier = Modifier,
    spinning: Boolean = false,
) {
    val rotation = if (spinning) spinAngle() else 0f
    ArielIconImage(
        icon = ArielIcon.ROTATE,
        color = color,
        size = size,
        modifier = modifier.graphicsLayer { rotationZ = rotation },
    )
}

/** Design `.icon-btn-frameless`. */
@Composable
fun ArielFramelessIconButton(
    contentDescription: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    touchSize: Dp = 36.dp,
    disabledAlpha: Float = 0.45f,
    icon: @Composable () -> Unit,
) {
    Box(
        modifier = modifier
            .size(touchSize)
            .alpha(if (enabled) 1f else disabledAlpha)
            .clip(RoundedCornerShape(10.dp))
            .semantics { this.contentDescription = contentDescription }
            .clickable(enabled = enabled, role = Role.Button, onClick = onClick),
        contentAlignment = Alignment.Center,
    ) {
        icon()
    }
}

fun fileKindIcon(mimeType: String): ArielIcon {
    val mime = mimeType.lowercase(Locale.ROOT)
    return when {
        mime.startsWith("image/") -> ArielIcon.FILE_IMAGE
        mime.startsWith("video/") -> ArielIcon.FILM
        mime.startsWith("audio/") -> ArielIcon.FILE_AUDIO
        listOf("zip", "tar", "rar", "7z", "compressed").any { it in mime } -> ArielIcon.ARCHIVE
        mime.startsWith("text/") || mime == "application/pdf" -> ArielIcon.FILE_TEXT
        else -> ArielIcon.FILE
    }
}

private val LaptopHint = Regex("thinkpad|ideapad|mac|windows|\\bwin\\b|\\bpc\\b|desktop|laptop|book|linux")
private val TabletHint = Regex("tab|pad|sm-x|sm-t")

fun deviceIcon(name: String, model: String?): ArielIcon {
    val combined = "$name ${model.orEmpty()}".lowercase(Locale.ROOT)
    return when {
        LaptopHint.containsMatchIn(combined) -> ArielIcon.LAPTOP
        TabletHint.containsMatchIn(combined) -> ArielIcon.TABLET
        else -> ArielIcon.SMARTPHONE
    }
}
