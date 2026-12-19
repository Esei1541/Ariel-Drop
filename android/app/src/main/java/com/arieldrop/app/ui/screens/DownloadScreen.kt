package com.arieldrop.app.ui.screens

import android.graphics.BitmapFactory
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
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.disabled
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.PlatformTextStyle
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.arieldrop.app.core.model.BundleDto
import com.arieldrop.app.core.model.DeviceStatus
import com.arieldrop.app.core.model.FileDto
import com.arieldrop.app.ui.components.ArielDownloadIcon
import com.arieldrop.app.ui.components.ArielFileKindIcon
import com.arieldrop.app.ui.components.ArielFramelessIconButton
import com.arieldrop.app.ui.components.ArielRefreshIcon
import com.arieldrop.app.ui.components.ArielTrashIcon
import com.arieldrop.app.ui.components.FloatingCountBadge
import com.arieldrop.app.ui.components.ImageLightboxDialog
import com.arieldrop.app.ui.components.ThumbnailByteCache
import com.arieldrop.app.ui.components.dynamicHorizontalEdgeFade
import com.arieldrop.app.ui.components.formatBytes
import com.arieldrop.app.ui.state.ActiveDownload
import com.arieldrop.app.ui.state.ArielIntent
import com.arieldrop.app.ui.state.ArielUiState
import com.arieldrop.app.ui.state.ScreenRoute
import com.arieldrop.app.ui.theme.ArielButton
import com.arieldrop.app.ui.theme.ArielButtonStyle
import com.arieldrop.app.ui.theme.ArielColors
import com.arieldrop.app.ui.theme.innerCard
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale

private val BundleDateFormat: DateTimeFormatter = DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm", Locale.US)

internal fun formatBundleDate(epochMillis: Long): String =
    BundleDateFormat.format(Instant.ofEpochMilli(epochMillis).atZone(ZoneId.systemDefault()))

internal fun BundleDto.displayTitle(): String =
    title?.takeIf { it.isNotBlank() } ?: formatBundleDate(createdAt)

private fun FileDto.isImageFile(): Boolean =
    mimeType.lowercase(Locale.ROOT).startsWith("image/")

internal fun fileExtensionBadge(fileName: String): String {
    val dotIndex = fileName.lastIndexOf('.')
    if (dotIndex <= 0 || dotIndex == fileName.lastIndex) return "FILE"
    val ext = fileName.substring(dotIndex + 1).trim()
    return if (ext.isNotEmpty() && ext.length <= 5 && ext.all { it.isLetterOrDigit() }) {
        ext.uppercase(Locale.ROOT)
    } else {
        "FILE"
    }
}

private val PhotoOverlayScrim = Brush.verticalGradient(
    0f to Color.Transparent,
    0.35f to Color(0x881B1319),
    1f to Color(0xE21B1319),
)

private val FrostedFileCardBrush = Brush.linearGradient(
    0f to Color(0xEBFFFEFA),
    1f to Color(0xDFFBF5E8),
    start = Offset.Zero,
    end = Offset.Infinite,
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

    InnerScreen(
        title = "다운로드",
        state = state,
        onIntent = onIntent,
        modifier = modifier,
        titleBadge = {
            FloatingCountBadge(
                count = state.bundleTotal,
                tag = "download_header_count_badge",
            )
        },
        headerAction = {
            ArielFramelessIconButton(
                contentDescription = "새로고침",
                onClick = { onIntent(ArielIntent.RefreshDownloads) },
                enabled = !state.isLoadingData,
                modifier = Modifier.testTag("download_refresh_button"),
            ) {
                ArielRefreshIcon(
                    color = ArielColors.RoyalEnd,
                    spinning = state.isLoadingData,
                )
            }
        },
    ) { bodyModifier ->
        if (state.deviceStatus != DeviceStatus.APPROVED && state.bundles.isEmpty()) {
            Column(
                modifier = bodyModifier.padding(horizontal = 16.dp),
                verticalArrangement = Arrangement.Center,
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                Text(
                    text = "기기 승인이 필요합니다",
                    color = ArielColors.TextSecondary,
                    fontSize = 14.sp,
                    modifier = Modifier.testTag("download_unapproved"),
                )
                Spacer(Modifier.height(12.dp))
                ArielButton(
                    text = "연결 화면으로 이동",
                    onClick = { onIntent(ArielIntent.Navigate(ScreenRoute.CONNECTION)) },
                    style = ArielButtonStyle.ROYAL,
                    modifier = Modifier.testTag("download_go_connection_button"),
                )
            }
        } else if (state.bundles.isEmpty()) {
            Box(modifier = bodyModifier, contentAlignment = Alignment.Center) {
                Text(
                    text = if (state.isLoadingData) "불러오는 중" else "보관된 묶음이 없습니다.",
                    color = ArielColors.TextMuted,
                    fontSize = 14.sp,
                    modifier = Modifier.testTag("download_empty"),
                )
            }
        } else {
            LazyColumn(
                modifier = bodyModifier.testTag("bundle_list"),
                contentPadding = PaddingValues(horizontal = 16.dp, vertical = 8.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                items(state.bundles, key = { it.id }) { bundle ->
                    BundleCard(
                        bundle = bundle,
                        activeDownload = state.activeDownload,
                        isConfirmingDelete = state.deleteTarget?.id == bundle.id,
                        isDeleting = state.isDeleting,
                        onIntent = onIntent,
                        onPreviewFile = { fileId -> previewTarget = bundle.id to fileId },
                        loadThumbnail = loadThumbnail,
                    )
                }
            }
        }
    }

    val activePreview = previewTarget
    if (activePreview != null) {
        val targetBundle = state.bundles.find { it.id == activePreview.first }
        val imageFiles = targetBundle?.files?.sortedBy { it.sortOrder }?.filter { it.isImageFile() }.orEmpty()
        val initialIndex = imageFiles.indexOfFirst { it.id == activePreview.second }
        if (initialIndex >= 0) {
            ImageLightboxDialog(
                files = imageFiles,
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

@Composable
private fun BundleCard(
    bundle: BundleDto,
    activeDownload: ActiveDownload?,
    isConfirmingDelete: Boolean,
    isDeleting: Boolean,
    onIntent: (ArielIntent) -> Unit,
    onPreviewFile: (String) -> Unit,
    loadThumbnail: suspend (String) -> ByteArray?,
) {
    val idle = activeDownload == null
    val hasExplicitTitle = !bundle.title.isNullOrBlank()
    val sortedFiles = remember(bundle.files) { bundle.files.sortedBy { it.sortOrder } }

    Column(
        modifier = Modifier
            .testTag("bundle_card_${bundle.id}")
            .fillMaxWidth()
            .innerCard(cornerRadius = 18)
            .padding(start = 14.dp, end = 14.dp, top = 6.dp, bottom = 14.dp),
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            Text(
                text = bundle.displayTitle(),
                color = ArielColors.TextPrimary,
                fontSize = 16.sp,
                fontWeight = FontWeight.Bold,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
                style = TextStyle(platformStyle = PlatformTextStyle(includeFontPadding = false)),
                modifier = Modifier
                    .weight(1f)
                    .testTag("bundle_title_${bundle.id}"),
            )
            ArielFramelessIconButton(
                contentDescription = "묶음 삭제",
                onClick = { onIntent(ArielIntent.AskDelete(bundle)) },
                enabled = !isConfirmingDelete && !isDeleting && activeDownload?.bundleId != bundle.id,
                touchSize = 40.dp,
                modifier = Modifier
                    .offset(x = 8.dp)
                    .testTag("bundle_delete_${bundle.id}"),
            ) {
                ArielTrashIcon(color = ArielColors.RoseDeep)
            }
        }

        Row(
            modifier = Modifier.padding(top = 2.dp),
            horizontalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            if (hasExplicitTitle) {
                Text(formatBundleDate(bundle.createdAt), color = ArielColors.TextMuted, fontSize = 11.sp)
            }
            Text("${bundle.fileCount}개", color = ArielColors.TextMuted, fontSize = 11.sp)
            Text(formatBytes(bundle.totalSize), color = ArielColors.TextMuted, fontSize = 11.sp)
        }
        bundle.memo?.takeIf { it.isNotBlank() }?.let { memo ->
            Text(
                text = memo,
                color = ArielColors.TextSecondary,
                fontSize = 13.sp,
                lineHeight = 18.sp,
                modifier = Modifier.padding(top = 8.dp),
            )
        }

        if (isConfirmingDelete) {
            Spacer(Modifier.height(10.dp))
            Column(
                modifier = Modifier
                    .testTag("delete_inline_confirm_${bundle.id}")
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(12.dp))
                    .background(ArielColors.RoseSoft)
                    .padding(horizontal = 12.dp, vertical = 10.dp),
            ) {
                Text(
                    text = "이 묶음을 삭제할까요?",
                    color = ArielColors.RoseDeep,
                    fontSize = 12.sp,
                    fontWeight = FontWeight.SemiBold,
                )
                Spacer(Modifier.height(8.dp))
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    ArielButton(
                        text = "취소",
                        onClick = { onIntent(ArielIntent.CancelDelete) },
                        enabled = !isDeleting,
                        modifier = Modifier
                            .weight(1f)
                            .testTag("delete_cancel_button"),
                    )
                    ArielButton(
                        text = if (isDeleting) "삭제 중" else "삭제 확인",
                        onClick = { onIntent(ArielIntent.ConfirmDelete) },
                        style = ArielButtonStyle.ROSE_SOLID,
                        enabled = !isDeleting && activeDownload?.bundleId != bundle.id,
                        modifier = Modifier
                            .weight(1f)
                            .testTag("delete_confirm_button"),
                    )
                }
            }
        }

        if (activeDownload != null && activeDownload.bundleId == bundle.id) {
            TransferProgressView(
                progress = activeDownload.progress,
                modifier = Modifier
                    .padding(top = 10.dp)
                    .testTag("download_progress"),
            )
        }

        if (sortedFiles.isNotEmpty()) {
            Spacer(Modifier.height(12.dp))
            val railState = rememberLazyListState()
            LazyRow(
                state = railState,
                modifier = Modifier
                    .testTag("bundle_file_rail_${bundle.id}")
                    .fillMaxWidth()
                    .dynamicHorizontalEdgeFade(railState),
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                items(sortedFiles, key = { it.id }) { file ->
                    FileBlockCard(
                        file = file,
                        enabled = idle,
                        onPreview = if (file.isImageFile()) ({ onPreviewFile(file.id) }) else null,
                        onSave = { onIntent(ArielIntent.DownloadOne(file)) },
                        loadThumbnail = loadThumbnail,
                    )
                }
            }
        }

        Row(
            modifier = Modifier
                .testTag("bundle_actions_${bundle.id}")
                .padding(top = 12.dp)
                .fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            ArielButton(
                text = "ZIP으로 다운로드",
                onClick = { onIntent(ArielIntent.DownloadZip(bundle)) },
                style = ArielButtonStyle.ROYAL,
                enabled = idle,
                modifier = Modifier
                    .weight(1f)
                    .testTag("bundle_zip_${bundle.id}"),
            )
            ArielButton(
                text = "한 번에 다운로드",
                onClick = { onIntent(ArielIntent.DownloadAll(bundle)) },
                style = ArielButtonStyle.PEARL,
                enabled = idle,
                modifier = Modifier
                    .weight(1f)
                    .testTag("bundle_save_all_${bundle.id}"),
            )
        }
    }
}

@Composable
private fun FileBlockCard(
    file: FileDto,
    enabled: Boolean,
    onPreview: (() -> Unit)?,
    onSave: () -> Unit,
    loadThumbnail: suspend (String) -> ByteArray?,
) {
    val isImage = file.isImageFile()
    val bitmap by produceState<ImageBitmap?>(initialValue = null, file.id, file.sha256, file.hasThumbnail) {
        value = null
        if (!file.hasThumbnail) return@produceState
        val key = ThumbnailByteCache.key(file)
        val bytes = ThumbnailByteCache.get(key)
            ?: loadThumbnail(file.id)?.also { ThumbnailByteCache.put(key, it) }
            ?: return@produceState
        val decoded = withContext(Dispatchers.Default) {
            BitmapFactory.decodeByteArray(bytes, 0, bytes.size)?.asImageBitmap()
        }
        if (decoded == null) ThumbnailByteCache.remove(key)
        value = decoded
    }

    val shape = RoundedCornerShape(16.dp)
    val previewModifier = if (onPreview != null) {
        Modifier
            .testTag("file_preview_${file.id}")
            .clickable(role = Role.Button, onClick = onPreview)
    } else {
        Modifier
    }

    val thumb = bitmap
    Box(
        modifier = Modifier
            .testTag("file_block_${file.id}")
            .size(136.dp),
    ) {
        if (isImage && thumb != null) {
            Box(
                modifier = Modifier
                    .fillMaxSize()
                    .clip(shape)
                    .background(ArielColors.PearlEnd)
                    .border(1.dp, ArielColors.PanelBorder, shape)
                    .then(previewModifier),
            ) {
                Image(
                    bitmap = thumb,
                    contentDescription = file.originalName,
                    contentScale = ContentScale.Crop,
                    modifier = Modifier.fillMaxSize(),
                )
                Row(
                    modifier = Modifier
                        .align(Alignment.BottomCenter)
                        .fillMaxWidth()
                        .background(PhotoOverlayScrim)
                        .padding(start = 10.dp, end = 4.dp, top = 24.dp, bottom = 4.dp),
                    verticalAlignment = Alignment.Bottom,
                    horizontalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    Column(
                        modifier = Modifier
                            .weight(1f)
                            .padding(bottom = 4.dp),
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
                            lineHeight = 12.sp,
                            fontWeight = FontWeight.Medium,
                            maxLines = 1,
                            style = TextStyle(platformStyle = PlatformTextStyle(includeFontPadding = false)),
                        )
                    }
                    CompactBlockDownloadButton(
                        fileName = file.originalName,
                        enabled = enabled,
                        onClick = onSave,
                        modifier = Modifier.testTag("file_save_${file.id}"),
                    )
                }
            }
        } else {
            Box(
                modifier = Modifier
                    .fillMaxSize()
                    .clip(shape)
                    .background(FrostedFileCardBrush)
                    .drawBehind {
                        drawCircle(
                            brush = Brush.radialGradient(
                                colors = listOf(Color(0x6AF7E0A6), Color.Transparent),
                                center = Offset(size.width * 0.18f, size.height * 0.14f),
                                radius = size.width * 0.6f,
                            ),
                            radius = size.width * 0.6f,
                            center = Offset(size.width * 0.18f, size.height * 0.14f),
                        )
                        drawCircle(
                            brush = Brush.radialGradient(
                                colors = listOf(Color(0x3DDAB25C), Color.Transparent),
                                center = Offset(size.width * 0.88f, size.height * 0.88f),
                                radius = size.width * 0.55f,
                            ),
                            radius = size.width * 0.55f,
                            center = Offset(size.width * 0.88f, size.height * 0.88f),
                        )
                    }
                    .border(1.dp, ArielColors.PanelBorder, shape)
                    .then(previewModifier)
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
                            ArielFileKindIcon(
                                mimeType = file.mimeType,
                                color = ArielColors.RoyalEnd,
                            )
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
                                modifier = Modifier.testTag("file_ext_${file.id}"),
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

                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.Bottom,
                    ) {
                        Text(
                            text = formatBytes(file.size),
                            color = ArielColors.TextSecondary,
                            fontSize = 11.sp,
                            fontWeight = FontWeight.Medium,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            style = TextStyle(platformStyle = PlatformTextStyle(includeFontPadding = false)),
                            modifier = Modifier
                                .weight(1f)
                                .padding(bottom = 6.dp, end = 4.dp),
                        )
                        CompactBlockDownloadButton(
                            fileName = file.originalName,
                            enabled = enabled,
                            onClick = onSave,
                            modifier = Modifier
                                .offset(x = 4.dp, y = 4.dp)
                                .testTag("file_save_${file.id}"),
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun CompactBlockDownloadButton(
    fileName: String,
    enabled: Boolean,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val disabledInteraction = remember { MutableInteractionSource() }
    // Keep a 40dp touch target around the 32dp visual circle and absorb taps even when disabled
    // so tapping a disabled download button on an image card does not fall through to Lightbox.
    Box(
        modifier = modifier
            .size(40.dp)
            .semantics {
                contentDescription = "$fileName 다운로드"
                if (!enabled) disabled()
            }
            .then(
                if (enabled) {
                    Modifier
                        .clip(CircleShape)
                        .clickable(role = Role.Button, onClick = onClick)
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
                .size(32.dp)
                .alpha(if (enabled) 1f else 0.45f)
                .clip(CircleShape)
                .background(Color(0xEDFFFEFB))
                .border(1.dp, ArielColors.PearlBorder, CircleShape),
            contentAlignment = Alignment.Center,
        ) {
            ArielDownloadIcon(color = ArielColors.LogoGoldEnd)
        }
    }
}
