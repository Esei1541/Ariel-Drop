package com.arieldrop.app.core.contracts

import android.content.Context
import com.arieldrop.app.core.model.AppUpdateCheckResponse
import com.arieldrop.app.core.model.ArielExpression
import com.arieldrop.app.core.model.BundleDto
import com.arieldrop.app.core.model.BundleListResponse
import com.arieldrop.app.core.model.DeleteBundleResponse
import com.arieldrop.app.core.model.DialogueAction
import com.arieldrop.app.core.model.DialogueLine
import com.arieldrop.app.core.model.PendingAppUpdateInstall
import com.arieldrop.app.core.model.PublicDeviceDto
import com.arieldrop.app.core.model.PublicKeyInfo
import com.arieldrop.app.core.model.SaveAllReport
import com.arieldrop.app.core.model.SavedFileResult
import com.arieldrop.app.core.model.StorageStatsDto
import com.arieldrop.app.core.model.StoredDeviceRegistration
import com.arieldrop.app.core.model.TransferProgress
import com.arieldrop.app.core.model.UploadBundleResponse
import com.arieldrop.app.core.model.UploadFileDraft
import java.io.File
import java.io.InputStream
import java.time.LocalDateTime

interface DeviceKeyStore {
    fun getOrCreatePublicKey(): PublicKeyInfo
    fun rotateKeyPair(): PublicKeyInfo
    fun sign(data: ByteArray): String
}

interface DevicePreferencesStore {
    fun getServerUrl(): String
    fun setServerUrl(url: String)
    fun getDeviceName(): String
    fun setDeviceName(name: String)
    fun getDeviceRegistration(serverUrl: String): StoredDeviceRegistration?
    fun saveDeviceRegistration(serverUrl: String, registration: StoredDeviceRegistration)
    fun clearDeviceRegistration(serverUrl: String)
    fun clearAllDeviceRegistrations()
    fun getPendingAppUpdateInstall(): PendingAppUpdateInstall? = null
    fun savePendingAppUpdateInstall(pending: PendingAppUpdateInstall) = Unit
    fun clearPendingAppUpdateInstall() = Unit
}

interface UploadSourceReader {
    fun openInputStream(draft: UploadFileDraft): InputStream
}

interface DownloadDestination {
    suspend fun saveStream(
        suggestedFileName: String,
        mimeType: String,
        contentLength: Long,
        source: InputStream,
        onProgress: (Long) -> Unit,
    ): SavedFileResult

    fun cleanupOnFailure() {}
}

interface ArielBackendClient {
    suspend fun registerDevice(
        serverUrl: String,
        deviceName: String,
        model: String?,
        publicKeyBase64: String,
    ): PublicDeviceDto

    suspend fun getDeviceMe(serverUrl: String, deviceId: String): PublicDeviceDto

    suspend fun updateDeviceName(
        serverUrl: String,
        deviceId: String,
        deviceName: String,
    ): PublicDeviceDto = throw UnsupportedOperationException("Device rename is not configured")

    suspend fun probeExternalListener(serverUrl: String): Boolean = false

    suspend fun getStorageStats(serverUrl: String, deviceId: String): StorageStatsDto

    suspend fun listBundles(
        serverUrl: String,
        deviceId: String,
        limit: Int = 50,
        offset: Int = 0,
    ): BundleListResponse

    suspend fun getBundle(
        serverUrl: String,
        deviceId: String,
        bundleId: String,
    ): BundleDto

    suspend fun uploadBundle(
        serverUrl: String,
        deviceId: String,
        title: String?,
        memo: String?,
        files: List<UploadFileDraft>,
        sourceReader: UploadSourceReader,
        onProgress: (TransferProgress) -> Unit,
    ): UploadBundleResponse

    suspend fun deleteBundle(
        serverUrl: String,
        deviceId: String,
        bundleId: String,
    ): DeleteBundleResponse

    suspend fun downloadFile(
        serverUrl: String,
        deviceId: String,
        fileId: String,
        fallbackFileName: String,
        fallbackMimeType: String,
        expectedSize: Long,
        destination: DownloadDestination,
        onProgress: (TransferProgress) -> Unit,
    ): SavedFileResult

    suspend fun downloadArchive(
        serverUrl: String,
        deviceId: String,
        bundle: BundleDto,
        destination: DownloadDestination,
        onProgress: (TransferProgress) -> Unit,
    ): SavedFileResult

    suspend fun downloadAllFiles(
        serverUrl: String,
        deviceId: String,
        bundle: BundleDto,
        destination: DownloadDestination,
        onProgress: (TransferProgress) -> Unit,
    ): SaveAllReport

    suspend fun fetchThumbnailBytes(
        serverUrl: String,
        deviceId: String,
        fileId: String,
    ): ByteArray?

    suspend fun fetchFilePreviewBytes(
        serverUrl: String,
        deviceId: String,
        fileId: String,
        maxBytes: Long = DEFAULT_PREVIEW_MAX_BYTES,
    ): ByteArray? = null

    suspend fun checkAppUpdate(
        serverUrl: String,
        deviceId: String,
    ): AppUpdateCheckResponse = AppUpdateCheckResponse(available = false, release = null)

    suspend fun downloadAppUpdateApk(
        serverUrl: String,
        deviceId: String,
        expectedSha256: String,
        expectedSize: Long,
        destinationFile: File,
        onProgress: (TransferProgress) -> Unit,
    ): File = throw UnsupportedOperationException("App update download is not configured")

    companion object {
        const val DEFAULT_PREVIEW_MAX_BYTES = 20L * 1024L * 1024L
    }
}

interface AppUpdateInstaller {
    fun canRequestPackageInstalls(): Boolean
    fun apkFileFor(versionCode: Int): File
    fun hasVerifiedApk(versionCode: Int, expectedSha256: String): Boolean
    fun cleanupStaleApks(keepVersionCode: Int? = null)
}

object NoOpAppUpdateInstaller : AppUpdateInstaller {
    override fun canRequestPackageInstalls(): Boolean = true
    override fun apkFileFor(versionCode: Int): File =
        File(System.getProperty("java.io.tmpdir", "."), "arieldrop-v$versionCode.apk")
    override fun hasVerifiedApk(versionCode: Int, expectedSha256: String): Boolean = false
    override fun cleanupStaleApks(keepVersionCode: Int?) = Unit
}

interface DialogueEnginePort {
    fun nextTapLine(now: LocalDateTime = LocalDateTime.now()): DialogueLine
    fun actionLine(action: DialogueAction): DialogueLine
    fun fallbackLine(expr: ArielExpression, text: String): DialogueLine = DialogueLine(expr, text)
}

data class ArielAppDependencies(
    val keyStore: DeviceKeyStore,
    val preferencesStore: DevicePreferencesStore,
    val backendClient: ArielBackendClient,
    val dialogueEngine: DialogueEnginePort,
    val uploadSourceReader: UploadSourceReader,
    val downloadDestination: DownloadDestination,
    val appUpdateInstaller: AppUpdateInstaller = NoOpAppUpdateInstaller,
)

object ArielDependenciesRegistry {
    @Volatile
    var factory: ((Context) -> ArielAppDependencies)? = null
}
