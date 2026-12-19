package com.arieldrop.app.ui.screens

import android.graphics.BitmapFactory
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.PlatformTextStyle
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.arieldrop.app.core.model.DirectTransferFileDto
import com.arieldrop.app.core.model.DirectTransferStatus
import com.arieldrop.app.core.model.FileDto
import com.arieldrop.app.ui.components.ArielDownloadIcon
import com.arieldrop.app.ui.components.ArielFileKindIcon
import com.arieldrop.app.ui.components.ArielFolderIcon
import com.arieldrop.app.ui.components.ArielSmartphoneIcon
import com.arieldrop.app.ui.components.ImageLightboxDialog
import com.arieldrop.app.ui.components.dynamicHorizontalEdgeFade
import com.arieldrop.app.ui.components.formatBytes
import com.arieldrop.app.ui.state.ArielIntent
import com.arieldrop.app.ui.state.ArielUiState
import com.arieldrop.app.ui.theme.ArielButton
import com.arieldrop.app.ui.theme.ArielButtonStyle
import com.arieldrop.app.ui.theme.ArielColors
import com.arieldrop.app.ui.theme.frostedPanel
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.util.Locale

private val DirectReceivePhotoScrim = Brush.verticalGradient(
    0f to Color.Transparent,
    0.35f to Color(0x881B1319),
    1f to Color(0xE21B1319),
)

private val DirectReceiveDocBrush = Brush.linearGradient(
    0f to Color(0xEBFFFEFA),
    1f to Color(0xDFFBF5E8),
    start = Offset.Zero,
    end = Offset.Infinite,
)

private fun DirectTransferFileDto.isImageFile(): Boolean =
    mimeType.lowercase(Locale.ROOT).startsWith("image/")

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
        // Explicitly top-aligned (NOT vertically centered) per finalized design specification.
        Column(
            modifier = bodyModifier
                .testTag("direct_receive_screen")
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 16.dp, vertical = 8.dp),
            verticalArrangement = Arrangement.Top,
        ) {
            Column(
                modifier = Modifier
                    .testTag("direct_receive_card")
                    .fillMaxWidth()
                    .frostedPanel()
                    .padding(18.dp),
            ) {
                Text(
                    text = "INCOMING TRANSFER",
                    color = ArielColors.RoyalEnd,
                    fontSize = 10.5.sp,
                    fontWeight = FontWeight.ExtraBold,
                    letterSpacing = 1.4.sp,
                )
                Spacer(Modifier.height(10.dp))

                when {
                    dr.isLoading && transfer == null -> {
                        Text(
                            text = "전송 정보를 불러오는 중이에요...",
                            color = ArielColors.TextSecondary,
                            fontSize = 13.5.sp,
                            modifier = Modifier.testTag("direct_receive_loading"),
                        )
                    }

                    transfer == null -> {
                        Text(
                            text = dr.errorMessage ?: dr.statusMessage ?: "전송 정보를 찾을 수 없어요.",
                            color = ArielColors.RoseDeep,
                            fontSize = 13.5.sp,
                            lineHeight = 19.sp,
                            modifier = Modifier.testTag("direct_receive_error"),
                        )
                        Spacer(Modifier.height(14.dp))
                        ArielButton(
                            text = "홈으로",
                            onClick = { onIntent(ArielIntent.GoHome) },
                            singleLine = true,
                            modifier = Modifier.fillMaxWidth(),
                        )
                    }

                    else -> {
                        val sortedFiles = remember(transfer.files) { transfer.files.sortedBy { it.sortOrder } }
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(12.dp),
                        ) {
                            Box(
                                modifier = Modifier
                                    .size(46.dp)
                                    .clip(RoundedCornerShape(14.dp))
                                    .background(Color(0x24CEA24E)),
                                contentAlignment = Alignment.Center,
                            ) {
                                ArielSmartphoneIcon(color = ArielColors.RoyalEnd)
                            }
                            Column(modifier = Modifier.weight(1f)) {
                                Text(
                                    text = transfer.senderName,
                                    color = ArielColors.TextPrimary,
                                    fontSize = 17.sp,
                                    fontWeight = FontWeight.ExtraBold,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                    modifier = Modifier.testTag("direct_receive_sender"),
                                )
                                Spacer(Modifier.height(2.dp))
                                Text(
                                    text = "${transfer.fileCount}개 파일, 총 ${formatBytes(transfer.totalSize)}",
                                    color = ArielColors.TextSecondary,
                                    fontSize = 12.5.sp,
                                    modifier = Modifier.testTag("direct_receive_meta"),
                                )
                            }
                        }

                        if (sortedFiles.isNotEmpty()) {
                            Spacer(Modifier.height(16.dp))
                            val railState = rememberLazyListState()
                            LazyRow(
                                state = railState,
                                modifier = Modifier
                                    .testTag("direct_receive_file_rail")
                                    .fillMaxWidth()
                                    .dynamicHorizontalEdgeFade(railState),
                                horizontalArrangement = Arrangement.spacedBy(10.dp),
                            ) {
                                items(sortedFiles, key = { it.id }) { file ->
                                    DirectReceiveFileCard(
                                        transferId = transfer.id,
                                        file = file,
                                        onPreview = if (file.isImageFile()) ({ previewFileId = file.id }) else null,
                                        loadThumbnail = loadDirectThumbnail,
                                    )
                                }
                            }
                        }

                        Spacer(Modifier.height(16.dp))
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clip(RoundedCornerShape(12.dp))
                                .background(ArielColors.PearlMiddle)
                                .border(1.dp, ArielColors.CardBorder, RoundedCornerShape(12.dp))
                                .padding(horizontal = 13.dp, vertical = 11.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(10.dp),
                        ) {
                            ArielFolderIcon(color = ArielColors.RoyalEnd, modifier = Modifier.size(16.dp))
                            Text(
                                text = "저장 위치: ${dr.effectiveSaveLocationLabel}",
                                color = ArielColors.TextPrimary,
                                fontSize = 12.5.sp,
                                fontWeight = FontWeight.SemiBold,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                                modifier = Modifier.testTag("direct_receive_location"),
                            )
                        }

                        dr.progress?.let { progress ->
                            Spacer(Modifier.height(12.dp))
                            TransferProgressView(progress = progress, modifier = Modifier.testTag("direct_receive_progress"))
                        }

                        dr.statusMessage?.let { statusMsg ->
                            Spacer(Modifier.height(12.dp))
                            Text(
                                text = statusMsg,
                                color = ArielColors.TextSecondary,
                                fontSize = 13.sp,
                                modifier = Modifier.testTag("direct_receive_status"),
                            )
                        }

                        dr.errorMessage?.let { err ->
                            Spacer(Modifier.height(12.dp))
                            Text(
                                text = err,
                                color = ArielColors.RoseDeep,
                                fontSize = 12.5.sp,
                                lineHeight = 18.sp,
                                modifier = Modifier.testTag("direct_receive_error"),
                            )
                        }

                        Spacer(Modifier.height(18.dp))
                        if (transfer.status == DirectTransferStatus.PENDING) {
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.spacedBy(10.dp),
                            ) {
                                ArielButton(
                                    text = "거절",
                                    onClick = { onIntent(ArielIntent.RejectIncomingDirectTransfer) },
                                    style = ArielButtonStyle.ROSE,
                                    enabled = !dr.isProcessing,
                                    singleLine = true,
                                    modifier = Modifier
                                        .weight(1f)
                                        .testTag("direct_receive_reject_button"),
                                )
                                ArielButton(
                                    text = if (dr.isProcessing) "수신 중..." else "수신하기",
                                    onClick = { onIntent(ArielIntent.AcceptIncomingDirectTransfer) },
                                    style = ArielButtonStyle.ROYAL,
                                    enabled = !dr.isProcessing,
                                    singleLine = true,
                                    leadingIcon = {
                                        ArielDownloadIcon(color = ArielColors.RoyalText)
                                    },
                                    modifier = Modifier
                                        .weight(1.5f)
                                        .testTag("direct_receive_accept_button"),
                                )
                            }
                        } else {
                            ArielButton(
                                text = "홈으로",
                                onClick = { onIntent(ArielIntent.GoHome) },
                                singleLine = true,
                                modifier = Modifier.fillMaxWidth(),
                            )
                        }
                    }
                }
            }
        }
    }

    val activePreviewId = previewFileId
    if (transfer != null && activePreviewId != null) {
        val imageFiles = remember(transfer.files) {
            transfer.files
                .sortedBy { it.sortOrder }
                .filter { it.isImageFile() }
                .map { it.toFileDto() }
        }
        val initialIndex = imageFiles.indexOfFirst { it.id == activePreviewId }
        if (initialIndex >= 0) {
            ImageLightboxDialog(
                files = imageFiles,
                initialIndex = initialIndex,
                downloadEnabled = false,
                loadPreview = { fileDto -> loadDirectPreview(transfer.id, fileDto) },
                loadThumbnail = { fileId -> loadDirectThumbnail(transfer.id, fileId) },
                onDownload = null,
                onDismiss = { previewFileId = null },
            )
        }
    }
}

@Composable
private fun DirectReceiveFileCard(
    transferId: String,
    file: DirectTransferFileDto,
    onPreview: (() -> Unit)?,
    loadThumbnail: suspend (String, String) -> ByteArray?,
) {
    val isImage = file.isImageFile()
    val bitmap by produceState<ImageBitmap?>(initialValue = null, transferId, file.id, file.hasThumbnail) {
        value = null
        if (!file.hasThumbnail) return@produceState
        val bytes = runCatching { loadThumbnail(transferId, file.id) }.getOrNull() ?: return@produceState
        value = withContext(Dispatchers.Default) {
            BitmapFactory.decodeByteArray(bytes, 0, bytes.size)?.asImageBitmap()
        }
    }

    val shape = RoundedCornerShape(16.dp)
    val previewMod = if (onPreview != null) {
        Modifier
            .testTag("direct_receive_preview_${file.id}")
            .clickable(role = Role.Button, onClick = onPreview)
    } else {
        Modifier
    }

    val thumb = bitmap
    Box(
        modifier = Modifier
            .testTag("direct_receive_file_${file.id}")
            .size(136.dp),
    ) {
        if (isImage && thumb != null) {
            Box(
                modifier = Modifier
                    .fillMaxSize()
                    .clip(shape)
                    .background(ArielColors.PearlEnd)
                    .border(1.dp, ArielColors.PanelBorder, shape)
                    .then(previewMod),
            ) {
                Image(
                    bitmap = thumb,
                    contentDescription = file.originalName,
                    contentScale = ContentScale.Crop,
                    modifier = Modifier.fillMaxSize(),
                )
                Column(
                    modifier = Modifier
                        .align(Alignment.BottomCenter)
                        .fillMaxWidth()
                        .background(DirectReceivePhotoScrim)
                        .padding(start = 10.dp, end = 10.dp, top = 24.dp, bottom = 8.dp),
                ) {
                    Text(
                        text = file.originalName,
                        color = Color(0xFFFFFDF9),
                        fontSize = 11.sp,
                        lineHeight = 14.sp,
                        fontWeight = FontWeight.SemiBold,
                        maxLines = 2,
                        overflow = TextOverflow.Ellipsis,
                        style = TextStyle(platformStyle = PlatformTextStyle(includeFontPadding = false)),
                    )
                    Spacer(Modifier.height(2.dp))
                    Text(
                        text = formatBytes(file.size),
                        color = Color(0xFFF4E3BC),
                        fontSize = 10.sp,
                        fontWeight = FontWeight.Medium,
                        maxLines = 1,
                        style = TextStyle(platformStyle = PlatformTextStyle(includeFontPadding = false)),
                    )
                }
            }
        } else {
            Box(
                modifier = Modifier
                    .fillMaxSize()
                    .clip(shape)
                    .background(DirectReceiveDocBrush)
                    .border(1.dp, ArielColors.PanelBorder, shape)
                    .then(previewMod)
                    .padding(10.dp),
            ) {
                Column(
                    modifier = Modifier.fillMaxSize(),
                    verticalArrangement = Arrangement.SpaceBetween,
                ) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Box(
                            modifier = Modifier
                                .size(32.dp)
                                .clip(RoundedCornerShape(10.dp))
                                .background(Color(0xD9FFFFFF))
                                .border(1.dp, ArielColors.CardBorder, RoundedCornerShape(10.dp)),
                            contentAlignment = Alignment.Center,
                        ) {
                            ArielFileKindIcon(mimeType = file.mimeType, color = ArielColors.RoyalEnd)
                        }
                        Box(
                            modifier = Modifier
                                .clip(RoundedCornerShape(6.dp))
                                .background(Color(0xE6FFF8E7))
                                .border(1.dp, ArielColors.CardBorder, RoundedCornerShape(6.dp))
                                .padding(horizontal = 6.dp, vertical = 2.dp),
                        ) {
                            Text(
                                text = fileExtensionBadge(file.originalName),
                                color = ArielColors.LogoGoldEnd,
                                fontSize = 10.sp,
                                fontWeight = FontWeight.Bold,
                                maxLines = 1,
                                style = TextStyle(platformStyle = PlatformTextStyle(includeFontPadding = false)),
                            )
                        }
                    }

                    Text(
                        text = file.originalName,
                        color = ArielColors.TextPrimary,
                        fontSize = 12.sp,
                        lineHeight = 16.sp,
                        fontWeight = FontWeight.SemiBold,
                        maxLines = 2,
                        overflow = TextOverflow.Ellipsis,
                        style = TextStyle(platformStyle = PlatformTextStyle(includeFontPadding = false)),
                        modifier = Modifier
                            .fillMaxWidth()
                            .weight(1f)
                            .padding(vertical = 6.dp),
                    )

                    Text(
                        text = formatBytes(file.size),
                        color = ArielColors.TextSecondary,
                        fontSize = 11.sp,
                        fontWeight = FontWeight.Medium,
                        maxLines = 1,
                        style = TextStyle(platformStyle = PlatformTextStyle(includeFontPadding = false)),
                    )
                }
            }
        }
    }
}
