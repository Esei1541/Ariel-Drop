package com.arieldrop.app.core.model

import kotlinx.serialization.Serializable

@Serializable
data class SnsExtractRequest(val url: String)

@Serializable
data class SnsStagedFileDto(
    val id: String,
    val originalName: String,
    val mimeType: String,
    val size: Long,
    val sha256: String,
    val width: Int? = null,
    val height: Int? = null,
    val durationSec: Double? = null,
    val hasThumbnail: Boolean = false,
    val sortOrder: Int = 0,
)

@Serializable
data class SnsExtractResponse(
    val jobId: String,
    val provider: String,
    val sourceUrl: String,
    val title: String? = null,
    val author: String? = null,
    val expiresAt: Long,
    val files: List<SnsStagedFileDto>,
)

@Serializable
data class SnsProviderSessionDto(
    val connected: Boolean = false,
    val accountHint: String? = null,
    val updatedAt: Long? = null,
)

@Serializable
data class SnsSessionsResponse(
    val x: SnsProviderSessionDto = SnsProviderSessionDto(),
    val pixiv: SnsProviderSessionDto = SnsProviderSessionDto(),
)

/** Login cookies on their way to the server. They must not show up in a log. */
@Serializable
data class SnsSessionSaveRequest(
    val authToken: String? = null,
    val ct0: String? = null,
    val phpSessId: String? = null,
    val accountHint: String? = null,
) {
    override fun toString(): String = "SnsSessionSaveRequest"
}

/** Extracted files that an upload takes from one job. */
@Serializable
data class SnsSourceRef(
    val jobId: String,
    val fileIds: List<String>,
)

/** One place of `itemOrder`. Which of the other fields is set depends on [kind]. */
@Serializable
data class UploadItemOrderEntry(
    val kind: String,
    val index: Int? = null,
    val jobId: String? = null,
    val fileId: String? = null,
) {
    companion object {
        fun local(index: Int) = UploadItemOrderEntry(kind = "local", index = index)
        fun sns(jobId: String, fileId: String) = UploadItemOrderEntry(kind = "sns", jobId = jobId, fileId = fileId)
        fun bundle(fileId: String) = UploadItemOrderEntry(kind = "bundle", fileId = fileId)
    }
}
