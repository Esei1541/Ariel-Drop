package com.arieldrop.app.ui.screens

import android.provider.Settings
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.BottomSheetDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.TextFieldColors
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.disabled
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.PlatformTextStyle
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.arieldrop.app.core.model.DeviceStatus
import com.arieldrop.app.core.model.TransferProgress
import com.arieldrop.app.core.model.UploadFileDraft
import com.arieldrop.app.ui.components.ArielCloseIcon
import com.arieldrop.app.ui.components.ArielFileKindIcon
import com.arieldrop.app.ui.components.UploadDraftLightboxDialog
import com.arieldrop.app.ui.components.dynamicHorizontalEdgeFade
import com.arieldrop.app.ui.components.formatBytes
import com.arieldrop.app.ui.components.loadLocalDraftMedia
import com.arieldrop.app.ui.components.loadLocalDraftThumbnail
import com.arieldrop.app.ui.state.ArielIntent
import com.arieldrop.app.ui.state.ArielUiState
import com.arieldrop.app.ui.state.ArielViewModel
import com.arieldrop.app.ui.state.ScreenRoute
import com.arieldrop.app.ui.theme.ArielBrushes
import com.arieldrop.app.ui.theme.ArielButton
import com.arieldrop.app.ui.theme.ArielButtonStyle
import com.arieldrop.app.ui.theme.ArielColors
import com.arieldrop.app.ui.theme.frostedPanel
import java.util.Locale

private val UploadPhotoOverlayScrim = Brush.verticalGradient(
    0f to Color.Transparent,
    0.35f to Color(0x881B1319),
    1f to Color(0xE21B1319),
)

private val UploadFrostedFileCardBrush = Brush.linearGradient(
    0f to Color(0xEBFFFEFA),
    1f to Color(0xDFFBF5E8),
    start = Offset.Zero,
    end = Offset.Infinite,
)

private val RASTER_IMAGE_EXTENSIONS = setOf(
    "jpg", "jpeg", "png", "webp", "gif", "bmp", "heic", "heif", "avif",
)

internal fun UploadFileDraft.isPreviewableImage(): Boolean {
    val mime = mimeType.substringBefore(';').trim().lowercase(Locale.ROOT)
    if (mime == "image/svg+xml") return false
    if (mime.startsWith("image/")) return true
    if (mime == "application/octet-stream" || mime.isEmpty()) {
        val ext = displayName.substringAfterLast('.', "").lowercase(Locale.ROOT)
        return ext in RASTER_IMAGE_EXTENSIONS
    }
    return false
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun UploadScreen(
    state: ArielUiState,
    onIntent: (ArielIntent) -> Unit,
    modifier: Modifier = Modifier,
) {
    val context = LocalContext.current.applicationContext
    var showPickerSheet by rememberSaveable { mutableStateOf(false) }
    var previewUri by rememberSaveable { mutableStateOf<String?>(null) }

    val resolveThumbnail: suspend (UploadFileDraft) -> ImageBitmap? = remember(context) {
        { draft -> loadLocalDraftThumbnail(context, draft.uriString) }
    }
    val resolveMedia: suspend (UploadFileDraft) -> com.arieldrop.app.ui.components.LightboxMedia? = remember(context) {
        { draft -> loadLocalDraftMedia(context, draft.uriString) }
    }

    LaunchedEffect(state.isUploading) {
        if (state.isUploading) {
            showPickerSheet = false
        }
    }

    val previewableImages = remember(state.uploadFiles) {
        state.uploadFiles.filter { it.isPreviewableImage() }
    }
    LaunchedEffect(previewableImages, previewUri) {
        if (previewUri != null && previewableImages.none { it.uriString == previewUri }) {
            previewUri = null
        }
    }

    InnerScreen(title = "업로드", state = state, onIntent = onIntent, modifier = modifier) { bodyModifier ->
        Column(modifier = bodyModifier) {
            Column(
                modifier = Modifier
                    .weight(1f)
                    .fillMaxWidth()
                    .verticalScroll(rememberScrollState())
                    .padding(horizontal = 16.dp, vertical = 8.dp),
            ) {
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .frostedPanel()
                        .padding(14.dp),
                ) {
                    if (state.deviceStatus != DeviceStatus.APPROVED) {
                        MessageBanner(
                            message = "기기 승인이 필요합니다",
                            isError = state.deviceStatus == DeviceStatus.REVOKED,
                            modifier = Modifier.padding(bottom = 10.dp),
                        )
                        ArielButton(
                            text = "연결 화면으로 이동",
                            onClick = { onIntent(ArielIntent.Navigate(ScreenRoute.CONNECTION)) },
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(bottom = 12.dp)
                                .testTag("upload_go_connection_button"),
                        )
                    }

                    // 1) File list section (Plan B: empty dashed placeholder when 0, horizontal 136dp cards when >= 1)
                    if (state.uploadFiles.isEmpty()) {
                        EmptyUploadFilePlaceholder(
                            enabled = !state.isUploading,
                            onClick = { showPickerSheet = true },
                        )
                    } else {
                        val hasUnknownSize = state.uploadFiles.any { it.sizeBytes < 0L }
                        val knownTotalBytes = state.uploadFiles.filter { it.sizeBytes >= 0L }.sumOf { it.sizeBytes }
                        Column(
                            modifier = Modifier
                                .testTag("upload_file_list")
                                .fillMaxWidth(),
                        ) {
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .padding(start = 2.dp, end = 2.dp, bottom = 8.dp),
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Row(
                                    modifier = Modifier.weight(1f),
                                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    Text(
                                        text = "${state.uploadFiles.size}개",
                                        color = ArielColors.TextSecondary,
                                        fontSize = 12.sp,
                                        fontWeight = FontWeight.SemiBold,
                                        modifier = Modifier.testTag("upload_file_count"),
                                    )
                                    if (!hasUnknownSize) {
                                        Text(
                                            text = formatBytes(knownTotalBytes),
                                            color = ArielColors.TextSecondary,
                                            fontSize = 12.sp,
                                            fontWeight = FontWeight.SemiBold,
                                            modifier = Modifier.testTag("upload_file_total_size"),
                                        )
                                    }
                                }
                                Box(
                                    modifier = Modifier
                                        .testTag("upload_clear_button")
                                        .defaultMinSize(minHeight = 36.dp)
                                        .clip(RoundedCornerShape(999.dp))
                                        .clickable(
                                            enabled = !state.isUploading,
                                            role = Role.Button,
                                            onClick = { onIntent(ArielIntent.ClearUploadFiles) },
                                        )
                                        .padding(horizontal = 10.dp),
                                    contentAlignment = Alignment.Center,
                                ) {
                                    Text(
                                        text = "전체 비우기",
                                        color = if (!state.isUploading) ArielColors.RoseDeep else ArielColors.TextMuted,
                                        fontSize = 12.sp,
                                        fontWeight = FontWeight.SemiBold,
                                    )
                                }
                            }
                            val railState = rememberLazyListState()
                            LazyRow(
                                state = railState,
                                modifier = Modifier
                                    .testTag("upload_file_rail")
                                    .fillMaxWidth()
                                    .dynamicHorizontalEdgeFade(railState),
                                horizontalArrangement = Arrangement.spacedBy(10.dp),
                            ) {
                                itemsIndexed(
                                    items = state.uploadFiles,
                                    key = { _, draft -> draft.uriString },
                                ) { index, draft ->
                                    UploadDraftFileBlock(
                                        index = index,
                                        draft = draft,
                                        enabled = !state.isUploading,
                                        onPreview = if (draft.isPreviewableImage()) {
                                            { previewUri = draft.uriString }
                                        } else {
                                            null
                                        },
                                        onRemove = { onIntent(ArielIntent.RemoveFile(draft.uriString)) },
                                        loadThumbnail = resolveThumbnail,
                                    )
                                }
                            }
                        }
                    }

                    // 2) Title input
                    Spacer(Modifier.height(12.dp))
                    OutlinedTextField(
                        value = state.titleInput,
                        onValueChange = { onIntent(ArielIntent.TitleChanged(it)) },
                        label = { Text("제목") },
                        singleLine = true,
                        enabled = !state.isUploading,
                        shape = RoundedCornerShape(14.dp),
                        colors = arielTextFieldColors(),
                        modifier = Modifier
                            .fillMaxWidth()
                            .testTag("upload_title_input"),
                    )
                    CharacterCount(
                        count = state.titleInput.trim().length,
                        max = ArielViewModel.TITLE_MAX_LENGTH,
                        tag = "upload_title_count",
                    )

                    // 3) Memo input
                    OutlinedTextField(
                        value = state.memoInput,
                        onValueChange = { onIntent(ArielIntent.MemoChanged(it)) },
                        label = { Text("메모") },
                        minLines = 3,
                        maxLines = 7,
                        enabled = !state.isUploading,
                        shape = RoundedCornerShape(14.dp),
                        colors = arielTextFieldColors(),
                        modifier = Modifier
                            .fillMaxWidth()
                            .testTag("upload_memo_input"),
                    )
                    CharacterCount(
                        count = state.memoInput.trim().length,
                        max = ArielViewModel.MEMO_MAX_LENGTH,
                        tag = "upload_memo_count",
                    )

                    // 4) File pick button at bottom of card
                    Spacer(Modifier.height(4.dp))
                    ArielButton(
                        text = "파일 선택",
                        onClick = { showPickerSheet = true },
                        enabled = !state.isUploading,
                        modifier = Modifier
                            .fillMaxWidth()
                            .testTag("upload_pick_button"),
                    )

                    val knownTotalBytes = state.uploadFiles.filter { it.sizeBytes >= 0L }.sumOf { it.sizeBytes }
                    val storage = state.storage
                    val exceedsMax = storage != null && storage.maxBytes > 0L && knownTotalBytes > storage.maxBytes

                    if (state.emptyUploadWarning && state.uploadFiles.isEmpty()) {
                        Spacer(Modifier.height(8.dp))
                        Text(
                            text = "파일을 먼저 선택해 주세요.",
                            color = ArielColors.RoseDeep,
                            fontSize = 12.sp,
                            fontWeight = FontWeight.SemiBold,
                            modifier = Modifier.testTag("upload_empty_warning"),
                        )
                    }

                    if (exceedsMax) {
                        Spacer(Modifier.height(8.dp))
                        val shape = RoundedCornerShape(12.dp)
                        Row(
                            modifier = Modifier
                                .testTag("upload_oversize_banner")
                                .fillMaxWidth()
                                .clip(shape)
                                .background(ArielColors.RoseSoft)
                                .border(1.dp, ArielColors.Rose.copy(alpha = 0.4f), shape)
                                .padding(horizontal = 12.dp, vertical = 10.dp),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Text(
                                text = "단일 묶음 상한을 초과했습니다 (413)",
                                color = ArielColors.RoseDeep,
                                fontSize = 12.sp,
                                fontWeight = FontWeight.SemiBold,
                                modifier = Modifier.weight(1f),
                            )
                            Spacer(Modifier.width(8.dp))
                            Text(
                                text = "${formatBytes(knownTotalBytes)} / ${formatBytes(storage.maxBytes)}",
                                color = ArielColors.RoseDeep,
                                fontSize = 12.sp,
                                fontWeight = FontWeight.SemiBold,
                            )
                        }
                    }

                    state.uploadProgress?.let {
                        Spacer(Modifier.height(10.dp))
                        TransferProgressView(progress = it, modifier = Modifier.testTag("upload_progress"))
                    }
                }
            }

            // Pinned bottom upload action bar (outside card, directly above ArielPortraitDock)
            Column(
                modifier = Modifier
                    .testTag("upload_bottom_action_bar")
                    .fillMaxWidth()
                    .padding(start = 16.dp, end = 16.dp, top = 4.dp, bottom = 10.dp),
            ) {
                if (state.confirmingFifoUpload && !state.isUploading) {
                    val shape = RoundedCornerShape(14.dp)
                    Column(
                        modifier = Modifier
                            .testTag("upload_fifo_confirm")
                            .fillMaxWidth()
                            .clip(shape)
                            .background(ArielColors.PearlEnd)
                            .border(1.dp, ArielColors.PearlBorder, shape)
                            .padding(12.dp),
                    ) {
                        Text(
                            text = "용량 상한을 넘어 오래된 묶음이 자동 삭제됩니다.",
                            color = ArielColors.RoyalEnd,
                            fontSize = 12.sp,
                            fontWeight = FontWeight.SemiBold,
                        )
                        Spacer(Modifier.height(10.dp))
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            ArielButton(
                                text = "취소",
                                onClick = { onIntent(ArielIntent.CancelFifoUpload) },
                                modifier = Modifier
                                    .weight(1f)
                                    .testTag("upload_fifo_cancel_button"),
                            )
                            ArielButton(
                                text = "확인 후 업로드",
                                onClick = { onIntent(ArielIntent.ConfirmFifoUpload) },
                                style = ArielButtonStyle.ROYAL,
                                modifier = Modifier
                                    .weight(1f)
                                    .testTag("upload_fifo_confirm_button"),
                            )
                        }
                    }
                } else if (state.isUploading) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        ArielButton(
                            text = "업로드 중",
                            onClick = {},
                            style = ArielButtonStyle.ROYAL,
                            enabled = false,
                            modifier = Modifier
                                .weight(1f)
                                .testTag("upload_submit_button"),
                        )
                        ArielButton(
                            text = "취소",
                            onClick = { onIntent(ArielIntent.CancelUpload) },
                            style = ArielButtonStyle.ROSE,
                            modifier = Modifier.testTag("upload_cancel_button"),
                        )
                    }
                } else {
                    ArielButton(
                        text = "업로드",
                        onClick = { onIntent(ArielIntent.SubmitUpload) },
                        style = ArielButtonStyle.ROYAL,
                        modifier = Modifier
                            .fillMaxWidth()
                            .testTag("upload_submit_button"),
                    )
                }
            }
        }
    }

    if (showPickerSheet && !state.isUploading) {
        UploadPickerBottomSheet(
            onDismiss = { showPickerSheet = false },
            onPickFiles = {
                showPickerSheet = false
                onIntent(ArielIntent.PickFiles)
            },
            onPickMedia = {
                showPickerSheet = false
                onIntent(ArielIntent.PickMedia)
            },
        )
    }

    val activePreviewUri = previewUri
    if (activePreviewUri != null && previewableImages.isNotEmpty()) {
        val initialIndex = previewableImages.indexOfFirst { it.uriString == activePreviewUri }
        if (initialIndex >= 0) {
            UploadDraftLightboxDialog(
                drafts = previewableImages,
                initialIndex = initialIndex,
                removeEnabled = !state.isUploading,
                onRemove = { removed ->
                    val remaining = previewableImages.filterNot { it.uriString == removed.uriString }
                    val removedIndex = previewableImages.indexOfFirst { it.uriString == removed.uriString }
                    previewUri = if (remaining.isEmpty()) {
                        null
                    } else {
                        remaining[removedIndex.coerceAtMost(remaining.lastIndex)].uriString
                    }
                    onIntent(ArielIntent.RemoveFile(removed.uriString))
                },
                onDismiss = { previewUri = null },
                loadThumbnail = resolveThumbnail,
                loadMedia = resolveMedia,
            )
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun UploadPickerBottomSheet(
    onDismiss: () -> Unit,
    onPickFiles: () -> Unit,
    onPickMedia: () -> Unit,
) {
    ModalBottomSheet(
        onDismissRequest = onDismiss,
        containerColor = Color(0xFFFFFEFB),
        dragHandle = {
            BottomSheetDefaults.DragHandle(color = ArielColors.CardBorder)
        },
    ) {
        Column(
            modifier = Modifier
                .testTag("upload_picker_sheet")
                .fillMaxWidth()
                .padding(start = 20.dp, end = 20.dp, top = 4.dp, bottom = 28.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            Text(
                text = "어떤 파일을 올릴래요?",
                color = ArielColors.TextPrimary,
                fontSize = 16.sp,
                fontWeight = FontWeight.Bold,
                textAlign = TextAlign.Center,
                modifier = Modifier.testTag("upload_sheet_title"),
            )
            Spacer(Modifier.height(16.dp))
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                UploadSheetMenuTile(
                    title = "파일",
                    caption = "FILES",
                    royal = true,
                    mimeIcon = "application/octet-stream",
                    onClick = onPickFiles,
                    modifier = Modifier
                        .weight(1f)
                        .testTag("upload_sheet_file_card"),
                )
                UploadSheetMenuTile(
                    title = "사진",
                    caption = "PHOTOS",
                    royal = false,
                    mimeIcon = "image/*",
                    onClick = onPickMedia,
                    modifier = Modifier
                        .weight(1f)
                        .testTag("upload_sheet_photo_card"),
                )
            }
        }
    }
}

@Composable
internal fun EmptyUploadFilePlaceholder(
    enabled: Boolean,
    onClick: () -> Unit,
    tagPrefix: String = "upload",
) {
    val shape = RoundedCornerShape(16.dp)
    val dashColor = Color(0x94CEA24E)
    Box(
        modifier = Modifier
            .testTag("${tagPrefix}_empty_file_placeholder")
            .fillMaxWidth()
            .height(136.dp)
            .clip(shape)
            .background(Color(0xCCFFFDF8))
            .drawBehind {
                val strokePx = 1.2.dp.toPx()
                val radiusPx = 16.dp.toPx()
                val inset = strokePx / 2f
                drawRoundRect(
                    color = dashColor,
                    topLeft = Offset(inset, inset),
                    size = Size(size.width - strokePx, size.height - strokePx),
                    cornerRadius = CornerRadius(radiusPx, radiusPx),
                    style = Stroke(
                        width = strokePx,
                        pathEffect = PathEffect.dashPathEffect(floatArrayOf(6.dp.toPx(), 4.dp.toPx()), 0f),
                    ),
                )
            }
            .alpha(if (enabled) 1f else 0.55f)
            .clickable(enabled = enabled, role = Role.Button, onClick = onClick)
            .padding(horizontal = 16.dp),
        contentAlignment = Alignment.Center,
    ) {
        Column(
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Box(
                modifier = Modifier
                    .size(40.dp)
                    .clip(RoundedCornerShape(12.dp))
                    .background(Color.White)
                    .border(1.dp, ArielColors.CardBorder, RoundedCornerShape(12.dp)),
                contentAlignment = Alignment.Center,
            ) {
                ArielFileKindIcon(
                    mimeType = "image/*",
                    color = ArielColors.RoyalEnd,
                )
            }
            Text(
                text = "선택한 파일이 여기에 표시됩니다",
                color = ArielColors.TextSecondary,
                fontSize = 12.sp,
                fontWeight = FontWeight.SemiBold,
                textAlign = TextAlign.Center,
            )
        }
    }
}

@Composable
internal fun UploadDraftFileBlock(
    index: Int,
    draft: UploadFileDraft,
    enabled: Boolean,
    onPreview: (() -> Unit)?,
    onRemove: (() -> Unit)?,
    loadThumbnail: suspend (UploadFileDraft) -> ImageBitmap?,
    tagPrefix: String = "upload",
) {
    val isImage = draft.isPreviewableImage()
    val bitmap by produceState<ImageBitmap?>(initialValue = null, draft.uriString, isImage) {
        value = null
        if (!isImage) return@produceState
        value = runCatching { loadThumbnail(draft) }.getOrNull()
    }

    val shape = RoundedCornerShape(16.dp)
    val previewModifier = if (onPreview != null) {
        Modifier
            .testTag("${tagPrefix}_file_preview_$index")
            .clickable(role = Role.Button, onClick = onPreview)
    } else {
        Modifier
    }

    val thumb = bitmap
    Box(
        modifier = Modifier
            .testTag("${tagPrefix}_file_block_$index")
            .size(136.dp),
    ) {
        if (isImage && thumb != null) {
            Box(
                modifier = Modifier
                    .fillMaxSize()
                    .clip(shape)
                    .background(ArielColors.PearlEnd)
                    .border(1.dp, ArielColors.PanelBorder, shape)
                    .then(previewModifier),
            ) {
                Image(
                    bitmap = thumb,
                    contentDescription = draft.displayName,
                    contentScale = ContentScale.Crop,
                    modifier = Modifier.fillMaxSize(),
                )
                Row(
                    modifier = Modifier
                        .align(Alignment.BottomCenter)
                        .fillMaxWidth()
                        .background(UploadPhotoOverlayScrim)
                        .padding(start = 10.dp, end = 4.dp, top = 24.dp, bottom = 4.dp),
                    verticalAlignment = Alignment.Bottom,
                    horizontalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    Column(
                        modifier = Modifier
                            .weight(1f)
                            .padding(bottom = 4.dp),
                    ) {
                        Text(
                            text = draft.displayName,
                            color = Color(0xFFFFFDF9),
                            fontSize = 11.sp,
                            lineHeight = 14.sp,
                            fontWeight = FontWeight.SemiBold,
                            maxLines = 2,
                            overflow = TextOverflow.Ellipsis,
                            style = TextStyle(platformStyle = PlatformTextStyle(includeFontPadding = false)),
                        )
                        if (draft.sizeBytes >= 0L) {
                            Spacer(Modifier.height(2.dp))
                            Text(
                                text = formatBytes(draft.sizeBytes),
                                color = Color(0xFFF4E3BC),
                                fontSize = 10.sp,
                                lineHeight = 12.sp,
                                fontWeight = FontWeight.Medium,
                                maxLines = 1,
                                style = TextStyle(platformStyle = PlatformTextStyle(includeFontPadding = false)),
                            )
                        }
                    }
                    if (onRemove != null) {
                        CompactBlockRemoveButton(
                            fileName = draft.displayName,
                            enabled = enabled,
                            onClick = onRemove,
                            modifier = Modifier.testTag("${tagPrefix}_remove_$index"),
                        )
                    }
                }
            }
        } else {
            Box(
                modifier = Modifier
                    .fillMaxSize()
                    .clip(shape)
                    .background(UploadFrostedFileCardBrush)
                    .drawBehind {
                        drawCircle(
                            brush = Brush.radialGradient(
                                colors = listOf(Color(0x6AF7E0A6), Color.Transparent),
                                center = Offset(size.width * 0.18f, size.height * 0.14f),
                                radius = size.width * 0.6f,
                            ),
                            radius = size.width * 0.6f,
                            center = Offset(size.width * 0.18f, size.height * 0.14f),
                        )
                        drawCircle(
                            brush = Brush.radialGradient(
                                colors = listOf(Color(0x3DDAB25C), Color.Transparent),
                                center = Offset(size.width * 0.88f, size.height * 0.88f),
                                radius = size.width * 0.55f,
                            ),
                            radius = size.width * 0.55f,
                            center = Offset(size.width * 0.88f, size.height * 0.88f),
                        )
                    }
                    .border(1.dp, ArielColors.PanelBorder, shape)
                    .then(previewModifier)
                    .padding(10.dp),
            ) {
                Column(
                    modifier = Modifier.fillMaxSize(),
                    verticalArrangement = Arrangement.SpaceBetween,
                ) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Box(
                            modifier = Modifier
                                .size(32.dp)
                                .clip(RoundedCornerShape(10.dp))
                                .background(Color(0xD9FFFFFF))
                                .border(1.dp, ArielColors.CardBorder, RoundedCornerShape(10.dp)),
                            contentAlignment = Alignment.Center,
                        ) {
                            ArielFileKindIcon(
                                mimeType = draft.mimeType,
                                color = ArielColors.RoyalEnd,
                            )
                        }
                        Box(
                            modifier = Modifier
                                .clip(RoundedCornerShape(6.dp))
                                .background(Color(0xE6FFF8E7))
                                .border(1.dp, ArielColors.CardBorder, RoundedCornerShape(6.dp))
                                .padding(horizontal = 6.dp, vertical = 2.dp),
                        ) {
                            Text(
                                text = fileExtensionBadge(draft.displayName),
                                color = ArielColors.LogoGoldEnd,
                                fontSize = 10.sp,
                                fontWeight = FontWeight.Bold,
                                maxLines = 1,
                                style = TextStyle(platformStyle = PlatformTextStyle(includeFontPadding = false)),
                                modifier = Modifier.testTag("${tagPrefix}_file_ext_$index"),
                            )
                        }
                    }

                    Text(
                        text = draft.displayName,
                        color = ArielColors.TextPrimary,
                        fontSize = 12.sp,
                        lineHeight = 16.sp,
                        fontWeight = FontWeight.SemiBold,
                        maxLines = 2,
                        overflow = TextOverflow.Ellipsis,
                        style = TextStyle(platformStyle = PlatformTextStyle(includeFontPadding = false)),
                        modifier = Modifier
                            .fillMaxWidth()
                            .weight(1f)
                            .padding(vertical = 6.dp),
                    )

                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.Bottom,
                    ) {
                        Text(
                            text = if (draft.sizeBytes >= 0L) formatBytes(draft.sizeBytes) else "",
                            color = ArielColors.TextSecondary,
                            fontSize = 11.sp,
                            fontWeight = FontWeight.Medium,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            style = TextStyle(platformStyle = PlatformTextStyle(includeFontPadding = false)),
                            modifier = Modifier
                                .weight(1f)
                                .padding(bottom = 6.dp, end = 4.dp),
                        )
                        if (onRemove != null) {
                            CompactBlockRemoveButton(
                                fileName = draft.displayName,
                                enabled = enabled,
                                onClick = onRemove,
                                modifier = Modifier
                                    .offset(x = 4.dp, y = 4.dp)
                                    .testTag("${tagPrefix}_remove_$index"),
                            )
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun CompactBlockRemoveButton(
    fileName: String,
    enabled: Boolean,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val disabledInteraction = remember { MutableInteractionSource() }
    // Keep a 40dp touch target around the 30dp visual circle and absorb taps even when disabled
    // so tapping a disabled remove button on an image card does not fall through to Lightbox.
    Box(
        modifier = modifier
            .size(40.dp)
            .semantics {
                contentDescription = "$fileName 제거"
                if (!enabled) disabled()
            }
            .then(
                if (enabled) {
                    Modifier
                        .clip(CircleShape)
                        .clickable(role = Role.Button, onClick = onClick)
                } else {
                    Modifier.clickable(
                        interactionSource = disabledInteraction,
                        indication = null,
                        onClick = {},
                    )
                },
            ),
        contentAlignment = Alignment.Center,
    ) {
        Box(
            modifier = Modifier
                .size(30.dp)
                .alpha(if (enabled) 1f else 0.45f)
                .clip(CircleShape)
                .background(Color(0xF0FFFEFB))
                .border(1.dp, ArielColors.Rose.copy(alpha = 0.55f), CircleShape),
            contentAlignment = Alignment.Center,
        ) {
            ArielCloseIcon(
                color = ArielColors.RoseDeep,
                modifier = Modifier.size(13.dp),
            )
        }
    }
}

@Composable
private fun UploadSheetMenuTile(
    title: String,
    caption: String,
    royal: Boolean,
    mimeIcon: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val shape = RoundedCornerShape(22.dp)
    val content = if (royal) ArielColors.RoyalText else ArielColors.PearlText
    val iconColor = if (royal) ArielColors.RoyalText else ArielColors.RoyalEnd
    val ornament = if (royal) ArielColors.RoyalBorder else ArielColors.PearlBorder

    Column(
        modifier = modifier
            .height(116.dp)
            .shadow(
                elevation = 4.dp,
                shape = shape,
                clip = false,
                ambientColor = Color(0x33A77B2A),
                spotColor = Color(0x33A77B2A),
            )
            .clip(shape)
            .background(if (royal) ArielBrushes.Royal else ArielBrushes.Pearl)
            .border(1.dp, ornament, shape)
            .drawBehind {
                drawFiligree(ornament)
            }
            .clickable(role = Role.Button, onClick = onClick)
            .padding(horizontal = 16.dp, vertical = 14.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.Center,
    ) {
        ArielFileKindIcon(
            mimeType = mimeIcon,
            color = iconColor,
            modifier = Modifier.size(26.dp),
        )
        Spacer(Modifier.height(6.dp))
        Text(
            text = caption,
            color = content.copy(alpha = 0.78f),
            fontSize = 10.sp,
            lineHeight = 13.sp,
            fontWeight = FontWeight.SemiBold,
            letterSpacing = 1.8.sp,
            maxLines = 1,
            textAlign = TextAlign.Center,
        )
        Text(
            text = title,
            color = content,
            fontSize = 18.sp,
            lineHeight = 23.sp,
            fontWeight = FontWeight.Bold,
            maxLines = 1,
            textAlign = TextAlign.Center,
        )
    }
}

@Composable
private fun CharacterCount(count: Int, max: Int, tag: String) {
    Text(
        text = "$count / $max",
        color = ArielColors.TextMuted,
        fontSize = 11.sp,
        textAlign = TextAlign.End,
        modifier = Modifier
            .fillMaxWidth()
            .padding(top = 3.dp, bottom = 6.dp, end = 4.dp)
            .testTag(tag),
    )
}

@Composable
internal fun arielTextFieldColors(): TextFieldColors = OutlinedTextFieldDefaults.colors(
    focusedTextColor = ArielColors.TextPrimary,
    unfocusedTextColor = ArielColors.TextPrimary,
    disabledTextColor = ArielColors.TextMuted,
    focusedContainerColor = ArielColors.CardSurface,
    unfocusedContainerColor = ArielColors.CardSurface,
    disabledContainerColor = ArielColors.CardSurface,
    cursorColor = ArielColors.RoyalEnd,
    focusedBorderColor = ArielColors.RoyalMiddle,
    unfocusedBorderColor = ArielColors.CardBorder,
    disabledBorderColor = ArielColors.CardBorder,
    focusedLabelColor = ArielColors.RoyalEnd,
    unfocusedLabelColor = ArielColors.TextSecondary,
)

@Composable
internal fun TransferProgressView(
    progress: TransferProgress,
    modifier: Modifier = Modifier,
) {
    Column(modifier = modifier.fillMaxWidth()) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
        ) {
            Text(
                text = progress.label,
                color = ArielColors.TextSecondary,
                fontSize = 12.sp,
                maxLines = 1,
                overflow = TextOverflow.MiddleEllipsis,
                modifier = Modifier.weight(1f),
            )
            Spacer(Modifier.width(8.dp))
            Text(
                text = if (progress.totalBytes < 0L) {
                    "${formatBytes(progress.bytesTransferred.coerceAtLeast(0L))} 전송됨"
                } else {
                    "${formatBytes(progress.bytesTransferred)} / ${formatBytes(progress.totalBytes)}"
                },
                color = ArielColors.TextSecondary,
                fontSize = 12.sp,
            )
        }
        Spacer(Modifier.height(5.dp))
        val bar = Modifier
            .fillMaxWidth()
            .height(6.dp)
            .background(ArielColors.GaugeTrack, RoundedCornerShape(999.dp))
        if (progress.totalBytes < 0L) {
            ArielIndeterminateBar(
                modifier = bar.testTag("transfer_indeterminate"),
            )
        } else {
            val fraction = if (progress.totalBytes == 0L) {
                0f
            } else {
                (progress.bytesTransferred.toDouble() / progress.totalBytes).toFloat().coerceIn(0f, 1f)
            }
            Box(
                modifier = bar
                    .clip(RoundedCornerShape(999.dp))
                    .testTag("transfer_determinate"),
            ) {
                if (fraction > 0f) {
                    Box(
                        modifier = Modifier
                            .fillMaxWidth(fraction)
                            .fillMaxHeight()
                            .clip(RoundedCornerShape(999.dp))
                            .background(ArielBrushes.Gauge),
                    )
                }
            }
        }
    }
}

@Composable
internal fun ArielIndeterminateBar(
    modifier: Modifier = Modifier,
) {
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
            .clip(RoundedCornerShape(999.dp))
            .background(ArielColors.GaugeTrack),
    ) {
        val radius = CornerRadius(size.height / 2f, size.height / 2f)
        val segmentWidth = size.width * 0.34f
        // Single segment enters from fully outside left (-segmentWidth) and exits fully past right (size.width).
        val startX = -segmentWidth + (size.width + segmentWidth) * sweep
        drawRoundRect(
            brush = ArielBrushes.Gauge,
            topLeft = Offset(startX, 0f),
            size = Size(segmentWidth, size.height),
            cornerRadius = radius,
        )
    }
}
