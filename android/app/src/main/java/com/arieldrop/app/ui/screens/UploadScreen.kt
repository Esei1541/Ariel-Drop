package com.arieldrop.app.ui.screens

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.asPaddingValues
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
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
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import com.arieldrop.app.core.model.DeviceStatus
import com.arieldrop.app.core.model.FileDto
import com.arieldrop.app.core.model.TransferProgress
import com.arieldrop.app.ui.components.ArielIcon
import com.arieldrop.app.ui.components.ArielIconImage
import com.arieldrop.app.ui.components.ClearFilesLink
import com.arieldrop.app.ui.components.DashedBox
import com.arieldrop.app.ui.components.DashedLoadingBox
import com.arieldrop.app.ui.components.EvictionDialog
import com.arieldrop.app.ui.components.FileMetaRow
import com.arieldrop.app.ui.components.FilePickerSheet
import com.arieldrop.app.ui.components.FileRail
import com.arieldrop.app.ui.components.RailAction
import com.arieldrop.app.ui.components.TagChips
import com.arieldrop.app.ui.components.TagSuggestionAnchor
import com.arieldrop.app.ui.components.TagSuggestionOverlay
import com.arieldrop.app.ui.components.TransferProgressView
import com.arieldrop.app.ui.components.PickedLightboxDialog
import com.arieldrop.app.ui.components.formatBytes
import com.arieldrop.app.ui.components.isPreviewable
import com.arieldrop.app.ui.components.isVideoFile
import com.arieldrop.app.ui.components.loadLocalDraftMedia
import com.arieldrop.app.ui.components.loadLocalDraftThumbnail
import com.arieldrop.app.ui.components.loadPickedThumbnail
import com.arieldrop.app.ui.components.tagSuggestionArea
import com.arieldrop.app.ui.components.tagSuggestionField
import com.arieldrop.app.ui.components.tagSuggestionScreen
import com.arieldrop.app.ui.components.toRailFiles
import com.arieldrop.app.ui.components.totalBytesOrNull
import com.arieldrop.app.ui.components.verticalEdgeFade
import com.arieldrop.app.ui.state.ArielIntent
import com.arieldrop.app.ui.state.ArielUiState
import com.arieldrop.app.ui.state.ArielViewModel
import com.arieldrop.app.ui.state.PickedItem
import com.arieldrop.app.ui.state.SNS_KEY_PREFIX
import com.arieldrop.app.ui.state.pickedItems
import com.arieldrop.app.ui.theme.ArielButton
import com.arieldrop.app.ui.theme.ArielButtonStyle
import com.arieldrop.app.ui.theme.ArielColors
import com.arieldrop.app.ui.theme.ArielText
import com.arieldrop.app.ui.theme.ArielTextField
import com.arieldrop.app.ui.theme.RoseNotice
import com.arieldrop.app.ui.theme.frostedPanel
import com.arieldrop.app.ui.theme.innerCard

@Composable
fun UploadScreen(
    state: ArielUiState,
    onIntent: (ArielIntent) -> Unit,
    modifier: Modifier = Modifier,
    loadSnsThumbnail: suspend (String) -> ByteArray? = { null },
    loadSnsPreview: suspend (FileDto) -> ByteArray? = { null },
) {
    val context = LocalContext.current.applicationContext
    val tagAnchor = remember { TagSuggestionAnchor() }
    var showPickerSheet by rememberSaveable { mutableStateOf(false) }
    var previewUri by rememberSaveable { mutableStateOf<String?>(null) }

    val isExtracting = state.uploadSns.isExtracting
    LaunchedEffect(state.isUploading, isExtracting) {
        if (state.isUploading || isExtracting) showPickerSheet = false
    }
    val items = remember(state.uploadFiles, state.uploadSns) { pickedItems(state.uploadFiles, state.uploadSns) }
    val previewableFiles = remember(items) { items.filter { it.isPreviewable() } }
    LaunchedEffect(previewableFiles, previewUri) {
        if (previewUri != null && previewableFiles.none { it.key == previewUri }) {
            previewUri = null
        }
    }

    val knownTotalBytes = state.selectedUploadBytes
    val maxBytes = state.uploadStorage?.maxBytes ?: 0L
    val exceedsMax = state.uploadExceedsMaxStorage

    InnerScreen(
        title = "업로드",
        // The notice inside the card already explains this failure.
        state = if (exceedsMax || state.isBlockedByBookmarks) state.copy(errorMessage = null) else state,
        onIntent = onIntent,
        modifier = modifier.tagSuggestionScreen(tagAnchor),
        besideTitle = { StorageBesideTitle(state, onIntent) },
        bottomBar = { UploadActionBar(state, onIntent) },
    ) { bodyModifier ->
        val scrollState = rememberScrollState()
        Box(bodyModifier.tagSuggestionArea(tagAnchor)) {
            Column(
                modifier = Modifier
                    .fillMaxSize()
                    .verticalEdgeFade(scrollState, fadeBottom = 14.dp)
                    .verticalScroll(scrollState)
                    .padding(start = 16.dp, end = 16.dp, top = 10.dp, bottom = 14.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                if (state.deviceStatus != DeviceStatus.APPROVED) {
                    UnapprovedCard(onIntent, buttonTag = "upload_go_connection_button")
                }
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .innerCard()
                        .padding(16.dp),
                    verticalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    if (items.isEmpty()) {
                        if (!isExtracting) {
                            DashedBox(
                                icon = ArielIcon.FILE_IMAGE,
                                text = "선택한 파일이 여기에 표시됩니다",
                                onClick = { showPickerSheet = true },
                                modifier = Modifier.testTag("upload_empty_file_placeholder"),
                            )
                        }
                    } else {
                        Column(Modifier.testTag("upload_file_list")) {
                            FileMetaRow(
                                count = state.uploadFileCount,
                                totalBytes = state.uploadFiles.totalBytesOrNull()?.plus(state.uploadSns.totalBytes),
                                countTag = "upload_file_count",
                                totalTag = "upload_file_total_size",
                            ) {
                                ClearFilesLink(
                                    enabled = !state.isUploading,
                                    onClick = { onIntent(ArielIntent.ClearUploadFiles) },
                                    modifier = Modifier.testTag("upload_clear_button"),
                                )
                            }
                            FileRail(
                                files = remember(items) { items.toRailFiles("upload") },
                                loadThumbnail = { loadPickedThumbnail(context, it, items, loadSnsThumbnail) },
                                onPreview = { previewUri = it.key },
                                action = if (state.isUploading) RailAction.NONE else RailAction.REMOVE,
                                onAction = { card ->
                                    onIntent(
                                        if (card.key.startsWith(SNS_KEY_PREFIX)) {
                                            ArielIntent.RemoveSnsFile(card.key)
                                        } else {
                                            ArielIntent.RemoveFile(card.key)
                                        },
                                    )
                                },
                                modifier = Modifier.testTag("upload_file_rail"),
                            )
                        }
                    }
                    if (isExtracting) {
                        DashedLoadingBox(
                            text = SNS_LOADING_TEXT,
                            modifier = Modifier.testTag("upload_sns_loading"),
                            cancelTag = "upload_sns_cancel_button",
                            onCancel = { onIntent(ArielIntent.CancelSnsExtract) },
                        )
                    }
                    state.uploadSns.errorMessage?.let { RoseNotice(it, Modifier.testTag("upload_sns_error")) }
                    LabeledField(
                        label = "제목",
                        count = state.titleInput.trim().length,
                        max = ArielViewModel.TITLE_MAX_LENGTH,
                        countTag = "upload_title_count",
                    ) {
                        ArielTextField(
                            value = state.titleInput,
                            onValueChange = { onIntent(ArielIntent.TitleChanged(it)) },
                            placeholder = "제목 (비워 두면 첫 파일 이름으로 지정)",
                            enabled = !state.isUploading,
                            modifier = Modifier.testTag("upload_title_input"),
                        )
                    }
                    LabeledField(
                        label = "메모",
                        count = state.memoInput.trim().length,
                        max = ArielViewModel.MEMO_MAX_LENGTH,
                        countTag = "upload_memo_count",
                    ) {
                        ArielTextField(
                            value = state.memoInput,
                            onValueChange = { onIntent(ArielIntent.MemoChanged(it)) },
                            placeholder = "메모 (선택)",
                            singleLine = false,
                            enabled = !state.isUploading,
                            modifier = Modifier
                                .padding(bottom = 4.dp)
                                .testTag("upload_memo_input"),
                        )
                    }
                    TagField(state, tagAnchor, onIntent)
                    if (state.isBlockedByBookmarks) {
                        RoseNotice(
                            message = if (state.isBookmarkStorageFull) {
                                "북마크된 묶음으로 저장 공간이 가득 차 업로드할 수 없습니다"
                            } else {
                                "북마크된 묶음으로 저장 공간이 부족해 업로드할 수 없습니다"
                            },
                            trailing = "북마크 ${formatBytes(state.uploadStorage?.bookmarkedBytes ?: 0L)} / ${formatBytes(maxBytes)}",
                            modifier = Modifier.testTag("upload_bookmark_banner"),
                        )
                    }
                    if (exceedsMax) {
                        RoseNotice(
                            message = "단일 묶음 상한을 초과했습니다 (413)",
                            trailing = "${formatBytes(knownTotalBytes)} / ${formatBytes(maxBytes)}",
                            modifier = Modifier.testTag("upload_oversize_banner"),
                        )
                    }
                    ArielButton(
                        text = "파일 선택",
                        onClick = { showPickerSheet = true },
                        enabled = !state.isUploading && !isExtracting,
                        modifier = Modifier
                            .fillMaxWidth()
                            .testTag("upload_pick_button"),
                    )
                }
            }
            val suggestions = remember(state.bundles, state.uploadTagInput, state.uploadTags) {
                state.allTagSuggestions(state.uploadTagInput, excluded = state.uploadTags)
            }
            TagSuggestionOverlay(tagAnchor, scrollState, suggestions) { onIntent(ArielIntent.PickUploadTagSuggestion(it)) }
        }
    }

    if (showPickerSheet && !state.isUploading) {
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

    state.uploadEviction?.takeIf { !state.isUploading && !state.isBlockedByBookmarks }?.let {
        EvictionDialog(
            action = "업로드",
            eviction = it,
            onConfirm = { onIntent(ArielIntent.ConfirmUploadEviction) },
            onDismiss = { onIntent(ArielIntent.CancelUploadEviction) },
            tag = "upload_eviction",
        )
    }

    val initialIndex = previewableFiles.indexOfFirst { it.key == previewUri }
    if (initialIndex >= 0) {
        PickedLightboxDialog(
            items = previewableFiles,
            initialIndex = initialIndex,
            removeEnabled = !state.isUploading,
            onRemove = { removed ->
                val removedIndex = previewableFiles.indexOfFirst { it.key == removed.key }
                val remaining = previewableFiles.filterNot { it.key == removed.key }
                previewUri = remaining.getOrNull(removedIndex.coerceAtMost(remaining.lastIndex))?.key
                onIntent(
                    when (removed) {
                        is PickedItem.Local -> ArielIntent.RemoveFile(removed.draft.uriString)
                        is PickedItem.Sns -> ArielIntent.RemoveSnsFile(removed.key)
                    },
                )
            },
            onDismiss = { previewUri = null },
            loadThumbnail = { loadLocalDraftThumbnail(context, it.uriString, isVideo = it.isVideoFile()) },
            loadMedia = { loadLocalDraftMedia(context, it.uriString) },
            loadSnsPreview = loadSnsPreview,
            loadSnsThumbnail = loadSnsThumbnail,
        )
    }
}

internal const val SNS_LOADING_TEXT = "SNS 미디어를 불러오는 중이에요..."

@Composable
internal fun FieldLabel(text: String) {
    ArielText(
        text = text,
        size = 12f,
        weight = FontWeight.SemiBold,
        color = ArielColors.InkSub,
        modifier = Modifier.padding(start = 2.dp, bottom = 6.dp),
    )
}

/** Tag input with its add button, and the added tags below it. */
@Composable
private fun TagField(state: ArielUiState, tagAnchor: TagSuggestionAnchor, onIntent: (ArielIntent) -> Unit) {
    Column {
        FieldLabel("태그")
        Row(
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            ArielTextField(
                value = state.uploadTagInput,
                onValueChange = {
                    tagAnchor.isOpen = true
                    onIntent(ArielIntent.UploadTagInputChanged(it))
                },
                placeholder = "태그 입력",
                enabled = !state.isUploading,
                keyboardOptions = KeyboardOptions(imeAction = ImeAction.Done),
                // Without the default action the keyboard stays open for the next tag.
                keyboardActions = KeyboardActions(
                    onDone = {
                        tagAnchor.isOpen = false
                        onIntent(ArielIntent.AddUploadTag)
                    },
                ),
                modifier = Modifier
                    .weight(1f)
                    .tagSuggestionField(tagAnchor)
                    .testTag("upload_tag_input"),
            )
            ArielButton(
                text = "추가",
                onClick = { onIntent(ArielIntent.AddUploadTag) },
                enabled = !state.isUploading,
                icon = { ArielIconImage(ArielIcon.PLUS, it, 15.dp) },
                modifier = Modifier.testTag("upload_tag_add_button"),
            )
        }
        if (state.uploadTags.isNotEmpty()) {
            TagChips(
                tags = state.uploadTags,
                removeEnabled = !state.isUploading,
                onRemove = { onIntent(ArielIntent.RemoveUploadTag(it)) },
                modifier = Modifier
                    .padding(top = 8.dp)
                    .testTag("upload_tag_list"),
            )
        }
        state.uploadTagError?.let {
            RoseNotice(
                message = it,
                modifier = Modifier
                    .padding(top = 8.dp)
                    .testTag("upload_tag_error"),
            )
        }
    }
}

@Composable
internal fun LabeledField(
    label: String,
    count: Int,
    max: Int,
    countTag: String,
    field: @Composable () -> Unit,
) = NotedField(label, note = "$count / $max", noteTag = countTag, field = field)

/** Field between its label and a line of small print. */
@Composable
internal fun NotedField(
    label: String,
    note: String,
    noteTag: String,
    modifier: Modifier = Modifier,
    isError: Boolean = false,
    field: @Composable () -> Unit,
) {
    Column(modifier) {
        FieldLabel(label)
        field()
        ArielText(
            text = note,
            size = 11.5f,
            weight = if (isError) FontWeight.Bold else FontWeight.Normal,
            color = if (isError) ArielColors.Rose else ArielColors.InkMuted,
            align = TextAlign.End,
            tabular = true,
            modifier = Modifier
                .padding(top = 4.dp)
                .fillMaxWidth()
                .testTag(noteTag),
        )
    }
}

/** Upload button or running progress, right above the dock. */
@Composable
private fun UploadActionBar(state: ArielUiState, onIntent: (ArielIntent) -> Unit) {
    val bar = Modifier
        .testTag("upload_bottom_action_bar")
        .fillMaxWidth()
        .padding(start = 16.dp, end = 16.dp, top = 6.dp, bottom = 4.dp)
    if (state.isUploading) {
        Row(
            modifier = bar,
            horizontalArrangement = Arrangement.spacedBy(10.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            TransferProgressView(
                progress = state.uploadProgress ?: TransferProgress("업로드", 0L, -1L),
                label = "업로드 중",
                modifier = Modifier
                    .weight(1f)
                    .testTag("upload_progress")
                    .frostedPanel()
                    .padding(horizontal = 14.dp, vertical = 10.dp),
            )
            ArielButton(
                text = "취소",
                onClick = { onIntent(ArielIntent.CancelUpload) },
                style = ArielButtonStyle.DANGER,
                height = 48.dp,
                horizontalPadding = 19.dp,
                modifier = Modifier.testTag("upload_cancel_button"),
            )
        }
    } else {
        Column(bar) {
            ArielButton(
                text = "업로드",
                onClick = { onIntent(ArielIntent.SubmitUpload) },
                style = ArielButtonStyle.ROYAL,
                enabled = state.uploadFileCount > 0 && !state.isBlockedByBookmarks && !state.uploadSns.isExtracting,
                height = 48.dp,
                icon = { ArielIconImage(ArielIcon.UPLOAD, it, 17.dp) },
                modifier = Modifier
                    .fillMaxWidth()
                    .testTag("upload_submit_button"),
            )
        }
    }
}
