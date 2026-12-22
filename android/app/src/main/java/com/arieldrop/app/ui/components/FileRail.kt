package com.arieldrop.app.ui.components

import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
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
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.BlendMode
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.CompositingStrategy
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.disabled
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.arieldrop.app.ui.theme.ArielBrushes
import com.arieldrop.app.ui.theme.ArielColors
import com.arieldrop.app.ui.theme.ArielText
import com.arieldrop.app.ui.theme.PillShape
import java.util.Locale

/** One file shown as a 136dp card in a horizontal rail. */
data class RailFile(
    val key: String,
    val name: String,
    val sizeBytes: Long,
    val mimeType: String,
    val isImage: Boolean,
    val blockTag: String,
    val previewTag: String,
    val actionTag: String,
    val extensionTag: String,
)

enum class RailAction(val verb: String) {
    NONE(""),
    REMOVE("제거"),
    DOWNLOAD("다운로드"),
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
) {
    val listState = rememberLazyListState()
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
                onPreview = if (file.isImage) ({ onPreview(file) }) else null,
                action = action,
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

@Composable
private fun FileCard(
    file: RailFile,
    loadThumbnail: suspend (RailFile) -> ImageBitmap?,
    onPreview: (() -> Unit)?,
    action: RailAction,
    actionEnabled: Boolean,
    onAction: () -> Unit,
) {
    val thumbnail by produceState<ImageBitmap?>(initialValue = null, file.key, file.isImage) {
        value = if (file.isImage) runCatching { loadThumbnail(file) }.getOrNull() else null
    }
    val shape = RoundedCornerShape(16.dp)
    val sizeText = if (file.sizeBytes >= 0L) formatBytes(file.sizeBytes) else ""
    val actionButton: (@Composable () -> Unit)? = if (action == RailAction.NONE) {
        null
    } else {
        { CardActionButton(file, action, actionEnabled, onAction) }
    }
    val bitmap = thumbnail
    Box(
        modifier = Modifier
            .testTag(file.blockTag)
            .size(136.dp)
            .clip(shape)
            .then(
                if (bitmap == null) {
                    Modifier.background(ArielBrushes.DocCard)
                } else {
                    Modifier.background(ArielColors.NoteSurface)
                },
            ),
    ) {
        if (bitmap != null) {
            Image(
                bitmap = bitmap,
                contentDescription = file.name,
                contentScale = ContentScale.Crop,
                modifier = Modifier
                    .fillMaxSize()
                    .padding(1.dp),
            )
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
            PhotoCaption(file.name, sizeText, actionButton, Modifier.align(Alignment.BottomCenter))
        } else {
            DocContent(file, sizeText, actionButton)
        }
        Box(
            Modifier
                .fillMaxSize()
                .border(1.dp, ArielColors.GoldLine.copy(alpha = 0.42f), shape),
        )
    }
}

@Composable
private fun PhotoCaption(
    name: String,
    sizeText: String,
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
            val breakable = name.any { it == ' ' || it == '-' || Character.isIdeographic(it.code) || it in '가'..'힣' || it in 'ぁ'..'ヿ' }
            ArielText(
                text = name,
                size = 11f,
                weight = FontWeight.Bold,
                color = ArielColors.OnRoyal,
                lineHeight = 13.75f,
                maxLines = if (breakable) 2 else 1,
                overflow = if (breakable) TextOverflow.Ellipsis else TextOverflow.Clip,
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

@Composable
private fun DocContent(
    file: RailFile,
    sizeText: String,
    actionButton: (@Composable () -> Unit)?,
) {
    Column(
        modifier = Modifier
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
                ArielIconImage(fileKindIcon(file.mimeType), ArielColors.GoldDeep, 18.dp)
            }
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
        ArielText(
            text = file.name,
            size = 12f,
            weight = FontWeight.Bold,
            lineHeight = 15.6f,
            maxLines = 2,
            overflow = TextOverflow.Ellipsis,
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
                    .background(
                        if (action == RailAction.REMOVE) {
                            Color(0xFFFFFAF2).copy(alpha = 0.94f)
                        } else {
                            ArielColors.PanelSurface
                        },
                        CircleShape,
                    )
                    .border(
                        1.dp,
                        if (action == RailAction.REMOVE) {
                            ArielColors.Rose.copy(alpha = 0.34f)
                        } else {
                            ArielColors.GoldLine.copy(alpha = 0.5f)
                        },
                        CircleShape,
                    ),
                contentAlignment = Alignment.Center,
            ) {
                ArielIconImage(
                    icon = if (action == RailAction.REMOVE) ArielIcon.CLOSE else ArielIcon.DOWNLOAD,
                    color = color,
                    size = 13.dp,
                )
            }
        }
    }
}

/** Design `.meta-row`: count and total size on the left, optional trailing content on the right. */
@Composable
fun FileMetaRow(
    count: Int,
    totalBytes: Long?,
    modifier: Modifier = Modifier,
    countTag: String = "",
    totalTag: String = "",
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
        }
        trailing?.invoke()
    }
}

/** Design `.clear-link`. */
@Composable
fun ClearFilesLink(enabled: Boolean, onClick: () -> Unit, modifier: Modifier = Modifier) {
    ArielText(
        text = "전체 비우기",
        size = 12f,
        weight = FontWeight.Bold,
        color = ArielColors.Rose,
        maxLines = 1,
        modifier = modifier
            .alpha(if (enabled) 1f else 0.45f)
            .clickable(enabled = enabled, role = Role.Button, onClick = onClick)
            .padding(horizontal = 4.dp, vertical = 2.dp),
    )
}
