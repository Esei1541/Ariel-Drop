package com.arieldrop.app.ui.screens

import android.graphics.BitmapFactory
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.pager.HorizontalPager
import androidx.compose.foundation.pager.rememberPagerState
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.nestedscroll.NestedScrollConnection
import androidx.compose.ui.input.nestedscroll.NestedScrollSource
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Velocity
import androidx.compose.ui.unit.dp
import com.arieldrop.app.core.model.DeviceStatus
import com.arieldrop.app.core.model.DirectTransferDto
import com.arieldrop.app.core.model.DirectTransferFileDto
import com.arieldrop.app.core.model.DirectTransferStatus
import com.arieldrop.app.core.model.FileDto
import com.arieldrop.app.ui.components.ArielFramelessIconButton
import com.arieldrop.app.ui.components.ArielIcon
import com.arieldrop.app.ui.components.ArielIconImage
import com.arieldrop.app.ui.components.ArielRefreshIcon
import com.arieldrop.app.ui.components.ArielSpinner
import com.arieldrop.app.ui.components.CenteredStatus
import com.arieldrop.app.ui.components.FileRail
import com.arieldrop.app.ui.components.ImageLightboxDialog
import com.arieldrop.app.ui.components.RailFile
import com.arieldrop.app.ui.components.TransferProgressView
import com.arieldrop.app.ui.components.deviceIcon
import com.arieldrop.app.ui.components.formatBytes
import com.arieldrop.app.ui.components.isDocumentFile
import com.arieldrop.app.ui.components.isVideoFile
import com.arieldrop.app.ui.components.verticalEdgeFade
import com.arieldrop.app.ui.state.ArielIntent
import com.arieldrop.app.ui.state.ArielUiState
import com.arieldrop.app.ui.state.DirectInboxUiState
import com.arieldrop.app.ui.state.TransferTab
import com.arieldrop.app.ui.theme.ArielButton
import com.arieldrop.app.ui.theme.ArielButtonStyle
import com.arieldrop.app.ui.theme.ArielColors
import com.arieldrop.app.ui.theme.ArielText
import com.arieldrop.app.ui.theme.FilterTab
import com.arieldrop.app.ui.theme.PillShape
import com.arieldrop.app.ui.theme.RoseNotice
import com.arieldrop.app.ui.theme.SectionKicker
import com.arieldrop.app.ui.theme.innerCard
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale
import kotlin.math.ceil

private val InboxDateFormatter: DateTimeFormatter =
    DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm", Locale.US).withZone(ZoneId.of("Asia/Seoul"))

private fun formatInboxTime(epochMs: Long): String =
    InboxDateFormatter.format(Instant.ofEpochMilli(epochMs))

private fun formatRemainingTime(expiresAt: Long, nowMs: Long): String {
    val diffMs = expiresAt - nowMs
    return when {
        diffMs <= 60_000L -> "곧 만료"
        diffMs < 3_600_000L -> "${ceil(diffMs / 60_000.0).toLong()}분 남음"
        else -> "${diffMs / 3_600_000L}시간 남음"
    }
}

private fun DirectTransferFileDto.isImageFile(): Boolean =
    mimeType.lowercase(Locale.ROOT).startsWith("image/")

/** Files the lightbox can show. */
private fun DirectTransferFileDto.isPreviewable(): Boolean = isImageFile() || isVideoFile() || isDocumentFile()

private fun DirectTransferFileDto.toInboxRailFile() = RailFile(
    key = id,
    name = originalName,
    sizeBytes = size,
    mimeType = mimeType,
    isImage = isImageFile(),
    isVideo = isVideoFile(),
    isDocument = isDocumentFile(),
    durationSec = durationSec,
    blockTag = "inbox_file_$id",
    previewTag = "inbox_preview_$id",
    actionTag = "",
    extensionTag = "inbox_ext_$id",
)

/** Below the tabs of the transfer list. */
internal val TransferListPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 10.dp, bottom = 14.dp)

/** Absorbs leftover sideways drag on a file rail so dragging it never flips the transfer tab. */
private val BlockParentHorizontalSwipe = object : NestedScrollConnection {
    override fun onPostScroll(consumed: Offset, available: Offset, source: NestedScrollSource): Offset =
        Offset(available.x, 0f)

    override suspend fun onPostFling(consumed: Velocity, available: Velocity): Velocity =
        Velocity(available.x, 0f)
}

private suspend fun decodeInboxThumbnail(bytes: ByteArray?): ImageBitmap? = bytes?.let {
    withContext(Dispatchers.Default) { BitmapFactory.decodeByteArray(it, 0, it.size)?.asImageBitmap() }
}

internal data class TransferStatusStyle(
    val label: String,
    val background: Color,
    val content: Color,
    val dot: Color,
)

/** Something is over and can no longer be used. */
internal fun endedStatusStyle(label: String) = TransferStatusStyle(
    label = label,
    background = Color(0x29948590),
    content = ArielColors.InkSub,
    dot = ArielColors.InkMuted,
)

internal fun activeStatusStyle(label: String) = TransferStatusStyle(
    label = label,
    background = Color(0x1F2F9E66),
    content = Color(0xFF217A4D),
    dot = Color(0xFF2F9E66),
)

private fun statusStyleFor(status: DirectTransferStatus): TransferStatusStyle = when (status) {
    DirectTransferStatus.PENDING -> TransferStatusStyle(
        label = "대기 중",
        background = Color(0x29CEA24E),
        content = ArielColors.GoldDeep,
        dot = ArielColors.GoldRoyal,
    )
    DirectTransferStatus.RECEIVED -> activeStatusStyle("수신 완료")
    DirectTransferStatus.REJECTED -> TransferStatusStyle(
        label = "거절됨",
        background = Color(0x1AC83E5D),
        content = ArielColors.Rose,
        dot = ArielColors.Rose,
    )
    DirectTransferStatus.EXPIRED -> endedStatusStyle("만료됨")
}

@Composable
fun InboxScreen(
    state: ArielUiState,
    onIntent: (ArielIntent) -> Unit,
    loadDirectThumbnail: suspend (String, String) -> ByteArray?,
    loadDirectPreview: suspend (String, FileDto) -> ByteArray?,
    modifier: Modifier = Modifier,
) {
    val inbox = state.directInbox
    val shares = state.shares
    var previewTarget by remember { mutableStateOf<Pair<String, String>?>(null) }

    val tabs = TransferTab.entries
    val pagerState = rememberPagerState(initialPage = tabs.indexOf(state.transferTab).coerceAtLeast(0)) { tabs.size }
    val currentTab by rememberUpdatedState(state.transferTab)
    LaunchedEffect(state.transferTab) {
        val target = tabs.indexOf(state.transferTab).coerceAtLeast(0)
        // A tap that turns back half way leaves currentPage on the target while the pager is between pages.
        if (pagerState.currentPage != target || pagerState.currentPageOffsetFraction != 0f) {
            pagerState.animateScrollToPage(target)
        }
    }
    LaunchedEffect(pagerState.settledPage, pagerState.isScrollInProgress) {
        // A tap during an animation stops the pager between two pages for a moment. Nobody chose that page.
        if (pagerState.isScrollInProgress || pagerState.currentPageOffsetFraction != 0f) return@LaunchedEffect
        val settledTab = tabs.getOrNull(pagerState.settledPage) ?: return@LaunchedEffect
        if (settledTab != currentTab) onIntent(ArielIntent.SetTransferTab(settledTab))
    }

    InnerScreen(
        title = "전송 목록",
        state = state,
        onIntent = onIntent,
        modifier = modifier,
        headerAction = {
            if (state.deviceStatus == DeviceStatus.APPROVED) {
                ArielFramelessIconButton(
                    contentDescription = "새로고침",
                    onClick = { onIntent(ArielIntent.RefreshTransfers) },
                    enabled = !inbox.isLoading && !inbox.isRefreshing && !shares.isLoading && !shares.isRefreshing,
                    disabledAlpha = 1f,
                    modifier = Modifier.testTag("inbox_refresh_button"),
                ) {
                    ArielRefreshIcon(
                        color = ArielColors.GoldDeep,
                        size = 19.dp,
                        spinning = inbox.isRefreshing || shares.isRefreshing,
                    )
                }
            }
        },
        keepHeaderBottomGap = true,
    ) { bodyModifier ->
        Column(bodyModifier.testTag("inbox_screen")) {
            TransferTabs(state, onIntent)
            // The pages bring their own side margins, so that a swipe is not cut off before the screen ends.
            HorizontalPager(
                state = pagerState,
                modifier = Modifier
                    .weight(1f)
                    .fillMaxWidth()
                    .testTag("transfer_pager"),
            ) { page ->
                when {
                    tabs[page] == TransferTab.SHARE ->
                        ShareList(shares, onIntent, Modifier.fillMaxSize())
                    inbox.isLoading && inbox.pending.isEmpty() && inbox.history.isEmpty() -> {
                        CenteredStatus(
                            text = "받은 전송을 불러오는 중이에요...",
                            above = { ArielSpinner(size = 36.dp, strokeWidth = 3.5.dp) },
                            modifier = Modifier
                                .padding(TransferListPadding)
                                .testTag("inbox_loading")
                                .fillMaxSize()
                                .innerCard()
                                .padding(18.dp),
                        )
                    }
                    inbox.pending.isEmpty() && inbox.history.isEmpty() -> {
                        Column(
                            modifier = Modifier
                                .fillMaxSize()
                                .padding(TransferListPadding),
                            verticalArrangement = Arrangement.spacedBy(10.dp),
                        ) {
                            val errorMsg = inbox.errorMessage
                            if (errorMsg != null) {
                                RoseNotice(
                                    message = errorMsg,
                                    modifier = Modifier.testTag("inbox_error_message"),
                                )
                            } else {
                                CenteredStatus(
                                    text = "받은 전송이 없어요",
                                    modifier = Modifier
                                        .weight(1f)
                                        .fillMaxWidth()
                                        .testTag("inbox_empty")
                                        .innerCard()
                                        .padding(18.dp),
                                )
                            }
                        }
                    }
                    else -> {
                        InboxListBody(
                            inbox = inbox,
                            onIntent = onIntent,
                            loadDirectThumbnail = loadDirectThumbnail,
                            onPreview = { transferId, fileId -> previewTarget = transferId to fileId },
                            modifier = Modifier.fillMaxSize(),
                        )
                    }
                }
            }
        }
    }

    val previewPair = previewTarget
    if (previewPair != null) {
        val transfer = inbox.pending.firstOrNull { it.id == previewPair.first }
        if (transfer != null) {
            val images = remember(transfer.files) {
                transfer.files.sortedBy { it.sortOrder }.filter { it.isPreviewable() }.map { it.toFileDto() }
            }
            val initialIndex = images.indexOfFirst { it.id == previewPair.second }
            if (initialIndex >= 0) {
                ImageLightboxDialog(
                    files = images,
                    initialIndex = initialIndex,
                    downloadEnabled = false,
                    loadPreview = { file -> loadDirectPreview(transfer.id, file) },
                    loadThumbnail = { fileId -> loadDirectThumbnail(transfer.id, fileId) },
                    onDownload = null,
                    onDismiss = { previewTarget = null },
                )
            }
        }
    }
}

/** Numbers of the links and of the transfers that are not received yet. A tab that is loading shows none. */
@Composable
private fun TransferTabs(state: ArielUiState, onIntent: (ArielIntent) -> Unit) {
    val shownTab = state.transferTab
    Row(
        modifier = Modifier
            .padding(start = 16.dp, end = 16.dp, top = 4.dp)
            .fillMaxWidth()
            .selectableGroup(),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        TransferTab.entries.forEach { tab ->
            val isShare = tab == TransferTab.SHARE
            val count = if (isShare) state.shares.items.size else state.pendingTransferCount
            val isLoading = shownTab == tab && if (isShare) state.shares.isLoading else state.directInbox.isLoading
            FilterTab(
                text = if (isShare) "공유" else "수신",
                active = shownTab == tab,
                onClick = { onIntent(ArielIntent.SetTransferTab(tab)) },
                role = Role.Tab,
                fontSize = 13.5f,
                count = count.takeIf { it > 0 && !isLoading },
                modifier = Modifier
                    .weight(1f)
                    .testTag(if (isShare) "transfer_tab_share" else "transfer_tab_receive"),
            )
        }
    }
}

@Composable
private fun InboxListBody(
    inbox: DirectInboxUiState,
    onIntent: (ArielIntent) -> Unit,
    loadDirectThumbnail: suspend (String, String) -> ByteArray?,
    onPreview: (String, String) -> Unit,
    modifier: Modifier = Modifier,
) {
    val listState = rememberLazyListState()
    val nowMs = remember(inbox.pending, inbox.isRefreshing) { System.currentTimeMillis() }

    LazyColumn(
        state = listState,
        modifier = modifier
            .verticalEdgeFade(listState)
            .testTag("inbox_list"),
        contentPadding = TransferListPadding,
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        inbox.errorMessage?.let { errorMsg ->
            item(key = "inbox_error") {
                RoseNotice(message = errorMsg, modifier = Modifier.testTag("inbox_error_message"))
            }
        }

        if (inbox.pending.isNotEmpty()) {
            item(key = "section_pending") {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    SectionKicker("PENDING")
                    ArielText(
                        text = "대기 중",
                        size = 13.5f,
                        weight = FontWeight.Bold,
                        maxLines = 1,
                    )
                    Spacer(Modifier.weight(1f))
                    Row(
                        modifier = Modifier
                            .height(28.dp)
                            .background(Color(0xFFFFFAF0), PillShape)
                            .border(1.dp, ArielColors.GoldLine.copy(alpha = 0.32f), PillShape)
                            .padding(start = 9.dp, end = 11.dp)
                            .testTag("inbox_save_chip"),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        ArielIconImage(ArielIcon.FOLDER, ArielColors.GoldDeep, 13.dp)
                        ArielText(
                            text = "저장 위치: ${folderPathLabel(inbox.effectiveSaveLocationLabel)}",
                            size = 11.5f,
                            weight = FontWeight.SemiBold,
                            color = Color(0xFF5C4D58),
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.widthIn(max = 180.dp),
                        )
                    }
                }
            }

            items(inbox.pending, key = { "pending_${it.id}" }) { transfer ->
                InboxPendingCard(
                    transfer = transfer,
                    nowMs = nowMs,
                    isAnyBusy = inbox.activeTransferId != null,
                    isThisAccepting = inbox.activeTransferId == transfer.id && inbox.isAccepting,
                    progress = if (inbox.activeTransferId == transfer.id) inbox.progress else null,
                    cardError = inbox.cardErrors[transfer.id],
                    loadThumbnail = { fileId -> loadDirectThumbnail(transfer.id, fileId) },
                    onPreview = { fileId -> onPreview(transfer.id, fileId) },
                    onAccept = { onIntent(ArielIntent.AcceptInboxTransfer(transfer.id)) },
                    onReject = { onIntent(ArielIntent.RejectInboxTransfer(transfer.id)) },
                )
            }
        }

        if (inbox.history.isNotEmpty()) {
            item(key = "section_history") {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(top = if (inbox.pending.isNotEmpty()) 8.dp else 0.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    SectionKicker("HISTORY")
                    ArielText(
                        text = "최근 이력",
                        size = 13.5f,
                        weight = FontWeight.Bold,
                        maxLines = 1,
                    )
                }
            }

            items(inbox.history, key = { "history_${it.id}" }) { transfer ->
                InboxHistoryCard(
                    transfer = transfer,
                    expanded = transfer.id in inbox.expandedHistoryIds,
                    onToggle = { onIntent(ArielIntent.ToggleInboxHistoryExpand(transfer.id)) },
                )
            }
        }
    }
}

@Composable
internal fun TransferStatusPill(style: TransferStatusStyle) {
    Row(
        modifier = Modifier
            .height(24.dp)
            .background(style.background, PillShape)
            .padding(horizontal = 9.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(5.dp),
    ) {
        Box(
            modifier = Modifier
                .size(6.dp)
                .background(style.dot, CircleShape),
        )
        ArielText(
            text = style.label,
            size = 11.5f,
            weight = FontWeight.Bold,
            color = style.content,
            lineHeight = 11.5f,
            maxLines = 1,
        )
    }
}

@Composable
private fun InboxPendingCard(
    transfer: DirectTransferDto,
    nowMs: Long,
    isAnyBusy: Boolean,
    isThisAccepting: Boolean,
    progress: com.arieldrop.app.core.model.TransferProgress?,
    cardError: String?,
    loadThumbnail: suspend (String) -> ByteArray?,
    onPreview: (String) -> Unit,
    onAccept: () -> Unit,
    onReject: () -> Unit,
) {
    val files = remember(transfer.files) { transfer.files.sortedBy { it.sortOrder } }
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .testTag("inbox_pending_card_${transfer.id}")
            .innerCard()
            .padding(horizontal = 16.dp, vertical = 14.dp),
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Box(
                modifier = Modifier
                    .size(42.dp)
                    .background(ArielColors.GoldTint, RoundedCornerShape(12.dp)),
                contentAlignment = Alignment.Center,
            ) {
                ArielIconImage(deviceIcon(transfer.senderName, null), ArielColors.GoldDeep, 20.dp)
            }
            Column(
                modifier = Modifier.weight(1f),
                verticalArrangement = Arrangement.spacedBy(3.dp),
            ) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    ArielText(
                        text = transfer.senderName,
                        size = 15.5f,
                        weight = FontWeight.Bold,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f),
                    )
                    TransferStatusPill(statusStyleFor(transfer.status))
                }
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    ArielText(
                        text = formatInboxTime(transfer.createdAt),
                        size = 12f,
                        color = ArielColors.InkSub,
                        tabular = true,
                        maxLines = 1,
                    )
                    Box(
                        modifier = Modifier
                            .background(Color(0x29CEA24E), PillShape)
                            .padding(horizontal = 8.dp, vertical = 2.dp),
                    ) {
                        ArielText(
                            text = formatRemainingTime(transfer.expiresAt, nowMs),
                            size = 11f,
                            weight = FontWeight.Bold,
                            color = ArielColors.GoldDeep,
                            tabular = true,
                            maxLines = 1,
                        )
                    }
                }
            }
        }

        ArielText(
            text = "${transfer.fileCount}개 파일, ${formatBytes(transfer.totalSize)}",
            size = 12.5f,
            weight = FontWeight.Bold,
            color = ArielColors.InkSub,
            tabular = true,
            modifier = Modifier.padding(top = 12.dp, bottom = 8.dp),
        )

        if (files.isNotEmpty()) {
            FileRail(
                files = files.map { it.toInboxRailFile() },
                loadThumbnail = { card ->
                    if (files.any { it.id == card.key && it.hasThumbnail }) {
                        decodeInboxThumbnail(loadThumbnail(card.key))
                    } else {
                        null
                    }
                },
                onPreview = { onPreview(it.key) },
                modifier = Modifier
                    .nestedScroll(BlockParentHorizontalSwipe)
                    .testTag("inbox_file_rail_${transfer.id}"),
            )
        }

        progress?.let {
            TransferProgressView(
                progress = it,
                label = "수신 중",
                modifier = Modifier
                    .padding(top = 10.dp)
                    .testTag("inbox_progress_${transfer.id}"),
            )
        }

        cardError?.let {
            RoseNotice(
                message = it,
                modifier = Modifier
                    .padding(top = 10.dp)
                    .testTag("inbox_card_error_${transfer.id}"),
            )
        }

        Row(
            modifier = Modifier
                .padding(top = 12.dp)
                .fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            ArielButton(
                text = "거절",
                onClick = onReject,
                style = ArielButtonStyle.DANGER,
                enabled = !isAnyBusy,
                height = 42.dp,
                modifier = Modifier
                    .weight(1f)
                    .testTag("inbox_reject_btn_${transfer.id}"),
            )
            ArielButton(
                text = if (isThisAccepting) "수신 중..." else "수신하기",
                onClick = onAccept,
                style = ArielButtonStyle.ROYAL,
                enabled = !isAnyBusy,
                height = 42.dp,
                icon = { ArielIconImage(ArielIcon.DOWNLOAD, it, 15.dp) },
                modifier = Modifier
                    .weight(1.5f)
                    .testTag("inbox_accept_btn_${transfer.id}"),
            )
        }
    }
}

@Composable
private fun InboxHistoryCard(
    transfer: DirectTransferDto,
    expanded: Boolean,
    onToggle: () -> Unit,
) {
    val files = remember(transfer.files) { transfer.files.sortedBy { it.sortOrder } }
    val firstFile = files.firstOrNull()
    val restCount = (files.size - 1).coerceAtLeast(0)
    val isMuted = transfer.status != DirectTransferStatus.RECEIVED
    val shownTime = transfer.completedAt ?: transfer.createdAt
    val chevronRotation by animateFloatAsState(
        targetValue = if (expanded) 180f else 0f,
        animationSpec = tween(durationMillis = 240),
        label = "inbox_history_chevron",
    )

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .testTag("inbox_history_card_${transfer.id}")
            .innerCard()
            .clickable(role = Role.Button, onClick = onToggle)
            .padding(horizontal = 16.dp, vertical = 14.dp),
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Box(
                modifier = Modifier
                    .size(36.dp)
                    .background(
                        color = if (isMuted) Color(0x24948590) else ArielColors.GoldTint,
                        shape = RoundedCornerShape(11.dp),
                    ),
                contentAlignment = Alignment.Center,
            ) {
                ArielIconImage(
                    icon = deviceIcon(transfer.senderName, null),
                    color = if (isMuted) ArielColors.InkMuted else ArielColors.GoldDeep,
                    size = 18.dp,
                )
            }
            Column(
                modifier = Modifier.weight(1f),
                verticalArrangement = Arrangement.spacedBy(3.dp),
            ) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    ArielText(
                        text = transfer.senderName,
                        size = 14.5f,
                        weight = FontWeight.Bold,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f),
                    )
                    TransferStatusPill(statusStyleFor(transfer.status))
                }
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    ArielText(
                        text = formatInboxTime(shownTime),
                        size = 12f,
                        color = ArielColors.InkSub,
                        tabular = true,
                        maxLines = 1,
                    )
                    ArielText(
                        text = "${transfer.fileCount}개 파일, ${formatBytes(transfer.totalSize)}",
                        size = 12f,
                        color = ArielColors.InkSub,
                        tabular = true,
                        maxLines = 1,
                    )
                }
            }
        }

        Row(
            modifier = Modifier
                .padding(top = 8.dp)
                .fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Row(
                modifier = Modifier.weight(1f),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(5.dp),
            ) {
                ArielText(
                    text = firstFile?.originalName.orEmpty(),
                    size = 12.5f,
                    weight = FontWeight.SemiBold,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f, fill = false),
                )
                if (restCount > 0) {
                    ArielText(
                        text = "외 ${restCount}개",
                        size = 12.5f,
                        weight = FontWeight.SemiBold,
                        maxLines = 1,
                    )
                }
            }
            Box(
                modifier = Modifier
                    .size(30.dp)
                    .testTag("inbox_history_toggle_${transfer.id}"),
                contentAlignment = Alignment.Center,
            ) {
                ArielIconImage(
                    icon = ArielIcon.CHEVRON_DOWN,
                    color = ArielColors.GoldDeep,
                    size = 17.dp,
                    modifier = Modifier.graphicsLayer { rotationZ = chevronRotation },
                )
            }
        }

        AnimatedVisibility(
            visible = expanded,
            enter = expandVertically(tween(240)) + fadeIn(tween(180)),
            exit = shrinkVertically(tween(240)) + fadeOut(tween(180)),
        ) {
            Column(
                modifier = Modifier
                    .padding(top = 8.dp)
                    .fillMaxWidth()
                    .testTag("inbox_history_files_${transfer.id}"),
            ) {
                files.forEachIndexed { index, file ->
                    Box(
                        modifier = Modifier
                            .fillMaxWidth()
                            .height(1.dp)
                            .background(Color(0xFFF1EAE0)),
                    )
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(
                                top = 9.dp,
                                bottom = if (index == files.lastIndex) 0.dp else 9.dp,
                                start = 2.dp,
                                end = 2.dp,
                            ),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(12.dp),
                    ) {
                        ArielText(
                            text = file.originalName,
                            size = 12.5f,
                            weight = FontWeight.SemiBold,
                            modifier = Modifier.weight(1f),
                        )
                        ArielText(
                            text = formatBytes(file.size),
                            size = 12.5f,
                            color = ArielColors.InkSub,
                            tabular = true,
                            maxLines = 1,
                        )
                    }
                }
            }
        }
    }
}
