package com.arieldrop.app.ui.screens

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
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
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.pager.HorizontalPager
import androidx.compose.foundation.pager.rememberPagerState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.Shadow
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.PlatformTextStyle
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.Font
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.arieldrop.app.R
import com.arieldrop.app.core.model.DeviceStatus
import com.arieldrop.app.core.model.DirectTransferTargetDto
import com.arieldrop.app.core.model.UploadFileDraft
import com.arieldrop.app.core.model.formatWithKoreanRo
import com.arieldrop.app.ui.components.ArielArrowBackIcon
import com.arieldrop.app.ui.components.ArielArrowRightIcon
import com.arieldrop.app.ui.components.ArielCharacterAssets
import com.arieldrop.app.ui.components.ArielCheckIcon
import com.arieldrop.app.ui.components.ArielFramelessIconButton
import com.arieldrop.app.ui.components.ArielRefreshIcon
import com.arieldrop.app.ui.components.ArielSendIcon
import com.arieldrop.app.ui.components.ArielSmartphoneIcon
import com.arieldrop.app.ui.components.DirectPushMood
import com.arieldrop.app.ui.components.LightboxMedia
import com.arieldrop.app.ui.components.UploadDraftLightboxDialog
import com.arieldrop.app.ui.components.dynamicHorizontalEdgeFade
import com.arieldrop.app.ui.components.formatBytes
import com.arieldrop.app.ui.components.loadLocalDraftMedia
import com.arieldrop.app.ui.components.loadLocalDraftThumbnail
import com.arieldrop.app.ui.state.ArielIntent
import com.arieldrop.app.ui.state.ArielUiState
import com.arieldrop.app.ui.state.DirectTransferPhase
import com.arieldrop.app.ui.state.ScreenRoute
import com.arieldrop.app.ui.theme.ArielBrushes
import com.arieldrop.app.ui.theme.ArielButton
import com.arieldrop.app.ui.theme.ArielButtonStyle
import com.arieldrop.app.ui.theme.ArielColors
import kotlinx.coroutines.launch

private val CloudFillBrush = Brush.verticalGradient(
    0f to Color(0xFFFFFFFF),
    0.76f to Color(0xFFFFFEF9),
    1f to Color(0xFFFFF8E8),
)

private val CloudStrokeColor = Color(0xB8CEA24E)

private val ThoughtDotFillBrush = Brush.verticalGradient(
    listOf(Color(0xFFFFFDF9), Color(0xFFFFF6E2)),
)

@Composable
fun DirectTransferScreen(
    state: ArielUiState,
    onIntent: (ArielIntent) -> Unit,
    modifier: Modifier = Modifier,
) {
    val context = LocalContext.current.applicationContext
    val dt = state.directTransfer
    var showPickerSheet by rememberSaveable { mutableStateOf(false) }
    var previewUri by rememberSaveable { mutableStateOf<String?>(null) }

    val handFont = remember {
        runCatching { FontFamily(Font(R.font.uhbee_heeyom)) }.getOrDefault(FontFamily.SansSerif)
    }

    val mood = when (dt.phase) {
        DirectTransferPhase.COMPOSE -> DirectPushMood.COMPOSE
        DirectTransferPhase.SUCCESS -> DirectPushMood.SUCCESS
        DirectTransferPhase.FAILED -> DirectPushMood.FAILED
    }

    LaunchedEffect(context) {
        ArielCharacterAssets.preload(
            context,
            DirectPushMood.entries.map(ArielCharacterAssets::directPushMobilePath),
        )
    }

    val characterBitmap = remember(mood) {
        ArielCharacterAssets.load(context, ArielCharacterAssets.directPushMobilePath(mood))
    }

    val resolveThumbnail: suspend (UploadFileDraft) -> ImageBitmap? = remember(context) {
        { draft -> loadLocalDraftThumbnail(context, draft.uriString) }
    }
    val resolveMedia: suspend (UploadFileDraft) -> LightboxMedia? = remember(context) {
        { draft -> loadLocalDraftMedia(context, draft.uriString) }
    }

    val activeFiles = if (dt.phase == DirectTransferPhase.SUCCESS) dt.sentFiles else dt.files
    val previewableImages = remember(activeFiles) {
        activeFiles.filter { it.isPreviewableImage() }
    }

    LaunchedEffect(dt.isSending) {
        if (dt.isSending) showPickerSheet = false
    }
    LaunchedEffect(previewableImages, previewUri) {
        if (previewUri != null && previewableImages.none { it.uriString == previewUri }) {
            previewUri = null
        }
    }

    val pagerState = rememberPagerState(
        initialPage = (dt.step - 1).coerceIn(0, 1),
        pageCount = { 2 },
    )
    LaunchedEffect(dt.step, dt.phase) {
        if (dt.phase == DirectTransferPhase.COMPOSE) {
            val targetPage = (dt.step - 1).coerceIn(0, 1)
            if (pagerState.currentPage != targetPage) {
                pagerState.animateScrollToPage(targetPage)
            }
        }
    }
    LaunchedEffect(pagerState.settledPage, dt.phase) {
        if (dt.phase == DirectTransferPhase.COMPOSE) {
            val settledStep = pagerState.settledPage + 1
            if (settledStep != dt.step) {
                onIntent(ArielIntent.SetDirectStep(settledStep))
            }
        }
    }

    BackHandler {
        when {
            dt.phase == DirectTransferPhase.COMPOSE && dt.step == 2 -> onIntent(ArielIntent.SetDirectStep(1))
            dt.phase == DirectTransferPhase.FAILED -> onIntent(ArielIntent.BackToDirectTargetSelect)
            dt.phase == DirectTransferPhase.SUCCESS -> onIntent(ArielIntent.FinishDirectTransfer)
            else -> onIntent(ArielIntent.GoHome)
        }
    }

    BoxWithConstraints(
        modifier = modifier
            .testTag("direct_transfer_screen")
            .fillMaxSize(),
    ) {
        val cloudHeight = (maxHeight * 0.72f).coerceIn(480.dp, 636.dp)
        // Content stays strictly above Ariel's halo so buttons and cards never collide with her head.
        val innerHeight = (maxHeight * 0.565f).coerceIn(390.dp, 504.dp)
        val characterHeight = (maxHeight * 0.46f).coerceIn(290.dp, 420.dp)

        // 1) Full-bleed top cloud background + content
        Box(
            modifier = Modifier
                .align(Alignment.TopCenter)
                .fillMaxWidth()
                .height(cloudHeight),
        ) {
            TopFullCloudCanvas(modifier = Modifier.fillMaxSize())

            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .height(innerHeight)
                    .padding(start = 14.dp, end = 14.dp, top = 8.dp, bottom = 4.dp),
            ) {
                // Header row + gold divider
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 4.dp, vertical = 4.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.SpaceBetween,
                ) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        ArielFramelessIconButton(
                            contentDescription = "홈으로",
                            onClick = {
                                if (dt.phase == DirectTransferPhase.SUCCESS) {
                                    onIntent(ArielIntent.FinishDirectTransfer)
                                } else {
                                    onIntent(ArielIntent.GoHome)
                                }
                            },
                            touchSize = 36.dp,
                            modifier = Modifier.testTag("direct_back_button"),
                        ) {
                            ArielArrowBackIcon(color = ArielColors.RoyalEnd)
                        }
                        Spacer(Modifier.width(4.dp))
                        Text(
                            text = "직접 전송",
                            color = ArielColors.TextPrimary,
                            fontSize = 18.sp,
                            fontWeight = FontWeight.ExtraBold,
                            style = TextStyle(platformStyle = PlatformTextStyle(includeFontPadding = false)),
                        )
                    }

                    if (dt.phase == DirectTransferPhase.COMPOSE) {
                        Row(
                            horizontalArrangement = Arrangement.spacedBy(6.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            modifier = Modifier.testTag("direct_step_dots"),
                        ) {
                            StepDot(
                                active = pagerState.currentPage == 0,
                                onClick = { onIntent(ArielIntent.SetDirectStep(1)) },
                            )
                            StepDot(
                                active = pagerState.currentPage == 1,
                                onClick = { onIntent(ArielIntent.SetDirectStep(2)) },
                            )
                        }
                    }
                }

                Box(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 6.dp, vertical = 6.dp)
                        .height(1.dp)
                        .background(Color(0x38CEA24E)),
                )

                if (state.deviceStatus != DeviceStatus.APPROVED) {
                    Column(
                        modifier = Modifier
                            .weight(1f)
                            .fillMaxWidth()
                            .padding(horizontal = 10.dp),
                        verticalArrangement = Arrangement.Center,
                        horizontalAlignment = Alignment.CenterHorizontally,
                    ) {
                        Text(
                            text = "기기 승인이 필요합니다",
                            color = ArielColors.TextSecondary,
                            fontSize = 14.sp,
                        )
                        Spacer(Modifier.height(12.dp))
                        ArielButton(
                            text = "연결 화면으로 이동",
                            onClick = { onIntent(ArielIntent.Navigate(ScreenRoute.CONNECTION)) },
                            style = ArielButtonStyle.ROYAL,
                        )
                    }
                } else {
                    when (dt.phase) {
                        DirectTransferPhase.COMPOSE -> {
                            HorizontalPager(
                                state = pagerState,
                                userScrollEnabled = !dt.isSending,
                                modifier = Modifier
                                    .weight(1f)
                                    .fillMaxWidth()
                                    .testTag("direct_pager"),
                            ) { page ->
                                if (page == 0) {
                                    DirectStepOnePage(
                                        files = dt.files,
                                        isSending = dt.isSending,
                                        errorMessage = dt.errorMessage,
                                        onOpenPicker = { showPickerSheet = true },
                                        onClearFiles = { onIntent(ArielIntent.ClearDirectFiles) },
                                        onRemoveFile = { onIntent(ArielIntent.RemoveDirectFile(it)) },
                                        onPreviewUri = { previewUri = it },
                                        loadThumbnail = resolveThumbnail,
                                        onNextStep = { onIntent(ArielIntent.SetDirectStep(2)) },
                                    )
                                } else {
                                    DirectStepTwoPage(
                                        files = dt.files,
                                        targets = dt.targets,
                                        isLoadingTargets = dt.isLoadingTargets,
                                        selectedTargetId = dt.selectedTargetId,
                                        isSending = dt.isSending,
                                        sendProgress = dt.sendProgress,
                                        errorMessage = dt.errorMessage,
                                        onRefreshTargets = { onIntent(ArielIntent.RefreshDirectTargets) },
                                        onSelectTarget = { onIntent(ArielIntent.SelectDirectTarget(it)) },
                                        onBackToStepOne = { onIntent(ArielIntent.SetDirectStep(1)) },
                                        onSubmit = { onIntent(ArielIntent.SubmitDirectTransfer) },
                                        onCancel = { onIntent(ArielIntent.CancelDirectTransfer) },
                                    )
                                }
                            }
                        }

                        DirectTransferPhase.SUCCESS -> {
                            DirectSuccessContent(
                                targetName = dt.lastTargetName ?: "기기",
                                sentFiles = dt.sentFiles,
                                onPreviewUri = { previewUri = it },
                                loadThumbnail = resolveThumbnail,
                                onConfirm = { onIntent(ArielIntent.FinishDirectTransfer) },
                                modifier = Modifier.weight(1f),
                            )
                        }

                        DirectTransferPhase.FAILED -> {
                            DirectFailedContent(
                                targetName = dt.lastTargetName ?: "기기",
                                files = dt.files,
                                errorMessage = dt.errorMessage ?: "네트워크 연결이 불안정하거나 서버 응답이 지연됐어요.",
                                isSending = dt.isSending,
                                onSelectDevice = { onIntent(ArielIntent.BackToDirectTargetSelect) },
                                onRetry = { onIntent(ArielIntent.RetryDirectTransfer) },
                                modifier = Modifier.weight(1f),
                            )
                        }
                    }
                }
            }
        }

        // 2) Thought dots connecting cloud bottom to Ariel (hidden on failure to avoid dark-cloud overlap)
        if (dt.phase != DirectTransferPhase.FAILED) {
            Box(
                modifier = Modifier
                    .testTag("direct_thought_dots")
                    .align(Alignment.TopStart)
                    .offset(x = 112.dp, y = cloudHeight - 16.dp),
            ) {
                ThoughtDot(size = 17.dp, x = 2.dp, y = 0.dp)
                ThoughtDot(size = 12.dp, x = 22.dp, y = 19.dp)
                ThoughtDot(size = 7.5.dp, x = 37.dp, y = 34.dp)
            }
        }

        // 3) Hand-drawn caption ("전송마법\n구상중...") in UhBeeHeeyom font during compose
        if (dt.phase == DirectTransferPhase.COMPOSE) {
            Text(
                text = "전송마법\n구상중...",
                fontFamily = handFont,
                fontSize = 19.sp,
                lineHeight = 23.sp,
                color = Color(0xFF2F232C),
                style = TextStyle(
                    shadow = Shadow(
                        color = Color(0xEBFFFFFF),
                        offset = Offset(0f, 1f),
                        blurRadius = 8f,
                    ),
                ),
                modifier = Modifier
                    .testTag("direct_hand_caption")
                    .align(Alignment.TopStart)
                    .offset(x = 20.dp, y = cloudHeight + 8.dp),
            )
        }

        // 4) Foreground bottom-right Ariel character overlapping the cloud bottom edge
        if (characterBitmap != null) {
            Image(
                bitmap = characterBitmap,
                contentDescription = "아리엘",
                contentScale = ContentScale.Fit,
                alignment = Alignment.BottomEnd,
                modifier = Modifier
                    .testTag("direct_character_image")
                    .align(Alignment.BottomEnd)
                    .offset(x = 46.dp, y = 10.dp)
                    .height(characterHeight),
            )
        }
    }

    if (showPickerSheet && !dt.isSending) {
        UploadPickerBottomSheet(
            onDismiss = { showPickerSheet = false },
            onPickFiles = {
                showPickerSheet = false
                onIntent(ArielIntent.PickDirectFiles)
            },
            onPickMedia = {
                showPickerSheet = false
                onIntent(ArielIntent.PickDirectMedia)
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
                removeEnabled = dt.phase == DirectTransferPhase.COMPOSE && !dt.isSending,
                onRemove = if (dt.phase == DirectTransferPhase.COMPOSE) {
                    { removed ->
                        val remaining = previewableImages.filterNot { it.uriString == removed.uriString }
                        val removedIndex = previewableImages.indexOfFirst { it.uriString == removed.uriString }
                        previewUri = if (remaining.isEmpty()) {
                            null
                        } else {
                            remaining[removedIndex.coerceAtMost(remaining.lastIndex)].uriString
                        }
                        onIntent(ArielIntent.RemoveDirectFile(removed.uriString))
                    }
                } else {
                    null
                },
                onDismiss = { previewUri = null },
                loadThumbnail = resolveThumbnail,
                loadMedia = resolveMedia,
            )
        }
    }
}

@Composable
private fun DirectStepOnePage(
    files: List<UploadFileDraft>,
    isSending: Boolean,
    errorMessage: String?,
    onOpenPicker: () -> Unit,
    onClearFiles: () -> Unit,
    onRemoveFile: (String) -> Unit,
    onPreviewUri: (String) -> Unit,
    loadThumbnail: suspend (UploadFileDraft) -> ImageBitmap?,
    onNextStep: () -> Unit,
) {
    Column(
        modifier = Modifier
            .testTag("direct_step1_page")
            .fillMaxSize()
            .padding(horizontal = 8.dp),
    ) {
        Column(
            modifier = Modifier
                .weight(1f)
                .fillMaxWidth(),
            verticalArrangement = Arrangement.Center,
        ) {
            Text(
                text = "어떤 파일을 보낼까요?",
                color = ArielColors.TextPrimary,
                fontSize = 19.sp,
                fontWeight = FontWeight.ExtraBold,
                textAlign = TextAlign.Center,
                modifier = Modifier
                    .fillMaxWidth()
                    .testTag("direct_step1_title"),
            )
            Spacer(Modifier.height(12.dp))

            if (files.isEmpty()) {
                EmptyUploadFilePlaceholder(
                    enabled = !isSending,
                    onClick = onOpenPicker,
                    tagPrefix = "direct",
                )
            } else {
                val hasUnknown = files.any { it.sizeBytes < 0L }
                val totalBytes = files.filter { it.sizeBytes >= 0L }.sumOf { it.sizeBytes }
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(start = 2.dp, end = 2.dp, bottom = 8.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Row(
                        modifier = Modifier.weight(1f),
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        Text(
                            text = "${files.size}개",
                            color = ArielColors.TextSecondary,
                            fontSize = 12.sp,
                            fontWeight = FontWeight.Bold,
                            modifier = Modifier.testTag("direct_file_count"),
                        )
                        if (!hasUnknown) {
                            Text(
                                text = formatBytes(totalBytes),
                                color = ArielColors.TextSecondary,
                                fontSize = 12.sp,
                                fontWeight = FontWeight.Bold,
                            )
                        }
                    }
                    Box(
                        modifier = Modifier
                            .testTag("direct_clear_button")
                            .defaultMinSize(minHeight = 32.dp)
                            .clip(RoundedCornerShape(999.dp))
                            .clickable(enabled = !isSending, role = Role.Button, onClick = onClearFiles)
                            .padding(horizontal = 8.dp),
                        contentAlignment = Alignment.Center,
                    ) {
                        Text(
                            text = "전체 비우기",
                            color = ArielColors.RoseDeep,
                            fontSize = 12.sp,
                            fontWeight = FontWeight.Bold,
                        )
                    }
                }
                val railState = rememberLazyListState()
                LazyRow(
                    state = railState,
                    modifier = Modifier
                        .testTag("direct_file_rail")
                        .fillMaxWidth()
                        .dynamicHorizontalEdgeFade(railState),
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    itemsIndexed(files, key = { _, d -> d.uriString }) { idx, draft ->
                        UploadDraftFileBlock(
                            index = idx,
                            draft = draft,
                            enabled = !isSending,
                            onPreview = if (draft.isPreviewableImage()) ({ onPreviewUri(draft.uriString) }) else null,
                            onRemove = { onRemoveFile(draft.uriString) },
                            loadThumbnail = loadThumbnail,
                            tagPrefix = "direct",
                        )
                    }
                }
            }

            Spacer(Modifier.height(12.dp))
            ArielButton(
                text = "파일 선택",
                onClick = onOpenPicker,
                enabled = !isSending,
                singleLine = true,
                modifier = Modifier
                    .fillMaxWidth()
                    .testTag("direct_pick_button"),
            )

            errorMessage?.let { err ->
                Spacer(Modifier.height(6.dp))
                Text(
                    text = err,
                    color = ArielColors.RoseDeep,
                    fontSize = 12.sp,
                    textAlign = TextAlign.Center,
                    modifier = Modifier.fillMaxWidth(),
                )
            }
        }

        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(top = 6.dp, bottom = 10.dp),
            horizontalArrangement = Arrangement.End,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Row(
                modifier = Modifier
                    .testTag("direct_next_step_button")
                    .clip(RoundedCornerShape(999.dp))
                    .clickable(role = Role.Button, onClick = onNextStep)
                    .padding(horizontal = 6.dp, vertical = 4.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Text(
                    text = "보낼 곳 선택하기",
                    color = ArielColors.TextPrimary,
                    fontSize = 13.5.sp,
                    fontWeight = FontWeight.Bold,
                )
                Box(
                    modifier = Modifier
                        .size(36.dp)
                        .shadow(4.dp, CircleShape, clip = false, ambientColor = Color(0x479E6D17), spotColor = Color(0x479E6D17))
                        .clip(CircleShape)
                        .background(ArielBrushes.Royal),
                    contentAlignment = Alignment.Center,
                ) {
                    ArielArrowRightIcon(color = ArielColors.RoyalText)
                }
            }
        }
    }
}

@Composable
private fun DirectStepTwoPage(
    files: List<UploadFileDraft>,
    targets: List<DirectTransferTargetDto>,
    isLoadingTargets: Boolean,
    selectedTargetId: String?,
    isSending: Boolean,
    sendProgress: com.arieldrop.app.core.model.TransferProgress?,
    errorMessage: String?,
    onRefreshTargets: () -> Unit,
    onSelectTarget: (String) -> Unit,
    onBackToStepOne: () -> Unit,
    onSubmit: () -> Unit,
    onCancel: () -> Unit,
) {
    Column(
        modifier = Modifier
            .testTag("direct_step2_page")
            .fillMaxSize()
            .padding(horizontal = 8.dp),
    ) {
        Column(
            modifier = Modifier
                .weight(1f)
                .fillMaxWidth(),
            verticalArrangement = Arrangement.Center,
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Spacer(Modifier.size(34.dp))
                Text(
                    text = "어디로 보낼까요?",
                    color = ArielColors.TextPrimary,
                    fontSize = 19.sp,
                    fontWeight = FontWeight.ExtraBold,
                    textAlign = TextAlign.Center,
                    modifier = Modifier
                        .weight(1f)
                        .testTag("direct_step2_title"),
                )
                ArielFramelessIconButton(
                    contentDescription = "기기 목록 새로고침",
                    onClick = onRefreshTargets,
                    enabled = !isLoadingTargets && !isSending,
                    touchSize = 34.dp,
                    modifier = Modifier.testTag("direct_targets_refresh_button"),
                ) {
                    ArielRefreshIcon(
                        color = ArielColors.RoyalEnd,
                        spinning = isLoadingTargets,
                    )
                }
            }

            Spacer(Modifier.height(10.dp))

            if (isLoadingTargets && targets.isEmpty()) {
                Box(
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(136.dp),
                    contentAlignment = Alignment.Center,
                ) {
                    Text(
                        text = "전송할 수 있는 기기를 불러오는 중...",
                        color = ArielColors.TextSecondary,
                        fontSize = 13.sp,
                    )
                }
            } else if (targets.isEmpty()) {
                Box(
                    modifier = Modifier
                        .testTag("direct_targets_empty")
                        .fillMaxWidth()
                        .height(136.dp)
                        .clip(RoundedCornerShape(16.dp))
                        .background(Color(0x94FFFAEE))
                        .border(1.dp, ArielColors.CardBorder, RoundedCornerShape(16.dp))
                        .padding(16.dp),
                    contentAlignment = Alignment.Center,
                ) {
                    Text(
                        text = "전송할 수 있는 승인된 기기가 없어요.",
                        color = ArielColors.TextSecondary,
                        fontSize = 13.sp,
                        textAlign = TextAlign.Center,
                    )
                }
            } else {
                LazyColumn(
                    modifier = Modifier
                        .testTag("direct_target_list")
                        .weight(1f, fill = false)
                        .fillMaxWidth(),
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    items(targets, key = { it.id }) { target ->
                        DirectTargetCard(
                            target = target,
                            selected = target.id == selectedTargetId,
                            enabled = !isSending,
                            onClick = { onSelectTarget(target.id) },
                        )
                    }
                }
            }

            Spacer(Modifier.height(8.dp))
            val totalKnown = files.filter { it.sizeBytes >= 0L }.sumOf { it.sizeBytes }
            val hasUnknown = files.any { it.sizeBytes < 0L }
            Text(
                text = if (hasUnknown) {
                    "보낼 파일 ${files.size}개"
                } else {
                    "보낼 파일 ${files.size}개 (${formatBytes(totalKnown)})"
                },
                color = ArielColors.TextSecondary,
                fontSize = 12.sp,
                modifier = Modifier.padding(horizontal = 2.dp),
            )

            sendProgress?.let { progress ->
                Spacer(Modifier.height(8.dp))
                TransferProgressView(progress = progress, modifier = Modifier.testTag("direct_send_progress"))
            }

            errorMessage?.let { err ->
                Spacer(Modifier.height(6.dp))
                Text(
                    text = err,
                    color = ArielColors.RoseDeep,
                    fontSize = 12.sp,
                )
            }
        }

        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(top = 6.dp, bottom = 10.dp),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Row(
                modifier = Modifier
                    .testTag("direct_prev_step_button")
                    .clip(RoundedCornerShape(999.dp))
                    .clickable(enabled = !isSending, role = Role.Button, onClick = onBackToStepOne)
                    .padding(horizontal = 4.dp, vertical = 4.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Box(
                    modifier = Modifier
                        .size(36.dp)
                        .clip(CircleShape)
                        .background(Color(0xFFFFFEFA))
                        .border(1.2.dp, ArielColors.PearlBorder, CircleShape),
                    contentAlignment = Alignment.Center,
                ) {
                    ArielArrowBackIcon(color = ArielColors.RoyalEnd)
                }
                Text(
                    text = "파일 선택",
                    color = ArielColors.TextSecondary,
                    fontSize = 13.5.sp,
                    fontWeight = FontWeight.Bold,
                )
            }

            if (isSending) {
                ArielButton(
                    text = "취소",
                    onClick = onCancel,
                    style = ArielButtonStyle.ROSE,
                    singleLine = true,
                    modifier = Modifier.testTag("direct_cancel_button"),
                )
            } else {
                ArielButton(
                    text = "전송",
                    onClick = onSubmit,
                    style = ArielButtonStyle.ROYAL,
                    enabled = files.isNotEmpty() && selectedTargetId != null,
                    singleLine = true,
                    leadingIcon = { ArielSendIcon(color = ArielColors.RoyalText, modifier = Modifier.size(15.dp)) },
                    modifier = Modifier.testTag("direct_submit_button"),
                )
            }
        }
    }
}

@Composable
private fun DirectTargetCard(
    target: DirectTransferTargetDto,
    selected: Boolean,
    enabled: Boolean,
    onClick: () -> Unit,
) {
    val shape = RoundedCornerShape(16.dp)
    val bgBrush = if (selected) {
        Brush.linearGradient(listOf(Color(0xFFFFFAF0), Color(0xFFFCF1D8)))
    } else {
        Brush.linearGradient(listOf(Color(0xFFFFFEFA), Color(0xFFFFFEFA)))
    }
    val borderColor = if (selected) ArielColors.RoyalMiddle else ArielColors.CardBorder
    val subText = buildString {
        if (!target.model.isNullOrBlank()) {
            append(target.model)
            append(", ")
        }
        append(if (target.directReceiveEnabled) "자동 수신 켜짐" else "알림으로 수신")
    }

    Row(
        modifier = Modifier
            .testTag("direct_target_${target.id}")
            .fillMaxWidth()
            .clip(shape)
            .background(bgBrush)
            .border(if (selected) 1.5.dp else 1.dp, borderColor, shape)
            .clickable(enabled = enabled, role = Role.Button, onClick = onClick)
            .padding(horizontal = 13.dp, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(11.dp),
    ) {
        Box(
            modifier = Modifier
                .size(38.dp)
                .clip(RoundedCornerShape(12.dp))
                .background(if (selected) ArielBrushes.Royal else Brush.verticalGradient(listOf(Color(0x24CEA24E), Color(0x24CEA24E)))),
            contentAlignment = Alignment.Center,
        ) {
            ArielSmartphoneIcon(color = if (selected) ArielColors.RoyalText else ArielColors.RoyalEnd)
        }
        Column(modifier = Modifier.weight(1f)) {
            Text(
                text = target.name,
                color = ArielColors.TextPrimary,
                fontSize = 14.5.sp,
                fontWeight = FontWeight.Bold,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            Spacer(Modifier.height(2.dp))
            Text(
                text = subText,
                color = ArielColors.TextSecondary,
                fontSize = 12.sp,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
        Box(
            modifier = Modifier
                .size(22.dp)
                .clip(CircleShape)
                .background(if (selected) ArielColors.RoyalMiddle else Color.Transparent)
                .border(1.5.dp, if (selected) ArielColors.RoyalMiddle else ArielColors.PanelBorder, CircleShape),
            contentAlignment = Alignment.Center,
        ) {
            if (selected) {
                ArielCheckIcon(color = ArielColors.RoyalText)
            }
        }
    }
}

@Composable
private fun DirectSuccessContent(
    targetName: String,
    sentFiles: List<UploadFileDraft>,
    onPreviewUri: (String) -> Unit,
    loadThumbnail: suspend (UploadFileDraft) -> ImageBitmap?,
    onConfirm: () -> Unit,
    modifier: Modifier = Modifier,
) {
    Column(
        modifier = modifier
            .testTag("direct_success_view")
            .fillMaxWidth()
            .padding(horizontal = 8.dp),
    ) {
        Column(
            modifier = Modifier
                .weight(1f)
                .fillMaxWidth(),
            verticalArrangement = Arrangement.Center,
        ) {
            Text(
                text = "${formatWithKoreanRo(targetName)} 파일을 보냈어요.",
                color = ArielColors.TextPrimary,
                fontSize = 19.sp,
                fontWeight = FontWeight.ExtraBold,
                textAlign = TextAlign.Center,
                modifier = Modifier
                    .fillMaxWidth()
                    .testTag("direct_success_title"),
            )
            Spacer(Modifier.height(14.dp))

            val knownBytes = sentFiles.filter { it.sizeBytes >= 0L }.sumOf { it.sizeBytes }
            val hasUnknown = sentFiles.any { it.sizeBytes < 0L }
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 2.dp, vertical = 4.dp),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    Text("${sentFiles.size}개", color = ArielColors.TextSecondary, fontSize = 12.sp, fontWeight = FontWeight.Bold)
                    if (!hasUnknown) {
                        Text(formatBytes(knownBytes), color = ArielColors.TextSecondary, fontSize = 12.sp, fontWeight = FontWeight.Bold)
                    }
                }
                Text("전송 완료", color = Color(0xFF2F9E66), fontSize = 12.sp, fontWeight = FontWeight.Bold)
            }
            Spacer(Modifier.height(4.dp))
            val railState = rememberLazyListState()
            LazyRow(
                state = railState,
                modifier = Modifier
                    .testTag("direct_success_rail")
                    .fillMaxWidth()
                    .dynamicHorizontalEdgeFade(railState),
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                itemsIndexed(sentFiles, key = { _, d -> d.uriString }) { idx, draft ->
                    UploadDraftFileBlock(
                        index = idx,
                        draft = draft,
                        enabled = true,
                        onPreview = if (draft.isPreviewableImage()) ({ onPreviewUri(draft.uriString) }) else null,
                        onRemove = null,
                        loadThumbnail = loadThumbnail,
                        tagPrefix = "direct_sent",
                    )
                }
            }
        }

        Box(
            modifier = Modifier
                .fillMaxWidth()
                .padding(top = 6.dp, bottom = 10.dp),
        ) {
            ArielButton(
                text = "확인",
                onClick = onConfirm,
                style = ArielButtonStyle.ROYAL,
                singleLine = true,
                modifier = Modifier
                    .fillMaxWidth()
                    .testTag("direct_success_confirm_button"),
            )
        }
    }
}

@Composable
private fun DirectFailedContent(
    targetName: String,
    files: List<UploadFileDraft>,
    errorMessage: String,
    isSending: Boolean,
    onSelectDevice: () -> Unit,
    onRetry: () -> Unit,
    modifier: Modifier = Modifier,
) {
    Column(
        modifier = modifier
            .testTag("direct_failed_view")
            .fillMaxWidth()
            .padding(horizontal = 8.dp),
    ) {
        Column(
            modifier = Modifier
                .weight(1f)
                .fillMaxWidth(),
            verticalArrangement = Arrangement.Center,
        ) {
            Text(
                text = "전송 요청이 실패했어요...",
                color = ArielColors.TextPrimary,
                fontSize = 19.sp,
                fontWeight = FontWeight.ExtraBold,
                textAlign = TextAlign.Center,
                modifier = Modifier
                    .fillMaxWidth()
                    .testTag("direct_failed_title"),
            )
            Spacer(Modifier.height(14.dp))

            val knownBytes = files.filter { it.sizeBytes >= 0L }.sumOf { it.sizeBytes }
            val hasUnknown = files.any { it.sizeBytes < 0L }
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(16.dp))
                    .background(ArielColors.RoseSoft)
                    .border(1.dp, ArielColors.Rose.copy(alpha = 0.35f), RoundedCornerShape(16.dp))
                    .padding(16.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    Box(
                        modifier = Modifier
                            .size(36.dp)
                            .clip(RoundedCornerShape(10.dp))
                            .background(ArielColors.Rose.copy(alpha = 0.14f)),
                        contentAlignment = Alignment.Center,
                    ) {
                        ArielSmartphoneIcon(color = ArielColors.RoseDeep)
                    }
                    Column(modifier = Modifier.weight(1f)) {
                        Text(
                            text = targetName,
                            color = ArielColors.TextPrimary,
                            fontSize = 14.5.sp,
                            fontWeight = FontWeight.Bold,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                        Text(
                            text = if (hasUnknown) {
                                "보낼 파일 ${files.size}개"
                            } else {
                                "보낼 파일 ${files.size}개 (${formatBytes(knownBytes)})"
                            },
                            color = ArielColors.TextSecondary,
                            fontSize = 12.sp,
                        )
                    }
                }
                Text(
                    text = errorMessage,
                    color = Color(0xFF8E344B),
                    fontSize = 12.5.sp,
                    lineHeight = 18.sp,
                    modifier = Modifier.testTag("direct_failed_reason"),
                )
            }
        }

        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(top = 6.dp, bottom = 10.dp),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Row(
                modifier = Modifier
                    .testTag("direct_failed_device_button")
                    .clip(RoundedCornerShape(999.dp))
                    .clickable(enabled = !isSending, role = Role.Button, onClick = onSelectDevice)
                    .padding(horizontal = 4.dp, vertical = 4.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Box(
                    modifier = Modifier
                        .size(36.dp)
                        .clip(CircleShape)
                        .background(Color(0xFFFFFEFA))
                        .border(1.2.dp, ArielColors.PearlBorder, CircleShape),
                    contentAlignment = Alignment.Center,
                ) {
                    ArielArrowBackIcon(color = ArielColors.RoyalEnd)
                }
                Text(
                    text = "기기 선택",
                    color = ArielColors.TextSecondary,
                    fontSize = 13.5.sp,
                    fontWeight = FontWeight.Bold,
                )
            }

            ArielButton(
                text = if (isSending) "재시도 중..." else "재시도",
                onClick = onRetry,
                style = ArielButtonStyle.ROYAL,
                enabled = !isSending,
                singleLine = true,
                leadingIcon = {
                    ArielRefreshIcon(
                        color = ArielColors.RoyalText,
                        spinning = isSending,
                        modifier = Modifier.size(15.dp),
                    )
                },
                modifier = Modifier.testTag("direct_failed_retry_button"),
            )
        }
    }
}

@Composable
private fun StepDot(active: Boolean, onClick: () -> Unit) {
    Box(
        modifier = Modifier
            .height(7.dp)
            .width(if (active) 22.dp else 7.dp)
            .clip(RoundedCornerShape(999.dp))
            .background(if (active) ArielColors.RoyalMiddle else Color(0x57CEA24E))
            .clickable(role = Role.Button, onClick = onClick),
    )
}

@Composable
private fun ThoughtDot(size: Dp, x: Dp, y: Dp) {
    Box(
        modifier = Modifier
            .offset(x = x, y = y)
            .size(size)
            .shadow(3.dp, CircleShape, clip = false, ambientColor = Color(0x249E6D17), spotColor = Color(0x249E6D17))
            .clip(CircleShape)
            .background(ThoughtDotFillBrush)
            .border(2.dp, CloudStrokeColor, CircleShape),
    )
}

@Composable
private fun TopFullCloudCanvas(modifier: Modifier = Modifier) {
    Canvas(modifier = modifier) {
        val sx = size.width / 412f
        val sy = size.height / 652f
        val fillPath = Path().apply {
            moveTo(0f, 0f)
            lineTo(412f * sx, 0f)
            lineTo(412f * sx, 598f * sy)
            quadraticTo(376f * sx, 638f * sy, 334f * sx, 612f * sy)
            quadraticTo(286f * sx, 646f * sy, 232f * sx, 616f * sy)
            quadraticTo(176f * sx, 648f * sy, 124f * sx, 614f * sy)
            quadraticTo(76f * sx, 638f * sy, 38f * sx, 604f * sy)
            quadraticTo(16f * sx, 614f * sy, 0f, 590f * sy)
            close()
        }
        drawPath(path = fillPath, brush = CloudFillBrush)

        val strokePath = Path().apply {
            moveTo(0f, 590f * sy)
            quadraticTo(16f * sx, 614f * sy, 38f * sx, 604f * sy)
            quadraticTo(76f * sx, 638f * sy, 124f * sx, 614f * sy)
            quadraticTo(176f * sx, 648f * sy, 232f * sx, 616f * sy)
            quadraticTo(286f * sx, 646f * sy, 334f * sx, 612f * sy)
            quadraticTo(376f * sx, 638f * sy, 412f * sx, 598f * sy)
        }
        drawPath(
            path = strokePath,
            color = CloudStrokeColor,
            style = Stroke(width = 2.dp.toPx(), cap = StrokeCap.Round),
        )
    }
}
