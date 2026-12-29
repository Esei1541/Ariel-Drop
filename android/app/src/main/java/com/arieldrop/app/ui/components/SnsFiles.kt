package com.arieldrop.app.ui.components

import android.content.Context
import androidx.compose.ui.graphics.ImageBitmap
import com.arieldrop.app.ui.state.PickedItem
import com.arieldrop.app.ui.state.SnsStagedItem

private fun SnsStagedItem.isVideo(): Boolean = isVideoFile(file.mimeType, file.originalName)

internal fun PickedItem.isPreviewable(): Boolean = when (this) {
    is PickedItem.Local -> draft.isPreviewable()
    is PickedItem.Sns -> item.isVideo() || item.file.mimeType.startsWith("image/")
}

/** Cards for picked and extracted files together. Their test tags count them as one list. */
internal fun List<PickedItem>.toRailFiles(tagPrefix: String): List<RailFile> {
    val local = filterIsInstance<PickedItem.Local>().map { it.draft }.toRailFiles(tagPrefix).iterator()
    return mapIndexed { index, picked ->
        val card = when (picked) {
            is PickedItem.Local -> local.next()
            is PickedItem.Sns -> {
                val file = picked.item.file
                val isVideo = picked.item.isVideo()
                RailFile(
                    key = picked.key,
                    name = file.originalName,
                    sizeBytes = file.size,
                    mimeType = file.mimeType,
                    isImage = file.mimeType.startsWith("image/"),
                    isVideo = isVideo,
                    durationSec = if (isVideo) file.durationSec else null,
                    blockTag = "",
                    previewTag = "",
                    actionTag = "",
                    extensionTag = "",
                )
            }
        }
        card.copy(
            blockTag = "${tagPrefix}_file_block_$index",
            previewTag = "${tagPrefix}_file_preview_$index",
            actionTag = "${tagPrefix}_remove_$index",
            extensionTag = "${tagPrefix}_file_ext_$index",
        )
    }
}

/** Thumbnail of a card of [toRailFiles]: from the server for an extracted file, else from the device. */
internal suspend fun loadPickedThumbnail(
    context: Context,
    card: RailFile,
    items: List<PickedItem>,
    loadSnsThumbnail: suspend (String) -> ByteArray?,
): ImageBitmap? {
    val sns = items.firstOrNull { it.key == card.key } as? PickedItem.Sns
    return if (sns == null) {
        loadLocalDraftThumbnail(context, card.key, isVideo = card.isVideo)
    } else {
        loadCachedThumbnail(sns.item.toFileDto(), loadSnsThumbnail)
    }
}
