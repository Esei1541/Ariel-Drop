package com.arieldrop.app.ui.screens

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.layout.layout
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.offset
import com.arieldrop.app.core.model.ServerCapacityDto
import com.arieldrop.app.core.model.StorageDto
import com.arieldrop.app.ui.components.ArielAlertDialog
import com.arieldrop.app.ui.components.ArielFramelessIconButton
import com.arieldrop.app.ui.components.ArielIcon
import com.arieldrop.app.ui.components.ArielIconImage
import com.arieldrop.app.ui.components.StorageUsage
import com.arieldrop.app.ui.components.formatCapacity
import com.arieldrop.app.ui.components.rememberRevealRequester
import com.arieldrop.app.ui.components.revealTarget
import com.arieldrop.app.ui.components.summary
import com.arieldrop.app.ui.state.ArielIntent
import com.arieldrop.app.ui.state.ArielUiState
import com.arieldrop.app.ui.state.ArielViewModel
import com.arieldrop.app.ui.state.StorageAlert
import com.arieldrop.app.ui.state.StorageFormUiState
import com.arieldrop.app.ui.state.capacityInGb
import com.arieldrop.app.ui.theme.ArielBrushes
import com.arieldrop.app.ui.theme.ArielButton
import com.arieldrop.app.ui.theme.ArielButtonStyle
import com.arieldrop.app.ui.theme.ArielColors
import com.arieldrop.app.ui.theme.ArielText
import com.arieldrop.app.ui.theme.ArielTextField
import com.arieldrop.app.ui.theme.PillShape
import com.arieldrop.app.ui.theme.RoseNotice
import com.arieldrop.app.ui.theme.SectionKicker
import com.arieldrop.app.ui.theme.innerCard

/** Design `.storage-set`: room on the server, every storage, and the form that changes or adds one. */
@Composable
internal fun StorageSettingsCard(state: ArielUiState, onIntent: (ArielIntent) -> Unit) {
    Column(
        modifier = Modifier
            .testTag("settings_storage_card")
            .fillMaxWidth()
            .innerCard()
            .padding(16.dp),
    ) {
        SectionKicker("STORAGE", Modifier.padding(bottom = 10.dp))
        ArielText("스토리지 설정", size = 15.5f, weight = FontWeight.Bold, lineHeight = 20.925f)
        val server = state.serverCapacity
        if (server == null) {
            if (!state.isLoadingData) {
                RoseNotice(
                    message = "스토리지 정보를 불러오지 못했습니다",
                    modifier = Modifier
                        .padding(top = 12.dp)
                        .testTag("settings_storage_error"),
                )
            }
            return@Column
        }
        ServerCapacity(server, state.storages)
        StorageList(state, onIntent)
        if (state.storageSettings.form.let { it == null || it.original != null }) {
            ArielButton(
                text = "스토리지 추가",
                onClick = { onIntent(ArielIntent.OpenStorageForm(null)) },
                enabled = server.assignableBytes > 0L && !state.storageSettings.isBusy,
                icon = { ArielIconImage(ArielIcon.PLUS, it, 15.dp, strokeWidth = 2.2f) },
                modifier = Modifier
                    .padding(top = 14.dp)
                    .fillMaxWidth()
                    .testTag("storage_add_button"),
            )
        }
    }
}

/** The dark part of the gauge is in use, the pale one is promised to a storage but still empty. */
@Composable
private fun ServerCapacity(server: ServerCapacityDto, storages: List<StorageDto>) {
    fun share(bytes: Long): Float = if (server.totalBytes <= 0L) 0f else bytes.toFloat() / server.totalBytes
    Column(Modifier.padding(top = 13.dp)) {
        CapacityRow("서버 용량", formatCapacity(server.freeBytes), "남음", Modifier.testTag("server_free"))
        Box(
            modifier = Modifier
                .testTag("server_gauge")
                .padding(vertical = 8.dp)
                .fillMaxWidth()
                .height(8.dp)
                .clip(PillShape)
                .background(ArielColors.GoldLine.copy(alpha = 0.2f)),
        ) {
            val part = Modifier.fillMaxHeight()
            Box(
                part
                    .testTag("server_gauge_assigned")
                    .fillMaxWidth(share(server.otherBytes + storages.sumOf { it.maxBytes }).coerceIn(0f, 1f))
                    .background(ArielColors.GoldLine.copy(alpha = 0.38f), PillShape),
            )
            Box(
                part
                    .testTag("server_gauge_used")
                    .fillMaxWidth(share(server.totalBytes - server.freeBytes).coerceIn(0f, 1f))
                    .background(ArielBrushes.Gauge, PillShape),
            )
        }
        CapacityRow("배정 가능", formatCapacity(server.assignableBytes), null, Modifier.testTag("server_assignable"))
    }
}

@Composable
private fun CapacityRow(label: String, amount: String, unit: String?, modifier: Modifier) {
    Row(
        modifier = modifier
            .fillMaxWidth()
            .semantics(mergeDescendants = true) {},
        horizontalArrangement = Arrangement.spacedBy(3.dp),
    ) {
        ArielText(
            text = label,
            size = 12.5f,
            color = ArielColors.InkSub,
            lineHeight = 12.5f,
            modifier = Modifier.weight(1f),
        )
        ArielText(amount, size = 12.5f, weight = FontWeight.Bold, lineHeight = 12.5f, tabular = true, maxLines = 1)
        if (unit != null) {
            ArielText(unit, size = 12.5f, color = ArielColors.InkSub, lineHeight = 12.5f, maxLines = 1)
        }
    }
}

@Composable
private fun StorageList(state: ArielUiState, onIntent: (ArielIntent) -> Unit) {
    val form = state.storageSettings.form
    Column(Modifier.padding(top = 14.dp)) {
        ListDivider()
        state.storages.forEach { storage ->
            if (form?.original?.id == storage.id) {
                StorageForm(state, form, onIntent, Modifier.padding(vertical = 14.dp))
            } else {
                StorageItem(
                    storage = storage,
                    canDelete = state.hasSeveralStorages,
                    enabled = !state.storageSettings.isBusy,
                    onIntent = onIntent,
                )
            }
            ListDivider()
        }
        if (form != null && form.original == null) {
            StorageForm(state, form, onIntent, Modifier.padding(top = 14.dp))
        }
    }
}

@Composable
private fun ListDivider() {
    Box(
        Modifier
            .fillMaxWidth()
            .height(1.dp)
            .background(ArielColors.GoldLine.copy(alpha = 0.22f)),
    )
}

/** Negative CSS `margin-right`: the last icon button reaches over the edge, so that its icon ends near it. */
private fun Modifier.bleedEnd(distance: Dp): Modifier = layout { measurable, constraints ->
    val placeable = measurable.measure(constraints.offset(horizontal = distance.roundToPx()))
    layout(constraints.maxWidth, placeable.height) { placeable.place(0, 0) }
}

@Composable
private fun StorageItem(
    storage: StorageDto,
    canDelete: Boolean,
    enabled: Boolean,
    onIntent: (ArielIntent) -> Unit,
) {
    Row(
        modifier = Modifier
            .testTag("storage_item_${storage.id}")
            .fillMaxWidth()
            .bleedEnd(6.dp)
            .padding(vertical = 13.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        StorageUsage(
            storage,
            Modifier
                .weight(1f)
                .padding(end = 8.dp)
                .semantics(mergeDescendants = true) {},
        )
        ArielFramelessIconButton(
            contentDescription = "${storage.name} 수정",
            onClick = { onIntent(ArielIntent.OpenStorageForm(storage.id)) },
            enabled = enabled,
            touchSize = 34.dp,
            modifier = Modifier.testTag("storage_edit_${storage.id}"),
        ) {
            ArielIconImage(ArielIcon.PENCIL, ArielColors.GoldDeep, 16.dp)
        }
        if (canDelete) {
            ArielFramelessIconButton(
                contentDescription = "${storage.name} 삭제",
                onClick = { onIntent(ArielIntent.AskDeleteStorage(storage.id)) },
                enabled = enabled,
                touchSize = 34.dp,
                modifier = Modifier.testTag("storage_delete_${storage.id}"),
            ) {
                ArielIconImage(ArielIcon.TRASH, ArielColors.Rose, 16.dp)
            }
        }
    }
}

@Composable
private fun StorageForm(
    state: ArielUiState,
    form: StorageFormUiState,
    onIntent: (ArielIntent) -> Unit,
    modifier: Modifier,
) {
    val reveal = rememberRevealRequester()
    val nameFocus = remember { FocusRequester() }
    LaunchedEffect(form.original?.id) {
        nameFocus.requestFocus()
        reveal.reveal()
    }
    val busy = state.storageSettings.isBusy
    Column(
        modifier
            .testTag("storage_form")
            .revealTarget(reveal),
    ) {
        Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            NotedField(
                label = "별명",
                note = "${form.name.length} / ${ArielViewModel.STORAGE_NAME_MAX_LENGTH}",
                noteTag = "storage_name_count",
                modifier = Modifier.weight(1.35f),
            ) {
                ArielTextField(
                    value = form.name,
                    onValueChange = { onIntent(ArielIntent.StorageNameChanged(it)) },
                    placeholder = "",
                    enabled = !busy,
                    keyboardOptions = KeyboardOptions(imeAction = ImeAction.Next),
                    modifier = Modifier
                        .focusRequester(nameFocus)
                        .testTag("storage_name_input"),
                )
            }
            val exceedsLimit = state.storageFormExceedsLimit
            NotedField(
                label = "용량",
                note = "최대 ${capacityInGb(state.storageFormLimitBytes)} GB",
                noteTag = "storage_capacity_limit",
                modifier = Modifier.weight(1f),
                isError = exceedsLimit,
            ) {
                ArielTextField(
                    value = form.capacity,
                    onValueChange = { onIntent(ArielIntent.StorageCapacityChanged(it)) },
                    placeholder = "",
                    enabled = !busy,
                    isError = exceedsLimit,
                    suffix = "GB",
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number, imeAction = ImeAction.Done),
                    modifier = Modifier.testTag("storage_capacity_input"),
                )
            }
        }
        val bookmarkedBytes = state.storageFormBookmarkedBytes
        val notice = Modifier
            .padding(top = 10.dp)
            .testTag("storage_form_notice")
        if (bookmarkedBytes != null) {
            RoseNotice(
                message = "북마크된 묶음보다 작게 줄일 수 없습니다",
                trailing = "북마크 ${formatCapacity(bookmarkedBytes)}",
                modifier = notice,
            )
        } else if (form.errorMessage != null) {
            RoseNotice(message = form.errorMessage, modifier = notice)
        }
        Row(
            modifier = Modifier.padding(top = 12.dp),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            ArielButton(
                text = "취소",
                onClick = { onIntent(ArielIntent.CloseStorageForm) },
                enabled = !busy,
                modifier = Modifier
                    .weight(1f)
                    .testTag("storage_form_cancel"),
            )
            ArielButton(
                text = if (form.original == null) "추가" else "저장",
                onClick = { onIntent(ArielIntent.SubmitStorageForm) },
                style = ArielButtonStyle.ROYAL,
                enabled = state.canSaveStorageForm,
                modifier = Modifier
                    .weight(1f)
                    .testTag("storage_form_save"),
            )
        }
    }
}

/** Asks before a smaller capacity or the end of a storage deletes its bundles. */
@Composable
internal fun StorageAlertDialog(state: ArielUiState, onIntent: (ArielIntent) -> Unit) {
    val alert = state.storageSettings.alert ?: return
    val storage = state.findStorage(alert.storageId) ?: return
    val onConfirm = { onIntent(ArielIntent.ConfirmStorageAlert) }
    val onDismiss = { onIntent(ArielIntent.CancelStorageAlert) }
    when (alert) {
        is StorageAlert.Shrink -> ArielAlertDialog(
            title = "'${storage.name}' 용량을 ${alert.capacity} GB로 줄일까요?",
            text = "오래된 묶음 ${alert.eviction.summary()}가 바로 삭제됩니다.",
            confirmText = "삭제하고 저장",
            onConfirm = onConfirm,
            onDismiss = onDismiss,
            tag = "storage_alert",
        )
        is StorageAlert.Delete -> ArielAlertDialog(
            title = "'${storage.name}' 스토리지를 삭제할까요?",
            text = if (storage.bundleCount > 0) {
                "저장된 묶음 ${storage.bundleCount}개, ${formatCapacity(storage.usedBytes)}도 함께 삭제됩니다."
            } else {
                null
            },
            bookmarkedCount = storage.bookmarkedBundleCount,
            confirmText = "삭제 확인",
            onConfirm = onConfirm,
            onDismiss = onDismiss,
            tag = "storage_alert",
        )
    }
}
