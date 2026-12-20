package com.arieldrop.app.ui.screens

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.arieldrop.app.core.model.BundleDto
import com.arieldrop.app.core.model.DeviceStatus
import com.arieldrop.app.core.model.FileDto
import com.arieldrop.app.ui.components.ArielFramelessIconButton
import com.arieldrop.app.ui.components.ArielIcon
import com.arieldrop.app.ui.components.ArielIconImage
import com.arieldrop.app.ui.components.ArielRefreshIcon
import com.arieldrop.app.ui.components.FileRail
import com.arieldrop.app.ui.components.FloatingCountBadge
import com.arieldrop.app.ui.components.ImageLightboxDialog
import com.arieldrop.app.ui.components.RailAction
import com.arieldrop.app.ui.components.RailFile
import com.arieldrop.app.ui.components.TransferProgressView
import com.arieldrop.app.ui.components.formatBytes
import com.arieldrop.app.ui.components.loadCachedThumbnail
import com.arieldrop.app.ui.state.ActiveDownload
import com.arieldrop.app.ui.state.ArielIntent
import com.arieldrop.app.ui.state.ArielUiState
import com.arieldrop.app.ui.theme.ArielButton
import com.arieldrop.app.ui.theme.ArielButtonStyle
import com.arieldrop.app.ui.theme.ArielColors
import com.arieldrop.app.ui.theme.ArielText
import com.arieldrop.app.ui.theme.InlineConfirmBar
import com.arieldrop.app.ui.theme.innerCard
import com.arieldrop.app.ui.theme.pullUp
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale

private val BundleDateFormat: DateTimeFormatter = DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm", Locale.US)

internal fun formatBundleDate(epochMillis: Long): String =
    BundleDateFormat.format(Instant.ofEpochMilli(epochMillis).atZone(ZoneId.systemDefault()))

private fun BundleDto.displayTitle(): String =
    title?.takeIf { it.isNotBlank() } ?: formatBundleDate(createdAt)

private fun FileDto.isImageFile(): Boolean =
    mimeType.lowercase(Locale.ROOT).startsWith("image/")

private fun FileDto.toRailFile() = RailFile(
    key = id,
    name = originalName,
    sizeBytes = size,
    mimeType = mimeType,
    isImage = isImageFile(),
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

    InnerScreen(
        title = "다운로드",
        state = state,
        onIntent = onIntent,
        modifier = modifier,
        titleBadge = {
            FloatingCountBadge(
                count = state.bundleTotal,
                tag = "download_header_count_badge",
                size = 24.dp,
                floating = false,
            )
        },
        headerAction = {
            ArielFramelessIconButton(
                contentDescription = "새로고침",
                onClick = { onIntent(ArielIntent.RefreshDownloads) },
                enabled = !state.isLoadingData,
                disabledAlpha = 1f,
                modifier = Modifier.testTag("download_refresh_button"),
            ) {
                ArielRefreshIcon(ArielColors.GoldDeep, 19.dp, spinning = state.isLoadingData)
            }
        },
    ) { bodyModifier ->
        val content = PaddingValues(start = 16.dp, end = 16.dp, top = 4.dp, bottom = 14.dp)
        when {
            state.bundles.isNotEmpty() -> LazyColumn(
                modifier = bodyModifier.testTag("bundle_list"),
                contentPadding = content,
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
            state.deviceStatus != DeviceStatus.APPROVED -> Box(bodyModifier.padding(content)) {
                UnapprovedCard(onIntent, buttonTag = "download_go_connection_button")
            }
            state.isLoadingData -> Box(bodyModifier.padding(content)) {
                ArielText(
                    text = "불러오는 중",
                    size = 13.5f,
                    weight = FontWeight.SemiBold,
                    color = ArielColors.InkMuted,
                    align = TextAlign.Center,
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(vertical = 48.dp)
                        .testTag("download_loading"),
                )
            }
            else -> Box(bodyModifier.padding(content)) {
                ArielText(
                    text = "저장된 파일 묶음이 없어요",
                    size = 15f,
                    weight = FontWeight.Bold,
                    align = TextAlign.Center,
                    modifier = Modifier
                        .fillMaxWidth()
                        .innerCard()
                        .padding(horizontal = 18.dp, vertical = 34.dp)
                        .testTag("download_empty"),
                )
            }
        }
    }

    previewTarget?.let { (bundleId, fileId) ->
        val images = state.bundles.find { it.id == bundleId }
            ?.files?.sortedBy { it.sortOrder }?.filter { it.isImageFile() }.orEmpty()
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
    val isDownloadingThis = activeDownload?.bundleId == bundle.id
    val files = remember(bundle.files) { bundle.files.sortedBy { it.sortOrder } }

    Column(
        modifier = Modifier
            .testTag("bundle_card_${bundle.id}")
            .fillMaxWidth()
            .innerCard()
            .padding(horizontal = 16.dp, vertical = 14.dp),
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            ArielText(
                text = bundle.displayTitle(),
                size = 16f,
                weight = FontWeight.Bold,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier
                    .weight(1f)
                    .testTag("bundle_title_${bundle.id}"),
            )
            ArielFramelessIconButton(
                contentDescription = "묶음 삭제",
                onClick = { onIntent(ArielIntent.AskDelete(bundle)) },
                enabled = !isConfirmingDelete && !isDeleting && !isDownloadingThis,
                disabledAlpha = 1f,
                touchSize = 30.dp,
                modifier = Modifier.testTag("bundle_delete_${bundle.id}"),
            ) {
                ArielIconImage(ArielIcon.TRASH, ArielColors.Rose, 17.dp)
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
        if (isConfirmingDelete) {
            InlineConfirmBar(
                message = "이 묶음을 삭제할까요?",
                confirmText = if (isDeleting) "삭제 중" else "삭제 확인",
                onCancel = { onIntent(ArielIntent.CancelDelete) },
                onConfirm = { onIntent(ArielIntent.ConfirmDelete) },
                cancelEnabled = !isDeleting,
                confirmEnabled = !isDeleting && !isDownloadingThis,
                cancelTag = "delete_cancel_button",
                confirmTag = "delete_confirm_button",
                modifier = Modifier
                    .padding(bottom = 12.dp)
                    .testTag("delete_inline_confirm_${bundle.id}"),
            )
        }
        if (activeDownload != null && isDownloadingThis) {
            TransferProgressView(
                progress = activeDownload.progress,
                modifier = Modifier
                    .padding(bottom = 12.dp)
                    .testTag("download_progress"),
            )
        }
        if (files.isNotEmpty()) {
            FileRail(
                files = files.map { it.toRailFile() },
                loadThumbnail = { card -> files.find { it.id == card.key }?.let { loadCachedThumbnail(it, loadThumbnail) } },
                onPreview = { onPreviewFile(it.key) },
                action = RailAction.DOWNLOAD,
                actionEnabled = idle,
                onAction = { card ->
                    files.find { it.id == card.key }?.let { onIntent(ArielIntent.DownloadOne(it)) }
                },
                modifier = Modifier.testTag("bundle_file_rail_${bundle.id}"),
            )
        }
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
                enabled = idle,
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
                enabled = idle,
                height = 40.dp,
                fontSize = 13f,
                horizontalPadding = 12.dp,
                modifier = Modifier
                    .weight(1f)
                    .testTag("bundle_save_all_${bundle.id}"),
            )
        }
    }
}
