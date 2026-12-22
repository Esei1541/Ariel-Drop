package com.arieldrop.app.ui.state

import com.arieldrop.app.BuildConfig
import com.arieldrop.app.core.model.AppReleaseDto
import com.arieldrop.app.core.model.BundleDto
import com.arieldrop.app.core.model.BundleSearchCategory
import com.arieldrop.app.core.model.DeviceStatus
import com.arieldrop.app.core.model.DialogueLine
import com.arieldrop.app.core.model.DirectTransferDto
import com.arieldrop.app.core.model.DirectTransferTargetDto
import com.arieldrop.app.core.model.FileDto
import com.arieldrop.app.core.model.StorageStatsDto
import com.arieldrop.app.core.model.TagSuggestion
import com.arieldrop.app.core.model.TransferProgress
import com.arieldrop.app.core.model.UploadFileDraft
import java.text.Normalizer

enum class ScreenRoute {
    LOBBY,
    CONNECTION,
    SETTINGS,
    UPLOAD,
    DOWNLOAD,
    DIRECT_TRANSFER,
    DIRECT_RECEIVE,
}

enum class DirectTransferPhase {
    COMPOSE,
    SUCCESS,
    FAILED,
}

data class SettingsUiState(
    val directReceiveEnabled: Boolean = false,
    val saveFolderTreeUri: String? = null,
    val saveFolderLabel: String? = null,
    val isSyncingDirectReceive: Boolean = false,
    val errorMessage: String? = null,
)

data class DirectTransferUiState(
    val step: Int = 1,
    val phase: DirectTransferPhase = DirectTransferPhase.COMPOSE,
    val files: List<UploadFileDraft> = emptyList(),
    val sentFiles: List<UploadFileDraft> = emptyList(),
    val targets: List<DirectTransferTargetDto> = emptyList(),
    val isLoadingTargets: Boolean = false,
    val selectedTargetId: String? = null,
    val lastTargetName: String? = null,
    val isSending: Boolean = false,
    /** A transfer ended while another screen was open, so its result is still to be shown. */
    val hasUnseenResult: Boolean = false,
    val errorMessage: String? = null,
)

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
    val storage: StorageStatsDto? = null,
    val bundles: List<BundleDto> = emptyList(),
    val bundleTotal: Int = 0,
    val isLoadingData: Boolean = false,
    val uploadFiles: List<UploadFileDraft> = emptyList(),
    val pendingSharedFiles: List<UploadFileDraft> = emptyList(),
    val titleInput: String = "",
    val memoInput: String = "",
    val uploadTags: List<String> = emptyList(),
    val uploadTagInput: String = "",
    val uploadTagError: String? = null,
    val isUploading: Boolean = false,
    val uploadProgress: TransferProgress? = null,
    val confirmingFifoUpload: Boolean = false,
    val activeDownload: ActiveDownload? = null,
    val searchQuery: String = "",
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
    val pendingIncomingTransfers: List<DirectTransferDto> = emptyList(),
) {
    /** True until a build without a default server address has registered with one. */
    val needsServerAddress: Boolean
        get() = !hasDefaultServerUrl && deviceStatus == DeviceStatus.UNREGISTERED

    /** Sum of the picked files whose size is known. */
    val selectedUploadBytes: Long
        get() = uploadFiles.filter { it.sizeBytes >= 0L }.sumOf { it.sizeBytes }

    /** Bookmarked bundles are never deleted automatically, so nothing can be uploaded beside them any more. */
    val isBookmarkStorageFull: Boolean
        get() = storage != null && storage.maxBytes > 0L && storage.bookmarkedBytes >= storage.maxBytes

    /** The picked files would fit into an empty storage, but not beside the bookmarked bundles. */
    val isBlockedByBookmarkCapacity: Boolean
        get() = !isBookmarkStorageFull &&
            storage != null &&
            storage.maxBytes > 0L &&
            selectedUploadBytes > 0L &&
            selectedUploadBytes <= storage.maxBytes &&
            storage.bookmarkedBytes + selectedUploadBytes > storage.maxBytes

    /** Nothing can be uploaded for one of the two reasons above. */
    val isBlockedByBookmarks: Boolean
        get() = isBookmarkStorageFull || isBlockedByBookmarkCapacity

    /** The number on the download badge: every stored bundle, whatever is filtered. */
    val totalBundleCount: Int
        get() = storage?.bundleCount ?: bundles.size

    /** Bundles that the bookmark filter and the search leave in the list. */
    fun visibleBundles(): List<BundleDto> {
        val pool = filterableBundles()
        val query = searchText()
        if (query.isEmpty()) return pool
        val tagQuery = tagText(query)

        fun BundleDto.titleMatches() = foldedContains(title, query)
        fun BundleDto.fileMatches() = files.any { foldedContains(it.originalName, query) }
        fun BundleDto.tagMatches() = tags.any { foldedContains(it, tagQuery) }
        return pool.filter { bundle ->
            when (searchCategory) {
                BundleSearchCategory.TITLE -> bundle.titleMatches()
                BundleSearchCategory.FILE -> bundle.fileMatches()
                BundleSearchCategory.TAG -> bundle.tagMatches()
                BundleSearchCategory.ALL ->
                    bundle.titleMatches() ||
                        foldedContains(bundle.memo, query) ||
                        bundle.fileMatches() ||
                        bundle.tagMatches()
            }
        }
    }

    /**
     * Tags that contain the typed text, the most used first. A lone `#` keeps all of them. Spellings that
     * differ only in case count as one tag, shown the way that sorts first, like the server does.
     */
    fun tagSuggestions(): List<TagSuggestion> {
        val typed = searchText().trimStart('#').trim()
        return filterableBundles()
            .flatMap { bundle -> bundle.tags.distinctBy { foldSearchText(it) } }
            .groupBy { foldSearchText(it) }
            .filterKeys { typed in it }
            .entries
            .sortedWith(compareByDescending<Map.Entry<String, List<String>>> { it.value.size }.thenBy { it.key })
            .map { (_, spellings) -> TagSuggestion(spellings.min(), spellings.size) }
    }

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

    private fun searchText(): String = foldSearchText(searchQuery.trim())

    /** Tags are stored without the leading `#`. A query of nothing but `#` is looked up as it is. */
    private fun tagText(query: String): String = query.trimStart('#').trimStart().ifEmpty { query }
}

/** Ignores case and joins the split letters that macOS uses in file names, like the server does. */
private fun foldSearchText(text: String): String = Normalizer.normalize(text, Normalizer.Form.NFC).lowercase()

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
    data class RemoveFile(val uriString: String) : ArielIntent
    data object ClearUploadFiles : ArielIntent
    data class TitleChanged(val value: String) : ArielIntent
    data class MemoChanged(val value: String) : ArielIntent
    data class UploadTagInputChanged(val value: String) : ArielIntent
    data object AddUploadTag : ArielIntent
    data class RemoveUploadTag(val tag: String) : ArielIntent
    data object SubmitUpload : ArielIntent
    data object CancelFifoUpload : ArielIntent
    data object ConfirmFifoUpload : ArielIntent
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

    data object CheckForAppUpdate : ArielIntent
    data object StartAppUpdate : ArielIntent
    data object CancelAppUpdate : ArielIntent
    data object DismissUpdateBanner : ArielIntent
    data object InstallPermissionResult : ArielIntent
    data object ApkInstallerLaunchFailed : ArielIntent

    data class ToggleDirectReceive(val enabled: Boolean) : ArielIntent
    data object PickDirectReceiveFolder : ArielIntent
    data class DirectReceiveFolderPicked(val treeUriString: String?, val label: String?) : ArielIntent
    data class NotificationPermissionResult(val granted: Boolean) : ArielIntent

    data object PickDirectFiles : ArielIntent
    data object PickDirectMedia : ArielIntent
    data class DirectFilesPicked(val files: List<UploadFileDraft>) : ArielIntent
    data class RemoveDirectFile(val uriString: String) : ArielIntent
    data object ClearDirectFiles : ArielIntent
    data class SetDirectStep(val step: Int) : ArielIntent
    data class SelectDirectTarget(val deviceId: String) : ArielIntent
    data object SubmitDirectTransfer : ArielIntent
    data object RetryDirectTransfer : ArielIntent
    data object CancelDirectTransfer : ArielIntent
    data object BackToDirectTargetSelect : ArielIntent
    data object FinishDirectTransfer : ArielIntent

    data class OpenIncomingDirectTransfer(val transferId: String) : ArielIntent
    data object AcceptIncomingDirectTransfer : ArielIntent
    data object RejectIncomingDirectTransfer : ArielIntent
    data object RefreshIncomingDirectTransfer : ArielIntent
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
}
