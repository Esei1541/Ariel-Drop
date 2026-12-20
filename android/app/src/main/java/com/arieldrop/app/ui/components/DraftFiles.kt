package com.arieldrop.app.ui.components

import com.arieldrop.app.core.model.UploadFileDraft
import java.util.Locale

private val RasterImageExtensions = setOf(
    "jpg", "jpeg", "png", "webp", "gif", "bmp", "heic", "heif", "avif",
)

internal fun UploadFileDraft.isPreviewableImage(): Boolean {
    val mime = mimeType.substringBefore(';').trim().lowercase(Locale.ROOT)
    if (mime == "image/svg+xml") return false
    if (mime.startsWith("image/")) return true
    if (mime == "application/octet-stream" || mime.isEmpty()) {
        val ext = displayName.substringAfterLast('.', "").lowercase(Locale.ROOT)
        return ext in RasterImageExtensions
    }
    return false
}

/** Cards for picked files; [tagPrefix] separates the test tags of the screens that show them. */
internal fun List<UploadFileDraft>.toRailFiles(tagPrefix: String): List<RailFile> = mapIndexed { index, draft ->
    RailFile(
        key = draft.uriString,
        name = draft.displayName,
        sizeBytes = draft.sizeBytes,
        mimeType = draft.mimeType,
        isImage = draft.isPreviewableImage(),
        blockTag = "${tagPrefix}_file_block_$index",
        previewTag = "${tagPrefix}_file_preview_$index",
        actionTag = "${tagPrefix}_remove_$index",
        extensionTag = "${tagPrefix}_file_ext_$index",
    )
}

/** Sum of the sizes, or null when a provider did not report one of them. */
internal fun List<UploadFileDraft>.totalBytesOrNull(): Long? =
    if (any { it.sizeBytes < 0L }) null else sumOf { it.sizeBytes }
