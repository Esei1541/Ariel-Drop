package com.arieldrop.app.core.model

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable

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

@Serializable
data class StorageStatsDto(
    val usedBytes: Long,
    val maxBytes: Long,
    val availableBytes: Long,
    val bundleCount: Int,
    val fileCount: Int,
) {
    val usageRatio: Float
        get() = if (maxBytes <= 0L) 0f else (usedBytes.toDouble() / maxBytes.toDouble()).toFloat().coerceIn(0f, 1f)
}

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
)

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
data class ApiErrorDto(
    val code: String,
    val message: String,
)

@Serializable
data class ApiErrorEnvelope(
    val error: ApiErrorDto,
)

class ArielApiException(
    val statusCode: Int,
    val code: String,
    override val message: String,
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

data class SavedFileResult(
    val fileName: String,
    val locationLabel: String,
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
    ASK_DELETE,
    CANCEL_DELETE,
    DONE_DELETE,
    ANDROID_PENDING,
    ANDROID_APPROVED,
    STORAGE_HIGH,
    RETURN_HOME,
}
