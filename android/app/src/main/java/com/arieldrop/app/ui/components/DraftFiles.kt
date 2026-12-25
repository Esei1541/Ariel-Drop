package com.arieldrop.app.ui.components

import com.arieldrop.app.core.model.DirectTransferFileDto
import com.arieldrop.app.core.model.FileDto
import com.arieldrop.app.core.model.UploadFileDraft
import java.util.Locale

private val RasterImageExtensions = setOf(
    "jpg", "jpeg", "png", "webp", "gif", "bmp", "heic", "heif", "avif",
)

private val VideoExtensions = setOf("mp4", "m4v", "webm", "mov", "mkv", "ogv", "3gp")

private fun String.baseMimeType(): String = substringBefore(';').trim().lowercase(Locale.ROOT)

private fun String.fileExtension(): String = trim().substringAfterLast('.', "").lowercase(Locale.ROOT)

/** Some senders do not know the type of a video, so the file name decides for them. */
internal fun isVideoFile(mimeType: String, fileName: String): Boolean {
    val mime = mimeType.baseMimeType()
    return mime.startsWith("video/") ||
        (mime == "application/octet-stream" && fileName.fileExtension() in VideoExtensions)
}

internal fun FileDto.isVideoFile(): Boolean = isVideoFile(mimeType, originalName)

internal fun DirectTransferFileDto.isVideoFile(): Boolean = isVideoFile(mimeType, originalName)

internal fun UploadFileDraft.isVideoFile(): Boolean = isVideoFile(mimeType, displayName)

internal fun UploadFileDraft.isPreviewableImage(): Boolean {
    val mime = mimeType.baseMimeType()
    if (mime == "image/svg+xml") return false
    if (mime.startsWith("image/")) return true
    return (mime == "application/octet-stream" || mime.isEmpty()) &&
        displayName.fileExtension() in RasterImageExtensions
}

/** Files the lightbox can show. */
internal fun UploadFileDraft.isPreviewable(): Boolean = isPreviewableImage() || isVideoFile() || isDocumentFile()

/** Cards for picked files; [tagPrefix] separates the test tags of the screens that show them. */
internal fun List<UploadFileDraft>.toRailFiles(tagPrefix: String): List<RailFile> = mapIndexed { index, draft ->
    val isVideo = draft.isVideoFile()
    RailFile(
        key = draft.uriString,
        name = draft.displayName,
        sizeBytes = draft.sizeBytes,
        mimeType = draft.mimeType,
        isImage = draft.isPreviewableImage(),
        isVideo = isVideo,
        isDocument = draft.isDocumentFile(),
        durationSec = if (isVideo) LocalVideoDurations.get(draft.uriString) else null,
        blockTag = "${tagPrefix}_file_block_$index",
        previewTag = "${tagPrefix}_file_preview_$index",
        actionTag = "${tagPrefix}_remove_$index",
        extensionTag = "${tagPrefix}_file_ext_$index",
    )
}

/** Sum of the sizes, or null when a provider did not report one of them. */
internal fun List<UploadFileDraft>.totalBytesOrNull(): Long? =
    if (any { it.sizeBytes < 0L }) null else sumOf { it.sizeBytes }
