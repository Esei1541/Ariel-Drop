package com.arieldrop.app.ui.components

import android.provider.Settings
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import com.arieldrop.app.core.model.TransferProgress
import com.arieldrop.app.ui.theme.ArielBrushes
import com.arieldrop.app.ui.theme.ArielColors
import com.arieldrop.app.ui.theme.ArielGauge
import com.arieldrop.app.ui.theme.PillShape
import com.arieldrop.app.ui.theme.ProgressBlock

/**
 * Progress line of a running transfer. [label] gets the percentage appended when the total size is
 * known; otherwise the gauge sweeps and only the transferred amount is shown.
 */
@Composable
fun TransferProgressView(
    progress: TransferProgress,
    modifier: Modifier = Modifier,
    label: String = progress.label,
) {
    val transferred = progress.bytesTransferred.coerceAtLeast(0L)
    if (progress.totalBytes <= 0L) {
        ProgressBlock(label = label, amount = "${formatBytes(transferred)} 전송됨", modifier = modifier) {
            ArielIndeterminateBar(Modifier.testTag("transfer_indeterminate"))
        }
    } else {
        val fraction = (transferred.toDouble() / progress.totalBytes).toFloat().coerceIn(0f, 1f)
        ProgressBlock(
            label = "$label ${(fraction * 100).toInt()}%",
            amount = "${formatBytes(transferred)} / ${formatBytes(progress.totalBytes)}",
            modifier = modifier,
        ) {
            ArielGauge(fraction, Modifier.testTag("transfer_determinate"))
        }
    }
}

@Composable
fun ArielIndeterminateBar(modifier: Modifier = Modifier, trackColor: Color = ArielColors.GoldLine.copy(alpha = 0.2f)) {
    val context = LocalContext.current.applicationContext
    val animatorsEnabled = remember(context) {
        val scale = try {
            Settings.Global.getFloat(context.contentResolver, Settings.Global.ANIMATOR_DURATION_SCALE, 1f)
        } catch (_: Throwable) {
            1f
        }
        scale > 0f
    }
    val sweep = if (animatorsEnabled) {
        val transition = rememberInfiniteTransition(label = "ariel_indeterminate_sweep")
        val value by transition.animateFloat(
            initialValue = 0f,
            targetValue = 1f,
            animationSpec = infiniteRepeatable(
                animation = tween(durationMillis = 1400, easing = LinearEasing),
                repeatMode = RepeatMode.Restart,
            ),
            label = "ariel_indeterminate_x",
        )
        value
    } else {
        0.5f
    }
    Canvas(
        modifier = modifier
            .fillMaxWidth()
            .height(6.dp)
            .clip(PillShape)
            .background(trackColor),
    ) {
        val segmentWidth = size.width * 0.34f
        // Single segment enters from fully outside left (-segmentWidth) and exits fully past right (size.width).
        val startX = -segmentWidth + (size.width + segmentWidth) * sweep
        drawRoundRect(
            brush = ArielBrushes.Gauge,
            topLeft = Offset(startX, 0f),
            size = Size(segmentWidth, size.height),
            cornerRadius = CornerRadius(size.height / 2f, size.height / 2f),
        )
    }
}
