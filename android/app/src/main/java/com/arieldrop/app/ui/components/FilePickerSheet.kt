package com.arieldrop.app.ui.components

import androidx.compose.foundation.ScrollState
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.ModalBottomSheetProperties
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.addOutline
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.clipRect
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.arieldrop.app.ui.theme.ArielColors
import com.arieldrop.app.ui.theme.ArielText
import com.arieldrop.app.ui.theme.PillShape

private val SheetShape = RoundedCornerShape(topStart = 24.dp, topEnd = 24.dp)

/** Design `.sheet-backdrop`, for [SheetPanel]. A sheet with input fields sets [avoidsKeyboard]. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun ArielBottomSheet(
    onDismiss: () -> Unit,
    dismissible: Boolean = true,
    avoidsKeyboard: Boolean = false,
    content: @Composable () -> Unit,
) {
    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        shape = SheetShape,
        containerColor = ArielColors.FieldSurface,
        scrimColor = ArielColors.Scrim,
        tonalElevation = 0.dp,
        dragHandle = null,
        contentWindowInsets = { if (avoidsKeyboard) WindowInsets.ime else WindowInsets(0, 0, 0, 0) },
        sheetGesturesEnabled = dismissible,
        properties = ModalBottomSheetProperties(
            shouldDismissOnBackPress = dismissible,
            shouldDismissOnClickOutside = dismissible,
        ),
    ) {
        content()
    }
}

/** Design `.sheet-panel` with its handle, 14dp above the [content]. */
@Composable
internal fun SheetPanel(
    bottomInset: Dp,
    modifier: Modifier = Modifier,
    scrollState: ScrollState? = null,
    content: @Composable ColumnScope.() -> Unit,
) {
    Column(
        modifier = modifier
            .fillMaxWidth()
            .drawBehind {
                // Top border follows the rounded corners and stops where the straight sides begin.
                val outline = Path().apply { addOutline(SheetShape.createOutline(size, layoutDirection, this@drawBehind)) }
                clipRect(bottom = 24.dp.toPx()) {
                    drawPath(outline, ArielColors.GoldLine.copy(alpha = 0.4f), style = Stroke(2.dp.toPx()))
                }
            }
            .then(if (scrollState != null) Modifier.verticalScroll(scrollState) else Modifier)
            .padding(start = 20.dp, end = 20.dp, top = 15.dp, bottom = maxOf(28.dp, bottomInset + 12.dp)),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Box(
            Modifier
                .testTag("sheet_handle")
                .size(width = 38.dp, height = 4.dp)
                .background(ArielColors.GoldDeep.copy(alpha = 0.28f), PillShape),
        )
        Spacer(Modifier.height(14.dp))
        content()
    }
}

/** [SheetPanel] with a title, [titleGap] above the [content]. */
@Composable
internal fun SheetFrame(
    title: String,
    titleGap: Dp,
    bottomInset: Dp,
    modifier: Modifier = Modifier,
    titleTag: String = "",
    content: @Composable () -> Unit,
) {
    SheetPanel(bottomInset, modifier) {
        ArielText(
            text = title,
            size = 16f,
            weight = FontWeight.Bold,
            modifier = Modifier
                .padding(bottom = titleGap)
                .testTag(titleTag),
        )
        content()
    }
}

/** Bottom sheet that asks whether to pick files or photos. */
@Composable
fun FilePickerSheet(
    onDismiss: () -> Unit,
    onPickFiles: () -> Unit,
    onPickMedia: () -> Unit,
    bottomInset: Dp = 0.dp,
) {
    ArielBottomSheet(onDismiss) { FilePickerSheetContent(onPickFiles, onPickMedia, bottomInset) }
}

@Composable
internal fun FilePickerSheetContent(
    onPickFiles: () -> Unit,
    onPickMedia: () -> Unit,
    bottomInset: Dp,
    modifier: Modifier = Modifier,
) {
    SheetFrame(
        title = "어떤 파일을 올릴래요?",
        titleGap = 16.dp,
        bottomInset = bottomInset,
        modifier = modifier.testTag("upload_picker_sheet"),
        titleTag = "upload_sheet_title",
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            PickerTile(
                title = "파일",
                caption = "FILES",
                royal = true,
                icon = ArielIcon.FILE_TEXT,
                onClick = onPickFiles,
                modifier = Modifier
                    .weight(1f)
                    .testTag("upload_sheet_file_card"),
            )
            PickerTile(
                title = "사진",
                caption = "PHOTOS",
                royal = false,
                icon = ArielIcon.FILE_IMAGE,
                onClick = onPickMedia,
                modifier = Modifier
                    .weight(1f)
                    .testTag("upload_sheet_photo_card"),
            )
        }
    }
}

@Composable
private fun PickerTile(
    title: String,
    caption: String,
    royal: Boolean,
    icon: ArielIcon,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
) {
    MenuTileSurface(
        royal = royal,
        onClick = onClick,
        filigreeColor = if (royal) {
            Color(255, 248, 224).copy(alpha = 0.55f)
        } else {
            ArielColors.GoldLine.copy(alpha = 0.45f)
        },
        modifier = modifier,
        showGlow = false,
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        ArielIconImage(
            icon = icon,
            color = if (royal) ArielColors.OnRoyal else ArielColors.GoldDeep,
            size = 24.dp,
            modifier = Modifier.padding(bottom = 5.dp),
        )
        TileCaption(caption, if (royal) ArielColors.OnRoyal else Color(0xFF9E6C18))
        ArielText(
            text = title,
            size = 18f,
            weight = FontWeight.ExtraBold,
            color = if (royal) ArielColors.OnRoyal else ArielColors.Ink,
            lineHeight = 21.6f,
            letterSpacingEm = -0.02f,
            maxLines = 1,
            modifier = Modifier.padding(top = 6.dp),
        )
    }
}
