package com.arieldrop.app.core.contracts

import android.content.Context
import com.arieldrop.app.core.document.DocumentPiece
import com.arieldrop.app.core.model.AppUpdateCheckResponse
import com.arieldrop.app.core.model.ArielExpression
import com.arieldrop.app.core.model.BatchDeleteBundlesResponse
import com.arieldrop.app.core.model.BundleDto
import com.arieldrop.app.core.model.BundleListResponse
import com.arieldrop.app.core.model.CheckShareAddressResponse
import com.arieldrop.app.core.model.CreateDirectTransferResponse
import com.arieldrop.app.core.model.CreateStorageResponse
import com.arieldrop.app.core.model.DeleteBundleResponse
import com.arieldrop.app.core.model.DialogueAction
import com.arieldrop.app.core.model.DialogueLine
import com.arieldrop.app.core.model.DirectStorageStatsDto
import com.arieldrop.app.core.model.DirectTransferActionResponse
import com.arieldrop.app.core.model.DirectTransferDto
import com.arieldrop.app.core.model.DirectTransferInboxResponse
import com.arieldrop.app.core.model.DirectTransferTargetDto
import com.arieldrop.app.core.model.DownloadedCacheFile
import com.arieldrop.app.core.model.EvictionDto
import com.arieldrop.app.core.model.PendingAppUpdateInstall
import com.arieldrop.app.core.model.PublicDeviceDto
import com.arieldrop.app.core.model.PublicKeyInfo
import com.arieldrop.app.core.model.SaveAllReport
import com.arieldrop.app.core.model.SavedFileResult
import com.arieldrop.app.core.model.SavedLocation
import com.arieldrop.app.core.model.ShareAddressDto
import com.arieldrop.app.core.model.ShareChange
import com.arieldrop.app.core.model.ShareDto
import com.arieldrop.app.core.model.ShareListResponse
import com.arieldrop.app.core.model.SnsExtractResponse
import com.arieldrop.app.core.model.SnsSessionSaveRequest
import com.arieldrop.app.core.model.SnsSessionsResponse
import com.arieldrop.app.core.model.SnsSourceRef
import com.arieldrop.app.core.model.StorageListResponse
import com.arieldrop.app.core.model.StoredDeviceRegistration
import com.arieldrop.app.core.model.ToggleBookmarkResponse
import com.arieldrop.app.core.model.TransferProgress
import com.arieldrop.app.core.model.UpdateStorageResponse
import com.arieldrop.app.core.model.UploadBundleResponse
import com.arieldrop.app.core.model.UploadItemOrderEntry
import com.arieldrop.app.core.model.UploadFileDraft
import com.arieldrop.app.core.model.VerifiedFileHash
import com.arieldrop.app.core.model.VideoManifestDto
import com.arieldrop.app.core.video.StreamQualityPreference
import com.arieldrop.app.core.video.VideoNetworkType
import okhttp3.Call
import java.io.File
import java.io.InputStream
import java.time.LocalDateTime

interface DeviceKeyStore {
    fun getOrCreatePublicKey(): PublicKeyInfo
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
    fun getPendingAppUpdateInstall(): PendingAppUpdateInstall? = null
    fun savePendingAppUpdateInstall(pending: PendingAppUpdateInstall) = Unit
    fun clearPendingAppUpdateInstall() = Unit

    fun isDirectReceiveEnabled(): Boolean = false
    fun setDirectReceiveEnabled(enabled: Boolean) = Unit
    fun getDirectReceiveTreeUri(): String? = null
    fun getDirectReceiveFolderLabel(): String? = null
    fun setDirectReceiveFolder(treeUri: String?, label: String?) = Unit
    fun getLastSyncedFcmToken(serverUrl: String): String? = null
    fun setLastSyncedFcmToken(serverUrl: String, token: String?) = Unit
    fun getLastSyncedDirectReceiveEnabled(serverUrl: String): Boolean? = null
    fun setLastSyncedDirectReceiveEnabled(serverUrl: String, enabled: Boolean?) = Unit
    fun getPendingAckVerifiedFiles(transferId: String): List<VerifiedFileHash>? = null
    fun savePendingAckVerifiedFiles(transferId: String, files: List<VerifiedFileHash>) = Unit
    fun getPendingAckSenderName(transferId: String): String? = null
    fun savePendingAckSenderName(transferId: String, senderName: String) = Unit
    fun getPendingAckSavedLocation(transferId: String): SavedLocation? = null
    fun savePendingAckSavedLocation(transferId: String, location: SavedLocation) = Unit
    fun clearPendingAck(transferId: String) = Unit

    /** Storage picked on the lobby. */
    fun getSelectedStorageId(serverUrl: String): String? = null
    fun setSelectedStorageId(serverUrl: String, storageId: String) = Unit

    /** Quality a video starts with on [network]. */
    fun getStreamQuality(network: VideoNetworkType): StreamQualityPreference = network.defaultQuality
    fun setStreamQuality(network: VideoNetworkType, quality: StreamQualityPreference) = Unit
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

    suspend fun updateDevicePreferences(
        serverUrl: String,
        deviceId: String,
        name: String? = null,
        directReceiveEnabled: Boolean? = null,
        fcmToken: String? = null,
        includeFcmToken: Boolean = false,
    ): PublicDeviceDto = throw UnsupportedOperationException("Device preference update is not configured")

    suspend fun listDirectTransferTargets(
        serverUrl: String,
        deviceId: String,
    ): List<DirectTransferTargetDto> = emptyList()

    suspend fun getDirectStorageStats(
        serverUrl: String,
        deviceId: String,
    ): DirectStorageStatsDto = DirectStorageStatsDto(0L, 10L * 1024L * 1024L * 1024L, 10L * 1024L * 1024L * 1024L, 0, 259_200L)

    suspend fun createDirectTransfer(
        serverUrl: String,
        deviceId: String,
        targetDeviceId: String,
        files: List<UploadFileDraft>,
        sourceReader: UploadSourceReader,
        onProgress: (TransferProgress) -> Unit,
        sourceBundleId: String? = null,
        sourceFileIds: List<String> = emptyList(),
        snsSources: List<SnsSourceRef> = emptyList(),
        itemOrder: List<UploadItemOrderEntry> = emptyList(),
    ): CreateDirectTransferResponse = throw UnsupportedOperationException("Direct transfer upload is not configured")

    suspend fun listPendingDirectTransfers(
        serverUrl: String,
        deviceId: String,
    ): List<DirectTransferDto> = emptyList()

    suspend fun getDirectTransferInbox(serverUrl: String, deviceId: String): DirectTransferInboxResponse

    suspend fun getDirectTransfer(
        serverUrl: String,
        deviceId: String,
        transferId: String,
    ): DirectTransferDto = throw UnsupportedOperationException("Direct transfer fetch is not configured")

    suspend fun downloadDirectTransferFileToCache(
        serverUrl: String,
        deviceId: String,
        transferId: String,
        fileId: String,
        expectedSize: Long,
        destinationFile: File,
        onProgress: (Long) -> Unit = {},
    ): DownloadedCacheFile = throw UnsupportedOperationException("Direct transfer file download is not configured")

    suspend fun fetchDirectThumbnailBytes(
        serverUrl: String,
        deviceId: String,
        transferId: String,
        fileId: String,
    ): ByteArray? = null

    suspend fun fetchDirectPreviewBytes(
        serverUrl: String,
        deviceId: String,
        transferId: String,
        fileId: String,
        maxBytes: Long = DEFAULT_PREVIEW_MAX_BYTES,
    ): ByteArray? = null

    suspend fun ackDirectTransfer(
        serverUrl: String,
        deviceId: String,
        transferId: String,
        verifiedFiles: List<VerifiedFileHash>,
    ): DirectTransferActionResponse = throw UnsupportedOperationException("Direct transfer ack is not configured")

    suspend fun rejectDirectTransfer(
        serverUrl: String,
        deviceId: String,
        transferId: String,
    ): DirectTransferActionResponse = throw UnsupportedOperationException("Direct transfer reject is not configured")

    suspend fun probeExternalListener(serverUrl: String): Boolean = false

    suspend fun listStorages(serverUrl: String, deviceId: String): StorageListResponse

    suspend fun createStorage(
        serverUrl: String,
        deviceId: String,
        name: String,
        maxBytes: Long,
    ): CreateStorageResponse

    /**
     * Changes what is not null. A smaller capacity that deletes bundles is refused with
     * `EVICTION_CONFIRMATION_REQUIRED` until [confirmEviction] is set.
     */
    suspend fun updateStorage(
        serverUrl: String,
        deviceId: String,
        storageId: String,
        name: String?,
        maxBytes: Long?,
        confirmEviction: Boolean,
    ): UpdateStorageResponse

    suspend fun deleteStorage(serverUrl: String, deviceId: String, storageId: String)

    /** What storing [addBytes] deletes. [bundleId] is the bundle they replace. */
    suspend fun getEvictions(
        serverUrl: String,
        deviceId: String,
        storageId: String,
        addBytes: Long,
        bundleId: String? = null,
    ): EvictionDto

    suspend fun markStorageSeen(serverUrl: String, deviceId: String, storageId: String)

    /** Links that have not expired, the newest first. */
    suspend fun listShares(serverUrl: String, deviceId: String): ShareListResponse =
        throw UnsupportedOperationException("Sharing is not configured")

    /** Without [maxDownloads] the link can be used any number of times. */
    suspend fun createShare(
        serverUrl: String,
        deviceId: String,
        bundleId: String,
        expiresInSec: Long,
        maxDownloads: Int?,
        password: String?,
    ): ShareDto = throw UnsupportedOperationException("Sharing is not configured")

    suspend fun updateShare(
        serverUrl: String,
        deviceId: String,
        shareId: String,
        change: ShareChange,
    ): ShareDto = throw UnsupportedOperationException("Sharing is not configured")

    suspend fun deleteShare(serverUrl: String, deviceId: String, shareId: String): Unit =
        throw UnsupportedOperationException("Sharing is not configured")

    suspend fun getShareAddress(serverUrl: String, deviceId: String): ShareAddressDto =
        throw UnsupportedOperationException("Sharing is not configured")

    /** Asks the server to reach itself at [url], which takes it up to ten seconds. Nothing is stored. */
    suspend fun checkShareAddress(
        serverUrl: String,
        deviceId: String,
        url: String,
    ): CheckShareAddressResponse = throw UnsupportedOperationException("Sharing is not configured")

    /** Links use the address of the server again. [forgetCustom] also drops the stored domain. */
    suspend fun useDefaultShareAddress(
        serverUrl: String,
        deviceId: String,
        forgetCustom: Boolean,
    ): ShareAddressDto = throw UnsupportedOperationException("Sharing is not configured")

    /** Links use [url]. Without the [checkId] of a check it is stored as unverified. */
    suspend fun useCustomShareAddress(
        serverUrl: String,
        deviceId: String,
        url: String,
        checkId: String?,
    ): ShareAddressDto = throw UnsupportedOperationException("Sharing is not configured")

    /** Without [storageId] the server takes the first storage. */
    suspend fun listBundles(
        serverUrl: String,
        deviceId: String,
        storageId: String?,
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
        storageId: String?,
        title: String?,
        memo: String?,
        files: List<UploadFileDraft>,
        sourceReader: UploadSourceReader,
        tags: List<String> = emptyList(),
        snsSources: List<SnsSourceRef> = emptyList(),
        itemOrder: List<UploadItemOrderEntry> = emptyList(),
        onProgress: (TransferProgress) -> Unit,
    ): UploadBundleResponse

    /**
     * Replaces title, memo and tags, keeps only the files of [keepFileIds] and adds [newFiles]. The bundle
     * moves to [storageId] when it lies in another one.
     */
    suspend fun updateBundle(
        serverUrl: String,
        deviceId: String,
        storageId: String?,
        bundleId: String,
        title: String,
        memo: String,
        tags: List<String>,
        keepFileIds: List<String>,
        newFiles: List<UploadFileDraft>,
        sourceReader: UploadSourceReader,
        onProgress: (TransferProgress) -> Unit = {},
    ): UploadBundleResponse

    suspend fun setBundleBookmark(
        serverUrl: String,
        deviceId: String,
        bundleId: String,
        bookmarked: Boolean,
    ): ToggleBookmarkResponse

    /** Deletes up to [MAX_BATCH_DELETE_IDS] bundles in one request. */
    suspend fun batchDeleteBundles(
        serverUrl: String,
        deviceId: String,
        storageId: String?,
        bundleIds: List<String>,
    ): BatchDeleteBundlesResponse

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

    /**
     * Qualities of a video. [manifestPath] is the `videoManifestUrl` of the file. The server starts
     * encoding [preferQuality] when it is not ready yet.
     */
    suspend fun fetchVideoManifest(
        serverUrl: String,
        deviceId: String,
        manifestPath: String,
        preferQuality: String? = null,
    ): VideoManifestDto = throw UnsupportedOperationException("Video manifest is not configured")

    /**
     * Saves the PDF of a stored document. [documentPath] is the `documentUrl` of the file. The server may
     * have to convert the document first, which takes it up to two minutes.
     */
    suspend fun downloadDocument(
        serverUrl: String,
        deviceId: String,
        documentPath: String,
        destinationFile: File,
    ): Unit = throw UnsupportedOperationException("Document download is not configured")

    /** Reads up to [maxBytes] of a stored text from [offset] on. */
    suspend fun readDocument(
        serverUrl: String,
        deviceId: String,
        documentPath: String,
        offset: Long,
        maxBytes: Int,
    ): DocumentPiece = throw UnsupportedOperationException("Document reading is not configured")

    /** Saves the PDF of a stored document that needs [password]. */
    suspend fun unlockDocument(
        serverUrl: String,
        deviceId: String,
        documentPath: String,
        password: String,
        destinationFile: File,
    ): Unit = throw UnsupportedOperationException("Document unlocking is not configured")

    /** Saves the PDF the server makes of a file that is not uploaded. */
    suspend fun convertDocument(
        serverUrl: String,
        deviceId: String,
        draft: UploadFileDraft,
        sourceReader: UploadSourceReader,
        password: String?,
        destinationFile: File,
    ): Unit = throw UnsupportedOperationException("Document conversion is not configured")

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

    /** Reads the media of a post into the staging of the server, which can take a couple of minutes. */
    suspend fun extractSnsMedia(serverUrl: String, deviceId: String, url: String): SnsExtractResponse =
        throw UnsupportedOperationException("SNS extraction is not configured")

    /** Saves a staged file and checks it against the hash the server names, and against [expectedSha256]. */
    suspend fun downloadSnsStagedFile(
        serverUrl: String,
        deviceId: String,
        jobId: String,
        fileId: String,
        outputFile: File,
        expectedSha256: String? = null,
        onProgress: (Long) -> Unit = {},
    ): DownloadedCacheFile = throw UnsupportedOperationException("SNS download is not configured")

    suspend fun fetchSnsThumbnailBytes(serverUrl: String, deviceId: String, jobId: String, fileId: String): ByteArray? =
        null

    suspend fun fetchSnsPreviewBytes(
        serverUrl: String,
        deviceId: String,
        jobId: String,
        fileId: String,
        maxBytes: Long = DEFAULT_PREVIEW_MAX_BYTES,
    ): ByteArray? = null

    suspend fun deleteSnsJob(serverUrl: String, deviceId: String, jobId: String): Unit =
        throw UnsupportedOperationException("SNS extraction is not configured")

    suspend fun getSnsSessions(serverUrl: String, deviceId: String): SnsSessionsResponse = SnsSessionsResponse()

    suspend fun saveSnsSession(
        serverUrl: String,
        deviceId: String,
        provider: String,
        session: SnsSessionSaveRequest,
    ): SnsSessionsResponse = throw UnsupportedOperationException("SNS login is not configured")

    suspend fun deleteSnsSession(serverUrl: String, deviceId: String, provider: String): SnsSessionsResponse =
        throw UnsupportedOperationException("SNS login is not configured")

    companion object {
        const val DEFAULT_PREVIEW_MAX_BYTES = 20L * 1024L * 1024L

        /** The server refuses a longer list of ids. */
        const val MAX_BATCH_DELETE_IDS = 200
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

interface FcmTokenProvider {
    suspend fun getToken(): String?
}

object NoOpFcmTokenProvider : FcmTokenProvider {
    override suspend fun getToken(): String? = null
}

interface DirectTransferWorkScheduler {
    fun enqueueAutoReceive(transferId: String) = Unit
    fun hasValidDirectReceiveFolder(treeUri: String?): Boolean = !treeUri.isNullOrBlank()
    fun cancelIncomingNotification(transferId: String) = Unit
}

object NoOpDirectTransferWorkScheduler : DirectTransferWorkScheduler

/** The per-device entries of the system share sheet. */
interface DirectShareShortcuts {
    fun publish(targets: List<DirectTransferTargetDto>) = Unit
    fun clear() = Unit
}

object NoOpDirectShareShortcuts : DirectShareShortcuts

/** What the document viewer needs from the server. Everything throws when it does not succeed. */
interface DocumentLoader {
    suspend fun download(documentPath: String, destinationFile: File)
    suspend fun read(documentPath: String, offset: Long, maxBytes: Int): DocumentPiece
    suspend fun unlock(documentPath: String, password: String, destinationFile: File)
    suspend fun convert(draft: UploadFileDraft, password: String?, destinationFile: File)
}

/** Creates the HTTP client the video player streams with. It signs every request to the server. */
fun interface VideoHttpClientFactory {
    fun create(serverUrl: String, deviceId: String): Call.Factory
}

data class ArielAppDependencies(
    val keyStore: DeviceKeyStore,
    val preferencesStore: DevicePreferencesStore,
    val backendClient: ArielBackendClient,
    val dialogueEngine: DialogueEnginePort,
    val uploadSourceReader: UploadSourceReader,
    val downloadDestination: DownloadDestination,
    val appUpdateInstaller: AppUpdateInstaller = NoOpAppUpdateInstaller,
    val fcmTokenProvider: FcmTokenProvider = NoOpFcmTokenProvider,
    val directTransferScheduler: DirectTransferWorkScheduler = NoOpDirectTransferWorkScheduler,
    val videoHttpClientFactory: VideoHttpClientFactory? = null,
    val directShareShortcuts: DirectShareShortcuts = NoOpDirectShareShortcuts,
)

object ArielDependenciesRegistry {
    @Volatile
    var factory: ((Context) -> ArielAppDependencies)? = null
}
