package com.arieldrop.app.ui.components

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.arieldrop.app.core.model.StorageDto
import com.arieldrop.app.ui.theme.ArielColors
import com.arieldrop.app.ui.theme.ArielGauge
import com.arieldrop.app.ui.theme.ArielText
import com.arieldrop.app.ui.theme.frostedPanel
import java.util.Locale

fun formatBytes(bytes: Long): String {
    if (bytes < 0L) return "크기 미확인"
    if (bytes < 1024L) return "$bytes B"
    val (value, unit) = scaledBytes(bytes)
    return String.format(Locale.US, "%.1f %s", value, unit)
}

private fun scaledBytes(bytes: Long): Pair<Double, String> {
    val units = listOf("KB", "MB", "GB", "TB")
    var value = bytes / 1024.0
    var index = 0
    // 1023.95 would print as "1024.0", so it is promoted to the next unit first.
    while (value >= 1023.95 && index < units.lastIndex) {
        value /= 1024.0
        index++
    }
    return value to units[index]
}

/** Storage totals read better without needless decimals: `5.4 GB / 30 GB`, `158 GB`. */
internal fun formatCapacity(bytes: Long): String {
    if (bytes < 1024L) return formatBytes(bytes)
    val (value, unit) = scaledBytes(bytes)
    val digits = String.format(Locale.US, if (value >= 100.0) "%.0f" else "%.1f", value).removeSuffix(".0")
    return "$digits $unit"
}

internal fun StorageDto.usageLabel(): String = "${formatCapacity(usedBytes)} / ${formatCapacity(maxBytes)}"

/** With [name] the bar says which of several storages it shows. [onClick] opens the list to pick another one. */
@Composable
fun StorageBar(
    storage: StorageDto?,
    modifier: Modifier = Modifier,
    isLoading: Boolean = false,
    name: String? = null,
    isPickerOpen: Boolean = false,
    onClick: (() -> Unit)? = null,
) {
    val label = when {
        storage != null -> storage.usageLabel()
        isLoading -> "용량 확인 중"
        else -> "용량 미확인"
    }
    Column(
        modifier = modifier
            .testTag("storage_bar")
            .semantics(mergeDescendants = true) {}
            .frostedPanel()
            .then(if (onClick != null) Modifier.storagePickerButton(name, onClick) else Modifier)
            .padding(horizontal = 14.dp, vertical = 10.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(10.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            if (name == null) {
                ArielText(
                    text = "STORAGE",
                    size = 10.5f,
                    weight = FontWeight.ExtraBold,
                    color = ArielColors.GoldDeep,
                    lineHeight = 10.5f,
                    letterSpacingEm = 0.14f,
                    maxLines = 1,
                    modifier = Modifier.weight(1f),
                )
            } else {
                StorageName(
                    name = name,
                    size = 12f,
                    weight = FontWeight.ExtraBold,
                    isPickerOpen = isPickerOpen.takeIf { onClick != null },
                    // As high as the numbers beside it, so that the taller chevron does not stretch the bar.
                    modifier = Modifier
                        .weight(1f)
                        .height(12.dp),
                )
            }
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
