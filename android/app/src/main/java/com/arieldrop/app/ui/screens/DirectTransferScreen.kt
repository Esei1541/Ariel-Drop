package com.arieldrop.app.ui.screens

import androidx.activity.compose.BackHandler
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.animateDpAsState
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.asPaddingValues
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.layout.wrapContentSize
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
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
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Shadow
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.layout.layout
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.Font
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.arieldrop.app.R
import com.arieldrop.app.core.model.DeviceStatus
import com.arieldrop.app.core.model.DirectTransferTargetDto
import com.arieldrop.app.core.model.FileDto
import com.arieldrop.app.core.model.UploadFileDraft
import com.arieldrop.app.core.model.formatWithKoreanRo
import com.arieldrop.app.ui.components.ArielCharacterAssets
import com.arieldrop.app.ui.components.ArielFramelessIconButton
import com.arieldrop.app.ui.components.ArielIcon
import com.arieldrop.app.ui.components.ArielIconImage
import com.arieldrop.app.ui.components.ArielRefreshIcon
import com.arieldrop.app.ui.components.ArielSpinner
import com.arieldrop.app.ui.components.ClearFilesLink
import com.arieldrop.app.ui.components.DashedBox
import com.arieldrop.app.ui.components.DashedLoadingBox
import com.arieldrop.app.ui.components.DirectPushMood
import com.arieldrop.app.ui.components.FileMetaRow
import com.arieldrop.app.ui.components.FilePickerSheet
import com.arieldrop.app.ui.components.FileRail
import com.arieldrop.app.ui.components.ImageLightboxDialog
import com.arieldrop.app.ui.components.RailAction
import com.arieldrop.app.ui.components.RailFile
import com.arieldrop.app.ui.components.ThoughtDots
import com.arieldrop.app.ui.components.TopCloud
import com.arieldrop.app.ui.components.PickedLightboxDialog
import com.arieldrop.app.ui.components.deviceIcon
import com.arieldrop.app.ui.components.formatBytes
import com.arieldrop.app.ui.components.isDocumentFile
import com.arieldrop.app.ui.components.isPreviewable
import com.arieldrop.app.ui.components.isVideoFile
import com.arieldrop.app.ui.components.loadCachedThumbnail
import com.arieldrop.app.ui.components.loadLocalDraftMedia
import com.arieldrop.app.ui.components.loadLocalDraftThumbnail
import com.arieldrop.app.ui.components.loadPickedThumbnail
import com.arieldrop.app.ui.components.toRailFiles
import com.arieldrop.app.ui.components.totalBytesOrNull
import com.arieldrop.app.ui.state.ArielIntent
import com.arieldrop.app.ui.state.ArielUiState
import com.arieldrop.app.ui.state.DirectTransferPhase
import com.arieldrop.app.ui.state.DirectTransferUiState
import com.arieldrop.app.ui.state.PickedItem
import com.arieldrop.app.ui.state.SNS_KEY_PREFIX
import com.arieldrop.app.ui.state.SnsPickUiState
import com.arieldrop.app.ui.state.pickedItems
import com.arieldrop.app.ui.theme.ArielBrushes
import com.arieldrop.app.ui.theme.ArielButton
import com.arieldrop.app.ui.theme.ArielButtonStyle
import com.arieldrop.app.ui.theme.ArielColors
import com.arieldrop.app.ui.theme.ArielText
import com.arieldrop.app.ui.theme.PillShape
import com.arieldrop.app.ui.theme.RoseNotice
import com.arieldrop.app.ui.theme.cssShadow
import com.arieldrop.app.ui.theme.cssTextStyle

private val HandFont = FontFamily(Font(R.font.uhbee_heeyom))

/** Status bar height that the 915dp tall design canvas already contains. */
private val DesignStatusBar = 36.dp

/** Space between the content of a page and the sides of the screen. */
private val PageMargin = 24.dp

/** Shortest content area, status bar included, that fits the tallest step without clipping. */
private val MinContentHeight = 466.dp

/** Character size on the 412x915 design canvas. */
private val DesignCharacterHeight = 432.dp

/** Below this size only a sliver of Ariel shows, so the caption and the dots keep to the left edge. */
private val MinAnchorCharacterHeight = 120.dp

private const val BUNDLE_KEY_PREFIX = "bundle:"

private fun FileDto.toDirectRailFile(prefix: String) = RailFile(
    key = "$BUNDLE_KEY_PREFIX$id",
    name = originalName,
    sizeBytes = size,
    mimeType = mimeType,
    isImage = isImageFile(),
    isVideo = isVideoFile(),
    isDocument = isDocumentFile(),
    durationSec = durationSec,
    blockTag = "${prefix}_bundle_file_block_$id",
    previewTag = "${prefix}_bundle_file_preview_$id",
    actionTag = "${prefix}_bundle_file_remove_$id",
    extensionTag = "${prefix}_bundle_file_ext_$id",
)

private fun combinedTotalBytesOrNull(
    bundleFiles: List<FileDto>,
    localFiles: List<UploadFileDraft>,
    sns: SnsPickUiState,
): Long? {
    val localBytes = if (localFiles.isEmpty()) 0L else localFiles.totalBytesOrNull() ?: return null
    return bundleFiles.sumOf { it.size } + localBytes + sns.totalBytes
}

@Composable
fun DirectTransferScreen(
    state: ArielUiState,
    onIntent: (ArielIntent) -> Unit,
    modifier: Modifier = Modifier,
    loadThumbnail: suspend (String) -> ByteArray? = { null },
    loadPreview: suspend (FileDto) -> ByteArray? = { null },
    loadSnsThumbnail: suspend (String) -> ByteArray? = { null },
    loadSnsPreview: suspend (FileDto) -> ByteArray? = { null },
) {
    val context = LocalContext.current.applicationContext
    val dt = state.directTransfer
    var showPickerSheet by rememberSaveable { mutableStateOf(false) }
    var previewUri by rememberSaveable { mutableStateOf<String?>(null) }
    var previewBundleFileId by rememberSaveable { mutableStateOf<String?>(null) }

    LaunchedEffect(context) {
        ArielCharacterAssets.preload(
            context,
            DirectPushMood.entries.map(ArielCharacterAssets::directPushMobilePath),
        )
    }
    val activeBundleFiles = if (dt.phase == DirectTransferPhase.SUCCESS) dt.sentBundleFiles else dt.bundleFiles
    val activeFiles = if (dt.phase == DirectTransferPhase.SUCCESS) dt.sentFiles else dt.files
    val activeSns = if (dt.phase == DirectTransferPhase.SUCCESS) dt.sentSns else dt.sns
    val previewableBundleFiles = remember(activeBundleFiles) { activeBundleFiles.filter { it.isPreviewable() } }
    val previewableFiles = remember(activeFiles, activeSns) {
        pickedItems(activeFiles, activeSns).filter { it.isPreviewable() }
    }

    LaunchedEffect(dt.isSending, dt.sns.isExtracting) {
        if (dt.isSending || dt.sns.isExtracting) showPickerSheet = false
    }
    LaunchedEffect(previewableFiles, previewUri) {
        if (previewUri != null && previewableFiles.none { it.key == previewUri }) {
            previewUri = null
        }
    }
    LaunchedEffect(previewableBundleFiles, previewBundleFileId) {
        if (previewBundleFileId != null && previewableBundleFiles.none { it.id == previewBundleFileId }) {
            previewBundleFileId = null
        }
    }
    BackHandler {
        when {
            // Only the cancel button leaves a running transfer.
            dt.isSending -> Unit
            dt.phase == DirectTransferPhase.COMPOSE && dt.step == 2 && !dt.returnToDownload ->
                onIntent(ArielIntent.SetDirectStep(1))
            dt.phase == DirectTransferPhase.FAILED -> onIntent(ArielIntent.BackToDirectTargetSelect)
            dt.phase == DirectTransferPhase.SUCCESS -> onIntent(ArielIntent.FinishDirectTransfer)
            else -> onIntent(ArielIntent.LeaveDirectTransfer)
        }
    }

    // Ariel keeps thinking while a transfer runs, also when it retries a failed one.
    val scenePhase = if (dt.isSending) DirectTransferPhase.COMPOSE else dt.phase

    val insets = LocalSafeInsets.current
    val statusBar = insets.asPaddingValues().calculateTopPadding()
    BoxWithConstraints(
        modifier = modifier
            .testTag("direct_transfer_screen")
            .fillMaxSize(),
    ) {
        // Vertical positions are authored for a 915dp tall screen and shrink with shorter ones.
        val scale = (maxHeight / 915.dp).coerceAtMost(1f)
        val contentHeight = (516.dp * scale).coerceAtLeast(MinContentHeight) +
            (statusBar - DesignStatusBar).coerceAtLeast(0.dp)
        val cloudHeight = maxOf(652.dp * scale, contentHeight + 60.dp)
        // The halo may only reach the empty strip under the step buttons.
        val characterHeight = minOf(DesignCharacterHeight * scale, maxHeight - contentHeight + 33.dp).coerceAtLeast(0.dp)

        // The caption and the dots follow Ariel, who stands at the right edge of every screen size.
        val anchored = characterHeight >= MinAnchorCharacterHeight
        val characterScale = characterHeight / DesignCharacterHeight
        val characterLeft = maxWidth + 96.dp - characterHeight
        val characterTop = maxHeight + 16.dp - characterHeight
        // The dots hang from the cloud at full size, so beside a small Ariel they would land on her wing,
        // or on the sparkles of the success artwork. They end at the edge of her artwork there.
        val dotsFitInside = characterHeight >= if (scenePhase == DirectTransferPhase.SUCCESS) 250.dp else 200.dp
        val dotsRight = characterLeft + if (dotsFitInside) 82.5.dp * characterScale else 0.dp
        val dotsLeft = if (anchored) (dotsRight - 44.5.dp).coerceAtLeast(114.dp) else 114.dp
        val captionRight = characterLeft + 32.3f.dp * characterScale - 16.dp
        // How far the caption misses its place beside Ariel because a narrow screen ends. Her head is
        // that much closer to the dots, so they give way toward the cloud's edge.
        val squeeze = if (anchored) (82.3f.dp - captionRight).coerceAtLeast(0.dp) else 0.dp
        // A larger system font widens the caption by this much, which the dots must not move into.
        val captionGrowth = 72.3f.dp * (LocalDensity.current.fontScale - 1f).coerceAtLeast(0f)
        val dotsShift = ((squeeze * 0.85f).coerceAtMost(44.dp) - captionGrowth).coerceAtLeast(0.dp)

        TopCloud(
            Modifier
                .fillMaxWidth()
                .height(cloudHeight),
        )
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .height(contentHeight)
                .windowInsetsPadding(insets.only(WindowInsetsSides.Horizontal))
                .padding(top = statusBar + 4.dp, bottom = 4.dp),
        ) {
            // The pages below bring their own side margins, so that a swipe is not cut off before the screen ends.
            DirectHeader(dt, onIntent, Modifier.padding(horizontal = 14.dp))
            if (dt.isSending) {
                SendingPage(
                    onCancel = { onIntent(ArielIntent.CancelDirectTransfer) },
                    modifier = Modifier
                        .weight(1f)
                        .fillMaxWidth(),
                )
            } else if (state.deviceStatus != DeviceStatus.APPROVED) {
                Box(
                    modifier = Modifier
                        .weight(1f)
                        .padding(horizontal = PageMargin),
                    contentAlignment = Alignment.Center,
                ) {
                    UnapprovedCard(onIntent, buttonTag = "direct_go_connection_button")
                }
            } else {
                val page = Modifier
                    .weight(1f)
                    .fillMaxWidth()
                when (dt.phase) {
                    DirectTransferPhase.COMPOSE -> ComposePager(
                        dt = dt,
                        onIntent = onIntent,
                        onOpenPicker = { showPickerSheet = true },
                        onPreviewLocal = { previewUri = it },
                        onPreviewBundle = { previewBundleFileId = it },
                        loadThumbnail = loadThumbnail,
                        loadSnsThumbnail = loadSnsThumbnail,
                        modifier = page,
                    )
                    DirectTransferPhase.SUCCESS -> SuccessPage(
                        dt = dt,
                        onPreviewLocal = { previewUri = it },
                        onPreviewBundle = { previewBundleFileId = it },
                        loadThumbnail = loadThumbnail,
                        loadSnsThumbnail = loadSnsThumbnail,
                        onConfirm = { onIntent(ArielIntent.FinishDirectTransfer) },
                        modifier = page,
                    )
                    DirectTransferPhase.FAILED -> FailedPage(dt, onIntent, page)
                }
            }
        }

        if (scenePhase != DirectTransferPhase.FAILED) {
            ThoughtDots(
                Modifier
                    .offset(
                        x = dotsLeft - dotsShift,
                        y = cloudHeight - 19.dp - (squeeze * 0.25f).coerceAtMost(10.dp),
                    )
                    .testTag("direct_thought_dots"),
            )
        }
        if (scenePhase == DirectTransferPhase.COMPOSE) {
            // The handwriting font is 33dp tall at this size; CSS centers it on its 23dp line.
            val cloudTop = cloudHeight + 8.dp - 4.9f.dp
            HandCaption(
                if (anchored) {
                    Modifier.placeLeftOf(
                        right = minOf(captionRight, dotsLeft + 18.dp),
                        // Where the left edge stops it over her wing, the caption rises above the tip.
                        top = maxOf(cloudTop, characterTop + 156.1f.dp * characterScale) -
                            squeeze.coerceAtMost(18.5.dp),
                        minLeft = 20.dp,
                    )
                } else {
                    Modifier.offset(x = 20.dp, y = cloudTop)
                },
            )
        }
        val mood = when (scenePhase) {
            DirectTransferPhase.COMPOSE -> DirectPushMood.COMPOSE
            DirectTransferPhase.SUCCESS -> DirectPushMood.SUCCESS
            DirectTransferPhase.FAILED -> DirectPushMood.FAILED
        }
        val character = remember(mood) {
            ArielCharacterAssets.load(context, ArielCharacterAssets.directPushMobilePath(mood))
        }
        if (character != null) {
            Image(
                bitmap = character,
                contentDescription = "아리엘",
                contentScale = ContentScale.Fit,
                modifier = Modifier
                    .align(Alignment.BottomEnd)
                    .wrapContentSize(Alignment.BottomEnd, unbounded = true)
                    .offset(x = 96.dp, y = 16.dp)
                    .size(characterHeight)
                    .testTag("direct_character_image"),
            )
        }
    }

    if (showPickerSheet && !dt.isSending) {
        FilePickerSheet(
            onDismiss = { showPickerSheet = false },
            onPickFiles = {
                showPickerSheet = false
                onIntent(ArielIntent.PickDirectFiles)
            },
            onPickMedia = {
                showPickerSheet = false
                onIntent(ArielIntent.PickDirectMedia)
            },
            bottomInset = insets.asPaddingValues().calculateBottomPadding(),
        )
    }

    val bundlePreviewIndex = previewableBundleFiles.indexOfFirst { it.id == previewBundleFileId }
    if (bundlePreviewIndex >= 0) {
        ImageLightboxDialog(
            files = previewableBundleFiles,
            initialIndex = bundlePreviewIndex,
            downloadEnabled = false,
            loadPreview = loadPreview,
            loadThumbnail = loadThumbnail,
            onDownload = null,
            onDismiss = { previewBundleFileId = null },
        )
    }

    val initialIndex = previewableFiles.indexOfFirst { it.key == previewUri }
    if (initialIndex >= 0) {
        PickedLightboxDialog(
            items = previewableFiles,
            initialIndex = initialIndex,
            removeEnabled = !dt.isSending,
            onRemove = if (dt.phase == DirectTransferPhase.COMPOSE) {
                { removed ->
                    val removedIndex = previewableFiles.indexOfFirst { it.key == removed.key }
                    val remaining = previewableFiles.filterNot { it.key == removed.key }
                    previewUri = remaining.getOrNull(removedIndex.coerceAtMost(remaining.lastIndex))?.key
                    onIntent(
                        when (removed) {
                            is PickedItem.Local -> ArielIntent.RemoveDirectFile(removed.draft.uriString)
                            is PickedItem.Sns -> ArielIntent.RemoveDirectSnsFile(removed.key)
                        },
                    )
                }
            } else {
                null
            },
            onDismiss = { previewUri = null },
            loadThumbnail = { loadLocalDraftThumbnail(context, it.uriString, isVideo = it.isVideoFile()) },
            loadMedia = { loadLocalDraftMedia(context, it.uriString) },
            loadSnsPreview = loadSnsPreview,
            loadSnsThumbnail = loadSnsThumbnail,
        )
    }
}

@Composable
private fun DirectHeader(dt: DirectTransferUiState, onIntent: (ArielIntent) -> Unit, modifier: Modifier) {
    Column(modifier.padding(bottom = 2.dp)) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(end = 6.dp, bottom = 10.dp),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Row(
                horizontalArrangement = Arrangement.spacedBy(6.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                ArielFramelessIconButton(
                    contentDescription = if (dt.returnToDownload) "다운로드로" else "홈으로",
                    onClick = {
                        onIntent(
                            if (dt.phase == DirectTransferPhase.SUCCESS) {
                                ArielIntent.FinishDirectTransfer
                            } else {
                                ArielIntent.LeaveDirectTransfer
                            },
                        )
                    },
                    enabled = !dt.isSending,
                    touchSize = 34.dp,
                    modifier = Modifier.testTag("direct_back_button"),
                ) {
                    ArielIconImage(ArielIcon.ARROW_LEFT, ArielColors.GoldDeep, 20.dp)
                }
                ArielText(
                    text = "직접 전송",
                    size = 18f,
                    weight = FontWeight.ExtraBold,
                    letterSpacingEm = -0.02f,
                    maxLines = 1,
                )
            }
            if (dt.phase == DirectTransferPhase.COMPOSE && !dt.isSending) {
                Row(
                    modifier = Modifier.testTag("direct_step_dots"),
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    StepDot(active = dt.step == 1) { onIntent(ArielIntent.SetDirectStep(1)) }
                    StepDot(active = dt.step == 2) { onIntent(ArielIntent.SetDirectStep(2)) }
                }
            }
        }
        Box(
            Modifier
                .fillMaxWidth()
                .height(1.dp)
                .background(ArielColors.GoldLine.copy(alpha = 0.22f)),
        )
    }
}

@Composable
private fun StepDot(active: Boolean, onClick: () -> Unit) {
    val width by animateDpAsState(if (active) 22.dp else 7.dp, label = "step_dot_width")
    val color by animateColorAsState(
        if (active) ArielColors.GoldRoyal else ArielColors.GoldLine.copy(alpha = 0.34f),
        label = "step_dot_color",
    )
    Box(
        Modifier
            .size(width = width, height = 7.dp)
            .clip(PillShape)
            .background(color)
            .clickable(role = Role.Button, onClick = onClick),
    )
}

/** Ends the content at [right] whatever its width is, unless that would start it before [minLeft]. */
private fun Modifier.placeLeftOf(right: Dp, top: Dp, minLeft: Dp): Modifier = layout { measurable, constraints ->
    val placeable = measurable.measure(constraints.copy(minWidth = 0, minHeight = 0))
    layout(placeable.width, placeable.height) {
        placeable.place(
            x = (right.roundToPx() - placeable.width).coerceAtLeast(minLeft.roundToPx()),
            y = top.roundToPx(),
        )
    }
}

@Composable
private fun HandCaption(modifier: Modifier) {
    val density = LocalDensity.current
    Text(
        text = "전송마법\n구상중...",
        style = cssTextStyle(
            size = 19f,
            color = Color(0xFF2F232C),
            lineHeight = 23.18f,
            family = HandFont,
        ).copy(
            shadow = with(density) {
                Shadow(
                    color = Color(0xFFFFFCF0).copy(alpha = 0.85f),
                    offset = Offset.Zero,
                    blurRadius = 10.dp.toPx(),
                )
            },
        ),
        modifier = modifier.testTag("direct_hand_caption"),
    )
}

@Composable
private fun ComposePager(
    dt: DirectTransferUiState,
    onIntent: (ArielIntent) -> Unit,
    onOpenPicker: () -> Unit,
    onPreviewLocal: (String) -> Unit,
    onPreviewBundle: (String) -> Unit,
    loadThumbnail: suspend (String) -> ByteArray?,
    loadSnsThumbnail: suspend (String) -> ByteArray?,
    modifier: Modifier,
) {
    val pagerState = rememberPagerState(initialPage = (dt.step - 1).coerceIn(0, 1)) { 2 }
    LaunchedEffect(dt.step) {
        val target = (dt.step - 1).coerceIn(0, 1)
        if (pagerState.currentPage != target) pagerState.animateScrollToPage(target)
    }
    LaunchedEffect(pagerState.settledPage) {
        val settledStep = pagerState.settledPage + 1
        if (settledStep != dt.step) onIntent(ArielIntent.SetDirectStep(settledStep))
    }
    HorizontalPager(
        state = pagerState,
        userScrollEnabled = !dt.sns.isExtracting,
        modifier = modifier.testTag("direct_pager"),
    ) { page ->
        if (page == 0) {
            FilesPage(dt, onIntent, onOpenPicker, onPreviewLocal, onPreviewBundle, loadThumbnail, loadSnsThumbnail)
        } else {
            TargetsPage(dt, onIntent)
        }
    }
}

/** Page frame: centered content above a footer row. */
@Composable
private fun DirectPage(
    tag: String,
    title: String,
    titleTag: String,
    modifier: Modifier = Modifier,
    footerArrangement: Arrangement.Horizontal = Arrangement.SpaceBetween,
    /** Stands at the top of the page, above the centered content. */
    notice: (@Composable () -> Unit)? = null,
    footer: @Composable () -> Unit,
    content: @Composable ColumnScope.() -> Unit,
) {
    Column(
        modifier = modifier
            .testTag(tag)
            .fillMaxSize()
            .padding(horizontal = PageMargin),
    ) {
        notice?.invoke()
        Column(
            modifier = Modifier
                .weight(1f)
                .fillMaxWidth()
                .padding(vertical = 6.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp, Alignment.CenterVertically),
        ) {
            ArielText(
                text = title,
                size = 22f,
                weight = FontWeight.ExtraBold,
                lineHeight = 28.6f,
                letterSpacingEm = -0.025f,
                align = TextAlign.Center,
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(bottom = 8.dp)
                    .testTag(titleTag),
            )
            content()
        }
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(start = 6.dp, end = 6.dp, top = 6.dp, bottom = 22.dp)
                .height(44.dp),
            horizontalArrangement = footerArrangement,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            footer()
        }
    }
}

/** Design `.nav-arrow-btn`: text with a round arrow, gold when it moves forward. */
@Composable
private fun ArrowLink(
    text: String,
    forward: Boolean,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
) {
    Row(
        modifier = modifier
            .alpha(if (enabled) 1f else 0.45f)
            .clickable(
                interactionSource = remember { MutableInteractionSource() },
                indication = null,
                enabled = enabled,
                role = Role.Button,
                onClick = onClick,
            )
            .padding(vertical = 4.dp),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (!forward) {
            Box(
                modifier = Modifier
                    .size(36.dp)
                    .background(ArielColors.FieldSurface, CircleShape)
                    .border(1.dp, ArielColors.GoldLine.copy(alpha = 0.56f), CircleShape),
                contentAlignment = Alignment.Center,
            ) {
                ArielIconImage(ArielIcon.ARROW_LEFT, ArielColors.GoldDeep, 17.dp)
            }
        }
        ArielText(
            text = text,
            size = 13.5f,
            weight = FontWeight.Bold,
            color = if (forward) ArielColors.Ink else ArielColors.InkSub,
            maxLines = 1,
        )
        if (forward) {
            Box(
                modifier = Modifier
                    .size(36.dp)
                    .cssShadow(CircleShape, 6.dp, 14.dp, ArielColors.GoldDeep.copy(alpha = 0.28f))
                    .background(ArielBrushes.RoyalButton, CircleShape),
                contentAlignment = Alignment.Center,
            ) {
                ArielIconImage(ArielIcon.ARROW_RIGHT, ArielColors.OnRoyal, 18.dp)
            }
        }
    }
}

private fun sendSummary(dt: DirectTransferUiState): String {
    val count = dt.totalFileCount
    val total = combinedTotalBytesOrNull(dt.bundleFiles, dt.files, dt.sns)
    return if (total == null) "보낼 파일 ${count}개" else "보낼 파일 ${count}개 (${formatBytes(total)})"
}

@Composable
private fun FilesPage(
    dt: DirectTransferUiState,
    onIntent: (ArielIntent) -> Unit,
    onOpenPicker: () -> Unit,
    onPreviewLocal: (String) -> Unit,
    onPreviewBundle: (String) -> Unit,
    loadThumbnail: suspend (String) -> ByteArray?,
    loadSnsThumbnail: suspend (String) -> ByteArray?,
) {
    val context = LocalContext.current.applicationContext
    val items = remember(dt.files, dt.sns) { pickedItems(dt.files, dt.sns) }
    val combinedRailFiles = remember(dt.bundleFiles, items) {
        dt.bundleFiles.map { it.toDirectRailFile("direct") } + items.toRailFiles("direct")
    }
    val isExtracting = dt.sns.isExtracting
    DirectPage(
        tag = "direct_step1_page",
        title = "어떤 파일을 보낼까요?",
        titleTag = "direct_step1_title",
        footerArrangement = Arrangement.End,
        notice = dt.sns.errorMessage?.let { message ->
            { RoseNotice(message, Modifier.padding(top = 12.dp).testTag("direct_sns_error")) }
        },
        footer = {
            ArrowLink(
                text = "보낼 곳 선택하기",
                forward = true,
                enabled = !isExtracting,
                onClick = { onIntent(ArielIntent.SetDirectStep(2)) },
                modifier = Modifier.testTag("direct_next_step_button"),
            )
        },
    ) {
        if (!dt.hasFiles) {
            if (isExtracting) {
                DashedLoadingBox(
                    text = SNS_LOADING_TEXT,
                    modifier = Modifier.testTag("direct_sns_loading"),
                    cancelTag = "direct_sns_cancel_button",
                    onCancel = { onIntent(ArielIntent.CancelDirectSnsExtract) },
                )
            } else {
                DashedBox(
                    icon = ArielIcon.FILE_IMAGE,
                    text = "선택한 파일이 여기에 표시됩니다",
                    onClick = onOpenPicker,
                    modifier = Modifier.testTag("direct_empty_file_placeholder"),
                )
            }
        } else {
            Column {
                FileMetaRow(
                    count = dt.totalFileCount,
                    totalBytes = combinedTotalBytesOrNull(dt.bundleFiles, dt.files, dt.sns),
                    countTag = "direct_file_count",
                ) {
                    ClearFilesLink(
                        enabled = true,
                        onClick = { onIntent(ArielIntent.ClearDirectFiles) },
                        modifier = Modifier.testTag("direct_clear_button"),
                    )
                }
                FileRail(
                    files = combinedRailFiles,
                    loadThumbnail = { card ->
                        if (card.key.startsWith(BUNDLE_KEY_PREFIX)) {
                            val fileId = card.key.removePrefix(BUNDLE_KEY_PREFIX)
                            dt.bundleFiles.find { it.id == fileId }?.let { loadCachedThumbnail(it, loadThumbnail) }
                        } else {
                            loadPickedThumbnail(context, card, items, loadSnsThumbnail)
                        }
                    },
                    onPreview = { card ->
                        if (card.key.startsWith(BUNDLE_KEY_PREFIX)) {
                            onPreviewBundle(card.key.removePrefix(BUNDLE_KEY_PREFIX))
                        } else {
                            onPreviewLocal(card.key)
                        }
                    },
                    action = RailAction.REMOVE,
                    onAction = { card ->
                        if (card.key.startsWith(BUNDLE_KEY_PREFIX)) {
                            onIntent(ArielIntent.RemoveDirectBundleFile(card.key.removePrefix(BUNDLE_KEY_PREFIX)))
                        } else if (card.key.startsWith(SNS_KEY_PREFIX)) {
                            onIntent(ArielIntent.RemoveDirectSnsFile(card.key))
                        } else {
                            onIntent(ArielIntent.RemoveDirectFile(card.key))
                        }
                    },
                    modifier = Modifier.testTag("direct_file_rail"),
                )
            }
        }
        if (isExtracting && dt.hasFiles) {
            // The page has no room for the loading box below the files, so it takes the place of the button.
            SnsLoadingRow(onCancel = { onIntent(ArielIntent.CancelDirectSnsExtract) })
        } else {
            ArielButton(
                text = "파일 선택",
                onClick = onOpenPicker,
                enabled = !isExtracting,
                modifier = Modifier
                    .fillMaxWidth()
                    .testTag("direct_pick_button"),
            )
        }
        dt.errorMessage?.let { RoseNotice(it, Modifier.testTag("direct_error")) }
    }
}

/** One line of the loading box, with its spinner and cancel button. */
@Composable
private fun SnsLoadingRow(onCancel: () -> Unit) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .height(44.dp)
            .testTag("direct_sns_loading"),
        horizontalArrangement = Arrangement.spacedBy(10.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        ArielSpinner(size = 24.dp, strokeWidth = 3.dp)
        ArielText(
            text = SNS_LOADING_TEXT,
            size = 12.5f,
            weight = FontWeight.SemiBold,
            color = ArielColors.InkSub,
            modifier = Modifier.weight(1f),
        )
        ArielButton(
            text = "취소",
            onClick = onCancel,
            height = 32.dp,
            fontSize = 12.5f,
            horizontalPadding = 16.dp,
            modifier = Modifier.testTag("direct_sns_cancel_button"),
        )
    }
}

@Composable
private fun TargetsPage(dt: DirectTransferUiState, onIntent: (ArielIntent) -> Unit) {
    DirectPage(
        tag = "direct_step2_page",
        title = "어디로 보낼까요?",
        titleTag = "direct_step2_title",
        footer = {
            ArrowLink(
                text = "파일 선택",
                forward = false,
                onClick = { onIntent(ArielIntent.SetDirectStep(1)) },
                modifier = Modifier.testTag("direct_prev_step_button"),
            )
            ArielButton(
                text = "전송",
                onClick = {
                    if (dt.targets.isNotEmpty()) onIntent(ArielIntent.SubmitDirectTransfer)
                },
                style = ArielButtonStyle.ROYAL,
                enabled = dt.hasFiles && (dt.targets.isNotEmpty() || dt.isLoadingTargets),
                icon = { ArielIconImage(ArielIcon.SEND, it, 15.dp) },
                modifier = Modifier
                    .widthIn(min = 118.dp)
                    .testTag("direct_submit_button"),
            )
        },
    ) {
        when {
            dt.targets.isNotEmpty() -> LazyColumn(
                modifier = Modifier
                    .testTag("direct_target_list")
                    .weight(1f, fill = false)
                    .fillMaxWidth(),
                verticalArrangement = Arrangement.spacedBy(9.dp),
            ) {
                items(dt.targets, key = { it.id }) { target ->
                    TargetCard(
                        target = target,
                        selected = target.id == dt.selectedTargetId,
                        onClick = { onIntent(ArielIntent.SelectDirectTarget(target.id)) },
                    )
                }
            }
            dt.isLoadingTargets -> DashedLoadingBox(
                text = "전송할 수 있는 기기를 불러오는 중...",
                modifier = Modifier.testTag("direct_targets_loading"),
            )
            dt.errorMessage == null -> DashedBox(
                icon = ArielIcon.SMARTPHONE,
                text = "전송할 수 있는 승인된 기기가 없어요.",
                modifier = Modifier.testTag("direct_targets_empty"),
            )
        }
        ArielText(
            text = sendSummary(dt),
            size = 12f,
            color = ArielColors.InkSub,
            modifier = Modifier.padding(horizontal = 2.dp),
        )
        dt.errorMessage?.let { RoseNotice(it, Modifier.testTag("direct_error")) }
    }
}

@Composable
private fun TargetCard(
    target: DirectTransferTargetDto,
    selected: Boolean,
    onClick: () -> Unit,
) {
    val shape = RoundedCornerShape(16.dp)
    val borderColor = if (selected) ArielColors.GoldRoyal else ArielColors.GoldLine.copy(alpha = 0.36f)
    Row(
        modifier = Modifier
            .testTag("direct_target_${target.id}")
            .fillMaxWidth()
            .then(
                if (selected) {
                    Modifier.cssShadow(shape, 6.dp, 16.dp, ArielColors.GoldRoyal.copy(alpha = 0.14f))
                } else {
                    Modifier
                },
            )
            .clip(shape)
            .background(if (selected) ArielBrushes.SelectedCard else SolidColor(ArielColors.FieldSurface))
            .border(if (selected) 1.33f.dp else 1.dp, borderColor, shape)
            .clickable(role = Role.Button, onClick = onClick)
            .padding(horizontal = 15.dp, vertical = 12.dp),
        horizontalArrangement = Arrangement.spacedBy(12.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Box(
            modifier = Modifier
                .size(40.dp)
                .background(
                    if (selected) ArielBrushes.RoyalButton else SolidColor(ArielColors.GoldTint),
                    RoundedCornerShape(12.dp),
                ),
            contentAlignment = Alignment.Center,
        ) {
            ArielIconImage(
                icon = deviceIcon(target.name, target.model),
                color = if (selected) ArielColors.OnRoyal else ArielColors.GoldDeep,
                size = 20.dp,
            )
        }
        Column(
            modifier = Modifier.weight(1f),
            verticalArrangement = Arrangement.spacedBy(2.dp),
        ) {
            ArielText(
                text = target.name,
                size = 14.5f,
                weight = FontWeight.Bold,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            ArielText(
                text = listOfNotNull(
                    target.model?.takeIf { it.isNotBlank() },
                    if (target.directReceiveEnabled) "자동 수신 켜짐" else "알림으로 수신",
                ).joinToString(", "),
                size = 12f,
                color = ArielColors.InkSub,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
        Box(
            modifier = Modifier
                .size(22.dp)
                .background(if (selected) ArielColors.GoldRoyal else Color.Transparent, CircleShape)
                .border(
                    1.33f.dp,
                    if (selected) ArielColors.GoldRoyal else ArielColors.GoldLine.copy(alpha = 0.5f),
                    CircleShape,
                ),
            contentAlignment = Alignment.Center,
        ) {
            if (selected) ArielIconImage(ArielIcon.CHECK, ArielColors.OnRoyal, 13.dp)
        }
    }
}

/** Design `.direct-sending`: takes the place of the cloud content until the transfer ends. */
@Composable
private fun SendingPage(onCancel: () -> Unit, modifier: Modifier) {
    Column(
        modifier = modifier
            .testTag("direct_sending_view")
            .padding(bottom = 22.dp),
        verticalArrangement = Arrangement.spacedBy(18.dp, Alignment.CenterVertically),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        ArielSpinner(Modifier.testTag("direct_sending_spinner"))
        ArielText(
            text = "전송 중이에요...",
            size = 18f,
            weight = FontWeight.ExtraBold,
            lineHeight = 23.4f,
            letterSpacingEm = -0.02f,
            modifier = Modifier
                .semantics { liveRegion = LiveRegionMode.Polite }
                .testTag("direct_sending_text"),
        )
        ArielButton(
            text = "취소",
            onClick = onCancel,
            modifier = Modifier
                .padding(top = 8.dp)
                .widthIn(min = 118.dp)
                .testTag("direct_cancel_button"),
        )
    }
}

@Composable
private fun SuccessPage(
    dt: DirectTransferUiState,
    onPreviewLocal: (String) -> Unit,
    onPreviewBundle: (String) -> Unit,
    loadThumbnail: suspend (String) -> ByteArray?,
    loadSnsThumbnail: suspend (String) -> ByteArray?,
    onConfirm: () -> Unit,
    modifier: Modifier,
) {
    val context = LocalContext.current.applicationContext
    val items = remember(dt.sentFiles, dt.sentSns) { pickedItems(dt.sentFiles, dt.sentSns) }
    val sentRailFiles = remember(dt.sentBundleFiles, items) {
        dt.sentBundleFiles.map { it.toDirectRailFile("direct_sent") } + items.toRailFiles("direct_sent")
    }
    DirectPage(
        tag = "direct_success_view",
        title = "${formatWithKoreanRo(dt.lastTargetName ?: "기기")} 파일을 보냈어요.",
        titleTag = "direct_success_title",
        modifier = modifier,
        footer = {
            ArielButton(
                text = "확인",
                onClick = onConfirm,
                style = ArielButtonStyle.ROYAL,
                modifier = Modifier
                    .fillMaxWidth()
                    .testTag("direct_success_confirm_button"),
            )
        },
    ) {
        Column {
            FileMetaRow(
                count = sentRailFiles.size,
                totalBytes = combinedTotalBytesOrNull(dt.sentBundleFiles, dt.sentFiles, dt.sentSns),
            ) {
                ArielText("전송 완료", size = 12f, weight = FontWeight.Bold, color = ArielColors.Green)
            }
            FileRail(
                files = sentRailFiles,
                loadThumbnail = { card ->
                    if (card.key.startsWith(BUNDLE_KEY_PREFIX)) {
                        val fileId = card.key.removePrefix(BUNDLE_KEY_PREFIX)
                        dt.sentBundleFiles.find { it.id == fileId }?.let { loadCachedThumbnail(it, loadThumbnail) }
                    } else {
                        loadPickedThumbnail(context, card, items, loadSnsThumbnail)
                    }
                },
                onPreview = { card ->
                    if (card.key.startsWith(BUNDLE_KEY_PREFIX)) {
                        onPreviewBundle(card.key.removePrefix(BUNDLE_KEY_PREFIX))
                    } else {
                        onPreviewLocal(card.key)
                    }
                },
                modifier = Modifier.testTag("direct_success_rail"),
            )
        }
    }
}

@Composable
private fun FailedPage(
    dt: DirectTransferUiState,
    onIntent: (ArielIntent) -> Unit,
    modifier: Modifier,
) {
    val target = dt.targets.find { it.id == dt.selectedTargetId }
    val targetName = dt.lastTargetName ?: target?.name ?: "기기"
    DirectPage(
        tag = "direct_failed_view",
        title = "전송 요청이 실패했어요...",
        titleTag = "direct_failed_title",
        modifier = modifier,
        footer = {
            ArrowLink(
                text = "기기 선택",
                forward = false,
                onClick = { onIntent(ArielIntent.BackToDirectTargetSelect) },
                modifier = Modifier.testTag("direct_failed_device_button"),
            )
            ArielButton(
                text = "재시도",
                onClick = { onIntent(ArielIntent.RetryDirectTransfer) },
                style = ArielButtonStyle.ROYAL,
                icon = { ArielRefreshIcon(it, 15.dp) },
                modifier = Modifier
                    .widthIn(min = 128.dp)
                    .testTag("direct_failed_retry_button"),
            )
        },
    ) {
        val shape = RoundedCornerShape(16.dp)
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .background(ArielColors.RoseSurface, shape)
                .border(1.dp, ArielColors.Rose.copy(alpha = 0.3f), shape)
                .padding(17.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Row(
                horizontalArrangement = Arrangement.spacedBy(10.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Box(
                    modifier = Modifier
                        .size(36.dp)
                        .background(ArielColors.Rose.copy(alpha = 0.12f), RoundedCornerShape(10.dp)),
                    contentAlignment = Alignment.Center,
                ) {
                    ArielIconImage(deviceIcon(targetName, target?.model), ArielColors.Rose, 18.dp)
                }
                Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                    ArielText(
                        text = targetName,
                        size = 14.5f,
                        weight = FontWeight.Bold,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                    ArielText(sendSummary(dt), size = 12f, color = ArielColors.InkSub)
                }
            }
            ArielText(
                text = dt.errorMessage ?: "네트워크 연결이 불안정하거나 서버 응답이 지연됐어요.",
                size = 12.5f,
                color = ArielColors.RoseText,
                lineHeight = 18.75f,
                modifier = Modifier.testTag("direct_failed_reason"),
            )
        }
    }
}
