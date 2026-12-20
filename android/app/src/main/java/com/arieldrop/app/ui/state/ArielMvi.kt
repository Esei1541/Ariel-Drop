package com.arieldrop.app.ui.state

import com.arieldrop.app.BuildConfig
import com.arieldrop.app.core.model.AppReleaseDto
import com.arieldrop.app.core.model.BundleDto
import com.arieldrop.app.core.model.DeviceStatus
import com.arieldrop.app.core.model.DialogueLine
import com.arieldrop.app.core.model.DirectTransferDto
import com.arieldrop.app.core.model.DirectTransferTargetDto
import com.arieldrop.app.core.model.FileDto
import com.arieldrop.app.core.model.StorageStatsDto
import com.arieldrop.app.core.model.TransferProgress
import com.arieldrop.app.core.model.UploadFileDraft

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
    val isUploading: Boolean = false,
    val uploadProgress: TransferProgress? = null,
    val confirmingFifoUpload: Boolean = false,
    val activeDownload: ActiveDownload? = null,
    val deleteTarget: BundleDto? = null,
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
}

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
    data class AskDelete(val bundle: BundleDto) : ArielIntent
    data object CancelDelete : ArielIntent
    data object ConfirmDelete : ArielIntent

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
