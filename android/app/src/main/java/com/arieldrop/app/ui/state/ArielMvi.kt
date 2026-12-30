package com.arieldrop.app.ui.state

import com.arieldrop.app.BuildConfig
import com.arieldrop.app.core.model.AppReleaseDto
import com.arieldrop.app.core.model.BundleDto
import com.arieldrop.app.core.model.BundleSearchCategory
import com.arieldrop.app.core.model.DeviceStatus
import com.arieldrop.app.core.model.DialogueLine
import com.arieldrop.app.core.model.DirectTransferDto
import com.arieldrop.app.core.model.DirectTransferTargetDto
import com.arieldrop.app.core.model.EvictionDto
import com.arieldrop.app.core.model.FileDto
import com.arieldrop.app.core.model.ServerCapacityDto
import com.arieldrop.app.core.model.ShareAddressMode
import com.arieldrop.app.core.model.StorageDto
import com.arieldrop.app.core.model.TagSuggestion
import com.arieldrop.app.core.model.TransferProgress
import com.arieldrop.app.core.model.UploadFileDraft
import com.arieldrop.app.core.sns.SnsLoginProvider
import com.arieldrop.app.core.video.StreamQualityPreference
import com.arieldrop.app.core.video.VideoNetworkType
import java.util.Locale

enum class ScreenRoute {
    LOBBY,
    CONNECTION,
    SETTINGS,
    UPLOAD,
    DOWNLOAD,
    BUNDLE_EDIT,
    DIRECT_TRANSFER,
    DIRECT_RECEIVE,
    INBOX,
}

enum class DirectTransferPhase {
    COMPOSE,
    SUCCESS,
    FAILED,
}

/** The two groups of the settings screen. */
enum class SettingsTab(val label: String) {
    GENERAL("일반"),
    SERVER("서버"),
}

data class SettingsUiState(
    val selectedTab: SettingsTab = SettingsTab.GENERAL,
    val directReceiveEnabled: Boolean = false,
    val saveFolderTreeUri: String? = null,
    val saveFolderLabel: String? = null,
    val isSyncingDirectReceive: Boolean = false,
    val errorMessage: String? = null,
    val wifiStreamQuality: StreamQualityPreference = VideoNetworkType.WIFI.defaultQuality,
    val cellularStreamQuality: StreamQualityPreference = VideoNetworkType.CELLULAR.defaultQuality,
) {
    fun streamQuality(network: VideoNetworkType): StreamQualityPreference = when (network) {
        VideoNetworkType.WIFI -> wifiStreamQuality
        VideoNetworkType.CELLULAR -> cellularStreamQuality
    }

    fun withStreamQuality(network: VideoNetworkType, quality: StreamQualityPreference): SettingsUiState =
        when (network) {
            VideoNetworkType.WIFI -> copy(wifiStreamQuality = quality)
            VideoNetworkType.CELLULAR -> copy(cellularStreamQuality = quality)
        }
}

data class DirectTransferUiState(
    val step: Int = 1,
    val phase: DirectTransferPhase = DirectTransferPhase.COMPOSE,
    val sourceBundleId: String? = null,
    val bundleFiles: List<FileDto> = emptyList(),
    val sentBundleFiles: List<FileDto> = emptyList(),
    val files: List<UploadFileDraft> = emptyList(),
    val sentFiles: List<UploadFileDraft> = emptyList(),
    val sns: SnsPickUiState = SnsPickUiState(),
    val sentSns: SnsPickUiState = SnsPickUiState(),
    /** A device was picked in the share sheet, so its step opens once the media are read. */
    val advanceAfterSnsImport: Boolean = false,
    val returnToDownload: Boolean = false,
    val targets: List<DirectTransferTargetDto> = emptyList(),
    val isLoadingTargets: Boolean = false,
    val selectedTargetId: String? = null,
    val lastTargetName: String? = null,
    val isSending: Boolean = false,
    /** A transfer ended while another screen was open, so its result is still to be shown. */
    val hasUnseenResult: Boolean = false,
    val errorMessage: String? = null,
) {
    val totalFileCount: Int
        get() = bundleFiles.size + files.size + sns.files.size

    val hasFiles: Boolean
        get() = bundleFiles.isNotEmpty() || files.isNotEmpty() || sns.files.isNotEmpty()
}

data class DirectReceiveUiState(
    val transferId: String? = null,
    val transfer: DirectTransferDto? = null,
    val effectiveSaveLocationLabel: String = "Download/ArielDrop",
    val isLoading: Boolean = false,
    val isProcessing: Boolean = false,
    val progress: TransferProgress? = null,
    val statusMessage: String? = null,
    val errorMessage: String? = null,
)

data class DirectInboxUiState(
    val pending: List<DirectTransferDto> = emptyList(),
    val history: List<DirectTransferDto> = emptyList(),
    val expandedHistoryIds: Set<String> = emptySet(),
    val effectiveSaveLocationLabel: String = "Download/ArielDrop",
    val isLoading: Boolean = false,
    val isRefreshing: Boolean = false,
    val activeTransferId: String? = null,
    val isAccepting: Boolean = false,
    val isRejecting: Boolean = false,
    val progress: TransferProgress? = null,
    val cardErrors: Map<String, String> = emptyMap(),
    val errorMessage: String? = null,
)

/** Name and capacity typed on the settings screen. Without [original] they are for a new storage. */
data class StorageFormUiState(
    val original: StorageDto? = null,
    val name: String = "",
    /** Capacity in GB as typed. */
    val capacity: String = "",
    val errorMessage: String? = null,
) {
    /** An untouched capacity is not saved, so it may be one that cannot be typed. */
    val isCapacityChanged: Boolean
        get() = original == null || capacity != capacityInGb(original.maxBytes)

    /** Null while nothing usable is typed. */
    val capacityBytes: Long?
        get() = capacity.toLongOrNull()?.takeIf { it > 0L }?.let { it * BYTES_PER_GB }
}

/** Question asked before something on the settings screen deletes bundles. */
sealed interface StorageAlert {
    val storageId: String

    data class Shrink(
        override val storageId: String,
        val capacity: String,
        val eviction: EvictionDto,
    ) : StorageAlert

    data class Delete(override val storageId: String) : StorageAlert
}

data class StorageSettingsUiState(
    val form: StorageFormUiState? = null,
    val alert: StorageAlert? = null,
    /** A change is on its way to the server. */
    val isBusy: Boolean = false,
)

/** Everything typed and picked on the edit screen. The upload screen keeps its own values. */
data class BundleEditUiState(
    val bundleId: String = "",
    /** Storage the bundle lies in. */
    val sourceStorageId: String? = null,
    /** Storage the bundle lies in once it is saved. */
    val storageId: String? = null,
    val originalTotalBytes: Long = 0L,
    val originalBookmarked: Boolean = false,
    val existingFiles: List<FileDto> = emptyList(),
    val markedForDeleteIds: Set<String> = emptySet(),
    val newFiles: List<UploadFileDraft> = emptyList(),
    val titleInput: String = "",
    val memoInput: String = "",
    val tags: List<String> = emptyList(),
    val tagInput: String = "",
    val tagError: String? = null,
    val isSaving: Boolean = false,
    val saveProgress: TransferProgress? = null,
    /** Bundles that saving deletes, while that has to be confirmed. */
    val eviction: EvictionDto? = null,
    val errorMessage: String? = null,
) {
    /** Stored files that stay in the bundle. */
    val activeExistingFiles: List<FileDto>
        get() = existingFiles.filterNot { it.id in markedForDeleteIds }

    val activeFileCount: Int
        get() = activeExistingFiles.size + newFiles.size

    val removedCount: Int
        get() = existingFiles.count { it.id in markedForDeleteIds }

    val keptExistingBytes: Long
        get() = activeExistingFiles.sumOf { it.size }

    /** Sum of the new files whose size is known. */
    val newFilesKnownBytes: Long
        get() = newFiles.filter { it.sizeBytes >= 0L }.sumOf { it.sizeBytes }

    val finalKnownBytes: Long
        get() = keptExistingBytes + newFilesKnownBytes

    val isMoving: Boolean
        get() = storageId != sourceStorageId
}

data class ActiveDownload(
    val token: Long,
    val bundleId: String,
    val progress: TransferProgress,
)

data class AppUpdateUiState(
    val currentVersionCode: Int = BuildConfig.VERSION_CODE,
    val currentVersionName: String = BuildConfig.VERSION_NAME,
    val isChecking: Boolean = false,
    val checkedOnce: Boolean = false,
    val availableRelease: AppReleaseDto? = null,
    val bannerDismissed: Boolean = false,
    val isDownloading: Boolean = false,
    val downloadProgress: TransferProgress? = null,
    val readyApkPath: String? = null,
    val readyVersionCode: Int? = null,
    val awaitingInstallPermission: Boolean = false,
    val statusMessage: String? = null,
    val errorMessage: String? = null,
) {
    val hasUpdate: Boolean
        get() = availableRelease != null && availableRelease.versionCode > currentVersionCode

    val showLobbyBanner: Boolean
        get() = hasUpdate && (!bannerDismissed || isDownloading)
}

/** What Ariel says on the lobby while the device may not use the server. Null once it is approved. */
internal fun lockedLobbyText(status: DeviceStatus): String? = when (status) {
    DeviceStatus.UNREGISTERED -> "내 도움이 필요해요? 그럼 먼저 서버에 연결해둬요."
    DeviceStatus.PENDING -> "어라, 아직 통과가 안 됐네요. 먼저 기기 승인부터 해 둬요."
    DeviceStatus.REVOKED -> "차단된 기기인데요. ...내가 아는 당신 맞나요?"
    DeviceStatus.APPROVED -> null
}

data class ArielUiState(
    val route: ScreenRoute,
    val dialogue: DialogueLine,
    val serverUrl: String,
    val serverUrlInput: String,
    val hasDefaultServerUrl: Boolean = BuildConfig.HAS_DEFAULT_SERVER_URL,
    val deviceNameInput: String,
    val deviceModel: String? = null,
    val registeredDeviceName: String? = null,
    val deviceStatus: DeviceStatus = DeviceStatus.UNREGISTERED,
    val deviceId: String? = null,
    val fingerprint: String? = null,
    val isRegistering: Boolean = false,
    val isRenamingDevice: Boolean = false,
    val isRefreshing: Boolean = false,
    /** Every storage in the order they were made. */
    val storages: List<StorageDto> = emptyList(),
    val serverCapacity: ServerCapacityDto? = null,
    /** Picked on the lobby and kept on the device. */
    val selectedStorageId: String? = null,
    /** Picked on the upload or the download screen, until the way back to the lobby. */
    val viewStorageId: String? = null,
    /** Storage a running upload goes to. */
    val uploadStorageId: String? = null,
    val storagePickerOpen: Boolean = false,
    val storageSettings: StorageSettingsUiState = StorageSettingsUiState(),
    /** Bundles of [storage]. */
    val bundles: List<BundleDto> = emptyList(),
    val isLoadingData: Boolean = false,
    val uploadFiles: List<UploadFileDraft> = emptyList(),
    val pendingSharedFiles: List<UploadFileDraft> = emptyList(),
    /** Files shared for a direct transfer while the device is not approved, and the device picked for them. */
    val pendingDirectSharedFiles: List<UploadFileDraft> = emptyList(),
    val pendingDirectTargetDeviceId: String? = null,
    val uploadSns: SnsPickUiState = SnsPickUiState(),
    /** Links shared while the device is not approved, for the upload and for a direct transfer. */
    val pendingSharedSnsUrls: List<String> = emptyList(),
    val pendingDirectSharedSnsUrls: List<String> = emptyList(),
    val snsSettings: SnsSettingsUiState = SnsSettingsUiState(),
    val titleInput: String = "",
    val memoInput: String = "",
    val uploadTags: List<String> = emptyList(),
    val uploadTagInput: String = "",
    val uploadTagError: String? = null,
    val isUploading: Boolean = false,
    val uploadProgress: TransferProgress? = null,
    /** Bundles that the upload deletes, while that has to be confirmed. */
    val uploadEviction: EvictionDto? = null,
    val activeDownload: ActiveDownload? = null,
    /** The query of every category except the tags, which use the values below. */
    val searchQuery: String = "",
    val searchTags: List<String> = emptyList(),
    /** Text before, between and after the pills, so always one more than [searchTags]. */
    val searchSlots: List<String> = listOf(""),
    val searchActiveSlot: Int = 0,
    /** Where the cursor goes in the active slot when [searchFocusTick] changes. */
    val searchCaretOffset: Int = 0,
    /** Grows only when the tag editor has to take the focus, which also opens the keyboard. */
    val searchFocusTick: Int = 0,
    val searchCategory: BundleSearchCategory = BundleSearchCategory.ALL,
    val searchDropdownOpen: Boolean = false,
    val searchSuggestOpen: Boolean = false,
    val bookmarkOnly: Boolean = false,
    val isDeleteMode: Boolean = false,
    val selectedBundleIds: Set<String> = emptySet(),
    val bookmarkingBundleIds: Set<String> = emptySet(),
    val isDeleting: Boolean = false,
    val errorMessage: String? = null,
    val noticeMessage: String? = null,
    val appUpdate: AppUpdateUiState = AppUpdateUiState(),
    val settings: SettingsUiState = SettingsUiState(),
    val directTransfer: DirectTransferUiState = DirectTransferUiState(),
    val directReceive: DirectReceiveUiState = DirectReceiveUiState(),
    val directInbox: DirectInboxUiState = DirectInboxUiState(),
    val transferTab: TransferTab = TransferTab.SHARE,
    val shares: SharesUiState = SharesUiState(),
    val shareAddress: ShareAddressUiState = ShareAddressUiState(),
    val pendingIncomingTransfers: List<DirectTransferDto> = emptyList(),
    val bundleEdit: BundleEditUiState = BundleEditUiState(),
) {
    /** True until a build without a default server address has registered with one. */
    val needsServerAddress: Boolean
        get() = !hasDefaultServerUrl && deviceStatus == DeviceStatus.UNREGISTERED

    /** The storage every screen shows. Null until the storages are loaded. */
    val storage: StorageDto?
        get() = findStorage(viewStorageId) ?: findStorage(selectedStorageId) ?: storages.firstOrNull()

    val hasSeveralStorages: Boolean
        get() = storages.size > 1

    /** The storage an upload is measured against. */
    val uploadStorage: StorageDto?
        get() = if (isUploading) findStorage(uploadStorageId) else storage

    /** The storage the edited bundle is measured against. */
    val editStorage: StorageDto?
        get() = findStorage(bundleEdit.storageId)

    /** The storage named on the current screen. */
    val pickedStorage: StorageDto?
        get() = when (route) {
            ScreenRoute.UPLOAD -> uploadStorage
            ScreenRoute.BUNDLE_EDIT -> editStorage
            else -> storage
        }

    val canPickStorage: Boolean
        get() = hasSeveralStorages && deviceStatus == DeviceStatus.APPROVED && when (route) {
            ScreenRoute.LOBBY -> true
            ScreenRoute.UPLOAD -> !isUploading
            ScreenRoute.DOWNLOAD -> !isDeleteMode && !isDeleting
            ScreenRoute.BUNDLE_EDIT -> !bundleEdit.isSaving
            else -> false
        }

    /** Bundles of [storage] this device has not seen yet. */
    val unseenBundleCount: Int
        get() = if (deviceStatus == DeviceStatus.APPROVED) storage?.unseenCount ?: 0 else 0

    /** Direct transfers this device has not received yet. */
    val pendingTransferCount: Int
        get() = if (deviceStatus == DeviceStatus.APPROVED) pendingIncomingTransfers.size else 0

    fun findStorage(id: String?): StorageDto? = storages.find { it.id == id }

    /** Largest capacity the open form can save. */
    val storageFormLimitBytes: Long
        get() {
            val original = storageSettings.form?.original ?: return serverCapacity?.assignableBytes ?: 0L
            return (findStorage(original.id) ?: original).limitBytes
        }

    val storageFormExceedsLimit: Boolean
        get() = storageSettings.form.let { form ->
            form != null && form.isCapacityChanged && (form.capacityBytes ?: 0L) > storageFormLimitBytes
        }

    /** Bookmarked bytes that do not fit into the typed capacity. Null when they do. */
    val storageFormBookmarkedBytes: Long?
        get() {
            val form = storageSettings.form ?: return null
            val capacity = form.capacityBytes?.takeIf { form.isCapacityChanged } ?: return null
            return findStorage(form.original?.id)?.bookmarkedBytes?.takeIf { it > capacity }
        }

    val canSaveStorageForm: Boolean
        get() {
            val form = storageSettings.form ?: return false
            return !storageSettings.isBusy &&
                form.name.isNotBlank() &&
                (!form.isCapacityChanged || form.capacityBytes != null) &&
                !storageFormExceedsLimit &&
                storageFormBookmarkedBytes == null
        }

    /** Sum of the picked files whose size is known, and of the extracted media. */
    val selectedUploadBytes: Long
        get() = uploadFiles.filter { it.sizeBytes >= 0L }.sumOf { it.sizeBytes } + uploadSns.totalBytes

    val uploadFileCount: Int
        get() = uploadFiles.size + uploadSns.files.size

    /** Bookmarked bundles are never deleted automatically, so nothing can be uploaded beside them any more. */
    val isBookmarkStorageFull: Boolean
        get() = uploadStorage.let { it != null && it.maxBytes > 0L && it.bookmarkedBytes >= it.maxBytes }

    /** The picked files would fit into an empty storage, but not beside the bookmarked bundles. */
    val isBlockedByBookmarkCapacity: Boolean
        get() = !isBookmarkStorageFull && uploadStorage.let {
            it != null &&
                it.maxBytes > 0L &&
                selectedUploadBytes in 1L..it.maxBytes &&
                it.bookmarkedBytes + selectedUploadBytes > it.maxBytes
        }

    /** Nothing can be uploaded for one of the two reasons above. */
    val isBlockedByBookmarks: Boolean
        get() = isBookmarkStorageFull || isBlockedByBookmarkCapacity

    val uploadExceedsMaxStorage: Boolean
        get() = !isBookmarkStorageFull &&
            uploadStorage.let { it != null && it.maxBytes > 0L && selectedUploadBytes > it.maxBytes }

    /** The upload makes the server delete the oldest bundles without a bookmark. */
    val uploadNeedsEviction: Boolean
        get() = uploadStorage.let {
            it != null && it.maxBytes > 0L && it.usedBytes + selectedUploadBytes > it.maxBytes
        }

    /** What the edited bundle takes of [editStorage] already, which its new size replaces. */
    private val replacedEditBytes: Long
        get() = if (bundleEdit.isMoving) 0L else bundleEdit.originalTotalBytes

    /** Bookmarked bytes of the other bundles in [editStorage]. */
    val bookmarkedBytesBesideEdit: Long
        get() = (editStorage?.bookmarkedBytes ?: 0L) - (if (bundleEdit.originalBookmarked) replacedEditBytes else 0L)

    /** The other bookmarked bundles alone fill the storage. */
    val isEditBookmarkStorageFull: Boolean
        get() = editStorage.let { it != null && it.maxBytes > 0L && bookmarkedBytesBesideEdit >= it.maxBytes }

    /** The edited bundle would fit into an empty storage, but not beside the other bookmarked bundles. */
    val isEditBlockedByBookmarkCapacity: Boolean
        get() = !isEditBookmarkStorageFull && editStorage.let {
            it != null &&
                it.maxBytes > 0L &&
                bundleEdit.finalKnownBytes in 1L..it.maxBytes &&
                bookmarkedBytesBesideEdit + bundleEdit.finalKnownBytes > it.maxBytes
        }

    /** The edit cannot be saved for one of the two reasons above. */
    val isEditBlockedByBookmarks: Boolean
        get() = isEditBookmarkStorageFull || isEditBlockedByBookmarkCapacity

    val editExceedsMaxStorage: Boolean
        get() = !isEditBookmarkStorageFull &&
            editStorage.let { it != null && it.maxBytes > 0L && bundleEdit.finalKnownBytes > it.maxBytes }

    /** Saving makes the server delete the oldest bundles without a bookmark. */
    val editNeedsEviction: Boolean
        get() = editStorage.let {
            it != null &&
                it.maxBytes > 0L &&
                it.usedBytes - replacedEditBytes + bundleEdit.finalKnownBytes > it.maxBytes
        }

    val canSaveBundleEdit: Boolean
        get() = !bundleEdit.isSaving &&
            bundleEdit.activeFileCount > 0 &&
            !editExceedsMaxStorage &&
            !isEditBlockedByBookmarks

    /** Something is typed or picked that the clear button can remove. */
    val hasSearchInput: Boolean
        get() = if (searchCategory == BundleSearchCategory.TAG) {
            searchTags.isNotEmpty() || searchSlots.any { it.isNotEmpty() }
        } else {
            searchQuery.isNotEmpty()
        }

    /** Bundles that the bookmark filter and the search leave in the list. */
    fun visibleBundles(): List<BundleDto> {
        val pool = filterableBundles()
        if (searchCategory == BundleSearchCategory.TAG) {
            val tokens = searchTagTokens()
            return pool.filter { bundle -> tokens.all { token -> bundle.tags.any { foldedContains(it, token) } } }
        }
        val query = foldSearchText(searchQuery.trim())
        if (query.isEmpty()) return pool
        // Tags are stored without the leading `#`. A query of nothing but `#` is looked up as it is.
        val tagQuery = query.trimStart('#').trimStart().ifEmpty { query }

        fun BundleDto.titleMatches() = foldedContains(title, query)
        fun BundleDto.fileMatches() = files.any { foldedContains(it.originalName, query) }
        return pool.filter { bundle ->
            when (searchCategory) {
                BundleSearchCategory.TITLE -> bundle.titleMatches()
                BundleSearchCategory.FILE -> bundle.fileMatches()
                else ->
                    bundle.titleMatches() ||
                        foldedContains(bundle.memo, query) ||
                        bundle.fileMatches() ||
                        bundle.tags.any { foldedContains(it, tagQuery) }
            }
        }
    }

    /** Tags for the slot with the cursor, without the ones already picked. A lone `#` keeps all of them. */
    fun tagSuggestions(): List<TagSuggestion> =
        countTags(filterableBundles(), searchSlots.getOrElse(searchActiveSlot) { "" }, excluded = searchTags)

    /** Tags of the shown storage for the upload and the edit screen, once something is typed. */
    fun allTagSuggestions(typed: String, excluded: List<String>): List<TagSuggestion> =
        if (normalizeTag(typed).isEmpty()) emptyList() else countTags(bundles, typed, excluded)

    fun allVisibleSelected(): Boolean =
        visibleBundles().let { visible -> visible.isNotEmpty() && visible.all { it.id in selectedBundleIds } }

    fun selectedBookmarkedCount(): Int = bundles.count { it.id in selectedBundleIds && it.bookmarked }

    /** A bundle that is being downloaded cannot be deleted until the download ends. */
    val canConfirmBatchDelete: Boolean
        get() = isDeleteMode &&
            !isDeleting &&
            selectedBundleIds.isNotEmpty() &&
            (activeDownload == null || activeDownload.bundleId !in selectedBundleIds)

    private fun filterableBundles(): List<BundleDto> =
        if (bookmarkOnly) bundles.filter { it.bookmarked } else bundles

    /** Every pill and typed word has to match. When nothing but `#` is typed, it is looked up as it is. */
    private fun searchTagTokens(): List<String> {
        val text = foldSearchText((searchTags + searchSlots).joinToString(" ")).trim()
        if (text.isEmpty()) return emptyList()
        return text.split(SearchWhitespace).map { it.trimStart('#') }.filter { it.isNotEmpty() }.ifEmpty { listOf(text) }
    }
}

const val BYTES_PER_GB = 1024L * 1024L * 1024L

/** Capacity for the settings form: whole GB, or one decimal for a capacity that was not typed there. */
fun capacityInGb(bytes: Long): String = when {
    bytes % BYTES_PER_GB == 0L -> (bytes / BYTES_PER_GB).toString()
    else -> String.format(Locale.US, "%.1f", bytes / BYTES_PER_GB.toDouble()).removeSuffix(".0")
}

private fun foldedContains(text: String?, foldedQuery: String): Boolean =
    text != null && foldedQuery in foldSearchText(text)

sealed interface ArielIntent {
    data class Navigate(val route: ScreenRoute) : ArielIntent
    data object GoHome : ArielIntent
    data object TapCharacter : ArielIntent
    data object AutoRotateLobbyDialogue : ArielIntent
    data object HostStarted : ArielIntent
    data object HostStopped : ArielIntent

    data class ServerUrlChanged(val value: String) : ArielIntent
    data object SaveServerUrl : ArielIntent
    data class DeviceNameChanged(val value: String) : ArielIntent
    data object RegisterDevice : ArielIntent
    data object RenameDevice : ArielIntent
    data object RefreshConnection : ArielIntent

    data object PickFiles : ArielIntent
    data object PickMedia : ArielIntent
    data class FilesPicked(val files: List<UploadFileDraft>) : ArielIntent
    data class OnSharedFilesReceived(val files: List<UploadFileDraft>) : ArielIntent
    data class OnDirectSharedFilesReceived(
        val files: List<UploadFileDraft>,
        val targetDeviceId: String? = null,
    ) : ArielIntent
    data class RemoveFile(val uriString: String) : ArielIntent
    data class OnSharedSnsUrlReceived(val url: String) : ArielIntent
    data class OnDirectSharedSnsUrlReceived(val url: String, val targetDeviceId: String? = null) : ArielIntent
    data object CancelSnsExtract : ArielIntent
    data object CancelDirectSnsExtract : ArielIntent
    data class RemoveSnsFile(val key: String) : ArielIntent
    data class RemoveDirectSnsFile(val key: String) : ArielIntent

    data object OpenSnsSettings : ArielIntent
    data class SetSettingsTab(val tab: SettingsTab) : ArielIntent
    data object SnsSettingsRevealed : ArielIntent
    data class OpenSnsLogin(val provider: SnsLoginProvider) : ArielIntent
    /** The login window closed after it tried to save a session. */
    data class SnsLoginFinished(val errorMessage: String? = null) : ArielIntent
    data class DisconnectSnsSession(val provider: SnsLoginProvider) : ArielIntent
    data object ClearUploadFiles : ArielIntent
    data class TitleChanged(val value: String) : ArielIntent
    data class MemoChanged(val value: String) : ArielIntent
    data class UploadTagInputChanged(val value: String) : ArielIntent
    data object AddUploadTag : ArielIntent
    data class PickUploadTagSuggestion(val tag: String) : ArielIntent
    data class RemoveUploadTag(val tag: String) : ArielIntent
    data object SubmitUpload : ArielIntent
    data object CancelUploadEviction : ArielIntent
    data object ConfirmUploadEviction : ArielIntent
    data object CancelUpload : ArielIntent

    data class DownloadZip(val bundle: BundleDto) : ArielIntent
    data class DownloadAll(val bundle: BundleDto) : ArielIntent
    data class DownloadOne(val file: FileDto) : ArielIntent
    data object RefreshDownloads : ArielIntent
    data class LegacyStoragePermissionResult(val granted: Boolean) : ArielIntent
    data class SafCreateDocumentResult(val uriString: String?) : ArielIntent
    data class SafOpenTreeResult(val treeUriString: String?) : ArielIntent

    data class SearchQueryChanged(val query: String) : ArielIntent
    data class SearchCategoryChanged(val category: BundleSearchCategory) : ArielIntent
    data class SetSearchDropdownOpen(val open: Boolean) : ArielIntent
    data class SetSearchSuggestOpen(val open: Boolean) : ArielIntent
    data class PickTagSuggestion(val tag: String) : ArielIntent

    /** Text typed in a slot of the tag search. While [composing] a separator does not end a tag yet. */
    data class SearchSlotChanged(
        val slot: Int,
        val text: String,
        val caret: Int = text.length,
        val composing: Boolean = false,
    ) : ArielIntent
    data class SearchSlotFocused(val slot: Int) : ArielIntent
    data class MoveSearchCaret(val slot: Int, val offset: Int) : ArielIntent
    data object CommitSearchSlot : ArielIntent

    /** Without [focus] the removal leaves the keyboard closed. */
    data class RemoveSearchTag(val tag: String, val focus: Boolean) : ArielIntent
    data class ClickBundleTag(val tag: String) : ArielIntent
    data object ClearSearchQuery : ArielIntent
    data object ResetSearch : ArielIntent
    data object ToggleBookmarkFilter : ArielIntent
    data object ClearBookmarkFilter : ArielIntent
    data class ToggleBundleBookmark(val bundleId: String) : ArielIntent

    data object EnterDeleteMode : ArielIntent
    data object ExitDeleteMode : ArielIntent
    data class ToggleBundleSelection(val bundleId: String) : ArielIntent
    data object ToggleSelectAllVisible : ArielIntent
    data object ConfirmBatchDelete : ArielIntent

    data class OpenBundleEdit(val bundle: BundleDto) : ArielIntent
    data object CancelBundleEdit : ArielIntent
    data class EditTitleChanged(val value: String) : ArielIntent
    data class EditMemoChanged(val value: String) : ArielIntent
    data class EditTagInputChanged(val value: String) : ArielIntent
    data object CommitEditTagInput : ArielIntent
    data class PickEditTagSuggestion(val tag: String) : ArielIntent
    data class RemoveEditTag(val tag: String) : ArielIntent
    data class ToggleExistingFileDelete(val fileId: String) : ArielIntent
    data class RemoveNewEditFile(val uriString: String) : ArielIntent
    data object ClearEditFiles : ArielIntent
    data object RestoreAllEditFiles : ArielIntent
    data object RequestSaveBundleEdit : ArielIntent
    data object CancelBundleEditEviction : ArielIntent
    data object ConfirmBundleEditEviction : ArielIntent
    data object CancelActiveBundleEditSave : ArielIntent

    data object OpenStoragePicker : ArielIntent
    data object CloseStoragePicker : ArielIntent

    /** On the lobby the pick lasts, on the edit screen it moves the bundle, elsewhere it only changes the view. */
    data class PickStorage(val storageId: String) : ArielIntent

    /** Without [storageId] the form is for a new storage. */
    data class OpenStorageForm(val storageId: String?) : ArielIntent
    data object CloseStorageForm : ArielIntent
    data class StorageNameChanged(val value: String) : ArielIntent
    data class StorageCapacityChanged(val value: String) : ArielIntent
    data object SubmitStorageForm : ArielIntent
    data class AskDeleteStorage(val storageId: String) : ArielIntent
    data object CancelStorageAlert : ArielIntent
    data object ConfirmStorageAlert : ArielIntent

    data object CheckForAppUpdate : ArielIntent
    data object StartAppUpdate : ArielIntent
    data object CancelAppUpdate : ArielIntent
    data object DismissUpdateBanner : ArielIntent
    data object InstallPermissionResult : ArielIntent
    data object ApkInstallerLaunchFailed : ArielIntent

    data class ToggleDirectReceive(val enabled: Boolean) : ArielIntent
    data object PickDirectReceiveFolder : ArielIntent
    data class DirectReceiveFolderPicked(val treeUriString: String?, val label: String?) : ArielIntent
    data class SetStreamQuality(
        val network: VideoNetworkType,
        val quality: StreamQualityPreference,
    ) : ArielIntent
    data class NotificationPermissionResult(val granted: Boolean) : ArielIntent

    data class OpenBundleDirectTransfer(val bundle: BundleDto) : ArielIntent
    data object PickDirectFiles : ArielIntent
    data object PickDirectMedia : ArielIntent
    data class DirectFilesPicked(val files: List<UploadFileDraft>) : ArielIntent
    data class RemoveDirectBundleFile(val fileId: String) : ArielIntent
    data class RemoveDirectFile(val uriString: String) : ArielIntent
    data object ClearDirectFiles : ArielIntent
    data class SetDirectStep(val step: Int) : ArielIntent
    data class SelectDirectTarget(val deviceId: String) : ArielIntent
    data object SubmitDirectTransfer : ArielIntent
    data object RetryDirectTransfer : ArielIntent
    data object CancelDirectTransfer : ArielIntent
    data object BackToDirectTargetSelect : ArielIntent
    data object LeaveDirectTransfer : ArielIntent
    data object FinishDirectTransfer : ArielIntent

    data class OpenIncomingDirectTransfer(val transferId: String) : ArielIntent
    data object AcceptIncomingDirectTransfer : ArielIntent
    data object RejectIncomingDirectTransfer : ArielIntent
    data object RefreshIncomingDirectTransfer : ArielIntent

    data class SetTransferTab(val tab: TransferTab) : ArielIntent
    data object RefreshTransfers : ArielIntent
    data class AcceptInboxTransfer(val transferId: String) : ArielIntent
    data class RejectInboxTransfer(val transferId: String) : ArielIntent
    data class ToggleInboxHistoryExpand(val transferId: String) : ArielIntent

    data class OpenShareForm(val bundle: BundleDto) : ArielIntent
    data class EditShare(val shareId: String) : ArielIntent
    data object CloseShareSheet : ArielIntent
    data class SetShareExpiry(val expiry: ShareExpiry) : ArielIntent
    data class ShareExpiryInputChanged(val value: String) : ArielIntent
    data class SetShareExpiryUnit(val unit: ShareExpiryUnit) : ArielIntent
    data class SetShareLimit(val limit: ShareLimit) : ArielIntent
    data class ShareLimitInputChanged(val value: String) : ArielIntent
    data object ToggleShareReset : ArielIntent
    data class SetSharePasswordOn(val on: Boolean) : ArielIntent
    data class SharePasswordChanged(val value: String) : ArielIntent
    data object SubmitShareForm : ArielIntent
    data class AskRevokeShare(val shareId: String) : ArielIntent
    data object CancelRevokeShare : ArielIntent
    data object ConfirmRevokeShare : ArielIntent
    data object CloseShareAddressNotice : ArielIntent
    data object OpenShareAddressSettings : ArielIntent

    /** The address of the server is used right away, an own domain only once it is saved. */
    data class SetShareAddressTab(val tab: ShareAddressMode) : ArielIntent
    data class ShareAddressInputChanged(val value: String) : ArielIntent
    data object SaveShareAddress : ArielIntent

    /** Stores an address that could not be checked. */
    data object KeepShareAddress : ArielIntent
}

sealed interface ArielEffect {
    data object OpenFilePicker : ArielEffect
    data object OpenMediaPicker : ArielEffect
    data object OpenDirectFilePicker : ArielEffect
    data object OpenDirectMediaPicker : ArielEffect
    data object RequestLegacyStoragePermission : ArielEffect
    data class LaunchSafCreateDocument(val suggestedName: String) : ArielEffect
    data object LaunchSafOpenDocumentTree : ArielEffect
    data object LaunchDirectReceiveFolderPicker : ArielEffect
    data object RequestNotificationPermission : ArielEffect
    data object RequestInstallPackagesPermission : ArielEffect
    data class LaunchApkInstaller(val apkPath: String) : ArielEffect
    data class LaunchSnsLogin(val provider: SnsLoginProvider) : ArielEffect
}
