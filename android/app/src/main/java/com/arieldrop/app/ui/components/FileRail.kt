package com.arieldrop.app.ui.components

import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.requiredSize
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.BlendMode
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ColorFilter
import androidx.compose.ui.graphics.ColorMatrix
import androidx.compose.ui.graphics.CompositingStrategy
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.Paint
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.TileMode
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.drawIntoCanvas
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.disabled
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.arieldrop.app.ui.theme.ArielBrushes
import com.arieldrop.app.ui.theme.ArielColors
import com.arieldrop.app.ui.theme.ArielText
import com.arieldrop.app.ui.theme.PillShape
import com.arieldrop.app.ui.theme.cssLinearGradient
import java.util.Locale
import kotlin.math.sqrt

/** One file shown as a 136dp card in a horizontal rail. */
data class RailFile(
    val key: String,
    val name: String,
    val sizeBytes: Long,
    val mimeType: String,
    val isImage: Boolean,
    val isVideo: Boolean = false,
    val isDocument: Boolean = false,
    /** Length of a video, once it is known. */
    val durationSec: Double? = null,
    val blockTag: String,
    val previewTag: String,
    val actionTag: String,
    val extensionTag: String,
    /** Added on the edit screen and not stored yet. */
    val isNew: Boolean = false,
    /** Stored, but gone as soon as the edit is saved. */
    val markedForDelete: Boolean = false,
    /** Takes the place of the action that the rail gives to all of its cards. */
    val action: RailAction? = null,
) {
    /** Pictures and videos show a thumbnail. Documents keep their icon. */
    val showsThumbnail: Boolean get() = isImage || isVideo

    /** Files the lightbox can show. */
    val isPreviewable: Boolean get() = showsThumbnail || isDocument
}

enum class RailAction(val verb: String) {
    NONE(""),
    REMOVE("제거"),
    DOWNLOAD("다운로드"),
    RESTORE("삭제 취소"),
}

fun fileExtensionBadge(fileName: String): String {
    val dotIndex = fileName.lastIndexOf('.')
    if (dotIndex <= 0 || dotIndex == fileName.lastIndex) return "FILE"
    val ext = fileName.substring(dotIndex + 1).trim()
    return if (ext.isNotEmpty() && ext.length <= 5 && ext.all { it.isLetterOrDigit() }) {
        ext.uppercase(Locale.ROOT)
    } else {
        "FILE"
    }
}

/** Design `.file-rail`: cards fade out only on the side that still has hidden cards. */
@Composable
fun FileRail(
    files: List<RailFile>,
    loadThumbnail: suspend (RailFile) -> ImageBitmap?,
    onPreview: (RailFile) -> Unit,
    modifier: Modifier = Modifier,
    action: RailAction = RailAction.NONE,
    actionEnabled: Boolean = true,
    onAction: (RailFile) -> Unit = {},
    listState: LazyListState = rememberLazyListState(),
) {
    LazyRow(
        state = listState,
        modifier = modifier
            .fillMaxWidth()
            .height(146.dp)
            .railEdgeFade(listState),
        contentPadding = PaddingValues(start = 3.dp, top = 2.dp, end = 14.dp, bottom = 8.dp),
        horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        items(files, key = { it.key }) { file ->
            FileCard(
                file = file,
                loadThumbnail = loadThumbnail,
                onPreview = if (file.isPreviewable) ({ onPreview(file) }) else null,
                action = file.action ?: action,
                actionEnabled = actionEnabled,
                onAction = { onAction(file) },
            )
        }
    }
}

private fun Modifier.railEdgeFade(state: LazyListState): Modifier = this
    .graphicsLayer(compositingStrategy = CompositingStrategy.Offscreen)
    .drawWithContent {
        drawContent()
        val maxFade = 34.dp.toPx()
        val hiddenLeft = when {
            !state.canScrollBackward -> 0f
            state.firstVisibleItemIndex > 0 -> maxFade
            else -> state.firstVisibleItemScrollOffset.toFloat()
        }
        val layout = state.layoutInfo
        val last = layout.visibleItemsInfo.lastOrNull()
        val hiddenRight = when {
            !state.canScrollForward || last == null -> 0f
            last.index < layout.totalItemsCount - 1 -> maxFade
            else -> (last.offset + last.size + layout.afterContentPadding - layout.viewportEndOffset).toFloat()
        }
        val threshold = 6.dp.toPx()
        val left = if (hiddenLeft <= threshold) 0f else hiddenLeft.coerceAtMost(maxFade)
        val right = if (hiddenRight <= threshold) 0f else hiddenRight.coerceAtMost(maxFade)
        if (left > 0f) {
            drawRect(
                brush = Brush.horizontalGradient(listOf(Color.Transparent, Color.Black), startX = 0f, endX = left),
                size = Size(left, size.height),
                blendMode = BlendMode.DstIn,
            )
        }
        if (right > 0f) {
            drawRect(
                brush = Brush.horizontalGradient(
                    listOf(Color.Black, Color.Transparent),
                    startX = size.width - right,
                    endX = size.width,
                ),
                topLeft = Offset(size.width - right, 0f),
                size = Size(right, size.height),
                blendMode = BlendMode.DstIn,
            )
        }
    }

private val PhotoScrim = Brush.verticalGradient(
    listOf(ArielColors.Ink.copy(alpha = 0f), ArielColors.Ink.copy(alpha = 0.78f)),
)

private val GrayPaint = Paint().apply {
    alpha = 0.42f
    colorFilter = ColorFilter.colorMatrix(ColorMatrix().apply { setToSaturation(0.45f) })
}

/** Paints the whole content gray and pale, as one layer. */
private fun Modifier.grayedOut(): Modifier = drawWithContent {
    drawIntoCanvas { canvas ->
        canvas.saveLayer(Rect(Offset.Zero, size), GrayPaint)
        drawContent()
        canvas.restore()
    }
}

/** Rose stripes of 6dp every 14dp, rising to the right, and a dashed rose outline. */
private fun Modifier.deleteMarks(): Modifier = drawBehind {
    val stripe = ArielColors.Rose.copy(alpha = 0.16f)
    val corner = Offset(size.width, size.height)
    val step = 14.dp.toPx() / sqrt(2f)
    val radius = 16.dp.toPx()
    drawRoundRect(
        brush = Brush.linearGradient(
            0f to stripe,
            6f / 14f to stripe,
            6f / 14f to Color.Transparent,
            1f to Color.Transparent,
            start = corner,
            end = corner - Offset(step, step),
            tileMode = TileMode.Repeated,
        ),
        cornerRadius = CornerRadius(radius, radius),
    )
    val line = 1f.dp.toPx()
    drawRoundRect(
        color = ArielColors.Rose.copy(alpha = 0.5f),
        topLeft = Offset(line / 2f, line / 2f),
        size = Size(size.width - line, size.height - line),
        cornerRadius = CornerRadius(radius - line / 2f, radius - line / 2f),
        style = Stroke(
            width = line,
            pathEffect = PathEffect.dashPathEffect(floatArrayOf(line * 3f, line * 2f)),
        ),
    )
}

@Composable
private fun NewBadge(modifier: Modifier = Modifier) {
    ArielText(
        text = "New",
        size = 10f,
        weight = FontWeight.ExtraBold,
        color = ArielColors.OnRoyal,
        maxLines = 1,
        modifier = modifier
            .shadow(
                elevation = 4.dp,
                shape = PillShape,
                ambientColor = Color(0xFF9E6D17),
                spotColor = Color(0xFF9E6D17),
            )
            .background(ArielBrushes.RoyalButton, PillShape)
            .padding(horizontal = 7.dp, vertical = 3.dp),
    )
}

@Composable
private fun FileCard(
    file: RailFile,
    loadThumbnail: suspend (RailFile) -> ImageBitmap?,
    onPreview: (() -> Unit)?,
    action: RailAction,
    actionEnabled: Boolean,
    onAction: () -> Unit,
) {
    val thumbnail by produceState<ImageBitmap?>(initialValue = null, file.key, file.showsThumbnail) {
        value = if (file.showsThumbnail) runCatching { loadThumbnail(file) }.getOrNull() else null
    }
    val shape = RoundedCornerShape(16.dp)
    val sizeText = if (file.sizeBytes >= 0L) formatBytes(file.sizeBytes) else ""
    val actionButton: (@Composable () -> Unit)? = if (action == RailAction.NONE) {
        null
    } else {
        { CardActionButton(file, action, actionEnabled, onAction) }
    }
    val marked = file.markedForDelete
    // The button of a marked card lies above the stripes, so the pale content only keeps its place.
    val contentButton: (@Composable () -> Unit)? = if (marked && actionButton != null) {
        { Spacer(Modifier.size(26.dp)) }
    } else {
        actionButton
    }
    val bitmap = thumbnail
    Box(
        modifier = Modifier
            .testTag(file.blockTag)
            .size(136.dp)
            .clip(shape)
            .then(
                when {
                    bitmap == null -> Modifier.background(ArielBrushes.DocCard)
                    file.isVideo -> Modifier.background(VideoCardSurface)
                    else -> Modifier.background(ArielColors.NoteSurface)
                },
            ),
    ) {
        if (bitmap != null) {
            Image(
                bitmap = bitmap,
                contentDescription = file.name,
                contentScale = ContentScale.Crop,
                modifier = Modifier
                    .then(if (marked) Modifier.grayedOut() else Modifier)
                    .fillMaxSize()
                    .padding(1.dp),
            )
            if (file.isVideo) VideoMarks(file)
        }
        if (onPreview != null) {
            Box(
                Modifier
                    .fillMaxSize()
                    .testTag(file.previewTag)
                    .clickable(role = Role.Button, onClick = onPreview),
            )
        }
        if (bitmap != null) {
            PhotoCaption(
                name = file.name,
                sizeText = sizeText,
                struckOut = marked,
                wrapsAnywhere = file.isVideo,
                actionButton = contentButton,
                modifier = Modifier.align(Alignment.BottomCenter),
            )
            if (file.isNew) {
                NewBadge(
                    Modifier
                        .align(Alignment.TopStart)
                        .padding(7.dp)
                        .testTag("${file.blockTag}_new"),
                )
            }
        } else {
            DocContent(
                file = file,
                sizeText = sizeText,
                actionButton = contentButton,
                modifier = if (marked) Modifier.grayedOut() else Modifier,
            )
        }
        Box(
            Modifier
                .fillMaxSize()
                .then(
                    if (marked) {
                        Modifier
                            .testTag("${file.blockTag}_marked")
                            .deleteMarks()
                    } else {
                        Modifier.border(1.dp, ArielColors.GoldLine.copy(alpha = 0.42f), shape)
                    },
                ),
        )
        if (marked && actionButton != null) {
            // The place the button has inside the caption or the document card.
            Box(
                Modifier
                    .align(Alignment.BottomEnd)
                    .padding(if (bitmap != null) 9.dp else 13.dp),
            ) {
                actionButton()
            }
        }
    }
}

private val VideoCardSurface = cssLinearGradient(
    160f,
    0f to ArielColors.InkSub,
    0.56f to ArielColors.Ink,
    1f to LightboxInk,
)

/** Design `.video-play-badge` in the middle of the picture and `.video-duration-pill` in its corner. */
@Composable
private fun BoxScope.VideoMarks(file: RailFile) {
    Box(
        modifier = Modifier
            .align(Alignment.Center)
            .size(38.dp)
            .background(LightboxInk.copy(alpha = 0.62f), CircleShape)
            .border(1.5.dp, ArielColors.GoldLine, CircleShape)
            .testTag("${file.blockTag}_play"),
        contentAlignment = Alignment.Center,
    ) {
        ArielIconImage(ArielIcon.PLAY, ArielColors.OnRoyal, 18.dp)
    }
    formatVideoDuration(file.durationSec)?.let { duration ->
        ArielText(
            text = duration,
            size = 10f,
            weight = FontWeight.Bold,
            color = ArielColors.OnRoyal,
            lineHeight = 11f,
            tabular = true,
            maxLines = 1,
            modifier = Modifier
                .align(Alignment.TopEnd)
                .padding(8.dp)
                .background(LightboxInk.copy(alpha = 0.7f), PillShape)
                .padding(horizontal = 7.dp, vertical = 3.dp)
                .testTag("${file.blockTag}_duration"),
        )
    }
}

@Composable
private fun PhotoCaption(
    name: String,
    sizeText: String,
    struckOut: Boolean,
    wrapsAnywhere: Boolean,
    actionButton: (@Composable () -> Unit)?,
    modifier: Modifier,
) {
    Row(
        modifier = modifier
            .fillMaxWidth()
            .padding(start = 1.dp, end = 1.dp, bottom = 1.dp)
            .background(PhotoScrim)
            .padding(start = 8.dp, end = 8.dp, top = 26.dp, bottom = 8.dp),
        horizontalArrangement = Arrangement.spacedBy(6.dp),
        verticalAlignment = Alignment.Bottom,
    ) {
        Column(Modifier.weight(1f)) {
            // Without a CSS break opportunity (space, hyphen, CJK letter) a name stays on one line.
            val breakable = wrapsAnywhere || name.any { it == ' ' || it == '-' || Character.isIdeographic(it.code) || it in '가'..'힣' || it in 'ぁ'..'ヿ' }
            ArielText(
                text = name,
                size = 11f,
                weight = FontWeight.Bold,
                color = ArielColors.OnRoyal,
                lineHeight = 13.75f,
                maxLines = if (breakable) 2 else 1,
                overflow = if (breakable) TextOverflow.Ellipsis else TextOverflow.Clip,
                decoration = if (struckOut) TextDecoration.LineThrough else null,
            )
            if (sizeText.isNotEmpty()) {
                ArielText(
                    text = sizeText,
                    size = 10f,
                    color = Color(0xFFFFF8E0).copy(alpha = 0.88f),
                    maxLines = 1,
                    modifier = Modifier.padding(top = 2.dp),
                )
            }
        }
        actionButton?.invoke()
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun DocContent(
    file: RailFile,
    sizeText: String,
    actionButton: (@Composable () -> Unit)?,
    modifier: Modifier,
) {
    Column(
        modifier = modifier
            .fillMaxSize()
            .padding(13.dp),
        verticalArrangement = Arrangement.SpaceBetween,
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Box(
                modifier = Modifier
                    .size(34.dp)
                    .background(ArielColors.GoldRoyal.copy(alpha = 0.14f), RoundedCornerShape(10.dp)),
                contentAlignment = Alignment.Center,
            ) {
                ArielIconImage(
                    if (file.isVideo) ArielIcon.FILM else fileKindIcon(file.mimeType),
                    ArielColors.GoldDeep,
                    18.dp,
                )
            }
            // A long extension does not fit beside the badge and moves below it.
            FlowRow(
                modifier = Modifier
                    .weight(1f)
                    .padding(start = 6.dp),
                horizontalArrangement = Arrangement.spacedBy(4.dp, Alignment.End),
                verticalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                if (file.isNew) NewBadge(Modifier.testTag("${file.blockTag}_new"))
                ArielText(
                    text = fileExtensionBadge(file.name),
                    size = 10f,
                    weight = FontWeight.ExtraBold,
                    color = ArielColors.GoldDeep,
                    letterSpacingEm = 0.08f,
                    maxLines = 1,
                    modifier = Modifier
                        .background(ArielColors.GoldLine.copy(alpha = 0.18f), PillShape)
                        .padding(horizontal = 7.dp, vertical = 3.dp)
                        .testTag(file.extensionTag),
                )
            }
        }
        ArielText(
            text = file.name,
            size = 12f,
            weight = FontWeight.Bold,
            lineHeight = 15.6f,
            maxLines = 2,
            overflow = TextOverflow.Ellipsis,
            decoration = if (file.markedForDelete) TextDecoration.LineThrough else null,
            modifier = Modifier.fillMaxWidth(),
        )
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            ArielText(
                text = sizeText,
                size = 11f,
                weight = FontWeight.SemiBold,
                color = ArielColors.InkSub,
                maxLines = 1,
            )
            actionButton?.invoke()
        }
    }
}

/** 26dp circle of the design inside a 40dp touch area that also absorbs taps while disabled. */
@Composable
private fun CardActionButton(
    file: RailFile,
    action: RailAction,
    enabled: Boolean,
    onClick: () -> Unit,
) {
    val color = if (action == RailAction.REMOVE) ArielColors.Rose else ArielColors.GoldDeep
    val disabledInteraction = remember { MutableInteractionSource() }
    Box(
        modifier = Modifier.size(26.dp),
        contentAlignment = Alignment.Center,
    ) {
        Box(
            modifier = Modifier
                .requiredSize(40.dp)
                .testTag(file.actionTag)
                .clip(CircleShape)
                .semantics {
                    contentDescription = "${file.name} ${action.verb}"
                    if (!enabled) disabled()
                }
                .then(
                    if (enabled) {
                        Modifier.clickable(role = Role.Button, onClick = onClick)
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
                    .size(26.dp)
                    .alpha(if (enabled) 1f else 0.45f)
                    .then(
                        if (action == RailAction.RESTORE) {
                            Modifier.background(ArielBrushes.PearlButton, CircleShape)
                        } else {
                            Modifier.background(
                                if (action == RailAction.REMOVE) {
                                    Color(0xFFFFFAF2).copy(alpha = 0.94f)
                                } else {
                                    ArielColors.PanelSurface
                                },
                                CircleShape,
                            )
                        },
                    )
                    .border(
                        1.dp,
                        when (action) {
                            RailAction.REMOVE -> ArielColors.Rose.copy(alpha = 0.34f)
                            RailAction.RESTORE -> ArielColors.GoldLine.copy(alpha = 0.56f)
                            else -> ArielColors.GoldLine.copy(alpha = 0.5f)
                        },
                        CircleShape,
                    ),
                contentAlignment = Alignment.Center,
            ) {
                ArielIconImage(
                    icon = when (action) {
                        RailAction.REMOVE -> ArielIcon.CLOSE
                        RailAction.RESTORE -> ArielIcon.ROTATE_CCW
                        else -> ArielIcon.DOWNLOAD
                    },
                    color = color,
                    size = 13.dp,
                )
            }
        }
    }
}

/**
 * Design `.meta-row`: count, total size and the number of files about to be deleted on the left,
 * optional trailing content on the right.
 */
@Composable
fun FileMetaRow(
    count: Int,
    totalBytes: Long?,
    modifier: Modifier = Modifier,
    countTag: String = "",
    totalTag: String = "",
    removedCount: Int = 0,
    removedTag: String = "",
    trailing: (@Composable () -> Unit)? = null,
) {
    Row(
        modifier = modifier
            .fillMaxWidth()
            .padding(bottom = 8.dp),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            ArielText(
                text = "${count}개",
                size = 12f,
                weight = FontWeight.Bold,
                color = ArielColors.InkSub,
                maxLines = 1,
                modifier = Modifier.testTag(countTag),
            )
            if (totalBytes != null) {
                ArielText(
                    text = formatBytes(totalBytes),
                    size = 12f,
                    weight = FontWeight.Bold,
                    color = ArielColors.InkSub,
                    maxLines = 1,
                    modifier = Modifier.testTag(totalTag),
                )
            }
            if (removedCount > 0) {
                ArielText(
                    text = "${removedCount}개 삭제 예정",
                    size = 12f,
                    weight = FontWeight.Bold,
                    color = ArielColors.Rose,
                    maxLines = 1,
                    modifier = Modifier.testTag(removedTag),
                )
            }
        }
        trailing?.invoke()
    }
}

/** Design `.clear-link`. */
@Composable
fun ClearFilesLink(
    enabled: Boolean,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    text: String = "전체 비우기",
    color: Color = ArielColors.Rose,
) {
    ArielText(
        text = text,
        size = 12f,
        weight = FontWeight.Bold,
        color = color,
        maxLines = 1,
        modifier = modifier
            .alpha(if (enabled) 1f else 0.45f)
            .clickable(enabled = enabled, role = Role.Button, onClick = onClick)
            .padding(horizontal = 4.dp, vertical = 2.dp),
    )
}
