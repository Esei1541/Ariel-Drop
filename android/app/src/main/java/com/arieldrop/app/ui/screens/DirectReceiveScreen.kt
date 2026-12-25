package com.arieldrop.app.ui.screens

import android.graphics.BitmapFactory
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import com.arieldrop.app.core.model.DirectTransferDto
import com.arieldrop.app.core.model.DirectTransferFileDto
import com.arieldrop.app.core.model.DirectTransferStatus
import com.arieldrop.app.core.model.FileDto
import com.arieldrop.app.ui.components.ArielIcon
import com.arieldrop.app.ui.components.ArielIconImage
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
import com.arieldrop.app.ui.state.DirectReceiveUiState
import com.arieldrop.app.ui.theme.ArielButton
import com.arieldrop.app.ui.theme.ArielButtonStyle
import com.arieldrop.app.ui.theme.ArielColors
import com.arieldrop.app.ui.theme.ArielText
import com.arieldrop.app.ui.theme.RoseNotice
import com.arieldrop.app.ui.theme.SectionKicker
import com.arieldrop.app.ui.theme.cssTextStyle
import com.arieldrop.app.ui.theme.innerCard
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.util.Locale

private fun DirectTransferFileDto.isImageFile(): Boolean =
    mimeType.lowercase(Locale.ROOT).startsWith("image/")

/** Files the lightbox can show. */
private fun DirectTransferFileDto.isPreviewable(): Boolean = isImageFile() || isVideoFile() || isDocumentFile()

private fun DirectTransferFileDto.toRailFile() = RailFile(
    key = id,
    name = originalName,
    sizeBytes = size,
    mimeType = mimeType,
    isImage = isImageFile(),
    isVideo = isVideoFile(),
    isDocument = isDocumentFile(),
    durationSec = durationSec,
    blockTag = "direct_receive_file_$id",
    previewTag = "direct_receive_preview_$id",
    actionTag = "",
    extensionTag = "direct_receive_ext_$id",
)

@Composable
fun DirectReceiveScreen(
    state: ArielUiState,
    onIntent: (ArielIntent) -> Unit,
    loadDirectThumbnail: suspend (String, String) -> ByteArray?,
    loadDirectPreview: suspend (String, FileDto) -> ByteArray?,
    modifier: Modifier = Modifier,
) {
    val dr = state.directReceive
    val transfer = dr.transfer
    var previewFileId by remember(transfer?.id) { mutableStateOf<String?>(null) }

    InnerScreen(title = "직접 전송 수신", state = state, onIntent = onIntent, modifier = modifier) { bodyModifier ->
        val screen = bodyModifier.testTag("direct_receive_screen")
        val margin = Modifier.padding(start = 16.dp, end = 16.dp, top = 10.dp, bottom = 14.dp)
        val card = Modifier
            .testTag("direct_receive_card")
            .innerCard()
            .padding(horizontal = 18.dp, vertical = 20.dp)
        if (transfer == null) {
            Box(screen.then(margin).fillMaxSize()) {
                Box(Modifier.fillMaxSize().then(card)) {
                    SectionKicker("INCOMING TRANSFER")
                    MissingTransfer(dr, Modifier.align(Alignment.Center))
                }
            }
        } else {
            val scrollState = rememberScrollState()
            Column(screen.verticalEdgeFade(scrollState).verticalScroll(scrollState).then(margin)) {
                Column(Modifier.fillMaxWidth().then(card)) {
                    SectionKicker("INCOMING TRANSFER", Modifier.padding(bottom = 10.dp))
                    IncomingTransfer(
                        dr = dr,
                        transfer = transfer,
                        loadThumbnail = { loadDirectThumbnail(transfer.id, it) },
                        onPreview = { previewFileId = it },
                        onIntent = onIntent,
                    )
                }
            }
        }
    }

    if (transfer != null && previewFileId != null) {
        val images = remember(transfer.files) {
            transfer.files.sortedBy { it.sortOrder }.filter { it.isPreviewable() }.map { it.toFileDto() }
        }
        val initialIndex = images.indexOfFirst { it.id == previewFileId }
        if (initialIndex >= 0) {
            ImageLightboxDialog(
                files = images,
                initialIndex = initialIndex,
                downloadEnabled = false,
                loadPreview = { file -> loadDirectPreview(transfer.id, file) },
                loadThumbnail = { fileId -> loadDirectThumbnail(transfer.id, fileId) },
                onDownload = null,
                onDismiss = { previewFileId = null },
            )
        }
    }
}

/** Shown until the transfer is loaded, or in its place when there is none. */
@Composable
private fun MissingTransfer(dr: DirectReceiveUiState, modifier: Modifier) {
    if (dr.isLoading) {
        CenteredStatus(
            text = "전송 정보를 불러오는 중이에요...",
            above = { ArielSpinner() },
            modifier = modifier.testTag("direct_receive_loading"),
        )
    } else {
        CenteredStatus(
            text = dr.errorMessage ?: dr.statusMessage ?: "전송 정보를 찾을 수 없어요.",
            above = {
                Box(
                    modifier = Modifier
                        .size(52.dp)
                        .background(Color(0x1FC83E5D), CircleShape),
                    contentAlignment = Alignment.Center,
                ) {
                    ArielIconImage(ArielIcon.CIRCLE_ALERT, ArielColors.Rose, 28.dp)
                }
            },
            modifier = modifier.testTag("direct_receive_error"),
        )
    }
}

private suspend fun decodeThumbnail(bytes: ByteArray?): ImageBitmap? = bytes?.let {
    withContext(Dispatchers.Default) { BitmapFactory.decodeByteArray(it, 0, it.size)?.asImageBitmap() }
}

@Composable
private fun IncomingTransfer(
    dr: DirectReceiveUiState,
    transfer: DirectTransferDto,
    loadThumbnail: suspend (String) -> ByteArray?,
    onPreview: (String) -> Unit,
    onIntent: (ArielIntent) -> Unit,
) {
    val files = remember(transfer.files) { transfer.files.sortedBy { it.sortOrder } }
    Row(
        horizontalArrangement = Arrangement.spacedBy(12.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Box(
            modifier = Modifier
                .size(46.dp)
                .background(ArielColors.GoldTint, RoundedCornerShape(14.dp)),
            contentAlignment = Alignment.Center,
        ) {
            ArielIconImage(deviceIcon(transfer.senderName, null), ArielColors.GoldDeep, 22.dp)
        }
        Column(
            modifier = Modifier.weight(1f),
            verticalArrangement = Arrangement.spacedBy(2.dp),
        ) {
            ArielText(
                text = transfer.senderName,
                size = 17f,
                weight = FontWeight.ExtraBold,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.testTag("direct_receive_sender"),
            )
            ArielText(
                text = "${transfer.fileCount}개 파일, 총 ${formatBytes(transfer.totalSize)}",
                size = 12.5f,
                color = ArielColors.InkSub,
                modifier = Modifier.testTag("direct_receive_meta"),
            )
        }
    }
    if (files.isNotEmpty()) {
        FileRail(
            files = files.map { it.toRailFile() },
            loadThumbnail = { card ->
                if (files.any { it.id == card.key && it.hasThumbnail }) decodeThumbnail(loadThumbnail(card.key)) else null
            },
            onPreview = { onPreview(it.key) },
            modifier = Modifier
                .padding(top = 16.dp)
                .testTag("direct_receive_file_rail"),
        )
    }
    val noteShape = RoundedCornerShape(12.dp)
    Row(
        modifier = Modifier
            .padding(top = 16.dp)
            .fillMaxWidth()
            .background(ArielColors.NoteSurface, noteShape)
            .border(1.dp, ArielColors.GoldLine.copy(alpha = 0.28f), noteShape)
            .padding(horizontal = 14.dp, vertical = 12.dp),
        horizontalArrangement = Arrangement.spacedBy(10.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        ArielIconImage(ArielIcon.FOLDER, ArielColors.GoldDeep, 16.dp)
        Text(
            text = buildAnnotatedString {
                append("저장 위치: ")
                withStyle(SpanStyle(color = ArielColors.Ink, fontWeight = FontWeight.Bold)) {
                    append(folderPathLabel(dr.effectiveSaveLocationLabel))
                }
            },
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            style = cssTextStyle(12.5f, color = ArielColors.InkNote),
            modifier = Modifier.testTag("direct_receive_location"),
        )
    }
    dr.progress?.let {
        TransferProgressView(
            progress = it,
            label = "수신 중",
            modifier = Modifier
                .padding(top = 14.dp)
                .testTag("direct_receive_progress"),
        )
    }
    dr.statusMessage?.let {
        ArielText(
            text = it,
            size = 14f,
            weight = FontWeight.SemiBold,
            color = ArielColors.InkSub,
            modifier = Modifier
                .padding(top = 14.dp)
                .testTag("direct_receive_status"),
        )
    }
    dr.errorMessage?.let {
        RoseNotice(
            message = it,
            modifier = Modifier
                .padding(top = 14.dp)
                .testTag("direct_receive_error"),
        )
    }
    if (transfer.status == DirectTransferStatus.PENDING) {
        Row(
            modifier = Modifier
                .padding(top = 18.dp)
                .fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            ArielButton(
                text = "거절",
                onClick = { onIntent(ArielIntent.RejectIncomingDirectTransfer) },
                style = ArielButtonStyle.DANGER,
                enabled = !dr.isProcessing,
                modifier = Modifier
                    .weight(141.2f)
                    .testTag("direct_receive_reject_button"),
            )
            ArielButton(
                text = "수신하기",
                onClick = { onIntent(ArielIntent.AcceptIncomingDirectTransfer) },
                style = ArielButtonStyle.ROYAL,
                enabled = !dr.isProcessing,
                icon = { ArielIconImage(ArielIcon.DOWNLOAD, it, 16.dp) },
                modifier = Modifier
                    .weight(190.8f)
                    .testTag("direct_receive_accept_button"),
            )
        }
    }
}
