package com.arieldrop.app.ui.components

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.arieldrop.app.core.model.StorageStatsDto
import com.arieldrop.app.ui.theme.ArielColors
import com.arieldrop.app.ui.theme.ArielGauge
import com.arieldrop.app.ui.theme.ArielText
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
    return String.format(Locale.US, "%.1f %s", value, units[index])
}

/** Storage totals read better without a trailing zero: `5.4 GB / 30 GB`. */
private fun formatCapacity(bytes: Long): String = formatBytes(bytes).replace(".0 ", " ")

@Composable
fun StorageBar(
    storage: StorageStatsDto?,
    modifier: Modifier = Modifier,
    isLoading: Boolean = false,
) {
    val label = when {
        storage != null -> "${formatCapacity(storage.usedBytes)} / ${formatCapacity(storage.maxBytes)}"
        isLoading -> "용량 확인 중"
        else -> "용량 미확인"
    }
    Column(
        modifier = modifier
            .testTag("storage_bar")
            .semantics(mergeDescendants = true) {}
            .frostedPanel()
            .padding(horizontal = 14.dp, vertical = 10.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            ArielText(
                text = "STORAGE",
                size = 10.5f,
                weight = FontWeight.ExtraBold,
                color = ArielColors.GoldDeep,
                lineHeight = 10.5f,
                letterSpacingEm = 0.14f,
                maxLines = 1,
            )
            ArielText(
                text = label,
                size = 12f,
                weight = FontWeight.SemiBold,
                color = ArielColors.InkSub,
                lineHeight = 12f,
                tabular = true,
                maxLines = 1,
            )
        }
        ArielGauge(fraction = storage?.usageRatio ?: 0f)
    }
}
