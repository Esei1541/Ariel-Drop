package com.arieldrop.app.ui.components

import android.graphics.drawable.Animatable
import android.widget.ImageView
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.asPaddingValues
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.pager.HorizontalPager
import androidx.compose.foundation.pager.PagerState
import androidx.compose.foundation.pager.rememberPagerState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.MutableState
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.compose.ui.window.DialogWindowProvider
import androidx.core.view.WindowCompat
import com.arieldrop.app.core.model.FileDto
import com.arieldrop.app.core.model.UploadFileDraft
import com.arieldrop.app.ui.state.PickedItem
import com.arieldrop.app.ui.theme.ArielButton
import com.arieldrop.app.ui.theme.ArielButtonStyle
import com.arieldrop.app.ui.theme.ArielColors
import com.arieldrop.app.ui.theme.ArielText
import com.arieldrop.app.ui.theme.PillShape
import com.arieldrop.app.ui.theme.innerCard
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.flow.filterNotNull
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.File
import kotlin.math.abs

/** Ink behind everything the lightbox, its video player and its document viewer show. */
internal val LightboxInk = Color(16, 11, 15)
private val TopScrim = Brush.verticalGradient(listOf(LightboxInk.copy(alpha = 0.72f), LightboxInk.copy(alpha = 0f)))
private val BottomScrim = Brush.verticalGradient(listOf(LightboxInk.copy(alpha = 0f), LightboxInk.copy(alpha = 0.85f)))

/** Swallows taps so that pressing a bar or the picture does not close the lightbox. */
@Composable
private fun Modifier.absorbTaps(): Modifier = clickable(
    interactionSource = remember { MutableInteractionSource() },
    indication = null,
    onClick = {},
)

/** Tells whether a finger is down, whoever makes use of it. */
private fun Modifier.watchTouch(touch: MutableState<Boolean>): Modifier = pointerInput(touch) {
    awaitEachGesture {
        awaitFirstDown(requireUnconsumed = false, pass = PointerEventPass.Initial)
        touch.value = true
        try {
            do {
                val event = awaitPointerEvent(PointerEventPass.Final)
            } while (event.changes.any { it.pressed })
        } finally {
            touch.value = false
        }
    }
}

/**
 * Full screen viewer frame: file name with position on top, arrows beside the picture, size and one
 * action at the bottom. Arrows stop at both ends. [counterBadge] stands right of the position.
 *
 * [video] is the current page when that is a video. Its player lives here, because the full screen
 * covers the whole frame, and it ends as soon as another page is the current one.
 *
 * [documentAt] tells which pages are documents. The viewer of one stays until the next page has come to
 * rest: a swipe that began on the document runs through it, and would end with it halfway.
 */
@Composable
private fun LightboxFrame(
    dialogTag: String,
    fileName: String,
    sizeBytes: Long,
    pagerState: PagerState,
    pageKey: ((Int) -> Any)?,
    onDismiss: () -> Unit,
    action: (@Composable () -> Unit)?,
    counterBadge: (@Composable () -> Unit)? = null,
    video: LightboxVideo? = null,
    documentAt: (index: Int) -> LightboxDocument? = { null },
    page: @Composable (index: Int, player: VideoPlaybackController?, viewer: DocumentController?) -> Unit,
) {
    val count = pagerState.pageCount
    val index = pagerState.currentPage.coerceIn(0, count - 1)
    val scope = rememberCoroutineScope()
    val player = video?.let { key(it.key) { rememberVideoPlayback(it) } }
    val touch = remember { mutableStateOf(false) }
    var restingPage by remember { mutableIntStateOf(pagerState.currentPage) }
    LaunchedEffect(pagerState) {
        snapshotFlow {
            val isResting = !touch.value && !pagerState.isScrollInProgress &&
                abs(pagerState.currentPageOffsetFraction) < 0.01f
            pagerState.currentPage.takeIf { isResting }
        }.filterNotNull().collect { restingPage = it }
    }
    val restingIndex = restingPage.coerceIn(0, count - 1)
    val viewer = documentAt(restingIndex)?.let { key(it.key) { rememberDocumentController(it) } }
    Dialog(
        onDismissRequest = { if (player?.handleBack() != true && viewer?.handleBack() != true) onDismiss() },
        properties = DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false),
    ) {
        val window = (LocalView.current.parent as? DialogWindowProvider)?.window
        SideEffect {
            if (window != null) {
                window.setDimAmount(0f)
                WindowCompat.getInsetsController(window, window.decorView).apply {
                    isAppearanceLightStatusBars = false
                    isAppearanceLightNavigationBars = false
                }
            }
        }
        if (player?.isFullscreen == true) {
            Box(Modifier.testTag(dialogTag)) { VideoFullscreenOverlay(player) }
            return@Dialog
        }
        if (viewer?.isFullscreen == true) {
            Box(Modifier.testTag(dialogTag)) { DocumentFullscreen(viewer) }
            return@Dialog
        }
        val insets = WindowInsets.safeDrawing
        val bars = insets.asPaddingValues()
        Column(
            modifier = Modifier
                .testTag(dialogTag)
                .fillMaxSize()
                .background(LightboxInk.copy(alpha = if (documentAt(index) != null) 0.96f else 0.92f))
                .clickable(
                    interactionSource = remember { MutableInteractionSource() },
                    indication = null,
                    onClick = onDismiss,
                )
                .windowInsetsPadding(insets.only(WindowInsetsSides.Horizontal)),
        ) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .background(TopScrim)
                    .absorbTaps()
                    .padding(
                        start = 18.dp,
                        end = 18.dp,
                        top = bars.calculateTopPadding() + 6.dp,
                        bottom = 14.dp,
                    ),
                horizontalArrangement = Arrangement.spacedBy(12.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Column(
                    modifier = Modifier.weight(1f),
                    verticalArrangement = Arrangement.spacedBy(2.dp),
                ) {
                    ArielText(
                        text = fileName,
                        size = 14f,
                        weight = FontWeight.Bold,
                        color = ArielColors.OnRoyal,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.testTag("lightbox_filename"),
                    )
                    Row(
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        ArielText(
                            text = "${index + 1} / $count",
                            size = 12f,
                            color = Color(255, 244, 214).copy(alpha = 0.72f),
                            maxLines = 1,
                            modifier = Modifier.testTag("lightbox_counter"),
                        )
                        counterBadge?.invoke()
                    }
                }
                ArielFramelessIconButton(
                    contentDescription = "닫기",
                    onClick = onDismiss,
                    touchSize = 38.dp,
                    modifier = Modifier.testTag("lightbox_close_button"),
                ) {
                    ArielIconImage(ArielIcon.CLOSE, ArielColors.OnRoyal, 22.dp)
                }
            }
            Row(
                modifier = Modifier
                    .weight(1f)
                    .fillMaxWidth()
                    .padding(horizontal = 12.dp),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                LightboxArrow(
                    icon = ArielIcon.CHEVRON_LEFT,
                    description = "이전 파일",
                    enabled = index > 0,
                    tag = "lightbox_prev_button",
                    onClick = { scope.launch { pagerState.animateScrollToPage(index - 1) } },
                )
                HorizontalPager(
                    state = pagerState,
                    key = pageKey,
                    userScrollEnabled = count > 1,
                    beyondViewportPageCount = 1,
                    modifier = Modifier
                        .weight(1f)
                        .fillMaxHeight()
                        .watchTouch(touch)
                        .testTag("lightbox_pager"),
                ) { page(it, player.takeIf { _ -> it == index }, viewer.takeIf { _ -> it == restingIndex }) }
                LightboxArrow(
                    icon = ArielIcon.CHEVRON_RIGHT,
                    description = "다음 파일",
                    enabled = index < count - 1,
                    tag = "lightbox_next_button",
                    onClick = { scope.launch { pagerState.animateScrollToPage(index + 1) } },
                )
            }
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .background(BottomScrim)
                    .absorbTaps()
                    .padding(
                        start = 24.dp,
                        end = 24.dp,
                        top = 18.dp,
                        bottom = maxOf(28.dp, bars.calculateBottomPadding() + 8.dp),
                    ),
                horizontalArrangement = Arrangement.spacedBy(12.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                ArielText(
                    text = if (sizeBytes >= 0L) formatBytes(sizeBytes) else "",
                    size = 13f,
                    weight = FontWeight.SemiBold,
                    color = Color(255, 248, 224).copy(alpha = 0.86f),
                    maxLines = 1,
                    modifier = Modifier
                        .weight(1f)
                        .testTag("lightbox_size"),
                )
                action?.invoke()
            }
        }
    }
}

@Composable
private fun LightboxArrow(
    icon: ArielIcon,
    description: String,
    enabled: Boolean,
    tag: String,
    onClick: () -> Unit,
) {
    ArielFramelessIconButton(
        contentDescription = description,
        onClick = onClick,
        enabled = enabled,
        touchSize = 44.dp,
        disabledAlpha = 0.22f,
        modifier = Modifier.testTag(tag),
    ) {
        ArielIconImage(icon, ArielColors.OnRoyal.copy(alpha = 0.92f), 28.dp)
    }
}

@Composable
fun ImageLightboxDialog(
    files: List<FileDto>,
    initialIndex: Int,
    downloadEnabled: Boolean,
    loadPreview: suspend (FileDto) -> ByteArray?,
    loadThumbnail: suspend (String) -> ByteArray?,
    onDownload: ((FileDto) -> Unit)?,
    onDismiss: () -> Unit,
) {
    if (files.isEmpty()) return

    val context = LocalContext.current
    val cacheDir = remember(context) { context.cacheDir }
    val dialogScope = rememberCoroutineScope()
    val pagerState = rememberPagerState(initialPage = initialIndex.coerceIn(0, files.lastIndex)) { files.size }
    val inFlight = remember(files) { mutableMapOf<String, Deferred<ByteArray?>>() }

    suspend fun getOrFetchPreview(file: FileDto): ByteArray? {
        val key = PreviewByteCache.key(file)
        PreviewByteCache.get(cacheDir, key)?.let { return it }

        val target = synchronized(inFlight) {
            inFlight[key] ?: run {
                lateinit var created: Deferred<ByteArray?>
                created = dialogScope.async(start = CoroutineStart.LAZY) {
                    try {
                        loadPreview(file)?.also { bytes ->
                            PreviewByteCache.put(cacheDir, key, bytes)
                        }
                    } finally {
                        synchronized(inFlight) {
                            if (inFlight[key] === created) {
                                inFlight.remove(key)
                            }
                        }
                    }
                }
                inFlight[key] = created
                created
            }
        }
        return target.await()
    }

    LaunchedEffect(pagerState.currentPage, files) {
        if (files.size <= 1) return@LaunchedEffect
        val neighbors = listOf(pagerState.currentPage - 1, pagerState.currentPage + 1)
            .filter { it in files.indices }
        for (neighborIndex in neighbors) {
            val neighbor = files[neighborIndex]
            // A preview of a video or a document would be the whole file.
            if (neighbor.isVideoFile() || neighbor.isDocumentFile()) continue
            launch {
                runCatching { getOrFetchPreview(neighbor) }
            }
        }
    }

    val currentIndex = pagerState.currentPage.coerceIn(0, files.lastIndex)
    val currentFile = files[currentIndex]
    LightboxFrame(
        dialogTag = "lightbox_dialog",
        fileName = currentFile.originalName,
        sizeBytes = currentFile.size,
        pagerState = pagerState,
        pageKey = null,
        onDismiss = onDismiss,
        action = onDownload?.let { download ->
            {
                ArielButton(
                    text = "다운로드",
                    onClick = { download(currentFile) },
                    style = ArielButtonStyle.ROYAL,
                    enabled = downloadEnabled,
                    height = 38.dp,
                    fontSize = 13f,
                    icon = {
                        ArielIconImage(
                            ArielIcon.DOWNLOAD,
                            it,
                            15.dp,
                            Modifier.testTag("lightbox_download_icon"),
                        )
                    },
                    modifier = Modifier.testTag("lightbox_save_button"),
                )
            }
        },
        video = currentFile.takeIf { it.isVideoFile() }?.toLightboxVideo(),
        documentAt = { files.getOrNull(it)?.toLightboxDocument() },
    ) { page, player, viewer ->
        LightboxPage(
            file = files[page],
            page = page,
            isCurrentPage = page == currentIndex,
            player = player,
            viewer = viewer,
            cacheDir = cacheDir,
            fetchPreview = ::getOrFetchPreview,
            loadThumbnail = loadThumbnail,
        )
    }
}

@Composable
private fun LightboxPage(
    file: FileDto,
    page: Int,
    isCurrentPage: Boolean,
    player: VideoPlaybackController?,
    viewer: DocumentController?,
    cacheDir: File?,
    fetchPreview: suspend (FileDto) -> ByteArray?,
    loadThumbnail: suspend (String) -> ByteArray?,
) {
    if (file.isVideoFile()) {
        VideoPage(file.toLightboxVideo(), page, player) { loadCachedThumbnail(file, loadThumbnail) }
        return
    }
    if (file.isDocumentFile()) {
        DocumentPage(page, viewer)
        return
    }
    val loadState by produceState<LightboxLoadState>(
        initialValue = LightboxLoadState.Loading,
        file.id,
        file.sha256,
    ) {
        val previewKey = PreviewByteCache.key(file)
        val cachedPreviewBytes = PreviewByteCache.getMemory(previewKey)
        if (cachedPreviewBytes != null) {
            val media = withContext(Dispatchers.Default) { decodeLightboxMedia(cachedPreviewBytes) }
            if (media != null) {
                value = LightboxLoadState.Ready(media)
                return@produceState
            }
            PreviewByteCache.remove(cacheDir, previewKey)
        }

        // Instant cached thumbnail placeholder so the user sees the image at 0ms while preview loads.
        val thumbKey = ThumbnailByteCache.key(file)
        val cachedThumbBytes = ThumbnailByteCache.get(thumbKey)
        val placeholderBitmap = cachedThumbBytes?.let { bytes ->
            withContext(Dispatchers.Default) { decodeSampledImageBitmap(bytes) }
        }
        value = if (placeholderBitmap != null) {
            LightboxLoadState.Placeholder(placeholderBitmap)
        } else {
            LightboxLoadState.Loading
        }

        val previewBytes = runCatching { fetchPreview(file) }.getOrNull()
        val previewMedia = previewBytes?.let { bytes ->
            withContext(Dispatchers.Default) { decodeLightboxMedia(bytes) }
        }
        if (previewMedia != null) {
            value = LightboxLoadState.Ready(previewMedia)
            return@produceState
        }
        if (previewBytes != null) {
            PreviewByteCache.remove(cacheDir, previewKey)
        }

        if (placeholderBitmap != null) {
            value = LightboxLoadState.Ready(LightboxMedia.Static(placeholderBitmap))
            return@produceState
        }

        if (file.hasThumbnail) {
            val thumbBytes = runCatching { loadThumbnail(file.id) }.getOrNull()
                ?.also { ThumbnailByteCache.put(thumbKey, it) }
            val thumbBitmap = thumbBytes?.let { bytes ->
                withContext(Dispatchers.Default) { decodeSampledImageBitmap(bytes) }
            }
            if (thumbBitmap != null) {
                value = LightboxLoadState.Ready(LightboxMedia.Static(thumbBitmap))
                return@produceState
            }
        }

        value = LightboxLoadState.Unavailable
    }

    LightboxMediaStage(
        loadState = loadState,
        contentDescription = file.originalName,
        page = page,
        isCurrentPage = isCurrentPage,
    )
}

/** A video never goes through the preview cache. Only its thumbnail is loaded before it is played. */
@Composable
private fun VideoPage(
    video: LightboxVideo,
    page: Int,
    player: VideoPlaybackController?,
    loadPoster: suspend () -> ImageBitmap?,
) {
    val poster by produceState<ImageBitmap?>(null, video.key) {
        value = runCatching { loadPoster() }.getOrNull()
    }
    SideEffect { player?.poster = poster }
    VideoLightboxPlayer(
        controller = player,
        video = video,
        poster = poster,
        modifier = Modifier.testTag(if (player != null) "lightbox_video" else "lightbox_video_page_$page"),
    )
}

/** Only the document that has come to rest is loaded. One beside it shows its empty frame while it slides in. */
@Composable
private fun DocumentPage(page: Int, viewer: DocumentController?) {
    DocumentLightboxViewer(
        controller = viewer,
        modifier = Modifier.testTag(if (viewer != null) "lightbox_document" else "lightbox_document_page_$page"),
    )
}

/** Picked and extracted files of the upload and the direct transfer screen in one row. */
@Composable
internal fun PickedLightboxDialog(
    items: List<PickedItem>,
    initialIndex: Int,
    removeEnabled: Boolean,
    onRemove: ((PickedItem) -> Unit)?,
    onDismiss: () -> Unit,
    loadThumbnail: suspend (UploadFileDraft) -> ImageBitmap?,
    loadMedia: suspend (UploadFileDraft) -> LightboxMedia?,
    loadSnsPreview: suspend (FileDto) -> ByteArray? = { null },
    loadSnsThumbnail: suspend (String) -> ByteArray? = { null },
) {
    if (items.isEmpty()) return

    val context = LocalContext.current
    val cacheDir = remember(context) { context.cacheDir }
    val pagerState = rememberPagerState(initialPage = initialIndex.coerceIn(0, items.lastIndex)) { items.size }
    LaunchedEffect(items.size) {
        if (pagerState.currentPage > items.lastIndex) {
            pagerState.scrollToPage(items.lastIndex)
        }
    }

    val currentIndex = pagerState.currentPage.coerceIn(0, items.lastIndex)
    val current = items[currentIndex]
    LightboxFrame(
        dialogTag = "upload_lightbox_dialog",
        fileName = when (current) {
            is PickedItem.Local -> current.draft.displayName
            is PickedItem.Sns -> current.item.file.originalName
        },
        sizeBytes = when (current) {
            is PickedItem.Local -> current.draft.sizeBytes
            is PickedItem.Sns -> current.item.file.size
        },
        pagerState = pagerState,
        pageKey = { index -> items.getOrNull(index)?.key ?: "removed_$index" },
        onDismiss = onDismiss,
        action = onRemove?.let { remove ->
            {
                ArielButton(
                    text = "목록에서 제거",
                    onClick = { remove(current) },
                    style = ArielButtonStyle.DANGER,
                    enabled = removeEnabled,
                    height = 38.dp,
                    fontSize = 13f,
                    icon = { ArielIconImage(ArielIcon.TRASH, it, 15.dp) },
                    modifier = Modifier.testTag("upload_lightbox_remove_button"),
                )
            }
        },
        video = when (current) {
            is PickedItem.Local -> current.draft.takeIf { it.isVideoFile() }?.toLightboxVideo()
            is PickedItem.Sns -> current.item.toFileDto().takeIf { it.isVideoFile() }?.toLightboxVideo()
        },
        documentAt = { (items.getOrNull(it) as? PickedItem.Local)?.draft?.toLightboxDocument() },
    ) { page, player, viewer ->
        when (val picked = items.getOrNull(page) ?: return@LightboxFrame) {
            is PickedItem.Local -> DraftLightboxPage(
                draft = picked.draft,
                page = page,
                isCurrentPage = page == currentIndex,
                player = player,
                viewer = viewer,
                loadThumbnail = loadThumbnail,
                loadMedia = loadMedia,
            )
            is PickedItem.Sns -> LightboxPage(
                file = picked.item.toFileDto(),
                page = page,
                isCurrentPage = page == currentIndex,
                player = player,
                viewer = viewer,
                cacheDir = cacheDir,
                fetchPreview = { file ->
                    val key = PreviewByteCache.key(file)
                    PreviewByteCache.get(cacheDir, key)
                        ?: loadSnsPreview(file)?.also { PreviewByteCache.put(cacheDir, key, it) }
                },
                loadThumbnail = loadSnsThumbnail,
            )
        }
    }
}

@Composable
private fun DraftLightboxPage(
    draft: UploadFileDraft,
    page: Int,
    isCurrentPage: Boolean,
    player: VideoPlaybackController?,
    viewer: DocumentController?,
    loadThumbnail: suspend (UploadFileDraft) -> ImageBitmap?,
    loadMedia: suspend (UploadFileDraft) -> LightboxMedia?,
) {
    if (draft.isVideoFile()) {
        VideoPage(draft.toLightboxVideo(), page, player) { loadThumbnail(draft) }
        return
    }
    if (draft.isDocumentFile()) {
        DocumentPage(page, viewer)
        return
    }
    val loadState by produceState<LightboxLoadState>(LightboxLoadState.Loading, draft.uriString) {
        val cachedThumb = LocalDraftThumbnailCache.get(draft.uriString)
        if (cachedThumb != null) {
            value = LightboxLoadState.Placeholder(cachedThumb)
        }
        val media = runCatching { loadMedia(draft) }.getOrNull()
        if (media != null) {
            value = LightboxLoadState.Ready(media)
            return@produceState
        }
        val fallbackThumb = cachedThumb ?: runCatching { loadThumbnail(draft) }.getOrNull()
        value = if (fallbackThumb != null) {
            LightboxLoadState.Ready(LightboxMedia.Static(fallbackThumb))
        } else {
            LightboxLoadState.Unavailable
        }
    }
    LightboxMediaStage(
        loadState = loadState,
        contentDescription = draft.displayName,
        page = page,
        isCurrentPage = isCurrentPage,
    )
}

/** Picture, video or document of the edit screen: one that is stored already, or one picked just now. */
internal sealed interface EditLightboxImage {
    val key: String

    data class Existing(val file: FileDto, val markedForDelete: Boolean) : EditLightboxImage {
        override val key: String get() = file.id
    }

    data class New(val draft: UploadFileDraft) : EditLightboxImage {
        override val key: String get() = draft.uriString
    }
}

/** Shows stored and new files in one row. A stored one is only marked, a new one leaves the list. */
@Composable
internal fun BundleEditLightboxDialog(
    images: List<EditLightboxImage>,
    initialIndex: Int,
    actionEnabled: Boolean,
    onToggleDelete: (FileDto) -> Unit,
    onRemoveNew: (UploadFileDraft) -> Unit,
    onDismiss: () -> Unit,
    loadPreview: suspend (FileDto) -> ByteArray?,
    loadThumbnail: suspend (String) -> ByteArray?,
    loadDraftThumbnail: suspend (UploadFileDraft) -> ImageBitmap?,
    loadDraftMedia: suspend (UploadFileDraft) -> LightboxMedia?,
) {
    if (images.isEmpty()) return

    val context = LocalContext.current
    val cacheDir = remember(context) { context.cacheDir }
    val pagerState = rememberPagerState(initialPage = initialIndex.coerceIn(0, images.lastIndex)) { images.size }
    LaunchedEffect(images.size) {
        if (pagerState.currentPage > images.lastIndex) {
            pagerState.scrollToPage(images.lastIndex)
        }
    }

    val currentIndex = pagerState.currentPage.coerceIn(0, images.lastIndex)
    val current = images[currentIndex]
    val marked = current is EditLightboxImage.Existing && current.markedForDelete
    LightboxFrame(
        dialogTag = "edit_lightbox_dialog",
        fileName = when (current) {
            is EditLightboxImage.Existing -> current.file.originalName
            is EditLightboxImage.New -> current.draft.displayName
        },
        sizeBytes = when (current) {
            is EditLightboxImage.Existing -> current.file.size
            is EditLightboxImage.New -> current.draft.sizeBytes
        },
        pagerState = pagerState,
        pageKey = { index -> images.getOrNull(index)?.key ?: "removed_$index" },
        onDismiss = onDismiss,
        action = {
            ArielButton(
                text = when {
                    current is EditLightboxImage.New -> "목록에서 제거"
                    marked -> "삭제 취소"
                    else -> "삭제 예정으로 표시"
                },
                onClick = {
                    when (current) {
                        is EditLightboxImage.Existing -> onToggleDelete(current.file)
                        is EditLightboxImage.New -> onRemoveNew(current.draft)
                    }
                },
                style = if (marked) ArielButtonStyle.PEARL else ArielButtonStyle.DANGER,
                enabled = actionEnabled,
                height = 38.dp,
                fontSize = 13f,
                icon = { ArielIconImage(if (marked) ArielIcon.ROTATE_CCW else ArielIcon.TRASH, it, 15.dp) },
                modifier = Modifier.testTag("edit_lightbox_action_button"),
            )
        },
        counterBadge = if (marked) {
            {
                ArielText(
                    text = "삭제 예정",
                    size = 10.5f,
                    weight = FontWeight.Bold,
                    color = ArielColors.OnRoyal,
                    maxLines = 1,
                    modifier = Modifier
                        .background(ArielColors.Rose, PillShape)
                        .padding(horizontal = 8.dp, vertical = 3.dp)
                        .testTag("edit_lightbox_marked_badge"),
                )
            }
        } else {
            null
        },
        video = when (current) {
            is EditLightboxImage.Existing -> current.file.takeIf { it.isVideoFile() }?.toLightboxVideo()
            is EditLightboxImage.New -> current.draft.takeIf { it.isVideoFile() }?.toLightboxVideo()
        },
        documentAt = {
            when (val image = images.getOrNull(it)) {
                is EditLightboxImage.Existing -> image.file.toLightboxDocument()
                is EditLightboxImage.New -> image.draft.toLightboxDocument()
                null -> null
            }
        },
    ) { page, player, viewer ->
        when (val image = images.getOrNull(page) ?: return@LightboxFrame) {
            is EditLightboxImage.Existing -> LightboxPage(
                file = image.file,
                page = page,
                isCurrentPage = page == currentIndex,
                player = player,
                viewer = viewer,
                cacheDir = cacheDir,
                fetchPreview = { file ->
                    val key = PreviewByteCache.key(file)
                    PreviewByteCache.get(cacheDir, key)
                        ?: loadPreview(file)?.also { PreviewByteCache.put(cacheDir, key, it) }
                },
                loadThumbnail = loadThumbnail,
            )
            is EditLightboxImage.New -> DraftLightboxPage(
                draft = image.draft,
                page = page,
                isCurrentPage = page == currentIndex,
                player = player,
                viewer = viewer,
                loadThumbnail = loadDraftThumbnail,
                loadMedia = loadDraftMedia,
            )
        }
    }
}

@Composable
private fun LightboxMediaStage(
    loadState: LightboxLoadState,
    contentDescription: String,
    page: Int,
    isCurrentPage: Boolean,
) {
    val imageTag = if (isCurrentPage) "lightbox_image" else "lightbox_image_page_$page"
    val loadingTag = if (isCurrentPage) "lightbox_loading" else "lightbox_loading_page_$page"
    val unavailableTag = if (isCurrentPage) "lightbox_unavailable" else "lightbox_unavailable_page_$page"

    Box(
        modifier = Modifier.fillMaxSize(),
        contentAlignment = Alignment.Center,
    ) {
        when (val state = loadState) {
            LightboxLoadState.Loading -> {
                ArielText(
                    text = "불러오는 중",
                    size = 14f,
                    color = ArielColors.OnRoyal,
                    modifier = Modifier.testTag(loadingTag),
                )
            }
            is LightboxLoadState.Placeholder -> {
                Image(
                    bitmap = state.bitmap,
                    contentDescription = contentDescription,
                    contentScale = ContentScale.Fit,
                    modifier = Modifier
                        .fillMaxSize()
                        .absorbTaps()
                        .testTag(imageTag),
                )
            }
            is LightboxLoadState.Ready -> {
                when (val media = state.media) {
                    is LightboxMedia.Static -> {
                        Image(
                            bitmap = media.bitmap,
                            contentDescription = contentDescription,
                            contentScale = ContentScale.Fit,
                            modifier = Modifier
                                .fillMaxSize()
                                .absorbTaps()
                                .testTag(imageTag),
                        )
                    }
                    is LightboxMedia.Animated -> {
                        val animatable = media.drawable as? Animatable
                        DisposableEffect(media.drawable, isCurrentPage) {
                            if (isCurrentPage) {
                                animatable?.start()
                            } else {
                                animatable?.stop()
                            }
                            onDispose {
                                animatable?.stop()
                            }
                        }
                        AndroidView(
                            factory = { ctx ->
                                ImageView(ctx).apply {
                                    scaleType = ImageView.ScaleType.FIT_CENTER
                                    adjustViewBounds = false
                                    this.contentDescription = contentDescription
                                    setImageDrawable(media.drawable)
                                    if (isCurrentPage) {
                                        animatable?.start()
                                    }
                                }
                            },
                            update = { imageView ->
                                imageView.contentDescription = contentDescription
                                if (imageView.drawable !== media.drawable) {
                                    imageView.setImageDrawable(media.drawable)
                                }
                                if (isCurrentPage) {
                                    animatable?.start()
                                } else {
                                    animatable?.stop()
                                }
                            },
                            modifier = Modifier
                                .fillMaxSize()
                                .absorbTaps()
                                .testTag(imageTag),
                        )
                    }
                }
            }
            LightboxLoadState.Unavailable -> {
                ArielText(
                    text = "미리 볼 수 없는 이미지입니다.",
                    size = 14f,
                    weight = FontWeight.SemiBold,
                    color = ArielColors.InkSub,
                    modifier = Modifier
                        .innerCard()
                        .absorbTaps()
                        .padding(horizontal = 24.dp, vertical = 20.dp)
                        .testTag(unavailableTag),
                )
            }
        }
    }
}
