package com.arieldrop.app.ui.components

import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.requiredSize
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.arieldrop.app.core.model.StorageDto
import com.arieldrop.app.ui.theme.ArielColors
import com.arieldrop.app.ui.theme.ArielGauge
import com.arieldrop.app.ui.theme.ArielText
import com.arieldrop.app.ui.theme.cssCapBox

/** Click on something that names the storage and opens the list of the others. */
internal fun Modifier.storagePickerButton(name: String?, onClick: () -> Unit): Modifier = this
    .clickable(role = Role.DropdownList, onClick = onClick)
    .semantics { contentDescription = "스토리지 변경, 현재 $name" }

/** Name of a storage with an arrow behind it. Without a picker ([isPickerOpen] is null) there is no arrow. */
@Composable
internal fun StorageName(
    name: String,
    size: Float,
    weight: FontWeight,
    isPickerOpen: Boolean?,
    modifier: Modifier = Modifier,
) {
    Row(
        modifier = modifier,
        horizontalArrangement = Arrangement.spacedBy(3.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        ArielText(
            text = name,
            size = size,
            weight = weight,
            color = ArielColors.GoldDeep,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier
                .weight(1f, fill = false)
                .testTag("storage_name")
                .cssCapBox(size),
        )
        if (isPickerOpen != null) {
            val angle by animateFloatAsState(if (isPickerOpen) 180f else 0f, tween(150), label = "storage_chevron")
            ArielIconImage(
                icon = ArielIcon.CHEVRON_DOWN,
                color = ArielColors.GoldDeep,
                size = 14.dp,
                strokeWidth = 2.4f,
                modifier = Modifier
                    .testTag("storage_chevron")
                    .requiredSize(14.dp)
                    .graphicsLayer { rotationZ = angle },
            )
        }
    }
}

/** Design `.storage-mini`: the storage right of a screen title. */
@Composable
internal fun StorageTitle(
    name: String,
    isPickerOpen: Boolean,
    onClick: (() -> Unit)?,
    modifier: Modifier = Modifier,
) {
    StorageName(
        name = name,
        size = 13f,
        weight = FontWeight.Bold,
        isPickerOpen = isPickerOpen.takeIf { onClick != null },
        modifier = modifier
            .testTag("storage_title")
            .clip(RoundedCornerShape(8.dp))
            .then(if (onClick != null) Modifier.storagePickerButton(name, onClick) else Modifier)
            .heightIn(min = 20.dp)
            .padding(horizontal = 4.dp),
    )
}

/** Bottom sheet with every storage. */
@Composable
internal fun StoragePickerSheet(
    storages: List<StorageDto>,
    selectedId: String?,
    onPick: (String) -> Unit,
    onDismiss: () -> Unit,
    bottomInset: Dp,
) {
    ArielBottomSheet(onDismiss) {
        SheetFrame(
            title = "스토리지",
            titleGap = 12.dp,
            bottomInset = bottomInset,
            modifier = Modifier.testTag("storage_picker_sheet"),
        ) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .heightIn(max = 420.dp)
                    .verticalScroll(rememberScrollState())
                    .selectableGroup(),
                verticalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                storages.forEach { storage ->
                    StorageOption(storage, selected = storage.id == selectedId, onPick = { onPick(storage.id) })
                }
            }
        }
    }
}

@Composable
private fun StorageOption(storage: StorageDto, selected: Boolean, onPick: () -> Unit) {
    val shape = RoundedCornerShape(12.dp)
    Row(
        modifier = Modifier
            .testTag("storage_option_${storage.id}")
            .fillMaxWidth()
            .clip(shape)
            .background(if (selected) ArielColors.NoteSurface else Color.Transparent)
            .border(1.dp, if (selected) ArielColors.GoldLine.copy(alpha = 0.46f) else Color.Transparent, shape)
            .selectable(selected = selected, role = Role.RadioButton, onClick = onPick)
            .padding(horizontal = 13.dp, vertical = 12.dp),
        horizontalArrangement = Arrangement.spacedBy(12.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        StorageUsage(storage, Modifier.weight(1f))
        Box(Modifier.size(18.dp)) {
            if (selected) ArielIconImage(ArielIcon.CHECK, ArielColors.GoldDeep, 18.dp, strokeWidth = 2.4f)
        }
    }
}

/** Name, numbers and gauge of one storage in a list. */
@Composable
internal fun StorageUsage(storage: StorageDto, modifier: Modifier = Modifier) {
    Column(modifier = modifier, verticalArrangement = Arrangement.spacedBy(7.dp)) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(10.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            ArielText(
                text = storage.name,
                size = 14.5f,
                weight = FontWeight.Bold,
                lineHeight = 18.85f,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f),
            )
            ArielText(
                text = storage.usageLabel(),
                size = 12f,
                weight = FontWeight.SemiBold,
                color = ArielColors.InkSub,
                lineHeight = 12f,
                tabular = true,
                maxLines = 1,
            )
        }
        ArielGauge(fraction = storage.usageRatio, height = 5.dp)
    }
}
