package com.arieldrop.app.ui.screens

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.asPaddingValues
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.unit.dp
import com.arieldrop.app.core.model.FileDto
import com.arieldrop.app.core.model.TransferProgress
import com.arieldrop.app.ui.components.ArielIcon
import com.arieldrop.app.ui.components.ArielIconImage
import com.arieldrop.app.ui.components.BundleEditLightboxDialog
import com.arieldrop.app.ui.components.ClearFilesLink
import com.arieldrop.app.ui.components.EditLightboxImage
import com.arieldrop.app.ui.components.FileMetaRow
import com.arieldrop.app.ui.components.FilePickerSheet
import com.arieldrop.app.ui.components.FileRail
import com.arieldrop.app.ui.components.RailAction
import com.arieldrop.app.ui.components.RailFile
import com.arieldrop.app.ui.components.TagChips
import com.arieldrop.app.ui.components.TagSuggestionAnchor
import com.arieldrop.app.ui.components.TagSuggestionOverlay
import com.arieldrop.app.ui.components.TransferProgressView
import com.arieldrop.app.ui.components.formatBytes
import com.arieldrop.app.ui.components.isPreviewable
import com.arieldrop.app.ui.components.isVideoFile
import com.arieldrop.app.ui.components.loadCachedThumbnail
import com.arieldrop.app.ui.components.loadLocalDraftMedia
import com.arieldrop.app.ui.components.loadLocalDraftThumbnail
import com.arieldrop.app.ui.components.tagSuggestionArea
import com.arieldrop.app.ui.components.tagSuggestionField
import com.arieldrop.app.ui.components.tagSuggestionScreen
import com.arieldrop.app.ui.components.toRailFiles
import com.arieldrop.app.ui.components.verticalEdgeFade
import com.arieldrop.app.ui.state.ArielIntent
import com.arieldrop.app.ui.state.ArielUiState
import com.arieldrop.app.ui.state.ArielViewModel
import com.arieldrop.app.ui.state.BundleEditUiState
import com.arieldrop.app.ui.theme.ArielButton
import com.arieldrop.app.ui.theme.ArielButtonStyle
import com.arieldrop.app.ui.theme.ArielColors
import com.arieldrop.app.ui.theme.ArielText
import com.arieldrop.app.ui.theme.ArielTextField
import com.arieldrop.app.ui.theme.RoseNotice
import com.arieldrop.app.ui.theme.frostedPanel
import com.arieldrop.app.ui.theme.innerCard

private fun FileDto.toEditRailFile(marked: Boolean) = RailFile(
    key = id,
    name = originalName,
    sizeBytes = size,
    mimeType = mimeType,
    isImage = isImageFile(),
    isVideo = isVideoFile(),
    durationSec = durationSec,
    blockTag = "edit_file_block_$id",
    previewTag = "edit_file_preview_$id",
    actionTag = "edit_file_toggle_$id",
    extensionTag = "edit_file_ext_$id",
    markedForDelete = marked,
    action = if (marked) RailAction.RESTORE else RailAction.REMOVE,
)

/** Stored files first, then the new ones in the order they were picked. */
private fun BundleEditUiState.railFiles(): List<RailFile> {
    val cards = existingFiles.map { it.toEditRailFile(marked = it.id in markedForDeleteIds) } +
        newFiles.toRailFiles("edit_new").map { it.copy(isNew = true, action = RailAction.REMOVE) }
    return if (isSaving) cards.map { it.copy(action = RailAction.NONE) } else cards
}

private fun BundleEditUiState.lightboxImages(): List<EditLightboxImage> =
    existingFiles.filter { it.isPreviewable() }
        .map { EditLightboxImage.Existing(it, markedForDelete = it.id in markedForDeleteIds) } +
        newFiles.filter { it.isPreviewable() }.map { EditLightboxImage.New(it) }

@Composable
fun BundleEditScreen(
    state: ArielUiState,
    onIntent: (ArielIntent) -> Unit,
    loadThumbnail: suspend (String) -> ByteArray?,
    modifier: Modifier = Modifier,
    loadPreview: suspend (FileDto) -> ByteArray? = { null },
) {
    val context = LocalContext.current.applicationContext
    val edit = state.bundleEdit
    val tagAnchor = remember { TagSuggestionAnchor() }
    var showPickerSheet by rememberSaveable { mutableStateOf(false) }
    var previewKey by rememberSaveable { mutableStateOf<String?>(null) }

    LaunchedEffect(edit.isSaving) {
        if (edit.isSaving) showPickerSheet = false
    }
    val images = remember(edit.existingFiles, edit.markedForDeleteIds, edit.newFiles) { edit.lightboxImages() }
    LaunchedEffect(images, previewKey) {
        if (previewKey != null && images.none { it.key == previewKey }) previewKey = null
    }

    // New cards are added behind the last one, where they would stay hidden.
    val railState = rememberLazyListState()
    var shownNewFiles by rememberSaveable { mutableIntStateOf(edit.newFiles.size) }
    LaunchedEffect(edit.newFiles.size) {
        val added = edit.newFiles.size > shownNewFiles
        shownNewFiles = edit.newFiles.size
        if (added) railState.animateScrollToItem(edit.existingFiles.size + edit.newFiles.lastIndex)
    }

    val maxBytes = state.storage?.maxBytes ?: 0L
    // The notice inside the card already explains these failures.
    val explained = state.editExceedsMaxStorage || state.isEditBlockedByBookmarks

    InnerScreen(
        title = "수정하기",
        state = state.copy(errorMessage = if (explained) null else edit.errorMessage),
        onIntent = onIntent,
        modifier = modifier.tagSuggestionScreen(tagAnchor),
        bottomBar = { EditActionBar(state, onIntent) },
        backIntent = ArielIntent.CancelBundleEdit,
        backDescription = "뒤로가기",
    ) { bodyModifier ->
        val scrollState = rememberScrollState()
        Box(bodyModifier.tagSuggestionArea(tagAnchor)) {
            Column(
                modifier = Modifier
                    .fillMaxSize()
                    .verticalEdgeFade(scrollState, fadeBottom = 14.dp)
                    .verticalScroll(scrollState)
                    .padding(start = 16.dp, end = 16.dp, top = 10.dp, bottom = 14.dp),
            ) {
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .innerCard()
                        .padding(16.dp),
                    verticalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    Column(Modifier.testTag("edit_file_list")) {
                        FileMetaRow(
                            count = edit.activeFileCount,
                            totalBytes = edit.finalKnownBytes,
                            countTag = "edit_file_count",
                            totalTag = "edit_file_total_size",
                            removedCount = edit.removedCount,
                            removedTag = "edit_removed_count",
                        ) {
                            if (edit.activeFileCount > 0) {
                                ClearFilesLink(
                                    enabled = !edit.isSaving,
                                    onClick = { onIntent(ArielIntent.ClearEditFiles) },
                                    modifier = Modifier.testTag("edit_clear_button"),
                                )
                            } else if (edit.removedCount > 0) {
                                ClearFilesLink(
                                    enabled = !edit.isSaving,
                                    onClick = { onIntent(ArielIntent.RestoreAllEditFiles) },
                                    text = "전체 되돌리기",
                                    color = ArielColors.GoldDeep,
                                    modifier = Modifier.testTag("edit_restore_all_button"),
                                )
                            }
                        }
                        FileRail(
                            files = edit.railFiles(),
                            loadThumbnail = { card ->
                                if (card.isNew) {
                                    loadLocalDraftThumbnail(context, card.key, isVideo = card.isVideo)
                                } else {
                                    edit.existingFiles.find { it.id == card.key }
                                        ?.let { loadCachedThumbnail(it, loadThumbnail) }
                                }
                            },
                            onPreview = { previewKey = it.key },
                            onAction = {
                                onIntent(
                                    if (it.isNew) {
                                        ArielIntent.RemoveNewEditFile(it.key)
                                    } else {
                                        ArielIntent.ToggleExistingFileDelete(it.key)
                                    },
                                )
                            },
                            listState = railState,
                            modifier = Modifier.testTag("edit_file_rail"),
                        )
                    }
                    LabeledField(
                        label = "제목",
                        count = edit.titleInput.trim().length,
                        max = ArielViewModel.TITLE_MAX_LENGTH,
                        countTag = "edit_title_count",
                    ) {
                        ArielTextField(
                            value = edit.titleInput,
                            onValueChange = { onIntent(ArielIntent.EditTitleChanged(it)) },
                            placeholder = "제목 (비워 두면 첫 파일 이름으로 지정)",
                            enabled = !edit.isSaving,
                            modifier = Modifier.testTag("edit_title_input"),
                        )
                    }
                    LabeledField(
                        label = "메모",
                        count = edit.memoInput.trim().length,
                        max = ArielViewModel.MEMO_MAX_LENGTH,
                        countTag = "edit_memo_count",
                    ) {
                        ArielTextField(
                            value = edit.memoInput,
                            onValueChange = { onIntent(ArielIntent.EditMemoChanged(it)) },
                            placeholder = "메모 (선택)",
                            singleLine = false,
                            enabled = !edit.isSaving,
                            modifier = Modifier
                                .padding(bottom = 4.dp)
                                .testTag("edit_memo_input"),
                        )
                    }
                    EditTagField(edit, tagAnchor, onIntent)
                    if (state.isEditBlockedByBookmarks) {
                        RoseNotice(
                            message = if (state.isEditBookmarkStorageFull) {
                                "북마크된 묶음으로 저장 공간이 가득 차 저장할 수 없습니다"
                            } else {
                                "북마크된 묶음으로 저장 공간이 부족해 저장할 수 없습니다"
                            },
                            trailing = "북마크 ${formatBytes(state.storage?.bookmarkedBytes ?: 0L)} / ${formatBytes(maxBytes)}",
                            modifier = Modifier.testTag("edit_bookmark_banner"),
                        )
                    }
                    if (state.editExceedsMaxStorage) {
                        RoseNotice(
                            message = "단일 묶음 상한을 초과했습니다 (413)",
                            trailing = "${formatBytes(edit.finalKnownBytes)} / ${formatBytes(maxBytes)}",
                            modifier = Modifier.testTag("edit_oversize_banner"),
                        )
                    }
                    ArielButton(
                        text = "파일 선택",
                        onClick = { showPickerSheet = true },
                        enabled = !edit.isSaving,
                        modifier = Modifier
                            .fillMaxWidth()
                            .testTag("edit_pick_button"),
                    )
                }
            }
            val suggestions = remember(state.bundles, edit.tagInput, edit.tags) {
                state.allTagSuggestions(edit.tagInput, excluded = edit.tags)
            }
            TagSuggestionOverlay(tagAnchor, scrollState, suggestions) { onIntent(ArielIntent.PickEditTagSuggestion(it)) }
        }
    }

    if (showPickerSheet && !edit.isSaving) {
        FilePickerSheet(
            onDismiss = { showPickerSheet = false },
            onPickFiles = {
                showPickerSheet = false
                onIntent(ArielIntent.PickFiles)
            },
            onPickMedia = {
                showPickerSheet = false
                onIntent(ArielIntent.PickMedia)
            },
            bottomInset = LocalSafeInsets.current.asPaddingValues().calculateBottomPadding(),
        )
    }

    val initialIndex = images.indexOfFirst { it.key == previewKey }
    if (initialIndex >= 0) {
        BundleEditLightboxDialog(
            images = images,
            initialIndex = initialIndex,
            actionEnabled = !edit.isSaving,
            onToggleDelete = { onIntent(ArielIntent.ToggleExistingFileDelete(it.id)) },
            onRemoveNew = { removed ->
                val removedIndex = images.indexOfFirst { it.key == removed.uriString }
                val remaining = images.filterNot { it.key == removed.uriString }
                previewKey = remaining.getOrNull(removedIndex.coerceAtMost(remaining.lastIndex))?.key
                onIntent(ArielIntent.RemoveNewEditFile(removed.uriString))
            },
            onDismiss = { previewKey = null },
            loadPreview = loadPreview,
            loadThumbnail = loadThumbnail,
            loadDraftThumbnail = { loadLocalDraftThumbnail(context, it.uriString, isVideo = it.isVideoFile()) },
            loadDraftMedia = { loadLocalDraftMedia(context, it.uriString) },
        )
    }
}

/** Tag input with its add button, and the tags of the bundle below it. */
@Composable
private fun EditTagField(edit: BundleEditUiState, tagAnchor: TagSuggestionAnchor, onIntent: (ArielIntent) -> Unit) {
    Column {
        FieldLabel("태그")
        Row(
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            ArielTextField(
                value = edit.tagInput,
                onValueChange = {
                    tagAnchor.isOpen = true
                    onIntent(ArielIntent.EditTagInputChanged(it))
                },
                placeholder = "태그 입력",
                enabled = !edit.isSaving,
                keyboardOptions = KeyboardOptions(imeAction = ImeAction.Done),
                // Without the default action the keyboard stays open for the next tag.
                keyboardActions = KeyboardActions(
                    onDone = {
                        tagAnchor.isOpen = false
                        onIntent(ArielIntent.CommitEditTagInput)
                    },
                ),
                modifier = Modifier
                    .weight(1f)
                    .tagSuggestionField(tagAnchor)
                    .testTag("edit_tag_input"),
            )
            ArielButton(
                text = "추가",
                onClick = { onIntent(ArielIntent.CommitEditTagInput) },
                enabled = !edit.isSaving,
                icon = { ArielIconImage(ArielIcon.PLUS, it, 15.dp) },
                modifier = Modifier.testTag("edit_tag_add_button"),
            )
        }
        if (edit.tags.isNotEmpty()) {
            TagChips(
                tags = edit.tags,
                removeEnabled = !edit.isSaving,
                onRemove = { onIntent(ArielIntent.RemoveEditTag(it)) },
                modifier = Modifier
                    .padding(top = 8.dp)
                    .testTag("edit_tag_list"),
            )
        }
        edit.tagError?.let {
            RoseNotice(
                message = it,
                modifier = Modifier
                    .padding(top = 8.dp)
                    .testTag("edit_tag_error"),
            )
        }
    }
}

/** Save button, running progress, or the automatic deletion notice, right above the dock. */
@Composable
private fun EditActionBar(state: ArielUiState, onIntent: (ArielIntent) -> Unit) {
    val edit = state.bundleEdit
    val bar = Modifier
        .testTag("edit_bottom_action_bar")
        .fillMaxWidth()
        .padding(start = 16.dp, end = 16.dp, top = 6.dp, bottom = 4.dp)
    when {
        edit.isSaving -> Row(
            modifier = bar,
            horizontalArrangement = Arrangement.spacedBy(10.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            TransferProgressView(
                progress = edit.saveProgress ?: TransferProgress("저장", 0L, -1L),
                label = "저장 중",
                modifier = Modifier
                    .weight(1f)
                    .testTag("edit_progress")
                    .frostedPanel()
                    .padding(horizontal = 14.dp, vertical = 10.dp),
            )
            ArielButton(
                text = "취소",
                onClick = { onIntent(ArielIntent.CancelActiveBundleEditSave) },
                style = ArielButtonStyle.DANGER,
                height = 48.dp,
                horizontalPadding = 19.dp,
                modifier = Modifier.testTag("edit_cancel_button"),
            )
        }
        edit.confirmingFifoSave && state.canSaveBundleEdit -> {
            val shape = RoundedCornerShape(12.dp)
            Column(
                modifier = bar
                    .testTag("edit_fifo_confirm")
                    .background(ArielColors.NoteSurface, shape)
                    .border(1.dp, ArielColors.GoldLine.copy(alpha = 0.42f), shape)
                    .padding(horizontal = 14.dp, vertical = 12.dp),
                verticalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                ArielText(
                    text = "용량 상한을 넘어 오래된 묶음이 자동 삭제됩니다.",
                    size = 12.5f,
                    weight = FontWeight.SemiBold,
                    color = ArielColors.GoldDeep,
                    lineHeight = 18.75f,
                )
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    ArielButton(
                        text = "취소",
                        onClick = { onIntent(ArielIntent.CancelFifoBundleEdit) },
                        modifier = Modifier
                            .weight(1f)
                            .testTag("edit_fifo_cancel_button"),
                    )
                    ArielButton(
                        text = "확인 후 저장",
                        onClick = { onIntent(ArielIntent.ConfirmFifoBundleEdit) },
                        style = ArielButtonStyle.ROYAL,
                        modifier = Modifier
                            .weight(1f)
                            .testTag("edit_fifo_confirm_button"),
                    )
                }
            }
        }
        else -> Column(bar) {
            ArielButton(
                text = "저장",
                onClick = { onIntent(ArielIntent.RequestSaveBundleEdit) },
                style = ArielButtonStyle.ROYAL,
                enabled = state.canSaveBundleEdit,
                height = 48.dp,
                icon = { ArielIconImage(ArielIcon.CHECK, it, 17.dp) },
                modifier = Modifier
                    .fillMaxWidth()
                    .testTag("edit_submit_button"),
            )
        }
    }
}
