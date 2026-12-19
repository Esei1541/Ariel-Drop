package com.arieldrop.app.ui.components

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.arieldrop.app.core.model.StorageStatsDto
import com.arieldrop.app.ui.theme.ArielBrushes
import com.arieldrop.app.ui.theme.ArielColors
import com.arieldrop.app.ui.theme.frostedPanel
import java.util.Locale

fun formatBytes(bytes: Long): String {
    if (bytes < 0L) return "크기 미확인"
    if (bytes < 1024L) return "$bytes B"
    val units = listOf("KB", "MB", "GB", "TB")
    var value = bytes / 1024.0
    var index = 0
    // 1023.95 would print as "1024.0", so it is promoted to the next unit first.
    while (value >= 1023.95 && index < units.lastIndex) {
        value /= 1024.0
        index++
    }
    val number = String.format(Locale.US, "%.1f", value).removeSuffix(".0")
    return "$number ${units[index]}"
}

@Composable
fun StorageBar(
    storage: StorageStatsDto?,
    modifier: Modifier = Modifier,
    isLoading: Boolean = false,
) {
    val ratio = storage?.usageRatio ?: 0f
    val label = when {
        storage != null -> "${formatBytes(storage.usedBytes)} / ${formatBytes(storage.maxBytes)}"
        isLoading -> "용량 확인 중"
        else -> "용량 미확인"
    }
    Column(
        modifier = modifier
            .testTag("storage_bar")
            .semantics(mergeDescendants = true) {}
            .height(48.dp)
            .frostedPanel(cornerRadius = 16)
            .padding(horizontal = 12.dp),
        verticalArrangement = Arrangement.Center,
    ) {
        Text(
            text = label,
            color = ArielColors.TextSecondary,
            maxLines = 1,
            style = TextStyle(fontSize = 12.sp, fontWeight = FontWeight.Medium, fontFeatureSettings = "tnum"),
            modifier = Modifier.align(Alignment.End),
        )
        Box(
            modifier = Modifier
                .padding(top = 3.dp)
                .fillMaxWidth()
                .height(7.dp)
                .clip(RoundedCornerShape(999.dp))
                .background(ArielColors.GaugeTrack),
        ) {
            if (ratio > 0f) {
                Box(
                    Modifier
                        .fillMaxWidth(ratio)
                        .fillMaxHeight()
                        .clip(RoundedCornerShape(999.dp))
                        .background(ArielBrushes.Gauge),
                )
            }
        }
    }
}
