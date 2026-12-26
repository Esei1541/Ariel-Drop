package com.arieldrop.app.ui.components

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.SideEffect
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.paneTitle
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.compose.ui.window.DialogWindowProvider
import androidx.core.view.WindowCompat
import com.arieldrop.app.core.model.EvictionDto
import com.arieldrop.app.ui.theme.ArielButton
import com.arieldrop.app.ui.theme.ArielButtonStyle
import com.arieldrop.app.ui.theme.ArielColors
import com.arieldrop.app.ui.theme.ArielText
import com.arieldrop.app.ui.theme.cssShadow

/** Design `.alert-panel`: by default asks before something is deleted. A touch beside the panel cancels. */
@Composable
internal fun ArielAlertDialog(
    title: String,
    text: String?,
    confirmText: String,
    onConfirm: () -> Unit,
    onDismiss: () -> Unit,
    tag: String,
    /** Bookmarked bundles among the deleted ones. */
    bookmarkedCount: Int = 0,
    icon: ArielIcon = ArielIcon.CIRCLE_ALERT,
    /** Gold instead of rose, for a question that is no warning. */
    gold: Boolean = false,
) {
    Dialog(
        onDismissRequest = onDismiss,
        properties = DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false),
    ) {
        val window = (LocalView.current.parent as? DialogWindowProvider)?.window
        SideEffect {
            if (window != null) {
                window.setDimAmount(0f)
                WindowCompat.getInsetsController(window, window.decorView).apply {
                    isAppearanceLightStatusBars = true
                    isAppearanceLightNavigationBars = true
                }
            }
        }
        Box(
            modifier = Modifier
                .fillMaxSize()
                .background(ArielColors.Scrim)
                .pointerInput(onDismiss) { detectTapGestures { onDismiss() } }
                .windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Horizontal))
                .padding(24.dp),
            contentAlignment = Alignment.Center,
        ) {
            val shape = RoundedCornerShape(22.dp)
            Column(
                modifier = Modifier
                    .testTag(tag)
                    .semantics { paneTitle = title }
                    .widthIn(max = 328.dp)
                    .fillMaxWidth()
                    .cssShadow(shape, 24.dp, 60.dp, ArielColors.Ink.copy(alpha = 0.28f))
                    .clip(shape)
                    .background(ArielColors.FieldSurface)
                    .border(1.dp, ArielColors.GoldLine.copy(alpha = 0.46f), shape)
                    // A touch on the panel is none beside it.
                    .pointerInput(Unit) { detectTapGestures {} }
                    .padding(start = 21.dp, end = 21.dp, top = 25.dp, bottom = 19.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                Box(
                    modifier = Modifier
                        .testTag("${tag}_icon")
                        .size(46.dp)
                        .background(
                            if (gold) ArielColors.GoldLine.copy(alpha = 0.16f) else ArielColors.Rose.copy(alpha = 0.12f),
                            CircleShape,
                        ),
                    contentAlignment = Alignment.Center,
                ) {
                    ArielIconImage(icon, if (gold) ArielColors.GoldDeep else ArielColors.Rose, 24.dp)
                }
                ArielText(
                    text = title,
                    size = 17f,
                    weight = FontWeight.ExtraBold,
                    lineHeight = 23.8f,
                    align = TextAlign.Center,
                    modifier = Modifier
                        .padding(top = 12.dp)
                        .testTag("${tag}_title"),
                )
                if (text != null) {
                    ArielText(
                        text = text,
                        size = 13.5f,
                        color = ArielColors.InkSub,
                        lineHeight = 20.25f,
                        align = TextAlign.Center,
                        tabular = true,
                        modifier = Modifier
                            .padding(top = 6.dp)
                            .testTag("${tag}_text"),
                    )
                }
                if (bookmarkedCount > 0) {
                    BookmarkedNote(
                        bookmarkedCount,
                        Modifier
                            .padding(top = 6.dp)
                            .testTag("${tag}_note"),
                    )
                }
                Row(
                    modifier = Modifier
                        .padding(top = 18.dp)
                        .fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    ArielButton(
                        text = "취소",
                        onClick = onDismiss,
                        horizontalPadding = 10.dp,
                        modifier = Modifier
                            .weight(1f)
                            .testTag("${tag}_cancel"),
                    )
                    ArielButton(
                        text = confirmText,
                        onClick = onConfirm,
                        style = if (gold) ArielButtonStyle.ROYAL else ArielButtonStyle.ROSE_STRONG,
                        horizontalPadding = 10.dp,
                        modifier = Modifier
                            .weight(1f)
                            .testTag("${tag}_confirm"),
                    )
                }
            }
        }
    }
}

/** Design `.delete-bookmark-note`. */
@Composable
private fun BookmarkedNote(count: Int, modifier: Modifier = Modifier) {
    Row(
        modifier = modifier,
        horizontalArrangement = Arrangement.spacedBy(5.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        ArielIconImage(ArielIcon.BOOKMARK_FILLED, ArielColors.GoldDeep, 13.dp)
        ArielText(
            text = "북마크 ${count}개 포함",
            size = 12.5f,
            weight = FontWeight.Bold,
            color = ArielColors.GoldDeep,
            lineHeight = 17.5f,
            maxLines = 1,
        )
    }
}

/** Asks before [action], "업로드" or "저장", deletes the oldest bundles. */
@Composable
internal fun EvictionDialog(
    action: String,
    eviction: EvictionDto,
    onConfirm: () -> Unit,
    onDismiss: () -> Unit,
    tag: String,
) = ArielAlertDialog(
    title = "오래된 묶음을 삭제하고 ${action}할까요?",
    text = "용량 상한을 넘어 묶음 ${eviction.summary()}가 삭제됩니다.",
    confirmText = "삭제하고 $action",
    onConfirm = onConfirm,
    onDismiss = onDismiss,
    tag = tag,
)

/** `2개, 1.2 GB` */
internal fun EvictionDto.summary(): String = "${bundleCount}개, ${formatCapacity(totalBytes)}"
