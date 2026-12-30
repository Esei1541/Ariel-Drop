package com.arieldrop.app.core.model

import android.net.Uri
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonElement

@Serializable
enum class DeviceStatus {
    UNREGISTERED,
    PENDING,
    APPROVED,
    REVOKED,
}

@Serializable
data class PublicDeviceDto(
    val id: String,
    val name: String,
    val model: String? = null,
    val fingerprint: String,
    val status: DeviceStatus,
    val createdAt: Long,
    val approvedAt: Long? = null,
    val revokedAt: Long? = null,
    val lastUsedAt: Long? = null,
    val directReceiveEnabled: Boolean = false,
    val hasFcmToken: Boolean = false,
)

@Serializable
data class RegisterDeviceRequest(
    val name: String,
    val model: String? = null,
    val publicKey: String,
)

@Serializable
data class RegisterDeviceResponse(
    val device: PublicDeviceDto,
    val alreadyRegistered: Boolean,
)

@Serializable
data class DeviceMeResponse(
    val device: PublicDeviceDto,
)

@Serializable
data class UpdateDeviceNameRequest(
    val name: String,
)

@Serializable
data class HealthzResponse(
    val ok: Boolean = false,
    val listener: String? = null,
)

/** Numbers of the storage a changed bundle lies in, which every change is answered with. */
@Serializable
data class StorageStatsDto(
    val id: String,
    val name: String,
    val usedBytes: Long,
    val maxBytes: Long,
    val availableBytes: Long,
    val bundleCount: Int,
    val fileCount: Int,
    val bookmarkedBytes: Long = 0L,
    val bookmarkedBundleCount: Int = 0,
)

@Serializable
data class StorageDto(
    val id: String,
    val name: String,
    val usedBytes: Long,
    val maxBytes: Long,
    val availableBytes: Long,
    val bundleCount: Int,
    val fileCount: Int,
    val bookmarkedBytes: Long = 0L,
    val bookmarkedBundleCount: Int = 0,
    /** Bundles this device has not seen on its download screen yet. */
    val unseenCount: Int = 0,
    /** Largest capacity this storage can be given. */
    val limitBytes: Long,
) {
    val usageRatio: Float
        get() = if (maxBytes <= 0L) 0f else (usedBytes.toDouble() / maxBytes.toDouble()).toFloat().coerceIn(0f, 1f)

    fun withStats(stats: StorageStatsDto): StorageDto = copy(
        name = stats.name,
        usedBytes = stats.usedBytes,
        maxBytes = stats.maxBytes,
        availableBytes = stats.availableBytes,
        bundleCount = stats.bundleCount,
        fileCount = stats.fileCount,
        bookmarkedBytes = stats.bookmarkedBytes,
        bookmarkedBundleCount = stats.bookmarkedBundleCount,
    )
}

/** Disk of the server. */
@Serializable
data class ServerCapacityDto(
    val totalBytes: Long,
    val freeBytes: Long,
    /** Used by anything but the stored bundles. */
    val otherBytes: Long,
    /** Capacity left for one more storage. */
    val assignableBytes: Long,
)

@Serializable
data class StorageListResponse(
    val items: List<StorageDto>,
    val server: ServerCapacityDto,
)

@Serializable
data class CreateStorageRequest(
    val name: String,
    val maxBytes: Long,
)

@Serializable
data class CreateStorageResponse(
    val storage: StorageDto,
)

/** Fields that stay as they are are left out. */
@Serializable
data class UpdateStorageRequest(
    val name: String? = null,
    val maxBytes: Long? = null,
    val confirmEviction: Boolean? = null,
)

@Serializable
data class UpdateStorageResponse(
    val storage: StorageDto,
    val evictedBundleIds: List<String> = emptyList(),
)

/** The oldest bundles that have to be deleted to make room. */
@Serializable
data class EvictionDto(
    val bundleCount: Int,
    val totalBytes: Long,
)

/** One external link to a bundle. */
@Serializable
data class ShareDto(
    val id: String,
    val code: String,
    /** The whole link. Null while the server knows no address for links. */
    val url: String? = null,
    val bundleId: String,
    val title: String? = null,
    val bundleCreatedAt: Long,
    val fileCount: Int,
    val totalSize: Long,
    val createdAt: Long,
    val expiresAt: Long,
    /** Null for any number of downloads. */
    val maxDownloads: Int? = null,
    val usedDownloads: Int,
    val hasPassword: Boolean,
) {
    /** Null for any number of downloads. */
    val remainingDownloads: Int?
        get() = maxDownloads?.let { (it - usedDownloads).coerceAtLeast(0) }
}

@Serializable
data class ShareListResponse(
    val items: List<ShareDto>,
    /** Clock of the server. */
    val now: Long,
)

@Serializable
data class ShareResponse(
    val share: ShareDto,
)

/** Something that is set to [value], which may be null, instead of staying as it is. */
data class NewValue<T>(val value: T)

/** What changes about a link. Null fields stay as they are. */
data class ShareChange(
    val expiresInSec: Long? = null,
    val maxDownloads: NewValue<Int?>? = null,
    val password: NewValue<String?>? = null,
    val resetDownloads: Boolean = false,
)

@Serializable
enum class ShareAddressMode {
    @SerialName("default")
    DEFAULT,

    @SerialName("custom")
    CUSTOM,
}

/** Address every external link begins with. */
@Serializable
data class ShareAddressDto(
    /** Null until the server knows its own external address. */
    val defaultUrl: String? = null,
    val mode: ShareAddressMode,
    /** Stays stored while [mode] is [ShareAddressMode.DEFAULT]. */
    val customUrl: String? = null,
    /** [customUrl] has been reached from outside. */
    val verified: Boolean = false,
    /** The address in use. */
    val url: String? = null,
    /** Where the own domain has to lead to. */
    val connectTarget: String,
)

@Serializable
data class CheckShareAddressRequest(val url: String)

@Serializable
data class CheckShareAddressResponse(
    val url: String,
    val checkId: String,
)

/** Details of a check that did not reach the server. */
@Serializable
data class ShareAddressFailureDto(
    /** "private" when nothing outside can reach the address, "other" when it leads elsewhere. */
    val reason: String,
    val address: ShareAddressDto,
)

@Serializable
data class FileDto(
    val id: String,
    val bundleId: String,
    val originalName: String,
    val mimeType: String,
    val size: Long,
    val sha256: String,
    val hasThumbnail: Boolean,
    val width: Int? = null,
    val height: Int? = null,
    val sortOrder: Int,
    val createdAt: Long,
    val downloadUrl: String,
    val thumbnailUrl: String? = null,
    val previewUrl: String? = null,
    val durationSec: Double? = null,
    val videoManifestUrl: String? = null,
    val videoStreamUrl: String? = null,
    /** "pdf", "office", "markdown" or "text". Null for other files and from servers without the viewer. */
    val documentKind: String? = null,
    val documentUrl: String? = null,
)

@Serializable
data class VideoQualityOptionDto(
    /** "original", "1080p", "720p", "480p" or "360p". */
    val id: String,
    val label: String,
    val height: Int? = null,
    val bitrateKbps: Int? = null,
    /** "direct" for the uploaded file, "hls" for an encoded one. */
    val mode: String,
    /** "ready", "encoding" or "pending". */
    val status: String = "ready",
    val url: String,
)

@Serializable
data class VideoManifestDto(
    val fileId: String,
    val durationSec: Double? = null,
    val width: Int? = null,
    val height: Int? = null,
    val hasAudio: Boolean = true,
    val canStreamOriginal: Boolean = true,
    val transcodingAvailable: Boolean = false,
    val sourceQualityLabel: String? = null,
    val qualities: List<VideoQualityOptionDto> = emptyList(),
)

@Serializable
data class UnlockDocumentRequest(val password: String) {
    override fun toString(): String = "UnlockDocumentRequest"
}

@Serializable
data class BundleDto(
    val id: String,
    val title: String? = null,
    val memo: String? = null,
    val totalSize: Long,
    val fileCount: Int,
    val createdAt: Long,
    val uploadedByDeviceId: String? = null,
    val archiveUrl: String,
    val files: List<FileDto> = emptyList(),
    val bookmarked: Boolean = false,
    val tags: List<String> = emptyList(),
)

enum class BundleSearchCategory(val label: String, val placeholder: String) {
    ALL("전체", "검색어 입력"),
    TITLE("제목", "게시물 이름 검색"),
    FILE("파일명", "파일명 검색"),
    TAG("태그", "태그 검색"),
}

/** A tag and the number of bundles that carry it. */
data class TagSuggestion(
    val tag: String,
    val count: Int,
)

@Serializable
data class BundleListResponse(
    val items: List<BundleDto>,
    val total: Int,
    val limit: Int,
    val offset: Int,
)

@Serializable
data class UploadBundleResponse(
    val bundle: BundleDto,
    val evictedBundleIds: List<String> = emptyList(),
    val storage: StorageStatsDto,
)

@Serializable
data class DeleteBundleResponse(
    val deleted: Boolean,
    val id: String,
    val storage: StorageStatsDto,
)

@Serializable
data class SetBundleBookmarkRequest(
    val bookmarked: Boolean,
)

@Serializable
data class ToggleBookmarkResponse(
    val bundle: BundleDto,
    val storage: StorageStatsDto,
)

@Serializable
data class BatchDeleteBundlesRequest(
    val ids: List<String>,
)

@Serializable
data class BatchDeleteBundlesResponse(
    val deletedIds: List<String>,
    val deletedCount: Int,
    val storage: StorageStatsDto,
)

@Serializable
data class AppReleaseDto(
    val versionCode: Int,
    val versionName: String,
    val fileName: String,
    val sha256: String,
    val size: Long,
    val changelog: String? = null,
    val publishedAt: Long,
)

@Serializable
data class AppUpdateCheckResponse(
    val available: Boolean,
    val release: AppReleaseDto? = null,
)

@Serializable
enum class DirectTransferStatus {
    PENDING,
    RECEIVED,
    REJECTED,
    EXPIRED,
}

@Serializable
data class DirectTransferFileDto(
    val id: String,
    val transferId: String,
    val originalName: String,
    val mimeType: String,
    val size: Long,
    val sha256: String,
    val hasThumbnail: Boolean = false,
    val width: Int? = null,
    val height: Int? = null,
    val sortOrder: Int = 0,
    val createdAt: Long = 0L,
    val downloadUrl: String = "",
    val thumbnailUrl: String? = null,
    val previewUrl: String? = null,
    val durationSec: Double? = null,
    val videoManifestUrl: String? = null,
    val videoStreamUrl: String? = null,
    val documentKind: String? = null,
    val documentUrl: String? = null,
) {
    fun toFileDto(): FileDto = FileDto(
        id = id,
        bundleId = transferId,
        originalName = originalName,
        mimeType = mimeType,
        size = size,
        sha256 = sha256,
        hasThumbnail = hasThumbnail,
        width = width,
        height = height,
        sortOrder = sortOrder,
        createdAt = createdAt,
        downloadUrl = downloadUrl,
        thumbnailUrl = thumbnailUrl,
        previewUrl = previewUrl,
        durationSec = durationSec,
        videoManifestUrl = videoManifestUrl,
        videoStreamUrl = videoStreamUrl,
        documentKind = documentKind,
        documentUrl = documentUrl,
    )
}

@Serializable
data class DirectTransferDto(
    val id: String,
    val senderDeviceId: String? = null,
    val senderName: String,
    val targetDeviceId: String,
    val targetDeviceName: String? = null,
    val status: DirectTransferStatus = DirectTransferStatus.PENDING,
    val totalSize: Long,
    val fileCount: Int,
    val createdAt: Long,
    val expiresAt: Long,
    val completedAt: Long? = null,
    val files: List<DirectTransferFileDto> = emptyList(),
)

@Serializable
data class DirectTransferTargetDto(
    val id: String,
    val name: String,
    val model: String? = null,
    val directReceiveEnabled: Boolean = false,
    val hasFcmToken: Boolean = false,
    val lastUsedAt: Long? = null,
)

@Serializable
data class DirectTransferTargetsResponse(
    val items: List<DirectTransferTargetDto> = emptyList(),
)

@Serializable
data class DirectStorageStatsDto(
    val usedBytes: Long,
    val maxBytes: Long,
    val availableBytes: Long,
    val pendingCount: Int,
    val ttlSec: Long,
)

@Serializable
data class CreateDirectTransferResponse(
    val transfer: DirectTransferDto,
    val pushStatus: String,
    val directStorage: DirectStorageStatsDto,
)

@Serializable
data class PendingDirectTransfersResponse(
    val items: List<DirectTransferDto> = emptyList(),
)

@Serializable
data class DirectTransferInboxResponse(
    val pending: List<DirectTransferDto> = emptyList(),
    val history: List<DirectTransferDto> = emptyList(),
    val historyLimit: Int = 50,
)

@Serializable
data class DirectTransferDetailResponse(
    val transfer: DirectTransferDto,
)

@Serializable
data class VerifiedFileHash(
    val fileId: String,
    val sha256: String,
)

@Serializable
data class AckDirectTransferRequest(
    val verifiedFiles: List<VerifiedFileHash>,
)

@Serializable
data class DirectTransferActionResponse(
    val status: DirectTransferStatus,
    val alreadyCompleted: Boolean = false,
)

data class DownloadedCacheFile(
    val file: java.io.File,
    val sha256: String,
    val sizeBytes: Long,
)

fun formatWithKoreanRo(name: String): String {
    val trimmed = name.trim().ifEmpty { "기기" }
    val last = trimmed.last()
    val code = last.code
    if (code in 0xAC00..0xD7A3) {
        val jong = (code - 0xAC00) % 28
        return if (jong == 0 || jong == 8) "${trimmed}로" else "${trimmed}으로"
    }
    if (Regex("[036mnMN]$").containsMatchIn(trimmed) ||
        Regex("(phone|tab|book|mac)$", RegexOption.IGNORE_CASE).containsMatchIn(trimmed)
    ) {
        return "${trimmed}으로"
    }
    return "${trimmed}로"
}

@Serializable
data class ApiErrorDto(
    val code: String,
    val message: String,
    /** Its shape depends on the code. */
    val details: JsonElement? = null,
)

@Serializable
data class ApiErrorEnvelope(
    val error: ApiErrorDto,
)

class ArielApiException(
    val statusCode: Int,
    val code: String,
    override val message: String,
    val details: JsonElement? = null,
) : Exception(message)

data class PublicKeyInfo(
    val spkiBase64: String,
    val fingerprintHex: String,
)

data class StoredDeviceRegistration(
    val deviceId: String,
    val deviceName: String,
    val fingerprint: String,
    val status: DeviceStatus,
)

data class PendingAppUpdateInstall(
    val versionCode: Int,
    val versionName: String,
    val sha256: String,
)

data class UploadFileDraft(
    val uriString: String,
    val displayName: String,
    val mimeType: String,
    val sizeBytes: Long,
)

data class TransferProgress(
    val label: String,
    val bytesTransferred: Long,
    val totalBytes: Long,
)

/** A saved file that another app can open. */
data class SavedFileRef(
    val uri: Uri,
    val mimeType: String,
)

/** Where a received transfer was saved, as kept until the server has confirmed the receipt. */
@Serializable
data class SavedLocation(
    val fileUri: String? = null,
    val mimeType: String? = null,
    val folderTreeUri: String? = null,
)

data class SavedFileResult(
    val fileName: String,
    val locationLabel: String,
    val savedFile: SavedFileRef? = null,
)

data class SaveAllReport(
    val totalCount: Int,
    val savedCount: Int,
    val savedNames: List<String>,
    val failedFiles: List<Pair<String, String>>,
)

@Serializable
enum class ArielExpression(val assetSuffix: String) {
    @SerialName("default")
    DEFAULT("default"),

    @SerialName("smile")
    SMILE("smile"),

    @SerialName("surprised")
    SURPRISED("surprised"),

    @SerialName("dumbfounded")
    DUMBFOUNDED("dumbfounded"),

    @SerialName("yandere")
    YANDERE("yandere"),

    @SerialName("sleepy")
    SLEEPY("sleepy"),
}

@Serializable
data class DialogueLine(
    @SerialName("expr")
    val expr: ArielExpression,
    val text: String,
    val times: List<String>? = null,
    val days: List<String>? = null,
)

enum class DialogueAction {
    ENTER_UPLOAD,
    ENTER_DOWNLOAD,
    UPLOAD_SUCCESS,
    UPLOAD_FAIL,
    MANY_FILES,
    EMPTY_UPLOAD,
    DL_ZIP,
    DL_ALL,
    DL_ONE,
    ENTER_DELETE_MODE,
    ASK_DELETE,
    CANCEL_DELETE,
    DONE_DELETE,
    ANDROID_PENDING,
    ANDROID_APPROVED,
    STORAGE_HIGH,
    RETURN_HOME,
}
