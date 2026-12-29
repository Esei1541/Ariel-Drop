package com.arieldrop.app.ui.screens

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.DropdownMenu
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.DpOffset
import androidx.compose.ui.unit.dp
import com.arieldrop.app.core.model.BundleDto
import com.arieldrop.app.core.model.DeviceStatus
import com.arieldrop.app.core.model.FileDto
import com.arieldrop.app.ui.components.ArielFramelessIconButton
import com.arieldrop.app.ui.components.ArielIcon
import com.arieldrop.app.ui.components.ArielIconImage
import com.arieldrop.app.ui.components.ArielRefreshIcon
import com.arieldrop.app.ui.components.ArielSpinner
import com.arieldrop.app.ui.components.BundleSearchBar
import com.arieldrop.app.ui.components.CenteredStatus
import com.arieldrop.app.ui.components.FileRail
import com.arieldrop.app.ui.components.ImageLightboxDialog
import com.arieldrop.app.ui.components.RailAction
import com.arieldrop.app.ui.components.RailFile
import com.arieldrop.app.ui.components.SearchBarHeight
import com.arieldrop.app.ui.components.SearchCategoryMenu
import com.arieldrop.app.ui.components.TagChips
import com.arieldrop.app.ui.components.TagSuggestionMenu
import com.arieldrop.app.ui.components.TransferProgressView
import com.arieldrop.app.ui.components.formatBytes
import com.arieldrop.app.ui.components.isDocumentFile
import com.arieldrop.app.ui.components.isVideoFile
import com.arieldrop.app.ui.components.loadCachedThumbnail
import com.arieldrop.app.ui.components.verticalEdgeFade
import com.arieldrop.app.ui.state.ArielIntent
import com.arieldrop.app.ui.state.ArielUiState
import com.arieldrop.app.ui.theme.ArielButton
import com.arieldrop.app.ui.theme.ArielButtonStyle
import com.arieldrop.app.ui.theme.ArielColors
import com.arieldrop.app.ui.theme.ArielText
import com.arieldrop.app.ui.theme.frostedPanel
import com.arieldrop.app.ui.theme.innerCard
import com.arieldrop.app.ui.theme.pullUp
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale

private val BundleDateFormat: DateTimeFormatter = DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm", Locale.US)

private val ListPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 10.dp, bottom = 14.dp)

internal fun formatBundleDate(epochMillis: Long): String =
    BundleDateFormat.format(Instant.ofEpochMilli(epochMillis).atZone(ZoneId.systemDefault()))

/** A bundle without a title is named after its date. */
internal fun bundleDisplayTitle(title: String?, createdAt: Long): String =
    title?.takeIf { it.isNotBlank() } ?: formatBundleDate(createdAt)

internal fun FileDto.isImageFile(): Boolean =
    mimeType.lowercase(Locale.ROOT).startsWith("image/")

/** Files the lightbox can show. */
internal fun FileDto.isPreviewable(): Boolean = isImageFile() || isVideoFile() || isDocumentFile()

private fun FileDto.toRailFile() = RailFile(
    key = id,
    name = originalName,
    sizeBytes = size,
    mimeType = mimeType,
    isImage = isImageFile(),
    isVideo = isVideoFile(),
    isDocument = isDocumentFile(),
    durationSec = durationSec,
    blockTag = "file_block_$id",
    previewTag = "file_preview_$id",
    actionTag = "file_save_$id",
    extensionTag = "file_ext_$id",
)

@Composable
fun DownloadScreen(
    state: ArielUiState,
    onIntent: (ArielIntent) -> Unit,
    loadThumbnail: suspend (String) -> ByteArray?,
    modifier: Modifier = Modifier,
    loadPreview: suspend (FileDto) -> ByteArray? = { null },
) {
    var previewTarget by remember { mutableStateOf<Pair<String, String>?>(null) }
    // Kept out here, so that a refresh does not lose the scroll position.
    val listState = rememberLazyListState()
    val visible = remember(
        state.bundles, state.searchQuery, state.searchTags, state.searchSlots, state.searchActiveSlot,
        state.searchCategory, state.bookmarkOnly,
    ) {
        state.visibleBundles()
    }
    val header: (@Composable RowScope.() -> Unit)? = if (state.isDeleteMode) {
        { DeleteModeHeader(state, hasVisible = visible.isNotEmpty(), onIntent = onIntent) }
    } else {
        null
    }
    val bottomBar: (@Composable () -> Unit)? = if (state.isDeleteMode) {
        { DeleteConfirmBar(state, onIntent) }
    } else {
        null
    }

    InnerScreen(
        title = "다운로드",
        state = state,
        onIntent = onIntent,
        modifier = modifier,
        besideTitle = { StorageBesideTitle(state, onIntent) },
        headerAction = { DownloadActions(state, onIntent) },
        header = header,
        bottomBar = bottomBar,
        keepHeaderBottomGap = state.bundles.isNotEmpty(),
    ) { bodyModifier ->
        when {
            state.bundles.isEmpty() && state.deviceStatus != DeviceStatus.APPROVED ->
                Box(bodyModifier.padding(ListPadding)) {
                    UnapprovedCard(onIntent, buttonTag = "download_go_connection_button")
                }
            // A refresh keeps the list and the search bar that are already there.
            state.isLoadingData && state.bundles.isEmpty() -> StatusCard(
                text = "목록을 불러오는 중이에요...",
                tag = "download_loading",
                modifier = bodyModifier,
                above = { ArielSpinner(size = 36.dp, strokeWidth = 3.5.dp) },
            )
            state.bundles.isEmpty() -> StatusCard(
                text = "저장된 파일 묶음이 없어요",
                tag = "download_empty",
                modifier = bodyModifier,
            )
            else -> BundleBrowser(
                state = state,
                visible = visible,
                listState = listState,
                onIntent = onIntent,
                onPreviewFile = { bundleId, fileId -> previewTarget = bundleId to fileId },
                loadThumbnail = loadThumbnail,
                modifier = bodyModifier,
            )
        }
    }

    previewTarget?.let { (bundleId, fileId) ->
        val images = state.bundles.find { it.id == bundleId }
            ?.files?.sortedBy { it.sortOrder }?.filter { it.isPreviewable() }.orEmpty()
        val initialIndex = images.indexOfFirst { it.id == fileId }
        if (initialIndex >= 0) {
            ImageLightboxDialog(
                files = images,
                initialIndex = initialIndex,
                downloadEnabled = state.activeDownload == null,
                loadPreview = loadPreview,
                loadThumbnail = loadThumbnail,
                onDownload = { file -> onIntent(ArielIntent.DownloadOne(file)) },
                onDismiss = { previewTarget = null },
            )
        }
    }
}

/** Icon buttons for the delete mode, the bookmark filter and the refresh. */
@Composable
private fun DownloadActions(state: ArielUiState, onIntent: (ArielIntent) -> Unit) {
    val hasBundles = !state.isLoadingData && state.bundles.isNotEmpty()
    Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
        ArielFramelessIconButton(
            contentDescription = "일괄 삭제",
            onClick = { onIntent(ArielIntent.EnterDeleteMode) },
            enabled = hasBundles && !state.isDeleting,
            modifier = Modifier.testTag("bulk_delete_mode_btn"),
        ) {
            ArielIconImage(ArielIcon.TRASH, ArielColors.Rose, 18.dp)
        }
        ArielFramelessIconButton(
            contentDescription = "북마크만 보기",
            onClick = { onIntent(ArielIntent.ToggleBookmarkFilter) },
            enabled = hasBundles,
            modifier = Modifier
                .testTag("bookmark_filter_btn")
                .semantics { selected = state.bookmarkOnly }
                .background(
                    if (state.bookmarkOnly) ArielColors.GoldLine.copy(alpha = 0.18f) else Color.Transparent,
                    CircleShape,
                ),
        ) {
            BookmarkIcon(filled = state.bookmarkOnly, size = 18f)
        }
        ArielFramelessIconButton(
            contentDescription = "새로고침",
            onClick = { onIntent(ArielIntent.RefreshDownloads) },
            enabled = !state.isLoadingData,
            disabledAlpha = 1f,
            modifier = Modifier.testTag("download_refresh_button"),
        ) {
            ArielRefreshIcon(ArielColors.GoldDeep, 19.dp, spinning = state.isLoadingData)
        }
    }
}

@Composable
private fun BookmarkIcon(filled: Boolean, size: Float) {
    ArielIconImage(
        icon = if (filled) ArielIcon.BOOKMARK_FILLED else ArielIcon.BOOKMARK,
        color = if (filled) ArielColors.GoldRoyal else ArielColors.InkMuted,
        size = size.dp,
    )
}

/** Cancel on the left, the title in the middle, select all on the right. */
@Composable
private fun RowScope.DeleteModeHeader(
    state: ArielUiState,
    hasVisible: Boolean,
    onIntent: (ArielIntent) -> Unit,
) {
    Box(Modifier.weight(1f), contentAlignment = Alignment.CenterStart) {
        HeaderTextButton(
            text = "취소",
            color = ArielColors.InkSub,
            enabled = !state.isDeleting,
            onClick = { onIntent(ArielIntent.ExitDeleteMode) },
            modifier = Modifier.testTag("delete_mode_cancel_btn"),
        )
    }
    InnerTitle("삭제하기")
    Box(Modifier.weight(1f), contentAlignment = Alignment.CenterEnd) {
        HeaderTextButton(
            text = if (state.allVisibleSelected()) "선택 해제" else "전체 선택",
            color = ArielColors.GoldDeep,
            enabled = hasVisible && !state.isDeleting,
            onClick = { onIntent(ArielIntent.ToggleSelectAllVisible) },
            modifier = Modifier.testTag("delete_select_all_btn"),
        )
    }
}

@Composable
private fun HeaderTextButton(
    text: String,
    color: Color,
    enabled: Boolean,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
) {
    Box(
        modifier = modifier
            .height(36.dp)
            .alpha(if (enabled) 1f else 0.45f)
            .clickable(enabled = enabled, role = Role.Button, onClick = onClick)
            .padding(horizontal = 4.dp),
        contentAlignment = Alignment.Center,
    ) {
        ArielText(text = text, size = 13.5f, weight = FontWeight.Bold, color = color, maxLines = 1)
    }
}

/** Card that fills the rest of the screen with one centered message. */
@Composable
private fun StatusCard(
    text: String,
    tag: String,
    modifier: Modifier,
    above: (@Composable () -> Unit)? = null,
    below: (@Composable () -> Unit)? = null,
) {
    CenteredStatus(
        text = text,
        above = above,
        below = below,
        modifier = modifier
            .padding(ListPadding)
            .testTag(tag)
            .fillMaxSize()
            .innerCard()
            .padding(18.dp),
    )
}

/** Search bar above the list. Its menus lie over the list, which is why everything shares one box. */
@Composable
private fun BundleBrowser(
    state: ArielUiState,
    visible: List<BundleDto>,
    listState: LazyListState,
    onIntent: (ArielIntent) -> Unit,
    onPreviewFile: (bundleId: String, fileId: String) -> Unit,
    loadThumbnail: suspend (String) -> ByteArray?,
    modifier: Modifier,
) {
    val focusManager = LocalFocusManager.current
    val currentOnIntent by rememberUpdatedState(onIntent)
    val menuOpen = state.searchDropdownOpen || state.searchSuggestOpen
    Box(modifier) {
        Column(
            modifier = Modifier
                .fillMaxSize()
                .pointerInput(menuOpen) {
                    if (!menuOpen) return@pointerInput
                    awaitEachGesture {
                        // Consumed, so that the touch only closes the menu instead of also reaching a card.
                        awaitFirstDown(requireUnconsumed = false, pass = PointerEventPass.Initial).consume()
                        currentOnIntent(ArielIntent.SetSearchDropdownOpen(false))
                        currentOnIntent(ArielIntent.SetSearchSuggestOpen(false))
                        focusManager.clearFocus()
                    }
                },
        ) {
            Spacer(Modifier.height(SearchBarHeight + 2.dp))
            val rest = Modifier
                .weight(1f)
                .fillMaxWidth()
            when {
                visible.isNotEmpty() -> LazyColumn(
                    state = listState,
                    modifier = rest
                        .verticalEdgeFade(listState, fadeBottom = if (state.isDeleteMode) 14.dp else 0.dp)
                        .testTag("bundle_list"),
                    contentPadding = ListPadding,
                    verticalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    items(visible, key = { it.id }) { bundle ->
                        BundleCard(
                            bundle = bundle,
                            state = state,
                            onIntent = onIntent,
                            onPreviewFile = { fileId -> onPreviewFile(bundle.id, fileId) },
                            loadThumbnail = loadThumbnail,
                        )
                    }
                }
                state.searchQuery.isBlank() && state.searchTags.isEmpty() &&
                    state.searchSlots.all { it.isBlank() } && state.bookmarkOnly -> StatusCard(
                    text = "북마크된 파일 묶음이 없어요",
                    tag = "download_bookmark_empty",
                    modifier = rest,
                    below = {
                        ArielButton(
                            text = "전체 보기",
                            onClick = { onIntent(ArielIntent.ClearBookmarkFilter) },
                            modifier = Modifier.testTag("bookmark_show_all_btn"),
                        )
                    },
                )
                else -> StatusCard(
                    text = "검색 결과가 없어요",
                    tag = "download_search_empty",
                    modifier = rest,
                    below = {
                        ArielButton(
                            text = "검색 초기화",
                            onClick = { onIntent(ArielIntent.ResetSearch) },
                            modifier = Modifier.testTag("search_reset_btn"),
                        )
                    },
                )
            }
        }
        BundleSearchBar(state, onIntent, Modifier.padding(horizontal = 16.dp))
        val menuPlace = Modifier.padding(start = 16.dp, end = 16.dp, top = SearchBarHeight + 4.dp, bottom = 4.dp)
        if (state.searchDropdownOpen) {
            SearchCategoryMenu(
                selected = state.searchCategory,
                onPick = { onIntent(ArielIntent.SearchCategoryChanged(it)) },
                modifier = menuPlace,
            )
        } else if (state.searchSuggestOpen) {
            val suggestions = remember(
                state.bundles, state.searchTags, state.searchSlots, state.searchActiveSlot, state.bookmarkOnly,
            ) { state.tagSuggestions() }
            if (suggestions.isNotEmpty()) {
                TagSuggestionMenu(
                    suggestions = suggestions,
                    onPick = { onIntent(ArielIntent.PickTagSuggestion(it)) },
                    // Begins behind the category button.
                    modifier = menuPlace.padding(start = 84.dp),
                )
            }
        }
    }
}

@Composable
private fun BundleCard(
    bundle: BundleDto,
    state: ArielUiState,
    onIntent: (ArielIntent) -> Unit,
    onPreviewFile: (String) -> Unit,
    loadThumbnail: suspend (String) -> ByteArray?,
) {
    val deleteMode = state.isDeleteMode
    val selected = deleteMode && bundle.id in state.selectedBundleIds
    val toggleSelection = { onIntent(ArielIntent.ToggleBundleSelection(bundle.id)) }
    Row(
        modifier = Modifier
            .testTag("bundle_card_${bundle.id}")
            .fillMaxWidth()
            .then(
                if (selected) {
                    Modifier.innerCard(Color(0xFFFFF6F8), ArielColors.Rose.copy(alpha = 0.5f))
                } else {
                    Modifier.innerCard()
                },
            )
            .then(
                if (deleteMode) {
                    Modifier.toggleable(
                        value = selected,
                        enabled = !state.isDeleting,
                        role = Role.Checkbox,
                        onValueChange = { toggleSelection() },
                    )
                } else {
                    Modifier
                },
            )
            .padding(horizontal = 16.dp, vertical = 14.dp),
        horizontalArrangement = Arrangement.spacedBy(12.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (deleteMode) SelectionMark(selected, Modifier.testTag("bundle_check_${bundle.id}"))
        Column(Modifier.weight(1f)) {
            BundleHeading(bundle, state, onIntent)
            state.activeDownload?.takeIf { it.bundleId == bundle.id }?.let {
                TransferProgressView(
                    progress = it.progress,
                    modifier = Modifier
                        .padding(bottom = 12.dp)
                        .testTag("download_progress"),
                )
            }
            val files = remember(bundle.files) { bundle.files.sortedBy { it.sortOrder } }
            if (files.isNotEmpty()) {
                FileRail(
                    files = files.map { it.toRailFile() },
                    loadThumbnail = { card ->
                        files.find { it.id == card.key }?.let { loadCachedThumbnail(it, loadThumbnail) }
                    },
                    // Pictures take part in the selection like the rest of the card.
                    onPreview = { if (deleteMode) toggleSelection() else onPreviewFile(it.key) },
                    action = if (deleteMode) RailAction.NONE else RailAction.DOWNLOAD,
                    actionEnabled = state.activeDownload == null,
                    onAction = { card ->
                        files.find { it.id == card.key }?.let { onIntent(ArielIntent.DownloadOne(it)) }
                    },
                    modifier = Modifier.testTag("bundle_file_rail_${bundle.id}"),
                )
            }
            if (!deleteMode) DownloadButtons(bundle, enabled = state.activeDownload == null, onIntent = onIntent)
        }
    }
}

/** Title with its bookmark and more-actions menu, date and size, memo and tags. */
@Composable
private fun BundleHeading(bundle: BundleDto, state: ArielUiState, onIntent: (ArielIntent) -> Unit) {
    var menuOpen by remember(bundle.id, state.isDeleteMode) { mutableStateOf(false) }
    Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        ArielText(
            text = bundleDisplayTitle(bundle.title, bundle.createdAt),
            size = 16f,
            weight = FontWeight.Bold,
            maxLines = 2,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier
                .weight(1f)
                .testTag("bundle_title_${bundle.id}"),
        )
        if (!state.isDeleteMode) {
            Row(horizontalArrangement = Arrangement.spacedBy(2.dp), verticalAlignment = Alignment.CenterVertically) {
                ArielFramelessIconButton(
                    contentDescription = if (bundle.bookmarked) "북마크 해제" else "북마크",
                    onClick = { onIntent(ArielIntent.ToggleBundleBookmark(bundle.id)) },
                    enabled = bundle.id !in state.bookmarkingBundleIds,
                    disabledAlpha = 1f,
                    touchSize = 30.dp,
                    modifier = Modifier.testTag("bundle_bookmark_${bundle.id}"),
                ) {
                    BookmarkIcon(filled = bundle.bookmarked, size = 17f)
                }
                Box {
                    ArielFramelessIconButton(
                        contentDescription = "더보기",
                        onClick = { menuOpen = !menuOpen },
                        touchSize = 30.dp,
                        modifier = Modifier
                            .testTag("bundle_more_btn_${bundle.id}")
                            .background(
                                if (menuOpen) ArielColors.GoldLine.copy(alpha = 0.14f) else Color.Transparent,
                                RoundedCornerShape(10.dp),
                            ),
                    ) {
                        ArielIconImage(
                            icon = ArielIcon.MORE_VERTICAL,
                            color = if (menuOpen) ArielColors.GoldDeep else ArielColors.InkMuted,
                            size = 17.dp,
                        )
                    }
                    DropdownMenu(
                        expanded = menuOpen,
                        onDismissRequest = { menuOpen = false },
                        offset = DpOffset(0.dp, 4.dp),
                        shape = RoundedCornerShape(14.dp),
                        containerColor = ArielColors.FieldSurface,
                        border = BorderStroke(1.dp, ArielColors.GoldLine.copy(alpha = 0.44f)),
                        shadowElevation = 10.dp,
                        modifier = Modifier
                            .widthIn(min = 144.dp)
                            .padding(horizontal = 6.dp)
                            .testTag("bundle_more_menu_${bundle.id}"),
                    ) {
                        BundleMoreMenuItem(
                            icon = ArielIcon.PENCIL,
                            label = "수정",
                            testTag = "bundle_edit_btn_${bundle.id}",
                            onClick = {
                                menuOpen = false
                                onIntent(ArielIntent.OpenBundleEdit(bundle))
                            },
                        )
                        BundleMoreMenuItem(
                            icon = ArielIcon.LINK,
                            label = "외부 공유",
                            testTag = "bundle_share_btn_${bundle.id}",
                            onClick = {
                                menuOpen = false
                                onIntent(ArielIntent.OpenShareForm(bundle))
                            },
                        )
                        BundleMoreMenuItem(
                            icon = ArielIcon.SEND,
                            label = "직접 전송",
                            testTag = "bundle_direct_btn_${bundle.id}",
                            onClick = {
                                menuOpen = false
                                onIntent(ArielIntent.OpenBundleDirectTransfer(bundle))
                            },
                        )
                    }
                }
            }
        } else if (bundle.bookmarked) {
            Box(Modifier.testTag("bundle_bookmark_mark_${bundle.id}")) {
                BookmarkIcon(filled = true, size = 14f)
            }
        }
    }
    Row(
        modifier = Modifier.padding(top = 2.dp, bottom = 10.dp),
        horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        val meta = buildList {
            if (!bundle.title.isNullOrBlank()) add(formatBundleDate(bundle.createdAt))
            add("${bundle.fileCount}개")
            add(formatBytes(bundle.totalSize))
        }
        meta.forEach { ArielText(it, size = 11.5f, color = ArielColors.InkMuted, maxLines = 1) }
    }
    bundle.memo?.takeIf { it.isNotBlank() }?.let { memo ->
        // The design pulls the memo 4dp up into the gap below the meta line.
        ArielText(
            text = memo,
            size = 12.5f,
            color = ArielColors.InkSub,
            lineHeight = 18.125f,
            modifier = Modifier
                .pullUp(4.dp)
                .padding(bottom = 10.dp)
                .testTag("bundle_memo_${bundle.id}"),
        )
    }
    if (bundle.tags.isNotEmpty()) {
        TagChips(
            tags = bundle.tags,
            // In delete mode a tap on a tag selects the card like any other part of it.
            onTagClick = if (state.isDeleteMode) null else { tag -> onIntent(ArielIntent.ClickBundleTag(tag)) },
            modifier = Modifier
                .padding(bottom = 10.dp)
                .testTag("bundle_tags_${bundle.id}"),
        )
    }
}

@Composable
private fun BundleMoreMenuItem(
    icon: ArielIcon,
    label: String,
    testTag: String,
    onClick: () -> Unit,
) {
    Row(
        modifier = Modifier
            .testTag(testTag)
            .fillMaxWidth()
            .height(38.dp)
            .clip(RoundedCornerShape(10.dp))
            .clickable(role = Role.Button, onClick = onClick)
            .padding(horizontal = 11.dp),
        horizontalArrangement = Arrangement.spacedBy(9.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        ArielIconImage(icon = icon, color = ArielColors.GoldDeep, size = 15.dp)
        ArielText(
            text = label,
            size = 13.5f,
            weight = FontWeight.SemiBold,
            color = ArielColors.Ink,
            maxLines = 1,
        )
    }
}

@Composable
private fun SelectionMark(selected: Boolean, modifier: Modifier) {
    Box(
        modifier = modifier
            .size(22.dp)
            .background(if (selected) ArielColors.Rose else ArielColors.FieldSurface, CircleShape)
            .border(
                1.33f.dp,
                if (selected) ArielColors.Rose else ArielColors.GoldLine.copy(alpha = 0.5f),
                CircleShape,
            ),
        contentAlignment = Alignment.Center,
    ) {
        if (selected) ArielIconImage(ArielIcon.CHECK, Color.White, 13.dp)
    }
}

@Composable
private fun DownloadButtons(bundle: BundleDto, enabled: Boolean, onIntent: (ArielIntent) -> Unit) {
    Row(
        modifier = Modifier
            .padding(top = 12.dp)
            .testTag("bundle_actions_${bundle.id}")
            .fillMaxWidth(),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        ArielButton(
            text = "ZIP으로 다운로드",
            onClick = { onIntent(ArielIntent.DownloadZip(bundle)) },
            style = ArielButtonStyle.ROYAL,
            enabled = enabled,
            height = 40.dp,
            fontSize = 13f,
            horizontalPadding = 12.dp,
            modifier = Modifier
                .weight(1f)
                .testTag("bundle_zip_${bundle.id}"),
        )
        ArielButton(
            text = "한 번에 다운로드",
            onClick = { onIntent(ArielIntent.DownloadAll(bundle)) },
            enabled = enabled,
            height = 40.dp,
            fontSize = 13f,
            horizontalPadding = 12.dp,
            modifier = Modifier
                .weight(1f)
                .testTag("bundle_save_all_${bundle.id}"),
        )
    }
}

/** Pinned above the dock in delete mode. It also counts selected bundles that the search hides. */
@Composable
private fun DeleteConfirmBar(state: ArielUiState, onIntent: (ArielIntent) -> Unit) {
    val count = state.selectedBundleIds.size
    val bookmarkedCount = state.selectedBookmarkedCount()
    Column(
        modifier = Modifier
            .testTag("delete_confirm_bar")
            .fillMaxWidth()
            .padding(start = 16.dp, end = 16.dp, top = 6.dp, bottom = 6.dp)
            .frostedPanel()
            .padding(12.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        if (bookmarkedCount > 0) {
            Row(
                horizontalArrangement = Arrangement.spacedBy(6.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                ArielIconImage(ArielIcon.BOOKMARK_FILLED, ArielColors.GoldDeep, 13.dp)
                ArielText(
                    text = "북마크 ${bookmarkedCount}개 포함",
                    size = 12.5f,
                    weight = FontWeight.Bold,
                    color = ArielColors.GoldDeep,
                    maxLines = 1,
                    modifier = Modifier.testTag("delete_bookmarked_count"),
                )
            }
        }
        ArielButton(
            text = if (count > 0) "${count}개 삭제 확인" else "삭제 확인",
            onClick = { onIntent(ArielIntent.ConfirmBatchDelete) },
            style = ArielButtonStyle.ROSE_STRONG,
            enabled = state.canConfirmBatchDelete,
            height = 48.dp,
            modifier = Modifier
                .fillMaxWidth()
                .testTag("delete_confirm_button"),
        )
    }
}
